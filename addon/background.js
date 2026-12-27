const sessions = new Map();
const owners = new Map();
const screenshots = new Map();
const chains = new Map();
let port;
let connected = false;
let paused = false;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const capabilities = 'status tabs open new_tab switch_tab read links inspect styles console wait click click_at drag fill type focus blur select hover key scroll zoom frames back forward reload screenshot handoff close';
function guard(state, id, epoch) {
  if (paused || state.paused || epoch !== state.epoch || sessions.get(state.session) !== state)
    throw Error('Управление приостановлено или доступ изменился. Повторите команду после проверки.');
  if (id !== undefined && (!state.ids.has(id) || owners.get(id)?.session !== state.session))
    throw Error('Доступ к вкладке отозван.');
}

async function diagnostics(id, enable) {
  try {
    await browser.tabs.executeScript(id, enable
      ? {file: '/diagnostics.js', runAt: 'document_start'}
      : {code: 'globalThis.bridgeDiagnostics?.stop()', runAt: 'document_start'});
  } catch { /* Closed, loading or protected tab. */ }
}
browser.webNavigation.onCommitted.addListener(({tabId, frameId, url}) => {
  if (frameId) return;
  screenshots.delete(tabId);
  const state = sessions.get(owners.get(tabId)?.session);
  if (state && !paused && !state.paused && /^https?:/.test(url)) diagnostics(tabId, true);
});
async function updateAccess(state) {
  state.epoch++;
  await Promise.all([...state.ids].map(async id => {
    screenshots.delete(id);
    await Promise.all([
      diagnostics(id, !paused && !state.paused),
      browser.sessions.setTabValue(id, 'modelBridge', {session: state.session, client: state.client,
        paused: state.paused, shared: owners.get(id)?.shared}).catch(() => {})
    ]);
  }));
}

async function capture(id, request, check) {
  if (request.frame || request.frame_id) throw Error('Снимок поддерживается в главном кадре.');
  const max = request.max_width ?? 8192;
  if (!Number.isInteger(max) || max < 64 || max > 8192) throw Error('max_width: 64–8192.');
  screenshots.delete(id);
  const info = await runPage(id, {...request, action: '_viewport', snapshot:true});
  check();
  const data = await browser.tabs.captureTab(id, {format: 'png'});
  check();
  const img = new Image();
  img.src = data;
  await img.decode();
  check();
  const after = await runPage(id, {...request, action: '_viewport'});
  check();
  if (JSON.stringify(info) !== JSON.stringify(after)) throw Error('Область изменилась, повторите screenshot.');
  const {left, top, width, height, vw, vh} = info;
  const sx = img.width / vw, sy = img.height / vh;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.min(max, Math.round(width * sx)));
  canvas.height = Math.max(1, Math.round(canvas.width * height * sy / (width * sx)));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, left*sx, top*sy, width*sx, height*sy, 0, 0, canvas.width, canvas.height);
  const image = canvas.toDataURL('image/jpeg', 0.83).split(',')[1];
  if (!image) throw Error('Не удалось создать снимок.');
  screenshots.set(id, {url: info.url, info, width: canvas.width, height: canvas.height});
  return {image, text: `Вкладка ${id}, ${canvas.width}×${canvas.height}. Координаты относительно этого снимка. Перед следующим жестом повторите screenshot.`};
}

function stateFor(session, client) {
  if (!sessions.has(session)) sessions.set(session, {session, client: client || 'Pi', ids: new Set(), active: undefined, paused: false, epoch: 0});
  return sessions.get(session);
}

async function remember(state, id, shared = false) {
  state.ids.add(id);
  state.active = id;
  owners.set(id, {session: state.session, shared});
  await browser.sessions.setTabValue(id, 'modelBridge', {session: state.session, client: state.client, shared, paused: state.paused});
  if (!paused && !state.paused && state.ids.has(id)) await diagnostics(id, true);
  await badge();
}

async function forget(state, id) {
  if (!state.ids.delete(id)) return;
  state.epoch++;
  const stopped = diagnostics(id, false);
  owners.delete(id);
  screenshots.delete(id);
  if (state.active === id) state.active = [...state.ids].at(-1);
  await stopped;
  if (owners.has(id)) return;
  await browser.sessions.removeTabValue(id, 'modelBridge').catch(() => {});
  await badge();
}

async function release(state, id, live) {
  const shared = owners.get(id)?.shared;
  await forget(state, id);
  live();
  if (!shared && !owners.has(id)) await browser.tabs.remove(id).catch(() => {});
}

