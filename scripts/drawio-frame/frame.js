// Local host for draw.io v33.0.9. No user-controlled parameters are forwarded.
(() => {
  if (window.origin !== 'null' || window.parent === window || window.top !== window.parent) return;
  const origin = location.origin;
  const base = new URL('.', location.href);
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  if (!/^[a-f0-9]{32}$/.test(id ?? '')) return;
  const lang = params.get('lang') === 'fr' ? 'fr' : 'en';
  const dark = params.get('dark') === '1' ? '1' : '0';
  const policy = document.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = `script-src ${base.href}; style-src ${base.href} 'unsafe-inline'; img-src ${base.href} data:`;
  document.head.append(policy);

  // Do not allow links, forms, top-level navigation, popups, clipboard
  // delegation, or direct messaging with the vendor runtime.
  for (const event of ['click', 'auxclick']) {
    document.addEventListener(event, (e) => {
      if (e.composedPath().some((node) => node.localName === 'a' &&
          (node.hasAttribute('href') || node.hasAttribute('xlink:href')))) e.preventDefault();
    }, true);
  }
  const channel = new MessageChannel();
  const port = channel.port1;
  window.parent.postMessage({ type: 'lgo-drawio-port', id }, origin, [channel.port2]);
  const send = port.postMessage.bind(port);
  // Upstream calls postMessage(json, '*') on its window-like embed source.
  port.postMessage = (message) => send(message);
  let ui;
  port.onmessage = ({ data }) => {
    if (!ui || typeof data !== 'string' || data.length > 13 * 1024 * 1024) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (message?.action === 'export' && message.format === 'xml') ui.editor.graph.stopEditing(false);
    else if (message?.action !== 'load') return;
    window.dispatchEvent(new MessageEvent('message', { source: port, origin, data }));
  };
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (ui) send('{"event":"lgo-save"}');
    }
  }, true);

  const scripts = new Set(['js/app.min.js', 'js/stencils.min.js',
    'js/shapes-14-6-5.min.js', `locale-${lang}.js`]);
  function loadScript(path, onLoad, id, _key, _noWrite, onError) {
    if (!scripts.has(path)) {
      onError?.(new Error('Extension not bundled in the local editor'));
      return;
    }
    const script = document.createElement('script');
    script.src = new URL(path, base).href;
    if (id) script.id = id;
    if (onLoad) script.addEventListener('load', onLoad, { once: true });
    if (onError) script.addEventListener('error', () => onError(new Error(`Missing ${path}`)), { once: true });
    document.head.append(script);
  }
  Object.assign(window, {
    urlParams: { embed: '1', proto: 'json', offline: '1', lockdown: '1', local: '1',
      stealth: '1', plugins: '0', gapi: '0', math: '0', noSaveBtn: '1',
      noExitBtn: '1', ui: 'kennedy', lang, dark, libraries: '1' },
    mxLoadedHash: '', mxIsElectron: false, isLocalStorage: false, t0: new Date(),
    mxscript: loadScript, mxinclude: loadScript,
    mxmeta(name, value) {
      const meta = document.createElement('meta');
      meta.name = name;
      meta.content = value;
      document.head.append(meta);
    },
    DRAWIO_PUBLIC_BUILD: true, DRAWIO_BASE_URL: base.href.replace(/\/$/, ''),
    EXPORT_URL: null,
    DRAWIO_CONFIG: { enableAi: false, enableServiceWorker: false, suppressNewWindows: true,
      defaultFonts: ['Helvetica', 'Verdana', 'Times New Roman', 'Comic Sans MS', 'Courier New'] },
  });

  const fail = () => send('{"event":"lgo-error"}');
  loadScript(`locale-${lang}.js`, () => loadScript('js/app.min.js', () => {
    try {
      window.ICONSEARCH_PATH = window.ICON_SERVICE_PATH = null;
      Editor.enableLogging = EditorUi.enableLogging = false;
      Editor.defaultCompressed = false;
      Graph.prototype.openLink = EditorUi.prototype.openLink = () => null;
      Graph.addFont = () => {};
      // App.main normally XHRs its locale resource and loads a catch-all
      // extensions bundle. Supply the exact local locale without any XHR.
      const locale = `resources/dia${lang === 'fr' ? '_fr' : ''}.txt`;
      mxUtils.getAll = (paths, success, failure) => {
        if (paths.length === 1 && paths[0] === locale) success([{ getText: () => window.lgoDrawioLocale }]);
        else failure?.(new Error('Unbundled resources'));
      };
      const load = App.loadScripts;
      App.loadScripts = function (paths, ...args) {
        return load.call(this, paths.filter((p) => p !== 'js/extensions.min.js'), ...args);
      };
      const initialize = EditorUi.prototype.initializeEmbedMode;
      EditorUi.isEmbedMessageOrigin = (value) => value === origin;
      EditorUi.prototype.initializeEmbedMode = function (...args) {
        ui = this;
        this.embedMessageSource = port;
        return initialize.apply(this, args);
      };
      App.main();
    } catch { fail(); }
  }, null, null, true, fail), null, null, true, fail);
})();
