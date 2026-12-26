const sessions = new Map();
const owners = new Map();
const screenshots = new Map();
const chains = new Map();
let port;
let connected = false;
let paused = false;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function stateFor(session, client) {
  if (!sessions.has(session)) sessions.set(session, {session, client: client || 'Pi', ids: new Set(), active: undefined, paused: false});
  return sessions.get(session);
}

async function remember(state, id, shared = false) {
  state.ids.add(id);
  state.active = id;
  owners.set(id, {session: state.session, shared});
  await browser.sessions.setTabValue(id, 'modelBridge', {session: state.session, client: state.client, shared});
  await badge();
}

async function forget(state, id) {
  state.ids.delete(id);
  owners.delete(id);
  screenshots.delete(id);
  if (state.active === id) state.active = [...state.ids].at(-1);
  await browser.sessions.removeTabValue(id, 'modelBridge').catch(() => {});
  await badge();
}

async function release(state, id) {
  const shared = owners.get(id)?.shared;
  await forget(state, id);
  if (!shared) await browser.tabs.remove(id).catch(() => {});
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
    await remember(stateFor(info.session, info.client), tab.id, info.shared);
  }
  await badge();
}

function connect() {
  port = browser.runtime.connectNative('pi_firefox_bridge');
  const connection = port;
  connected = true;
  connection.onMessage.addListener(request => {
    const previous = chains.get(request.session) || Promise.resolve();
    const work = previous.catch(() => {}).then(async () => {
      try {
        connection.postMessage({id: request.id, result: await execute(request)});
      } catch (error) {
        try { connection.postMessage({id: request.id, error: String(error.message || error)}); } catch {}
      }
    });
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

async function waitForTab(id) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const tab = await browser.tabs.get(id);
    if (tab.status === 'complete') return tab;
    await delay(200);
  }
  return browser.tabs.get(id);
}

async function navigate(id, operation, targetUrl) {
  const previous = await browser.tabs.get(id);
  let notify;
  const started = new Promise(resolve => { notify = resolve; });
  const listener = (tabId, change) => {
    if (tabId === id && (change.status === 'loading' || change.url)) notify();
  };
  browser.tabs.onUpdated.addListener(listener);
  try {
    await operation();
    await Promise.race([started, delay(1200)]);
    for (let attempt = 0; attempt < 100; attempt++) {
      const tab = await browser.tabs.get(id);
      if (tab.status === 'complete' && (!targetUrl || tab.url === targetUrl || tab.url !== previous.url && tab.url !== 'about:blank')) return tab;
      await delay(200);
    }
    return browser.tabs.get(id);
  } finally {
    browser.tabs.onUpdated.removeListener(listener);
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
    await browser.storage.local.set({paused});
    if (!paused) for (const state of sessions.values()) state.paused = false;
    await badge();
    return status();
  }
  if (message.action === 'resume_session') {
    const state = sessions.get(message.session);
    if (state) state.paused = false;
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

async function execute(request) {
  const {session, action} = request;
  if (typeof session !== 'string' || !session) throw Error('Не указан идентификатор сессии.');
  const state = stateFor(session, request.client);
  if (action === 'ping' || action === 'status') return {text: `Firefox подключён. Управление ${paused || state.paused ? 'приостановлено' : 'разрешено'}. Вкладок: ${state.ids.size}.`};
  if (action === 'tabs') return {text: JSON.stringify(await listTabs(state), null, 2)};
  if (action === 'close_all') {
    for (const id of [...state.ids]) {
      if (paused || state.paused) await forget(state, id);
      else await release(state, id);
    }
    sessions.delete(session);
    return {text: 'Сессия Firefox завершена.'};
  }
  if (action === 'handoff') {
    state.paused = true;
    if (state.active !== undefined) await browser.tabs.update(state.active, {active: true});
    return {text: 'Управление передано пользователю. Для продолжения нажмите "Вернуть управление" в меню расширения Model Browser Bridge.'};
  }
  if (paused || state.paused) throw Error('Управление приостановлено пользователем. Возобновите его в меню Model Browser Bridge.');
  let id = request.tab_id ?? state.active;
  if (id !== undefined && !state.ids.has(id)) throw Error('Вкладка не принадлежит этой сессии. Используйте tabs или попросите пользователя передать её через расширение.');
  if (action === 'close') {
    if (id !== undefined) await release(state, id);
    return {text: 'Вкладка закрыта или возвращена пользователю.'};
  }
  if (action === 'open' || action === 'new_tab') {
    const url = new URL(request.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('Нужен URL HTTP или HTTPS.');
    if (id === undefined || action === 'new_tab') {
      const tab = await browser.tabs.create({url: 'about:blank', active: true});
      id = tab.id;
      await remember(state, id);
      await waitForTab(id);
    }
    state.active = id;
    screenshots.delete(id);
    await navigate(id, () => browser.tabs.update(id, {url: url.href, active: true}), url.href);
  }
  if (id === undefined) throw Error('Сначала открой URL через open или попроси пользователя передать вкладку.');
  if (action === 'switch_tab') {
    state.active = id;
    await browser.tabs.update(id, {active: true});
    return {text: `Выбрана вкладка ${id}.`};
  }
  if (['back', 'forward', 'reload'].includes(action)) {
    screenshots.delete(id);
    await navigate(id, () => action === 'back' ? browser.tabs.goBack(id) : action === 'forward' ? browser.tabs.goForward(id) : browser.tabs.reload(id));
  }
  const tab = await browser.tabs.get(id);
  if (!/^https?:\/\//i.test(tab.url || '')) throw Error('Вкладка ещё загружается. Повторите read.');
  if (action === 'frames') {
    const frames = await browser.webNavigation.getAllFrames({tabId: id});
    return {text: JSON.stringify(frames.map(frame => ({frame_id: frame.frameId, parent_frame_id: frame.parentFrameId, url: frame.url})), null, 2)};
  }
  if (action === 'screenshot') {
    const image = await browser.tabs.captureTab(id, {format: 'jpeg', quality: 70});
    const dimensions = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({width: img.width, height: img.height});
      img.onerror = reject;
      img.src = image;
    });
    screenshots.set(id, {url: tab.url, ...dimensions});
    return {image: image.split(',')[1], text: `Вкладка ${id}; размер снимка ${dimensions.width}×${dimensions.height}. Для click_at укажи x и y, для drag также to_x и to_y. После действия повтори screenshot.`};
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
    request = {...request, image_width: shot.width, image_height: shot.height};
  }
  if (action === 'zoom' || action === 'key' && ['Control+Minus', 'Control+Equal', 'Control+Plus', 'Control+0'].includes(request.value)) {
    const current = await browser.tabs.getZoom(id);
    const value = action === 'key' ? request.value === 'Control+Minus' ? current - 0.1 : request.value === 'Control+0' ? 1 : current + 0.1 : Number(request.value) / 100;
    if (!Number.isFinite(value)) throw Error('zoom: передай масштаб в процентах, например 80.');
    await browser.tabs.setZoom(id, Math.min(3, Math.max(0.3, value)));
    screenshots.delete(id);
    return {text: `Масштаб: ${Math.round(await browser.tabs.getZoom(id) * 100)}%.`};
  }
  const frameId = request.frame_id ?? 0;
  if (frameId && ['click', 'fill', 'type', 'focus', 'blur', 'key', 'click_at', 'drag', 'hover', 'select'].includes(action)) {
    const top = await runPage(id, {action: 'challenge'});
    if (top.challenge) throw Error('Пройдите проверку вручную во вкладке браузера.');
  }
  if (['click', 'click_at', 'drag', 'fill', 'type', 'focus', 'blur', 'key', 'scroll', 'hover', 'select'].includes(action)) screenshots.delete(id);
  const result = await runPage(id, request, frameId);
  if (['click', 'click_at', 'drag', 'key'].includes(action)) {
    await delay(300);
    const active = request.tab_id === undefined ? state.active : id;
    await waitForTab(active);
    try { return await runPage(active, {...request, action: 'read', selector: undefined, frame: undefined}, active === id ? frameId : 0); }
    catch {}
  }
  return result;
}

restore().then(connect).catch(console.error);
