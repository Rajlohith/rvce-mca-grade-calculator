/* ==========================================================================
   pdf-viewer.js — loader for the full-screen PDF reader (kept tiny on purpose:
   it is the only part of the reader that ships with the home page).

   Click any link with data-pdf="<key>" (the four syllabus / handbook chips on
   index.html) and the reader opens as a full-screen layer: no page change,
   nothing but the viewer. Back button / Esc / the X closes it. The href on
   those links still points at the real PDF, so with JavaScript off (or on a
   Ctrl/Cmd/middle-click) the browser just opens the file as before.

   Why this exists: a plain <a href="x.pdf"> only opens inline where the
   browser ships its own PDF viewer. Android Chrome / most in-app browsers
   have none and simply download the file. The reader renders the PDF with
   pdf.js so it looks and works the same everywhere.

   What this file does (and the reader itself does not):
   - owns the DOCS map, the #pdf=<key> deep link and the history entry
     (Back / Forward / Android back button) and the page lock + focus return;
   - on first open it loads, IN PARALLEL: css/pdf-viewer.css, pdf.js
     (js/vendor/pdfjs/), the reader (js/pdf-viewer-core.js) and the PDF itself,
     so the document is already downloading while the scripts are still
     loading (they used to run one after the other);
   - when the pointer/finger is about to hit a chip it warms the cache
     (preload/prefetch) so the open is near-instant. Skipped on Save-Data.

   Notes for maintainers:
   - Only the keys in DOCS can be opened. #pdf=<key> in the URL deep-links.
   - To add or rename a PDF, edit DOCS below, run `npm run build`, and give
     the link data-pdf="<new key>".
   - The reader UI/logic lives in js/pdf-viewer-core.js; its styles in
     css/pdf-viewer.css. Neither is loaded until a document is opened.
   - If pdf.js / the reader can't load, the layer falls back to plain
     Open / Download links.
   ========================================================================== */
