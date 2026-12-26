// Runs only in the isolated world of a managed top-level document.
(() => {
  if (globalThis.bridgeDiagnostics) return;
  const entries = [];
  const cleanups = [];
  let active = true;
  function log(kind, message) {
    if (!active) return;
    const text = typeof message === 'string' ? message.slice(0, 500) : '[non-string]';
    const safe = /password|secret|bearer|cookie|token|authorization|api[_-]?key|[\w+.-]+@[\w.-]+|[\w-]{32,}/i.test(text)
      ? '[redacted]' : text.replace(/https?:\/\/\S+/gi, '[URL]');
    entries.push(kind + ' ' + safe);
    if (entries.length > 50) entries.shift();
  }
  function listen(type, fn) {
    window.addEventListener(type, fn, true);
    cleanups.push(() => window.removeEventListener(type, fn, true));
  }
  listen('error', event => {
    if (event.target === window) log('error line ' + event.lineno, event.message);
    else log('resource', event.target?.localName);
  });
  listen('unhandledrejection', event => {
    const reason = event.reason;
    log('rejection', typeof reason === 'string' ? reason : '[non-string]');
  });
  function stop() {
    active = false;
    entries.length = 0;
    for (const fn of cleanups) { try { fn(); } catch {} }
    delete globalThis.bridgeDiagnostics;
  }
  listen('pagehide', stop);
  globalThis.bridgeDiagnostics = {entries, stop};
  // Preserve page logging. Never serialize page objects or inspect their fields.
  for (const level of ['warn', 'error']) {
    try {
      const obj = window.wrappedJSObject.console;
      const original = Object.getOwnPropertyDescriptor(obj, level);
      if (!original?.configurable || typeof original.value !== 'function') continue;
      const wrapped = exportFunction(function(...args) {
        log(level, args[0]);
        return Reflect.apply(original.value, obj, args);
      }, window);
      Object.defineProperty(obj, level, {...original, value: wrapped});
      cleanups.push(() => {
        if (Object.getOwnPropertyDescriptor(obj, level)?.value === wrapped)
          Object.defineProperty(obj, level, original);
      });
    } catch { /* Some documents expose an immutable console. */ }
  }
})();