async function badge() {
  await browser.browserAction.setBadgeText({text: paused ? 'II' : owners.size ? String(owners.size) : ''});
  await browser.browserAction.setBadgeBackgroundColor({color: paused ? '#bb6b37' : '#287b64'});
}

async function restore() {
  paused = Boolean((await browser.storage.local.get('paused')).paused);
  for (const tab of await browser.tabs.query({})) {
    const info = await browser.sessions.getTabValue(tab.id, 'modelBridge').catch(() => null);
    if (!info?.session) continue;
    const state = stateFor(info.session, info.client);
    state.paused ||= Boolean(info.paused);
    await remember(state, tab.id, info.shared);
  }
  await badge();
}

const commandTimeout = 30000;
async function bounded(ms, operation) {
  const controller = new AbortController();
  const deadline = Date.now() + ms;
  let timer;
  const error = Error('Истекло время команды Firefox. Проверьте вкладку перед повтором.');
  const check = () => {
    if (controller.signal.aborted || Date.now() >= deadline) throw error;
  };
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(error);
      }, ms);
    });
    const result = await Promise.race([operation(check, deadline, controller.signal), timeout]);
    check();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function connect() {
  port = browser.runtime.connectNative('pi_firefox_bridge');
  const connection = port;
  connected = true;
  connection.onMessage.addListener(request => {
    const queuedAt = Date.now();
    const owner = sessions.get(request.session);
    const epoch = owner?.epoch;
    const probe = ['status','ping'].includes(request.action);
    const previous = probe ? null : chains.get(request.session);
    const work = bounded(commandTimeout, async (check, deadline, signal) => {
      if (previous) await previous;
      check();
      if (!probe && request.action !== 'close_all' &&
          (Date.now() - queuedAt > 10000 || (owner && (sessions.get(request.session) !== owner || owner.epoch !== epoch))))
        throw Error('Запрос устарел в очереди. Проверьте состояние вкладки.');
      if (!probe) signal.addEventListener("abort", () => {
        const state = sessions.get(request.session);
        if (state) state.epoch++;
      }, {once:true});
      return execute(request, check, deadline, signal);
    }).then(result => ({result}), error => ({error: String(error.message || error)}))
      .then(reply => {
        try { connection.postMessage({id: request.id, ...reply}); } catch {}
      });
    if (probe) return;
    chains.set(request.session, work);
    work.finally(() => { if (chains.get(request.session) === work) chains.delete(request.session); });
  });
  connection.onDisconnect.addListener(() => {
    connected = false;
    setTimeout(connect, 2000);
  });
}

browser.tabs.onRemoved.addListener(id => {
  const state = sessions.get(owners.get(id)?.session);
  if (state) forget(state, id);
});

browser.tabs.onCreated.addListener(tab => {
  const state = sessions.get(owners.get(tab.openerTabId)?.session);
  if (state && !paused && !state.paused) remember(state, tab.id);
});

async function waitForTab(id, check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    check();
    const tab = await browser.tabs.get(id);
    if (tab.status === 'complete') return tab;
    await delay(200);
  }
  return browser.tabs.get(id);
}

async function navigate(id, operation, check, signal, targetUrl) {
  const previous = await browser.tabs.get(id);
  let notify;
  const started = new Promise(resolve => { notify = resolve; });
  const listener = (tabId, change) => {
    if (tabId === id && (change.status === 'loading' || change.url)) notify();
  };
  check();
  const cleanup = () => browser.tabs.onUpdated.removeListener(listener);
  browser.tabs.onUpdated.addListener(listener);
  signal?.addEventListener('abort', cleanup, {once:true});
  try {
    check();
    await operation();
    await Promise.race([started, delay(1200)]);
    for (let attempt = 0; attempt < 100; attempt++) {
      check();
      const tab = await browser.tabs.get(id);
      if (tab.status === 'complete' && (!targetUrl || tab.url === targetUrl || tab.url !== previous.url && tab.url !== 'about:blank')) return tab;
      await delay(200);
    }
    return browser.tabs.get(id);
  } finally {
    signal?.removeEventListener('abort', cleanup);
    cleanup();
  }
}

async function listTabs(state) {
  const result = [];
  for (const id of state.ids) {
    const tab = await browser.tabs.get(id).catch(() => null);
    if (tab) result.push({id, title: tab.title, url: tab.url, active: state.active === id, shared: owners.get(id)?.shared || false});
  }
  return result;
}

async function status() {
  return {
    connected, paused,
    sessions: await Promise.all([...sessions.values()].map(async state => ({session: state.session, client: state.client, paused: state.paused, tabs: await listTabs(state)})))
  };
}

