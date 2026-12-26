function pageAction(args) {
  const compact = value => String(value || '').replace(/\s+/g, ' ').trim();
  const textOf = element => element.innerText || element.textContent || '';
  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const selectAll = (doc, input) => {
    let selector = input || 'body';
    const index = selector.match(/\s*>>\s*nth=(-?\d+)\s*$/);
    if (index) selector = selector.slice(0, index.index);
    const text = selector.match(/^text=(.*)$/s);
    const pseudo = selector.match(/^(.*?):(has-text|text-is)\((["'])(.*?)\3\)$/s);
    let matches;
    if (text || pseudo) {
      const needle = compact(text ? text[1] : pseudo[4]);
      const exact = pseudo && pseudo[2] === 'text-is';
      const base = pseudo?.[1] || 'body *';
      const match = element => {
        const value = compact(textOf(element));
        return exact ? value === needle : value.toLowerCase().includes(needle.toLowerCase());
      };
      matches = [...doc.querySelectorAll(base)].filter(element => visible(element) && match(element));
      if (base === 'body *') matches = matches.filter(element => ![...element.children].some(child => visible(child) && match(child)));
    } else matches = [...doc.querySelectorAll(selector)];
    if (index) {
      const item = matches.at(Number(index[1]));
      matches = item ? [item] : [];
    }
    if (!matches.length) throw Error(`Не найден элемент: ${input || 'body'}`);
    return matches;
  };
  const select = (doc, input) => selectAll(doc, input)[0];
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
    const frame = select(doc, selector);
    if (!frame.contentDocument) throw Error('Для этого iframe требуется доступ отдельного происхождения. Откройте его URL отдельно.');
    doc = frame.contentDocument;
  }
  const win = doc.defaultView;
  const challenge = /performing security verification|verify you are not a bot|just a moment/i.test(document.title + ' ' + (document.body?.innerText || '').slice(0, 1000));
  if (args.action === 'challenge') return {challenge};
  if (challenge && ['click', 'click_at', 'drag', 'fill', 'type', 'focus', 'blur', 'key', 'hover', 'select'].includes(args.action)) throw Error('Пройдите проверку вручную в открытой вкладке Firefox.');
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
    const element = target.closest('a,button,input,select,label,[role="button"],[role="link"]') || target;
    element.scrollIntoView({block: 'center', inline: 'nearest'});
    element.focus();
    element.click();
  } else if (args.action === 'click_at' || args.action === 'drag') {
    if (args.frame || args.frame_id) throw Error('Для координатного клика используй главный кадр.');
    let x = args.x * win.innerWidth / args.image_width;
    let y = args.y * win.innerHeight / args.image_height;
    let target = doc.elementFromPoint(x, y);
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
    const dx = dragging ? (args.to_x - args.x) * win.innerWidth / args.image_width : 0;
    const dy = dragging ? (args.to_y - args.y) * win.innerHeight / args.image_height : 0;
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
  } else if (args.action === 'hover') {
    const element = select(doc, args.selector);
    element.scrollIntoView({block: 'center'});
    element.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
    element.dispatchEvent(new MouseEvent('mouseenter'));
  } else if (args.action === 'select') {
    const element = select(doc, args.selector);
    if (element.localName !== 'select') throw Error('selector должен указывать на select.');
    const option = [...element.options].find(item => item.value === args.value || compact(item.textContent) === compact(args.value));
    if (!option) throw Error('Вариант не найден.');
    element.focus();
    element.value = option.value;
    element.dispatchEvent(new Event('input', {bubbles: true}));
    element.dispatchEvent(new Event('change', {bubbles: true}));
  } else if (args.action === 'fill') {
    const element = select(doc, args.selector);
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
    const editable = element.matches('input,textarea,select,[contenteditable="true"]');
    const scrollKeys = {PageDown: win.innerHeight, PageUp: -win.innerHeight, ArrowDown: 60, ArrowUp: -60, Space: win.innerHeight};
    const activate = key === 'Space' && element.matches('button,input:is([type="checkbox"],[type="radio"],[type="button"],[type="submit"],[type="reset"])');
    if (activate || (!editable && Object.hasOwn(scrollKeys, key))) {
      const options = {key: key === 'Space' ? ' ' : key, code: key, bubbles: true, cancelable: true};
      const proceed = element.dispatchEvent(new win.KeyboardEvent('keydown', options));
      if (proceed && !activate && doc.activeElement === element) win.scrollBy(0, scrollKeys[key]);
      const released = (doc.activeElement || element).dispatchEvent(new win.KeyboardEvent('keyup', options));
      if (activate && proceed && released && doc.activeElement === element) element.click();
    }
    else if (key === 'Control+End' || key === 'End' && !editable) win.scrollTo(0, doc.documentElement.scrollHeight);
    else if (key === 'Control+Home' || key === 'Home' && !editable) win.scrollTo(0, 0);
    else if (editable && element.localName !== 'select' && !/^(?:Control\+|Alt\+|Meta\+|Shift\+|Arrow(?:Up|Down|Left|Right)$|F\d{1,2}$|(?:Tab|Enter|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Control|Alt|Meta|Shift|CapsLock)$)/.test(key)) {
      typeText(element, key === 'Space' ? ' ' : key);
    } else {
      const parts = key.split('+');
      const actual = parts.pop();
      const options = {key: actual, ctrlKey: parts.includes('Control'), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'), metaKey: parts.includes('Meta'), bubbles: true, cancelable: true};
      const proceed = element.dispatchEvent(new KeyboardEvent('keydown', options));
      if (proceed && (key === 'Tab' || key === 'Shift+Tab') && doc.activeElement === element) moveFocus(element, options.shiftKey);
      if (proceed && actual === 'Enter' && element.form) element.form.requestSubmit();
      (doc.activeElement || element).dispatchEvent(new KeyboardEvent('keyup', options));
    }
  }
  let body;
  if (args.action === 'links' || args.action === 'inspect') {
    const roots = args.selector ? selectAll(doc, args.selector) : [doc.body];
    const query = args.action === 'links' ? 'a[href]' : 'a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role="link"],[contenteditable="true"],iframe';
    const elements = [...new Set(roots.flatMap(root => [ ...(root.matches(query) ? [root] : []), ...root.querySelectorAll(query)]))].filter(visible);
    body = elements.map(element => {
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

