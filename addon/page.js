function pageAction(args) {
  if (args.deadline && Date.now() >= args.deadline) throw Error("Команда Firefox просрочена.");
  const compact = value => String(value || '').replace(/\s+/g, ' ').trim();
  const textOf = element => element.innerText || element.textContent || '';
  const visible = element => {
    const box = element.getBoundingClientRect();
    const css = element.ownerDocument.defaultView.getComputedStyle(element);
    return box.width > 0 && box.height > 0 && css.visibility === 'visible' && css.opacity !== '0';
  };
  const controlQuery = 'button,a[href],input:is([type="submit"],[type="button"],[type="reset"]),[role="button"],[role="link"]';
  function* deepMatches(tree, query) {
    for (const el of tree.querySelectorAll('*')) {
      if (el.matches(query)) yield el;
      if (el.shadowRoot) yield* deepMatches(el.shadowRoot, query);
    }
  }
  const unavailable = el => {
    for (let node = el; node; node = node.getRootNode().host) {
      if (node.closest(':disabled,[inert],[aria-disabled="true"]')) return true;
    }
    return false;
  };
  const indexSuffix = /\s*>>\s*nth=(-?\d+)\s*$/;
  const controlSelectors = new Map();
  const controls = (root, name) => {
    const keyName = name.toLowerCase();
    const matches = [];
    const counts = new Map();
    const positions = new Map();
    for (const el of deepMatches(root, controlQuery)) {
      if (el.matches('textarea,select,input:not([type="submit"],[type="button"],[type="reset"])')) continue;
      if (!visible(el) || (el.checkVisibility && !el.checkVisibility({opacityProperty:true, visibilityProperty:true}))) continue;
      const caption = el.localName === 'input' ? el.value : textOf(el);
      const names = [labelOf(el), caption, el.getAttribute('title')].map(compact).filter(Boolean);
      const keys = new Set(names.map(value => value.toLowerCase()));
      const matched = name === '*' || keys.has(keyName);
      if (matched) matches.push(el);
      if (args.action !== 'inspect') continue;
      if (matched) {
        const label = name === '*' ? names.find(value => value !== '*' && !indexSuffix.test(value)) : name;
        if (label) positions.set(el, {label, index:counts.get(label.toLowerCase()) || 0});
      }
      for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const [el, {label, index}] of positions) {
      const suffix = counts.get(label.toLowerCase()) > 1 ? ' >> nth=' + index : '';
      controlSelectors.set(el, 'control=' + label + suffix);
    }
    return matches;
  };
  const selectAll = (doc, input, optional = false, filter = true) => {
    let selector = input || 'body';
    const index = selector.match(indexSuffix);
    if (index) selector = selector.slice(0, index.index);
    const text = selector.match(/^text=(.*)$/s);
    const pseudo = selector.match(/^(.*?):(has-text|text-is)\((["'])(.*?)\3\)(\s+.+)?$/s);
    let matches;
    if (selector.startsWith('control=')) {
      const name = compact(selector.slice(8));
      if (!name || (name === '*' && args.action !== 'inspect')) throw Error('Укажите подпись кнопки или ссылки.');
      matches = controls(doc, name);
      if (index) {
        const item = matches.at(Number(index[1]));
        matches = item ? [item] : [];
      }
    } else if (text || pseudo) {
      const needle = compact(text ? text[1] : pseudo[4]);
      const exact = pseudo && pseudo[2] === 'text-is';
      const base = pseudo?.[1] || 'body *';
      const match = element => {
        const value = compact(textOf(element));
        return exact ? value === needle : value.toLowerCase().includes(needle.toLowerCase());
      };
      matches = [...doc.querySelectorAll(base)].filter(element => visible(element) && match(element));
      if (base === 'body *') matches = matches.filter(element => ![...element.children].some(child => visible(child) && match(child)));
      if (pseudo?.[5]) matches = [...new Set(matches.flatMap(node => [...node.querySelectorAll(pseudo[5].trim())]))];
    } else matches = [...doc.querySelectorAll(selector)];
    if (filter && (args.role || args.label || args.placeholder)) matches = matches.filter(el =>
      (!args.role || roleOf(el) === args.role) && (!args.label || labelOf(el) === compact(args.label)) &&
      (!args.placeholder || el.getAttribute('placeholder') === args.placeholder));
    if (index && !selector.startsWith('control=')) {
      const item = matches.at(Number(index[1]));
      matches = item ? [item] : [];
    }
    if (!optional && !matches.length) throw Error(`Не найден элемент: ${input || 'body'}`);
    return matches;
  };
  const select = (doc, input) => {
    const matches = selectAll(doc, input);
    if (input?.startsWith('control=') && matches.length > 1)
      throw Error(`Найдено элементов: ${matches.length}. Проверьте inspect и уточните номер через >> nth=0, >> nth=1 и т.д.`);
    return matches[0];
  };
  const selectorFor = element => {
    const parts = [];
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      if (node.id && node.ownerDocument.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      const tag = node.localName;
      const siblings = node.parentElement ? [...node.parentElement.children].filter(child => child.localName === tag) : [node];
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(node) + 1})` : tag);
    }
    return parts.join(' > ');
  };
  let doc = document;
  let frames = args.frame || [];
  if (typeof frames === 'string') {
    try { frames = frames.startsWith('[') ? JSON.parse(frames) : [frames]; }
    catch { frames = [frames]; }
  }
  for (const selector of frames) {
    if (selector.startsWith('control=')) throw Error('Для frame укажите CSS-селектор iframe.');
    const frame = selectAll(doc, selector, false, false)[0];
    if (!frame.contentDocument) throw Error('Для этого iframe требуется доступ отдельного происхождения. Откройте его URL отдельно.');
    doc = frame.contentDocument;
  }
  const win = doc.defaultView;
  if (['click','fill','select','hover'].includes(args.action) &&
      ![args.selector,args.role,args.label,args.placeholder].some(v=>typeof v==='string' && v.trim()))
    throw Error('Укажите selector, role, label или placeholder.');
  const challenge = /performing security verification|verify you are not a bot|just a moment/i.test(document.title + ' ' + (document.body?.innerText || '').slice(0, 1000));
  if (args.action === 'challenge') return {challenge};
  if (challenge && ['click', 'click_at', 'drag', 'fill', 'type', 'focus', 'blur', 'key', 'hover', 'select'].includes(args.action)) throw Error('Пройдите проверку вручную в открытой вкладке Firefox.');
  if (['key','type','fill','select'].includes(args.action) && typeof args.value !== 'string')
    throw Error('Укажите строку value.');
  const roleOf = el => el.getAttribute('role') || ({
    button:'button', a:el.href ? 'link' : '', textarea:'textbox', select:el.multiple ? 'listbox' : 'combobox',
    input:({checkbox:'checkbox',radio:'radio',range:'slider',number:'spinbutton',button:'button',
      submit:'button',reset:'button',search:'searchbox',hidden:'',password:''})[el.type] ?? 'textbox',
    img:'img', ul:'list', ol:'list', li:'listitem', dialog:'dialog', option:'option'
  })[el.localName] || '';
  const labelOf = el => compact(el.getAttribute('aria-label') ||
    el.getAttribute('aria-labelledby')?.split(/\s+/).map(id => el.getRootNode().getElementById(id)?.textContent).join(' ') ||
    [...(el.labels || [])].map(textOf).join(' ') || el.getAttribute('alt') ||
    (el.matches('button,a,[role]') ? textOf(el) : '') || el.title);
  const filters = args.role || args.label || args.placeholder;
  if (filters && !args.selector) args.selector = '*';
  const geometry = el => {
    const rect = el.getBoundingClientRect();
    const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    const top = el.getRootNode().elementFromPoint(cx, cy);
    return {x:rect.x, y:rect.y, width:rect.width, height:rect.height,
      inViewport:rect.bottom > 0 && rect.right > 0 && rect.top < win.innerHeight && rect.left < win.innerWidth,
      visible:visible(el), centerCovered:top ? !el.contains(top) : null};
  };
  if (args.action === 'console') {
    const log = globalThis.bridgeDiagnostics;
    if (!log) throw Error('Диагностика недоступна на этой странице.');
    const text = log.entries.join('\n').slice(-12000) || 'Нет записей с начала наблюдения.';
    if (args.clear) log.entries.length = 0;
    return {text};
  }
  if (args.action === 'wait') {
    if (!args.selector && !args.text) throw Error('wait требует selector, role, label, placeholder или text.');
    const mode = args.state || 'visible';
    const nodes = selectAll(doc, args.selector || 'body', true)
      .filter(el => !args.text || compact(textOf(el)).includes(compact(args.text)));
    const found = nodes.some(visible);
    const ready = ({visible:found, hidden:!found, attached:nodes.length>0, detached:!nodes.length})[mode];
    return {ready, text:'wait: ' + mode + ', совпадений: ' + nodes.length};
  }
  if (args.action === 'styles') {
    const nodes = selectAll(doc, args.selector || 'body');
    const el = nodes[0], css = win.getComputedStyle(el);
    const result = {matches:nodes.length, ...geometry(el)};
    for (const key of ['color','backgroundColor','opacity','display','visibility','position','zIndex','transform',
      'pointerEvents','fontSize','overflow','fill','stroke']) result[key] = css[key];
    return {text:JSON.stringify(result)};
  }
  if (args.action === '_viewport' || args.viewport) {
    // Capture document identity and scroll position, including nested scrolling.
    if (!globalThis.bridgeFrame) {
      const frame = globalThis.bridgeFrame = {id:crypto.randomUUID?.() || String(Math.random()), revision:0};
      for (const name of ['scroll','resize','pageshow'])
        win.addEventListener(name, () => frame.revision++, true);
    }
    const vw = win.innerWidth, vh = win.innerHeight;
    const selector = args.viewport ? args.viewport.selector : args.selector;
    if (args.viewport) {
      for (const key of ['role','label','placeholder']) args[key] = args.viewport[key];
    }
    const r = selector ? select(doc, selector).getBoundingClientRect() : {left:0,top:0,right:vw,bottom:vh};
    const left = Math.max(0,r.left), top = Math.max(0,r.top);
    const width = Math.min(vw,r.right)-left, height = Math.min(vh,r.bottom)-top;
    if (width <= 0 || height <= 0) throw Error('Элемент вне видимой области. Используйте scroll и повторите screenshot.');
    const view = {url:location.href, role:args.role, label:args.label, placeholder:args.placeholder, ...globalThis.bridgeFrame, vw,vh,dpr:win.devicePixelRatio,
      scrollX:win.scrollX,scrollY:win.scrollY,left,top,width,height,selector};
    if (args.action === '_viewport') {
      if (args.snapshot) {
        // Keep only geometry and element identity inside this document.
        const items = globalThis.bridgeTargets = new WeakMap();
        for (const node of deepMatches(doc, 'a,button,input,textarea,select,iframe,canvas,label,[role],[tabindex],[draggable=true]')) {
          const box = node.getBoundingClientRect();
          if (box.bottom >= 0 && box.right >= 0 && box.left < vw && box.top < vh)
            items.set(node,[box.x,box.y,box.width,box.height]);
        }
      }
      return view;
    }
    if (JSON.stringify(view) !== JSON.stringify(args.viewport))
      throw Error('Область изменилась. Повторите screenshot.');
  }
  function modifiedClick(node,x,y) {
    const right = args.button === 'right';
    const send = (type,detail,buttons) => node.dispatchEvent(new node.ownerDocument.defaultView.MouseEvent(type,{
      bubbles:true,cancelable:true,clientX:x,clientY:y,detail,buttons,button:right?2:0,
      ctrlKey:Boolean(args.ctrl),shiftKey:Boolean(args.shift)
    }));
    for (let i=1;i<=(right?1:args.count===2?2:1);i++) {
      send('mousedown',i,right?2:1);
      send('mouseup',i,0);
      send(right?'contextmenu':'click',i,0);
    }
    if (!right && args.count===2) send('dblclick',2,0);
  }
  const moveFocus = (current, backwards) => {
    const targets = [...doc.querySelectorAll('input,select,textarea,button,a[href],area[href],iframe,summary,[tabindex],[contenteditable]')]
      .filter(node => node.tabIndex >= 0 && visible(node) && !node.matches(':disabled') && !node.closest('[inert]'))
      .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
    const index = targets.indexOf(current);
    const next = index < 0 ? targets.at(backwards ? -1 : 0) : targets[index + (backwards ? -1 : 1)];
    if (next) next.focus();
    else current.blur();
  };
  const typeText = (element, text) => {
    if (!element.isContentEditable && !element.matches('textarea,input:is([type="email"],[type="tel"],[type="text"],[type="search"],[type="url"],[type="password"],[type="number"],:not([type]))')) {
      throw Error('Для ввода текста выберите текстовое поле через focus или type с selector.');
    }
    for (const key of text) {
      if (doc.activeElement !== element || element.readOnly || element.matches(':disabled')) throw Error('Поле недоступно для ввода или потеряло фокус.');
      const send = name => element.dispatchEvent(new win.KeyboardEvent(name, {key, code: key === ' ' ? 'Space' : '', bubbles: true, cancelable: true}));
      if (send('keydown') && send('keypress') && doc.activeElement === element) {
        doc.execCommand('insertText', false, key);
      }
      send('keyup');
    }
  };
  if (args.action === 'focus' || args.action === 'blur' || args.action === 'type') {
    const element = args.selector ? select(doc, args.selector) : doc.activeElement;
    if (args.action === 'blur') element.blur();
    else {
      if (args.selector) element.focus();
      if (doc.activeElement !== element) throw Error('Не удалось установить фокус.');
      if (args.action === 'type') typeText(element, args.value);
    }
  } else if (args.action === 'click') {
    const target = select(doc, args.selector);
    if (unavailable(target)) throw Error('Элемент отключён.');
    const element = target.closest('a,button,input,select,label,[role="button"],[role="link"]') || target;
    element.scrollIntoView({block: 'center', inline: 'nearest'});
    element.focus();
    if (args.button === 'right' || args.count === 2 || args.ctrl || args.shift) {
      const r = element.getBoundingClientRect();
      modifiedClick(element,r.x+r.width/2,r.y+r.height/2);
    } else element.click();
  } else if (args.action === 'click_at' || args.action === 'drag') {
    if (args.frame || args.frame_id) throw Error('Для координатного клика используй главный кадр.');
    let x = args.viewport.left + args.x * args.viewport.width / args.image_width;
    let y = args.viewport.top + args.y * args.viewport.height / args.image_height;
    let target = doc.elementFromPoint(x, y);
    while (args.action === 'click_at' && target?.shadowRoot) {
      const inner = target.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === target || inner.getRootNode() !== target.shadowRoot) break;
      target = inner;
    }
    const checkTarget = node => {
      const current = node?.closest('a,button,input,textarea,select,iframe,canvas,label,[role],[tabindex],[draggable=true]');
      if (!current) return;
      const before = globalThis.bridgeTargets?.get(current);
      const rect = current.getBoundingClientRect();
      if (!before || [rect.x,rect.y,rect.width,rect.height].some((v,i)=>Math.abs(v-before[i])>1))
        throw Error('Элемент изменился. Повторите screenshot.');
    };
    checkTarget(target);
    if (args.action === 'drag') checkTarget(doc.elementFromPoint(
      args.viewport.left + args.to_x * args.viewport.width / args.image_width,
      args.viewport.top + args.to_y * args.viewport.height / args.image_height));
    while (target?.localName === 'iframe') {
      if (!target.contentDocument) throw Error('Это внешний iframe. Используй frames и frame_id или передай управление пользователю.');
      const rect = target.getBoundingClientRect();
      x -= rect.left + target.clientLeft;
      y -= rect.top + target.clientTop;
      target = target.contentDocument.elementFromPoint(x, y);
    }
    if (!target) throw Error('В указанной точке нет элемента.');
    const view = target.ownerDocument.defaultView;
    const dragging = args.action === 'drag';
    if (unavailable(target)) throw Error('Элемент отключён.');
    const hitControl = target.closest(controlQuery);
    const hitInfo = hitControl ? 'Цель клика: ' + hitControl.localName + ' (' + roleOf(hitControl) + ')' :
      'Цель клика: ' + target.localName + '. Кнопка или ссылка не обнаружена. Проверьте inspect перед повтором.';
    if (!dragging && (args.button === 'right' || args.count === 2 || args.ctrl || args.shift)) {
      modifiedClick(target,x,y);
      return {text:'OK'};
    }
    const dx = dragging ? (args.to_x - args.x) * args.viewport.width / args.image_width : 0;
    const dy = dragging ? (args.to_y - args.y) * args.viewport.height / args.image_height : 0;
    const hit = (cx, cy) => target.ownerDocument.elementFromPoint(cx, cy);
    if (dragging && (!hit(x + dx, y + dy) || hit(x + dx, y + dy).localName === 'iframe'))
      throw Error('Начало и конец drag должны быть в одном документе.');

    // A single primary mouse pointer. Use the target frame's event constructors.
    const options = (cx, cy, buttons) => ({
      clientX: cx, clientY: cy, button: 0, buttons, view,
      bubbles: true, cancelable: true, composed: true
    });
    const mouse = (node, type, cx, cy, buttons) => node.dispatchEvent(
      new view.MouseEvent(type, {...options(cx, cy, buttons), detail: type === 'mousemove' ? 0 : 1}));
    const pointer = (node, type, cx, cy, buttons) => node.dispatchEvent(
      new view.PointerEvent(type, {...options(cx, cy, buttons), pointerId: 1, pointerType: 'mouse',
        isPrimary: true, pressure: buttons ? 0.5 : 0, button: type === 'pointermove' ? -1 : 0}));
    // Firefox does not register synthetic pointer IDs for native capture.
    // For a canvas stroke, route moves/up here and emulate capture only on
    // this canvas for the synchronous gesture. Never patch a DOM prototype.
    const canvas = target.localName === 'canvas' ? target.wrappedJSObject : null;
    const installed = [];
    let captured = false;
    const captureMethods = {
      setPointerCapture(id) { if (id === 1) captured = true; },
      hasPointerCapture(id) { return id === 1 && captured; },
      releasePointerCapture(id) { if (id === 1) captured = false; }
    };
    try {
      if (canvas && Object.isExtensible(canvas) && !Object.keys(captureMethods).some(name => Object.hasOwn(canvas, name))) {
        for (const [name, fn] of Object.entries(captureMethods)) {
          const method = exportFunction(fn, canvas);
          Object.defineProperty(canvas, name, {value: method, configurable: true, writable: true});
          installed.push([name, method]);
        }
      }
      const compat = pointer(target, 'pointerdown', x, y, 1);
      const pressed = compat && mouse(target, 'mousedown', x, y, 1);
      if (pressed) (target.closest('a,button,input,select,textarea,label,[tabindex],[contenteditable="true"]') || target).focus({preventScroll: true});

      const source = dragging && pressed && target.closest('[draggable="true"]');
      const data = source && new view.DataTransfer();
      const dragEvent = (node, type, cx, cy, buttons) => node.dispatchEvent(
        new view.DragEvent(type, {...options(cx, cy, buttons), dataTransfer: data}));
      const htmlDrag = source && dragEvent(source, 'dragstart', x, y, 1);
      let last = target;
      let accepted = false;
      if (dragging) {
        const steps = Math.min(256, Math.max(2, Math.ceil(Math.hypot(dx, dy) / 3)));
        for (let i = 1; i <= steps; i++) {
          const cx = x + dx * i / steps, cy = y + dy * i / steps;
          const node = hit(cx, cy) || target;
          if (htmlDrag) {
            if (node !== last) {
              dragEvent(last, 'dragleave', cx, cy, 1);
              dragEvent(node, 'dragenter', cx, cy, 1);
            }
            accepted = !dragEvent(node, 'dragover', cx, cy, 1);
          } else {
            const receiver = captured ? target : node;
            pointer(receiver, 'pointermove', cx, cy, 1);
            if (compat) mouse(receiver, 'mousemove', cx, cy, 1);
          }
          last = node;
        }
      }
      const endX = x + dx, endY = y + dy;
      if (htmlDrag) {
        if (accepted) dragEvent(last, 'drop', endX, endY, 0);
        dragEvent(source, 'dragend', endX, endY, 0);
      }
      const release = captured ? target : last;
      pointer(release, 'pointerup', endX, endY, 0);
      if (compat) mouse(release, 'mouseup', endX, endY, 0);
      if (!dragging && !target.closest(':disabled')) mouse(target, 'click', x, y, 0);
    } finally {
      for (const [name, method] of installed) {
        if (Object.getOwnPropertyDescriptor(canvas, name)?.value === method) delete canvas[name];
      }
    }
    if (!dragging) return {text:hitInfo, hitInfo};
  } else if (args.action === 'hover') {
    const element = select(doc, args.selector);
    element.scrollIntoView({block: 'center'});
    element.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
    element.dispatchEvent(new MouseEvent('mouseenter'));
  } else if (args.action === 'select') {
    const element = select(doc, args.selector);
    if (element.localName !== 'select') throw Error('selector должен указывать на select.');
    const option = [...element.options].find(item => item.value === args.value || compact(item.textContent) === compact(args.value));
    if (element.matches(':disabled') || option?.matches(':disabled')) throw Error('Выбор отключён.');
    if (!option) throw Error('Вариант не найден.');
    element.focus();
    element.value = option.value;
    element.dispatchEvent(new Event('input', {bubbles: true}));
    element.dispatchEvent(new Event('change', {bubbles: true}));
  } else if (args.action === 'fill') {
    const element = select(doc, args.selector);
    if (typeof args.value !== 'string' || element.readOnly || element.matches(':disabled') ||
        element.closest('[inert],[aria-disabled="true"],[aria-readonly="true"]') ||
        !(element.isContentEditable || element.matches('textarea,input:not([type=hidden],[type=file],[type=checkbox],[type=radio],[type=reset],[type=submit],[type=button],[type=image])')))
      throw Error('fill требует доступное для записи поле и строку value.');
    element.scrollIntoView({block: 'center', inline: 'nearest'});
    element.focus();
    if (element.isContentEditable) element.textContent = args.value;
    else {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
      if (setter) setter.call(element, args.value);
      else element.value = args.value;
    }
    element.dispatchEvent(new Event('input', {bubbles: true}));
    element.dispatchEvent(new Event('change', {bubbles: true}));
  } else if (args.action === 'scroll') {
    if (args.selector) select(doc, args.selector).scrollIntoView({block: 'center'});
    else if (args.value === 'top') win.scrollTo(0, 0);
    else if (args.value === 'bottom') win.scrollTo(0, doc.documentElement.scrollHeight);
    else {
      const distance = args.value === 'up' ? -win.innerHeight : args.value === 'down' || !args.value ? win.innerHeight : Number(args.value);
      if (!Number.isFinite(distance)) throw Error('scroll: value должен быть up, down, top, bottom или числом пикселей.');
      win.scrollBy(0, distance);
    }
  } else if (args.action === 'key') {
    const element = doc.activeElement || doc.body;
    const key = args.value === ' ' ? 'Space' : args.value;
    const editable = element.isContentEditable || element.matches('input,textarea,select');
    const scrollKeys = {PageDown: win.innerHeight, PageUp: -win.innerHeight, ArrowDown: 60, ArrowUp: -60, Space: win.innerHeight};
    const activate = key === 'Space' && element.matches('button,input:is([type="checkbox"],[type="radio"],[type="button"],[type="submit"],[type="reset"])');
    if (activate || (!editable && Object.hasOwn(scrollKeys, key))) {
      const options = {key: key === 'Space' ? ' ' : key, code: key, bubbles: true, cancelable: true};
      const proceed = element.dispatchEvent(new win.KeyboardEvent('keydown', options));
      if (proceed && !activate && doc.activeElement === element) win.scrollBy(0, scrollKeys[key]);
      const released = (doc.activeElement || element).dispatchEvent(new win.KeyboardEvent('keyup', options));
      if (activate && proceed && released && doc.activeElement === element) element.click();
    }
    else if ((key === 'Control+End' || key === 'End') && !editable) win.scrollTo(0, doc.documentElement.scrollHeight);
    else if ((key === 'Control+Home' || key === 'Home') && !editable) win.scrollTo(0, 0);
    else if (editable && element.localName !== 'select' && !/^(?:Control\+|Alt\+|Meta\+|Shift\+|Arrow(?:Up|Down|Left|Right)$|F\d{1,2}$|(?:Tab|Enter|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Control|Alt|Meta|Shift|CapsLock)$)/.test(key)) {
      typeText(element, key === 'Space' ? ' ' : key);
    } else {
      const parts = key.split('+');
      const actual = parts.pop();
      const code = /^[a-z]$/i.test(actual) ? 'Key'+actual.toUpperCase() : actual;
      const options = {key: parts.includes('Shift') && /^[a-z]$/.test(actual) ? actual.toUpperCase() : actual, code, ctrlKey: parts.includes('Control'), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'), metaKey: parts.includes('Meta'), bubbles: true, cancelable: true};
      const proceed = element.dispatchEvent(new KeyboardEvent('keydown', options));
      if (proceed && (key === 'Tab' || key === 'Shift+Tab') && doc.activeElement === element) moveFocus(element, options.shiftKey);
      if (proceed && doc.activeElement === element) {
        const input = element.matches('textarea,input') && typeof element.selectionStart === 'number';
        const writable = !element.readOnly && !element.matches(':disabled');
        const modifier = options.ctrlKey || options.metaKey;
        if (actual === 'Enter' && !modifier && !options.altKey) {
          if ((element.matches('textarea') || element.isContentEditable) && writable)
            doc.execCommand(element.isContentEditable && !options.shiftKey ? 'insertParagraph' : 'insertLineBreak');
          else if (element.matches('button,a[href],input:is([type=button],[type=submit],[type=reset])')) element.click();
          else if (element.form && (input || element.matches('input[type=email],input[type=number]'))) {
            const submit = [...element.form.elements].find(el => el.type === 'submit');
            if (submit) submit.click();
            else if ([...element.form.elements].filter(el => el.matches('input:not([type=hidden])')).length === 1)
              element.form.requestSubmit();
          }
        } else if (actual === 'Escape') {
          const dialog = element.closest('dialog[open]') || doc.querySelector('dialog:modal');
          if (dialog && dialog.dispatchEvent(new win.Event('cancel',{cancelable:true}))) dialog.close();
        } else if (modifier && actual.toLowerCase() === 'a') {
          if (input) element.select();
          else doc.execCommand('selectAll');
        } else if (modifier && actual.toLowerCase() === 'z' && writable && (input || element.isContentEditable)) {
          doc.execCommand(options.shiftKey ? 'redo' : 'undo');
        } else if (writable && (input || element.isContentEditable) && ['Backspace','Delete'].includes(actual)) {
          doc.execCommand(actual === 'Backspace' ? 'delete' : 'forwardDelete');
        } else if (input && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(actual)) {
          const {value,selectionStart:a,selectionEnd:b,selectionDirection} = element;
          const back = selectionDirection === 'backward';
          const pos = back ? a : b;
          const start = pos ? value.lastIndexOf('\n', pos-1) + 1 : 0;
          const end = (value+'\n').indexOf('\n',pos);
          const prev = start>1 ? value.lastIndexOf('\n',start-2)+1 : 0;
          const next = (value+'\n').indexOf('\n',end+1);
          const dest = {ArrowLeft:a!==b&&!options.shiftKey?a:pos-1, ArrowRight:a!==b&&!options.shiftKey?b:pos+1,
            Home:modifier?0:start,End:modifier?value.length:end,
            ArrowUp:start ? Math.min(start-1,prev+pos-start) : 0,
            ArrowDown:next<0 ? value.length : Math.min(next,end+1+pos-start)}[actual];
          const cursor = Math.max(0,Math.min(value.length,dest));
          const anchor = options.shiftKey ? (back ? b : a) : cursor;
          element.setSelectionRange(Math.min(anchor,cursor),Math.max(anchor,cursor),anchor>cursor?'backward':'forward');
        }
      }

      (doc.activeElement || element).dispatchEvent(new KeyboardEvent('keyup', options));
    }
  }
  let body;
  if (args.action === 'links' || args.action === 'inspect') {
    const byName = args.action === 'inspect' && args.selector?.startsWith('control=');
    const roots = args.selector ? selectAll(doc, args.selector, byName) : [doc.body];
    const query = args.action === 'links' ? 'a[href]' : 'a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role],canvas,[tabindex],[contenteditable="true"],iframe';
    const elements = args.action === 'inspect' && args.selector ? roots : [...new Set(roots.flatMap(root => [ ...(root.matches(query) ? [root] : []), ...root.querySelectorAll(query)]))].filter(visible);
    body = elements.map(element => {
      if (args.action === 'inspect') {
        const sensitive = /password|hidden|file|token|secret|passw|otp|one.time|pin|cc-|card|cvv|cvc|auth|api.key|credential|email|phone|tel|address/i.test(
          [element.type,element.name,element.id,element.autocomplete,element.placeholder,labelOf(element)].join(' '));
        const value = !sensitive && element.matches('input,textarea,select') && !/bearer\s+|[\w-]{32,}|[\w.+-]+@[\w.-]+/i.test(element.value) ? element.value.slice(0,200) : undefined;
        const selector = byName ? controlSelectors.get(element) : selectorFor(element);
        const redactSelector = byName && args.selector.startsWith('control=*') &&
          (sensitive || selector?.length > 150 || /bearer\s+|[\w-]{32,}|[\w.+-]+@[\w.-]+/i.test(selector));
        return JSON.stringify({tag:element.localName,selector:redactSelector ? undefined : selector,role:roleOf(element),
          label:sensitive ? undefined : labelOf(element).slice(0,120),type:element.type,value,
          disabled:unavailable(element),readonly:element.readOnly,
          checked:element.checked,selected:element.selected,focused:element===doc.activeElement,...geometry(element)});
      }
      const label = compact(element.getAttribute('aria-label') || element.getAttribute('title') || element.getAttribute('placeholder') || (element.localName === 'select' ? element.name : textOf(element)) || element.name).slice(0, 240);
      const details = element.localName === 'a' ? element.href : element.localName === 'iframe' ? element.src : element.getAttribute('type') || '';
      return `${element.localName} ${label} ${details}\n  selector: ${selectorFor(element)}`;
    }).join('\n');
    body = `Найдено элементов: ${elements.length}\n${body}`;
    if (args.action === 'inspect') body = `Фокус: ${selectorFor(doc.activeElement)}\n${body}`;
  } else if (args.action === 'read' && args.selector) {
    const elements = selectAll(doc, args.selector);
    body = elements.map(element => textOf(element)).join('\n');
    if (elements.length > 1) body = `Найдено элементов: ${elements.length}\n${body}`;
  } else {
    body = textOf(doc.body);
    for (const menu of doc.querySelectorAll('select')) {
      const options = menu.innerText;
      if (options && options.length > 300) body = body.replace(options, `[Список ${menu.name || menu.id || 'select'}: ${menu.options.length} вариантов. Для чтения укажи selector.]`);
    }
  }
  const offset = args.offset || 0;
  const end = Math.min(offset + 12000, body.length);
  const continuation = end < body.length ? `Показано символов ${offset}-${end} из ${body.length}. Чтобы продолжить, вызови ${['links', 'inspect'].includes(args.action) ? args.action : 'read'} с offset=${end}${args.selector ? ' и тем же selector' : ''}.` : `Всего символов: ${body.length}`;
  return {text: [document.title, location.href, body.slice(offset, end), `Прокрутка: ${Math.round(win.scrollY)} из ${Math.max(0, doc.documentElement.scrollHeight - win.innerHeight)}`, continuation,
    challenge ? 'Требуется ручная проверка в открытой вкладке Firefox. Попросите пользователя пройти её и затем повторите read.' : ''].filter(Boolean).join('\n')};
}

