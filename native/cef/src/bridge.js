(function () {
  if (window !== window.top || location.origin !== __HARNESSLY_HUB_ORIGIN__) return;
  let info;
  const bridge = Object.freeze({
    async ready() {
      info = await window.__TAURI_INTERNALS__.invoke('bridge_ready');
      return info;
    },
    has(name) {
      return !!info && (info.methods.includes(name) || info.events.includes(name));
    },
    call(name) {
      return Promise.reject(new Error('Unavailable desktop capability: ' + name));
    },
    on() {
      return function () {};
    }
  });
  Object.defineProperty(window, 'harnessly', { value: bridge });
})();