browser.runtime.onMessage.addListener(async message => {
  if (message.action === 'status') return status();
  if (message.action === 'pause') {
    paused = Boolean(message.value);
    await Promise.all([browser.storage.local.set({paused}), ...[...sessions.values()].map(updateAccess)]);
    await badge();
    return status();
  }
  if (message.action === 'resume_session') {
    const state = sessions.get(message.session);
    if (state) { state.paused = false; await updateAccess(state); }
    return status();
  }
  if (message.action === 'share') {
    const state = sessions.get(message.session);
    const tab = await browser.tabs.get(message.tab);
    if (!state || !/^https?:\/\//i.test(tab.url || '')) throw Error('Выберите веб-вкладку и подключённую модель.');
    if (owners.has(tab.id)) throw Error('Эта вкладка уже передана модели.');
    await remember(state, tab.id, true);
    return status();
  }
  if (message.action === 'release') {
    const state = sessions.get(owners.get(message.tab)?.session);
    if (state) await forget(state, message.tab);
    return status();
  }
});

async function runPage(id, request, frameId = 0) {
  const [result] = await browser.tabs.executeScript(id, {
    frameId, matchAboutBlank: true,
    code: `(${pageAction.toString()})(${JSON.stringify(request)})`
  });
  return result;
}

async function execute(request, live = () => {}, deadline, signal) {
  const {session, action} = request;
  if (typeof session !== 'string' || !session) throw Error('Не указан идентификатор сессии.');
  const state = stateFor(session, request.client);
  const epoch = state.epoch;
  if (['ping','status'].includes(action)) {
    const version = browser.runtime.getManifest().version;
    const client = request.bridge_version;
    const mismatch = client && version !== client ? ' Внимание: версии различаются.' : '';
    let metrics = '';
    if (!paused && !state.paused && state.active !== undefined) {
      const current = state.active;
      try {
        metrics = await bounded(1000, async check => {
          const view = await runPage(current, {action:'_viewport'});
          check();
          const zoom = await browser.tabs.getZoom(current);
          guard(state, current, epoch);
          return ' Viewport ' + view.vw + '×' + view.vh + ', DPR ' + view.dpr + ', zoom ' + Math.round(100*zoom) + '%.';
        });
      } catch {}
    }
    return {text: 'Firefox подключён. Extension ' + version + ', client ' + (client || '?') + '.' + mismatch +
      ' Управление ' + (paused || state.paused ? 'приостановлено' : 'разрешено') + '. Вкладок: ' + state.ids.size + '.' + metrics + '\nПоиск по подписи: inspect, scroll, click с selector=control=Slow download. Список: inspect с control=*.\n' + capabilities};
  }
  if (action === 'close_all') {
    for (const id of [...state.ids]) {
      live();
      if (paused || state.paused) await forget(state, id);
      else await release(state, id, live);
    }
    live();
    sessions.delete(session);
    return {text: 'Сессия Firefox завершена.'};
  }
  guard(state, undefined, epoch);
  if (!capabilities.split(' ').includes(action)) throw Error('Неизвестная команда.');
  if (action === 'tabs') {
    const tabs = await listTabs(state);
    guard(state, undefined, epoch);
    return {text: JSON.stringify(tabs, null, 2)};
  }
  if (action === 'handoff') {
    state.paused = true;
    await updateAccess(state);
    live();
    if (state.active !== undefined) await browser.tabs.update(state.active, {active: true});
    return {text: 'Управление передано пользователю. Для продолжения нажмите "Вернуть управление" в меню расширения Model Browser Bridge.'};
  }
  let id = request.tab_id ?? state.active;
  const check = () => { live(); guard(state, id, epoch); };
  if (request.frame_id && ['console','screenshot','click_at','drag'].includes(action))
    throw Error('Используйте главный кадр.');
  const page = async (target, args, frame = 0) => {
    live();
    guard(state, target, epoch);
    let result;
    try { result = await runPage(target, {...args, deadline}, frame); }
    finally { live(); guard(state, target, epoch); }
    return result;
  };
  if (id !== undefined && !state.ids.has(id)) throw Error('Вкладка не принадлежит этой сессии. Используйте tabs или попросите пользователя передать её через расширение.');
  if (action === 'close') {
    if (id !== undefined) await release(state, id, live);
    return {text: 'Вкладка закрыта или возвращена пользователю.'};
  }
  if (action === 'open' || action === 'new_tab') {
    const url = new URL(request.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('Нужен URL HTTP или HTTPS.');
    if (id === undefined || action === 'new_tab') {
      const tab = await browser.tabs.create({url: 'about:blank', active: true});
      live();
      guard(state, undefined, epoch);
      id = tab.id;
      await remember(state, id);
      await waitForTab(id, check);
    }
    check();
    state.active = id;
    screenshots.delete(id);
    await navigate(id, () => browser.tabs.update(id, {url: url.href, active: true}), check, signal, url.href);
  }
  if (id === undefined) throw Error('Сначала открой URL через open или попроси пользователя передать вкладку.');
  if (action === 'switch_tab') {
    state.active = id;
    await browser.tabs.update(id, {active: true});
    return {text: `Выбрана вкладка ${id}.`};
  }
  if (['back', 'forward', 'reload'].includes(action)) {
    screenshots.delete(id);
    await navigate(id, () => action === 'back' ? browser.tabs.goBack(id) : action === 'forward' ? browser.tabs.goForward(id) : browser.tabs.reload(id), check, signal);
  }
  const tab = await browser.tabs.get(id);
  check();
  if (!/^https?:\/\//i.test(tab.url || '')) throw Error('Вкладка ещё загружается. Повторите read.');
  if (action === 'frames') {
    const frames = await browser.webNavigation.getAllFrames({tabId: id});
    check();
    return {text: JSON.stringify(frames.map(frame => ({frame_id: frame.frameId, parent_frame_id: frame.parentFrameId, url: frame.url})), null, 2)};
  }
  if (action === 'screenshot') return capture(id, request, check);
  if (action === 'console') {
    if (request.frame) throw Error('console доступна для главного кадра.');
    await diagnostics(id, true);
    check();
  }
  if (action === 'wait') {
    const timeout = request.timeout ?? 5000;
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > 20000) throw Error('timeout: 0–20000 мс.');
    const deadline = Date.now() + timeout;
    do {
      const result = await page(id, request, request.frame_id ?? 0);
      if (result?.ready) return {text: result.text};
      if (Date.now() >= deadline) break;
      await delay(120);
    } while (true);
    throw Error('wait: условие не выполнено за ' + timeout + ' мс.');
  }
  if (action === 'click_at' || action === 'drag') {
    if (request.frame || request.frame_id) throw Error('Укажите координаты на снимке главного кадра.');
    const shot = screenshots.get(id);
    if (!shot || shot.url !== tab.url) throw Error('Сначала сделайте screenshot текущей вкладки.');
    const points = [[request.x, request.y]];
    if (action === 'drag') points.push([request.to_x, request.to_y]);
    for (const [x, y] of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= shot.width || y >= shot.height)
        throw Error('Координаты должны лежать в пределах снимка.');
    }
    request = {...request, viewport: shot.info, image_width: shot.width, image_height: shot.height};
  }
  if (action === 'zoom' || action === 'key' && ['Control+Minus', 'Control+Equal', 'Control+Plus', 'Control+0'].includes(request.value)) {
    const current = await browser.tabs.getZoom(id);
    const value = action === 'key' ? request.value === 'Control+Minus' ? current - 0.1 : request.value === 'Control+0' ? 1 : current + 0.1 : Number(request.value) / 100;
    if (!Number.isFinite(value)) throw Error('zoom: передай масштаб в процентах, например 80.');
    check();
    await browser.tabs.setZoom(id, Math.min(3, Math.max(0.3, value)));
    check();
    screenshots.delete(id);
    return {text: `Масштаб: ${Math.round(await browser.tabs.getZoom(id) * 100)}%.`};
  }
  const frameId = request.frame_id ?? 0;
  if (frameId && ['click', 'fill', 'type', 'focus', 'blur', 'key', 'click_at', 'drag', 'hover', 'select'].includes(action)) {
    const top = await page(id, {action: 'challenge'});
    if (top.challenge) throw Error('Пройдите проверку вручную во вкладке браузера.');
  }
  if (['click', 'click_at', 'drag', 'fill', 'type', 'focus', 'blur', 'key', 'scroll', 'hover', 'select'].includes(action)) screenshots.delete(id);
  const result = await page(id, request, frameId);
  if (['click', 'click_at', 'drag', 'key'].includes(action)) {
    await delay(300);
    const active = request.tab_id === undefined ? state.active : id;
    check();
    if (active === undefined) return {text: "Вкладка закрыта."};
    await waitForTab(active, check);
    try {
      const summary = await page(active, {...request, action: 'read', selector: undefined, role: undefined, label: undefined, placeholder: undefined, frame: undefined}, active === id ? frameId : 0);
      if (result?.hitInfo) summary.text = result.hitInfo + '\n' + summary.text;
      return summary;
    }
    catch { check(); }
  }
  return result;
}

restore().then(connect).catch(console.error);