(function(){
  'use strict';

  var DOCS = {
    'syllabus-2024': { title: 'MCA 2024 Scheme Syllabus',  file: 'MCA-2024-Scheme-Syllabus.pdf' },
    'handbook-2024': { title: 'PG 2024 Scheme Handbook',   file: 'PG-2024-Scheme-Handbook.pdf' },
    'syllabus-2026': { title: 'MCA 2026 Scheme Syllabus',  file: 'MCA-2026-Scheme-Syllabus.pdf' },
    'handbook-2026': { title: 'PG 2026 Scheme Handbook',   file: 'PG-2026-Scheme-Handbook.pdf' }
  };
  var DOCS_DIR = 'docs/';
  var VENDOR = 'js/vendor/pdfjs/';
  var CSS_URL = 'css/pdf-viewer.css?v=2026120602';
  var CORE_URL = 'js/pdf-viewer-core.min.js?v=2026120602';
  var LIB_URL = VENDOR + 'pdf.min.js?v=2026111501';
  var WORKER_URL = VENDOR + 'pdf.worker.min.js?v=2026111501';

  /* ---------- cache warming (hover / focus / touch on a chip) ---------- */
  var warmed = {};
  function hint(rel, href, as){
    var l = document.createElement('link');
    l.rel = rel; l.href = href;
    if(as) l.as = as;
    document.head.appendChild(l);
  }
  function warm(key){
    var c = navigator.connection;
    if(c && c.saveData) return;
    if(!warmed.core){
      warmed.core = 1;
      hint('preload', LIB_URL, 'script');
      hint('preload', CORE_URL, 'script');
      hint('preload', CSS_URL, 'style');
      hint('prefetch', WORKER_URL);
    }
    if(Object.prototype.hasOwnProperty.call(DOCS, key) && !warmed[key]){
      warmed[key] = 1;
      hint('prefetch', DOCS_DIR + DOCS[key].file);
    }
  }
  ['pointerover', 'touchstart', 'focusin'].forEach(function(ev){
    document.addEventListener(ev, function(e){
      var a = e.target && e.target.closest ? e.target.closest('a[data-pdf]') : null;
      if(a) warm(a.getAttribute('data-pdf'));
    }, { passive: true, capture: true });
  });

  /* ---------- assets + the document itself ---------- */
  var assetsPromise = null;

  function loadScript(src, ready){
    return new Promise(function(resolve, reject){
      if(ready()) return resolve();
      var s = document.createElement('script');
      s.src = src;
      s.onload = function(){ resolve(); };
      s.onerror = function(){ reject(new Error(src + ' failed to load')); };
      document.head.appendChild(s);
    });
  }
  function loadAssets(){
    if(assetsPromise) return assetsPromise;
    var css = new Promise(function(resolve){
      var l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = CSS_URL;
      l.onload = l.onerror = function(){ resolve(); };
      document.head.appendChild(l);
    });
    var lib = loadScript(LIB_URL, function(){ return !!window.pdfjsLib; });
    var core = loadScript(CORE_URL, function(){ return !!window.mcaPdfCore; });
    assetsPromise = Promise.all([css, lib, core]).catch(function(e){ assetsPromise = null; throw e; });
    return assetsPromise;
  }

  /* Downloads the PDF straight into memory, reporting progress. Starts as soon
     as the user opens a document, in parallel with loadAssets(). */
  function fetchPdf(url, signal, onProgress){
    return fetch(url, { credentials: 'same-origin', signal: signal }).then(function(res){
      if(!res.ok) throw new Error('HTTP ' + res.status);
      var total = parseInt(res.headers.get('content-length'), 10) || 0;
      if(!res.body || !res.body.getReader){
        return res.arrayBuffer().then(function(buf){ return new Uint8Array(buf); });
      }
      var reader = res.body.getReader(), chunks = [], loaded = 0;
      return (function next(){
        return reader.read().then(function(r){
          if(r.done){
            var out = new Uint8Array(loaded), pos = 0;
            chunks.forEach(function(c){ out.set(c, pos); pos += c.length; });
            return out;
          }
          chunks.push(r.value);
          loaded += r.value.length;
          onProgress(loaded, total);
          return next();
        });
      })();
    });
  }

  function lockPage(){
    var htmlEl = document.documentElement, body = document.body;
    var saved = { h: htmlEl.style.overflow, b: body.style.overflow, inert: [] };
    htmlEl.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    Array.prototype.forEach.call(body.children, function(el){
      if(el.classList.contains('pdf-overlay') || el.tagName === 'SCRIPT' || el.tagName === 'LINK') return;
      if(!el.inert){ el.inert = true; saved.inert.push(el); }
    });
    return function(){
      htmlEl.style.overflow = saved.h;
      body.style.overflow = saved.b;
      saved.inert.forEach(function(el){ el.inert = false; });
    };
  }

  /* ---------- opening / closing the full-screen layer ---------- */
  var session = null;

  /* hist: 'pushed' (we added a history entry), 'existing' (arrived via back/forward), 'none' (deep link) */
  function open(key, opener, hist){
    if(session || !Object.prototype.hasOwnProperty.call(DOCS, key)) return;
    var doc = DOCS[key];
    var root = document.createElement('div');
    root.className = 'pdf-overlay';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', doc.title);
    root.style.cssText = 'position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;background:var(--card,#fff);color:var(--ink,#111);font:600 14px sans-serif';
    root.textContent = 'Opening ' + doc.title + '\u2026';
    document.body.appendChild(root);
    var unlock = lockPage();
    if(hist === 'pushed'){
      try{ history.pushState({ mcaPdf: key }, '', '#pdf=' + key); }catch(e){ hist = 'none'; }
    }
    var abort = window.AbortController ? new AbortController() : null;
    var s = session = {
      key: key, root: root, hist: hist, opener: opener, unlock: unlock, viewer: null, closed: false,
      abort: abort, prog: { loaded: 0, total: 0 }, onProgress: null, data: null
    };
    // Start downloading the PDF right now; don't wait for pdf.js to finish loading.
    s.data = fetchPdf(DOCS_DIR + doc.file, abort ? abort.signal : undefined, function(loaded, total){
      s.prog.loaded = loaded; s.prog.total = total;
      if(s.onProgress) s.onProgress(loaded, total);
    });
    s.data.catch(function(){});   // the viewer reports failures; this only avoids an unhandled rejection

    loadAssets().then(function(){
      if(s.closed) return;
      root.removeAttribute('style');
      s.viewer = window.mcaPdfCore.run(key, doc, root, closeViewer, s);
    }).catch(function(){
      if(s.closed) return;
      root.removeAttribute('style');
      root.style.cssText = 'position:fixed;inset:0;z-index:1000;overflow:auto;padding:24px;background:var(--card,#fff);color:var(--ink,#111);font:14px/1.5 sans-serif';
      var url = DOCS_DIR + doc.file;
      root.innerHTML = '<p><b>The in-page viewer couldn\u2019t load' + (navigator.onLine ? '.' : ' (you\u2019re offline).') + '</b></p>' +
        '<p><a href="' + url + '" target="_blank" rel="noopener noreferrer">Open PDF</a> \u00B7 <a href="' + url + '" download="' + doc.file + '">Download PDF</a></p>' +
        '<p><button type="button" id="pdf-fallback-close">Close</button></p>';
      root.querySelector('#pdf-fallback-close').addEventListener('click', closeViewer);
    });
  }

  function destroySession(){
    var s = session;
    if(!s || s.closed) return;
    s.closed = true;
    session = null;
    if(s.abort){ try{ s.abort.abort(); }catch(e){} }
    if(s.viewer) s.viewer.destroy();
    s.root.remove();
    s.unlock();
    if(s.opener && document.contains(s.opener)){ try{ s.opener.focus({ preventScroll: true }); }catch(e){} }
  }

  /* X button / Esc / fallback close */
  function closeViewer(){
    var s = session;
    if(!s) return;
    if(s.hist === 'pushed' || s.hist === 'existing'){
      history.back();                 // popstate handler below tears the layer down
      return;
    }
    destroySession();
    try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){}
  }

  window.addEventListener('popstate', function(e){
    var k = e.state && e.state.mcaPdf;
    if(session && !k) destroySession();                       // Back (incl. Android back button)
    else if(!session && k) open(k, null, 'existing');          // Forward
    else if(!session){                                         // #pdf=<key> typed/pasted into the address bar
      var hm = /^#pdf=([a-z0-9-]+)$/.exec(location.hash);
      if(hm) open(hm[1], null, 'none');
    }
  });

  document.addEventListener('click', function(e){
    if(e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest ? e.target.closest('a[data-pdf]') : null;
    if(!a) return;
    e.preventDefault();
    open(a.getAttribute('data-pdf'), a, 'pushed');
  });

  var m = /^#pdf=([a-z0-9-]+)$/.exec(location.hash);
  if(m) open(m[1], null, 'none');
})();
