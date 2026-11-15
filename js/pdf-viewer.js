/* ==========================================================================
   pdf-viewer.js — full-screen PDF reader that opens on top of the home page.

   Click any link with data-pdf="<key>" (the four syllabus / handbook chips on
   index.html) and the reader opens as a full-screen layer: no page change,
   nothing but the viewer. Back button / Esc / the X closes it. The href on
   those links still points at the real PDF, so with JavaScript off (or on a
   Ctrl/Cmd/middle-click) the browser just opens the file as before.

   Why this exists: a plain <a href="x.pdf"> only opens inline where the
   browser ships its own PDF viewer. Android Chrome / most in-app browsers
   have none and simply download the file. This renders the PDF with pdf.js
   (vendored in js/vendor/pdfjs/, loaded only when a document is opened) so
   it reads the same everywhere.

   Features: selectable/copyable text, search with highlights, contents
   (outline) and page thumbnails, clickable links, zoom (steps, fit width,
   fit page, Ctrl+wheel, pinch), rotate, night reading, fullscreen,
   keyboard shortcuts, remembers the last page per document.

   Notes for maintainers:
   - Only the keys in DOCS can be opened. #pdf=<key> in the URL deep-links.
   - The viewer's CSS lives in css/pdf-viewer.css and is loaded on first open.
   - The scroll container is #pdf-stage. Pages are drawn lazily into <canvas>
     and freed again when far off-screen.
   - Range requests are off (disableRange) because sw.js caches whole
     responses; font-face/eval are off so it works under the strict CSP.
   - If pdf.js can't load, the layer falls back to plain Open / Download links.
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
  var CSS_URL = 'css/pdf-viewer.css?v=2026111502';
  var LIB_URL = VENDOR + 'pdf.min.js?v=2026111501';
  var WORKER_URL = VENDOR + 'pdf.worker.min.js?v=2026111501';
  var STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  var MIN_ZOOM = 0.25, MAX_ZOOM = 5;
  var MAX_CANVAS_PIXELS = 12e6;   // keeps phones from running out of memory
  var MAX_PARALLEL_RENDERS = 2;

  function store(k, v){ try{ if(v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); }catch(e){} return null; }

  var TEMPLATE = `    <div class="pdf-app" id="pdf-app">
      <div class="pdf-toolbar" id="pdf-toolbar" role="toolbar" aria-label="PDF controls" hidden>
        <button type="button" class="pdf-btn" id="pdf-close" aria-label="Close document" title="Close (Esc)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        <button type="button" class="pdf-btn" id="pdf-sidebar-toggle" aria-label="Show sidebar" aria-expanded="false" title="Sidebar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/></svg></button>
        <div class="pdf-tb-group">
          <button type="button" class="pdf-btn" id="pdf-prev" aria-label="Previous page" title="Previous page"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg></button>
          <input type="number" class="pdf-page-input" id="pdf-page" min="1" value="1" inputmode="numeric" aria-label="Page number">
          <span class="pdf-page-total" id="pdf-total">/ 1</span>
          <button type="button" class="pdf-btn" id="pdf-next" aria-label="Next page" title="Next page"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg></button>
        </div>
        <span class="pdf-doc-title" id="pdf-doc-title"></span>
        <div class="pdf-tb-group" id="pdf-zoom-slot">
          <div class="pdf-tb-group" id="pdf-zoom-group">
            <button type="button" class="pdf-btn" id="pdf-zoom-out" aria-label="Zoom out" title="Zoom out"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg></button>
            <select class="pdf-zoom-select" id="pdf-zoom-select" aria-label="Zoom level"><option value="width">Fit width</option><option value="page">Fit page</option><option value="0.5">50%</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option><option value="2">200%</option><option value="3">300%</option><option value="4">400%</option><option value="custom" hidden>100%</option></select>
            <button type="button" class="pdf-btn" id="pdf-zoom-in" aria-label="Zoom in" title="Zoom in"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>
          </div>
        </div>
        <div class="pdf-tb-group">
          <button type="button" class="pdf-btn" id="pdf-find-toggle" aria-label="Search in document" aria-expanded="false" title="Search (Ctrl+F)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.5" y2="16.5"/></svg></button>
          <button type="button" class="pdf-btn" id="pdf-more" aria-label="More tools" aria-expanded="false" aria-haspopup="true" title="More"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg></button>
        </div>
      </div>
      <div class="pdf-menu" id="pdf-menu" hidden>
        <div id="pdf-zoom-menu-slot"></div>
        <button type="button" class="pdf-menu-item" id="pdf-rotate"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.5 15a9 9 0 1 1-2.1-9.4L23 10"/></svg><span>Rotate</span></button>
        <button type="button" class="pdf-menu-item" id="pdf-invert" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg><span>Night reading</span></button>
        <button type="button" class="pdf-menu-item" id="pdf-fullscreen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg><span>Fullscreen</span></button>
        <a class="pdf-menu-item" id="pdf-download" href="#" download><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg><span>Download</span></a>
      </div>
      <div class="pdf-findbar" id="pdf-findbar" hidden>
        <input type="search" class="pdf-find-input" id="pdf-find-input" placeholder="Search in document" aria-label="Search in document" autocomplete="off" spellcheck="false">
        <button type="button" class="pdf-chip-toggle" id="pdf-find-case" aria-pressed="false" title="Match case">Aa</button>
        <button type="button" class="pdf-chip-toggle" id="pdf-find-word" aria-pressed="false" title="Whole words">W</button>
        <span class="pdf-find-count" id="pdf-find-count" role="status" aria-live="polite"></span>
        <button type="button" class="pdf-btn" id="pdf-find-prev" aria-label="Previous match" title="Previous (Shift+Enter)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg></button>
        <button type="button" class="pdf-btn" id="pdf-find-next" aria-label="Next match" title="Next (Enter)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg></button>
        <button type="button" class="pdf-btn" id="pdf-find-close" aria-label="Close search" title="Close (Esc)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
      <div class="pdf-progress" id="pdf-progress" role="status" aria-live="polite">
        <div class="progress-track"><div class="progress-fill" id="pdf-bar" style="width:0%"></div></div>
        <div class="hint" id="pdf-status">Loading document…</div>
      </div>
      <div class="pdf-body" id="pdf-body" hidden>
        <aside class="pdf-sidebar" id="pdf-sidebar" hidden aria-label="Document sidebar">
          <div class="pdf-side-tabs" role="tablist">
            <button type="button" class="pdf-side-tab active" id="pdf-tab-outline" role="tab" aria-selected="true">Contents</button>
            <button type="button" class="pdf-side-tab" id="pdf-tab-thumbs" role="tab" aria-selected="false">Pages</button>
          </div>
          <div class="pdf-side-panel" id="pdf-panel-outline" role="tabpanel"></div>
          <div class="pdf-side-panel" id="pdf-panel-thumbs" role="tabpanel" hidden></div>
        </aside>
        <div class="pdf-backdrop" id="pdf-backdrop" hidden></div>
        <div class="pdf-stage" id="pdf-stage" tabindex="0" aria-label="Document pages"><div class="pdf-pages" id="pdf-pages"></div></div>
      </div>
      <div class="callout error" id="pdf-error" hidden></div>
    </div>
`;

  /* ---------- opening / closing the full-screen layer ---------- */
  var session = null, assetsPromise = null;

  function loadAssets(){
    if(assetsPromise) return assetsPromise;
    var css = new Promise(function(resolve){
      var l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = CSS_URL;
      l.onload = l.onerror = function(){ resolve(); };
      document.head.appendChild(l);
    });
    var lib = new Promise(function(resolve, reject){
      if(window.pdfjsLib) return resolve();
      var s = document.createElement('script');
      s.src = LIB_URL;
      s.onload = function(){ resolve(); };
      s.onerror = function(){ reject(new Error('pdf.js failed to load')); };
      document.head.appendChild(s);
    });
    assetsPromise = Promise.all([css, lib]).catch(function(e){ assetsPromise = null; throw e; });
    return assetsPromise;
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
    var s = session = { key: key, root: root, hist: hist, opener: opener, unlock: unlock, viewer: null, closed: false };

    loadAssets().then(function(){
      if(s.closed) return;
      root.removeAttribute('style');
      root.innerHTML = TEMPLATE;
      s.viewer = runViewer(key, doc, root, closeViewer);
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

  /* ---------- the viewer itself (one instance per opened document) ---------- */
  function runViewer(key, doc, root, closeViewer){
    var dead = false, cleanups = [];
    function on(target, ev, fn, opts){
      if(target.addEventListener){
        target.addEventListener(ev, fn, opts);
        cleanups.push(function(){ target.removeEventListener(ev, fn, opts); });
      }else if(target.addListener){          // old MediaQueryList
        target.addListener(fn);
        cleanups.push(function(){ target.removeListener(fn); });
      }
    }

    var els = {};
    ['app','close','toolbar','prev','next','page','total','docTitle','zoomSlot','zoomGroup','zoomIn','zoomOut','zoomSelect',
     'findToggle','more','menu','zoomMenuSlot','rotate','invert','fullscreen','download',
     'findbar','findInput','findCase','findWord','findCount','findPrev','findNext','findClose',
     'progress','bar','status','body','sidebar','sidebarToggle','tabOutline','tabThumbs','panelOutline','panelThumbs',
     'backdrop','stage','pages','error'].forEach(function(n){
      els[n] = root.querySelector('#pdf-' + n.replace(/[A-Z]/g, function(c){ return '-' + c.toLowerCase(); }));
    });

    var fileUrl = DOCS_DIR + doc.file;
    els.docTitle.textContent = doc.title;
    els.download.href = fileUrl;
    els.download.setAttribute('download', doc.file);
    els.close.addEventListener('click', closeViewer);

    function showFallback(message){
      els.progress.hidden = true;
      els.body.hidden = true;
      els.findbar.hidden = true;
      els.toolbar.hidden = false;
      els.toolbar.classList.add('pdf-toolbar-min');
      els.error.className = 'callout';
      els.error.innerHTML =
        '<b>' + message + '</b>' +
        '<div class="pdf-fallback-actions">' +
          '<a class="btn" href="' + fileUrl + '" target="_blank" rel="noopener noreferrer">Open PDF</a>' +
          '<a class="btn ghost" href="' + fileUrl + '" download="' + doc.file + '">Download PDF</a>' +
        '</div>';
      els.error.hidden = false;
    }

    var pdfjsLib = window.pdfjsLib;
    if(!pdfjsLib || !pdfjsLib.renderTextLayer){
      showFallback('The in-page viewer couldn\u2019t start in this browser.');
      return { destroy: function(){} };
    }
    pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_URL;
    function $(id){ return root.querySelector('#' + id); }

  /* ---------- state ---------- */
  var state = {
    pdf: null, count: 0,
    mode: 'page',             // 'page' (default) | 'width' | 'custom'
    zoom: 1, rotation: 0,
    cssW: 600, ratio: 1.414,
    recs: [], current: 1,
    texts: {},                // page number -> { tc, strs, starts, joined } (cached text content)
    find: { query: '', matchCase: false, whole: false, results: [], byPage: {}, cur: -1, token: 0, pendingReveal: 0 }
  };
  var queue = [], active = 0;
  var pageKey = 'mca-pdf-page:' + key;

  /* ---------- helpers ---------- */
  function contentWidth(){
    var cs = window.getComputedStyle(els.stage);
    return Math.max(200, els.stage.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
  }
  function contentHeight(){
    var cs = window.getComputedStyle(els.stage);
    return Math.max(200, els.stage.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
  }
  function clamp(n, a, b){ return Math.min(b, Math.max(a, n)); }
  function safeUrl(u){ return typeof u === 'string' && /^(https?:|mailto:|tel:)/i.test(u); }
  function isMobile(){ return window.matchMedia('(max-width:800px)').matches; }

  /* ---------- text extraction (shared by text layer + search) ---------- */
  function getText(n){
    if(state.texts[n]) return Promise.resolve(state.texts[n]);
    return state.pdf.getPage(n).then(function(page){
      return page.getTextContent().then(function(tc){
        var strs = [], starts = [], joined = '';
        tc.items.forEach(function(it){
          if(typeof it.str !== 'string') return;   // same filter pdf.js applies when it makes text divs
          starts.push(joined.length);
          strs.push(it.str);
          joined += it.str;
          if(it.hasEOL) joined += ' ';
        });
        page.cleanup();
        return (state.texts[n] = { tc: tc, strs: strs, starts: starts, joined: joined });
      });
    });
  }

  /* ---------- rendering ---------- */
  function request(rec){
    if(dead) return;
    if(rec.state !== 'idle' || rec.queued || !rec.visible) return;
    rec.queued = true;
    queue.push(rec);
    pump();
  }
  function pump(){
    while(active < MAX_PARALLEL_RENDERS && queue.length){
      var rec = queue.shift();
      rec.queued = false;
      if(!rec.visible || rec.state !== 'idle') continue;
      active++;
      renderPage(rec).then(finish, finish);
    }
    function finish(){ active--; pump(); }
  }
  function cancel(rec){
    rec.gen++;
    if(rec.task){ try{ rec.task.cancel(); }catch(e){} rec.task = null; }
    rec.state = 'idle';
  }
  function dropLayers(rec){
    var ls = rec.el.querySelectorAll('.pdf-layer');
    for(var i = 0; i < ls.length; i++) ls[i].remove();
    rec.tl = null;
  }
  function release(rec){
    cancel(rec);
    dropLayers(rec);
    var c = rec.el.querySelector('canvas');
    if(c){ c.width = 0; c.height = 0; c.remove(); }
    if(!rec.el.querySelector('.pdf-page-ph')) rec.el.appendChild(makePlaceholder(rec.num));
  }
  function makePlaceholder(n){
    var ph = document.createElement('div');
    ph.className = 'pdf-page-ph';
    ph.textContent = 'Page ' + n;
    return ph;
  }

  function renderPage(rec){
    rec.state = 'rendering';
    var gen = ++rec.gen;
    var cssW = state.cssW;
    return state.pdf.getPage(rec.num).then(function(page){
      if(rec.gen !== gen){ page.cleanup(); return; }
      var rot = (page.rotate + state.rotation) % 360;
      var base = page.getViewport({ scale: 1, rotation: rot });
      var scale = cssW / base.width;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var vp = page.getViewport({ scale: scale * dpr, rotation: rot });
      var px = vp.width * vp.height;
      if(px > MAX_CANVAS_PIXELS){
        vp = page.getViewport({ scale: scale * dpr * Math.sqrt(MAX_CANVAS_PIXELS / px), rotation: rot });
      }
      var cssVp = page.getViewport({ scale: scale, rotation: rot });
      var canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', doc.title + ', page ' + rec.num);
      var task = page.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
      rec.task = task;
      return task.promise.then(function(){
        if(rec.gen !== gen) return;
        rec.task = null;
        rec.ratio = base.height / base.width;
        rec.el.style.height = Math.round(state.cssW * rec.ratio) + 'px';
        var old = rec.el.querySelector('canvas');
        if(old){ old.width = 0; old.height = 0; old.remove(); }
        var ph = rec.el.querySelector('.pdf-page-ph');
        if(ph) ph.remove();
        rec.el.insertBefore(canvas, rec.el.firstChild);
        rec.state = 'done';
        return buildLayer(rec, page, cssVp, gen);
      });
    }).catch(function(err){
      if(err && err.name === 'RenderingCancelledException') return;
      if(rec.gen === gen) rec.state = 'idle';
    });
  }

  /* Text layer (select / copy / search highlights) + clickable link areas. */
  function buildLayer(rec, page, cssVp, gen){
    return Promise.all([getText(rec.num), page.getAnnotations().catch(function(){ return []; })]).then(function(r){
      if(rec.gen !== gen) return;
      dropLayers(rec);
      var layer = document.createElement('div');
      layer.className = 'pdf-layer';
      var tdiv = document.createElement('div');
      tdiv.className = 'textLayer';
      tdiv.style.width = Math.round(cssVp.width) + 'px';
      tdiv.style.height = Math.round(cssVp.height) + 'px';
      tdiv.style.setProperty('--scale-factor', cssVp.scale);
      layer.appendChild(tdiv);
      rec.el.appendChild(layer);
      var divs = [], strs = [];
      var rt = pdfjsLib.renderTextLayer({
        textContentSource: r[0].tc, container: tdiv, viewport: cssVp,
        textDivs: divs, textContentItemsStr: strs
      });
      return rt.promise.then(function(){
        if(rec.gen !== gen) return;
        addLinks(layer, r[1], cssVp);
        rec.tl = { divs: divs, strs: strs, ok: divs.length === r[0].strs.length };
        paintPage(rec);
        if(state.find.pendingReveal === rec.num){ state.find.pendingReveal = 0; scrollToMark(rec); }
      });
    }).catch(function(){});
  }

  function addLinks(layer, annots, vp){
    annots.forEach(function(a){
      if(a.subtype !== 'Link' || !a.rect) return;
      var url = a.url || a.unsafeUrl, el;
      if(safeUrl(url)){
        el = document.createElement('a');
        el.href = url; el.target = '_blank'; el.rel = 'noopener noreferrer'; el.title = url;
      }else if(a.dest){
        el = document.createElement('a');
        el.href = '#'; el.title = 'Go to linked page';
        el.addEventListener('click', function(e){ e.preventDefault(); goDest(a.dest); });
      }else return;
      var r = vp.convertToViewportRectangle(a.rect);
      el.className = 'pdf-link';
      el.style.left = Math.min(r[0], r[2]) + 'px';
      el.style.top = Math.min(r[1], r[3]) + 'px';
      el.style.width = Math.abs(r[2] - r[0]) + 'px';
      el.style.height = Math.abs(r[3] - r[1]) + 'px';
      layer.appendChild(el);
    });
  }

  /* ---------- layout ---------- */
  function buildPages(){
    els.pages.textContent = '';
    state.recs = [];
    for(var i = 1; i <= state.count; i++){
      var el = document.createElement('div');
      el.className = 'pdf-page';
      el.appendChild(makePlaceholder(i));
      els.pages.appendChild(el);
      state.recs.push({ num: i, el: el, state: 'idle', gen: 0, task: null, queued: false, visible: false, ratio: state.ratio, tl: null });
    }
    applySizes();
    observe();
  }

  function applySizes(){
    var w = contentWidth();
    if(state.mode === 'page'){
      var r = (state.recs[state.current - 1] || { ratio: state.ratio }).ratio;
      state.zoom = Math.min(1, contentHeight() / (w * r));
    }else if(state.mode === 'width'){
      state.zoom = 1;
    }
    state.cssW = Math.round(w * state.zoom);
    els.pages.style.width = state.cssW + 'px';
    state.recs.forEach(function(rec){ rec.el.style.height = Math.round(state.cssW * rec.ratio) + 'px'; });
    syncZoomUI();
  }

  function anchorPoint(){
    var rec = state.recs[state.current - 1];
    if(!rec) return null;
    return {
      num: state.current,
      frac: Math.max(0, (els.stage.scrollTop - rec.el.offsetTop) / (rec.el.offsetHeight || 1)),
      fx: (els.stage.scrollLeft + els.stage.clientWidth / 2) / (els.stage.scrollWidth || 1)
    };
  }
  function restoreAnchor(a){
    if(!a) return;
    var rec = state.recs[a.num - 1];
    els.stage.scrollTop = rec.el.offsetTop + a.frac * rec.el.offsetHeight;
    els.stage.scrollLeft = Math.max(0, a.fx * els.stage.scrollWidth - els.stage.clientWidth / 2);
  }

  /* Re-layout (zoom / rotate / resize) while keeping the reader on the same spot. */
  function relayout(){
    var anchor = anchorPoint();
    applySizes();
    state.recs.forEach(function(rec){
      dropLayers(rec);
      // On-screen pages keep their old canvas (stretched by CSS) until the sharp one
      // replaces it; off-screen pages are released to free memory.
      if(rec.visible) cancel(rec); else release(rec);
    });
    state.recs.forEach(request);
    restoreAnchor(anchor);
    updateCurrent();
  }

  /* ---------- visibility (lazy render + memory release) ---------- */
  var nearObs = null, farObs = null;
  function observe(){
    if(nearObs) nearObs.disconnect();
    if(farObs) farObs.disconnect();
    if(!('IntersectionObserver' in window)){
      state.recs.forEach(function(rec){ rec.visible = true; request(rec); });
      return;
    }
    var byEl = new Map();
    state.recs.forEach(function(rec){ byEl.set(rec.el, rec); });
    nearObs = new IntersectionObserver(function(entries){
      entries.forEach(function(e){
        var rec = byEl.get(e.target);
        rec.visible = e.isIntersecting;
        if(e.isIntersecting) request(rec);
      });
    }, { root: els.stage, rootMargin: '120% 0px' });
    farObs = new IntersectionObserver(function(entries){
      entries.forEach(function(e){
        var rec = byEl.get(e.target);
        if(!e.isIntersecting && (rec.state !== 'idle' || rec.el.querySelector('canvas'))) release(rec);
      });
    }, { root: els.stage, rootMargin: '400% 0px' });
    state.recs.forEach(function(rec){ nearObs.observe(rec.el); farObs.observe(rec.el); });
  }

  /* ---------- current page ---------- */
  var ticking = false, saveTimer = null;
  function updateCurrent(){
    ticking = false;
    var recs = state.recs;
    if(!recs.length) return;
    var y = els.stage.scrollTop + Math.min(els.stage.clientHeight / 3, 80);
    var lo = 0, hi = recs.length - 1;
    while(lo < hi){
      var mid = (lo + hi + 1) >> 1;
      if(recs[mid].el.offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    var n = lo + 1;
    if(n !== state.current){
      state.current = n;
      markThumb();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function(){ store(pageKey, String(state.current)); }, 400);
    }
    if(document.activeElement !== els.page) els.page.value = n;
    els.prev.disabled = n <= 1;
    els.next.disabled = n >= state.count;
  }
  els.stage.addEventListener('scroll', function(){
    if(!ticking){ ticking = true; window.requestAnimationFrame(updateCurrent); }
  }, { passive: true });

  function goTo(n){
    n = clamp(n | 0, 1, state.count);
    var rec = state.recs[n - 1];
    if(!rec) return;
    els.stage.scrollTop = rec.el.offsetTop - 8;
    state.current = n;
    els.page.value = n;
    els.prev.disabled = n <= 1;
    els.next.disabled = n >= state.count;
    markThumb();
  }

  /* ---------- zoom / rotate ---------- */
  function syncZoomUI(){
    var v = state.mode === 'custom' ? String(Math.round(state.zoom * 100) / 100) : state.mode;
    var has = Array.prototype.some.call(els.zoomSelect.options, function(o){ return o.value === v && o.value !== 'custom'; });
    if(!has){
      var c = els.zoomSelect.querySelector('option[value="custom"]');
      c.textContent = Math.round(state.zoom * 100) + '%';
      v = 'custom';
    }
    els.zoomSelect.value = v;
    els.zoomOut.disabled = state.zoom <= MIN_ZOOM + 0.001;
    els.zoomIn.disabled = state.zoom >= MAX_ZOOM - 0.001;
  }
  function setZoom(z){
    z = clamp(z, MIN_ZOOM, MAX_ZOOM);
    if(state.mode === 'custom' && Math.abs(z - state.zoom) < 0.001) return;
    state.mode = 'custom';
    state.zoom = z;
    relayout();
  }
  function setMode(m){
    state.mode = m;
    relayout();
  }
  function stepZoom(dir){
    var z = state.zoom, next = null, i;
    if(dir > 0){ for(i = 0; i < STEPS.length; i++){ if(STEPS[i] > z * 1.001){ next = STEPS[i]; break; } } }
    else { for(i = STEPS.length - 1; i >= 0; i--){ if(STEPS[i] < z * 0.999){ next = STEPS[i]; break; } } }
    if(next !== null) setZoom(next);
  }
  els.zoomIn.addEventListener('click', function(){ stepZoom(1); });
  els.zoomOut.addEventListener('click', function(){ stepZoom(-1); });
  els.zoomSelect.addEventListener('change', function(){
    var v = els.zoomSelect.value;
    if(v === 'width' || v === 'page') setMode(v);
    else if(v !== 'custom') setZoom(parseFloat(v));
  });
  els.rotate.addEventListener('click', function(){
    state.rotation = (state.rotation + 90) % 360;
    state.ratio = 1 / state.ratio;
    state.recs.forEach(function(rec){ rec.ratio = 1 / rec.ratio; });
    closeMenu();
    relayout();
  });

  /* Ctrl/Cmd + wheel (also trackpad pinch) zooms the document, not the page. */
  var wheelAcc = 0, wheelRaf = 0;
  els.stage.addEventListener('wheel', function(e){
    if(!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    wheelAcc += e.deltaY;
    if(wheelRaf) return;
    wheelRaf = window.requestAnimationFrame(function(){
      wheelRaf = 0;
      var f = Math.pow(1.0025, -wheelAcc);
      wheelAcc = 0;
      setZoom(state.zoom * f);
    });
  }, { passive: false });

  /* Two-finger pinch on touch screens (live preview, committed on release). */
  var pinch = null;
  function dist(t){ var dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY; return Math.sqrt(dx * dx + dy * dy); }
  els.stage.addEventListener('touchstart', function(e){
    if(e.touches.length === 2){
      var r = els.pages.getBoundingClientRect();
      pinch = {
        d0: dist(e.touches), z0: state.zoom, s: 1,
        ox: (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left,
        oy: (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top
      };
      els.pages.style.transformOrigin = pinch.ox + 'px ' + pinch.oy + 'px';
    }
  }, { passive: true });
  els.stage.addEventListener('touchmove', function(e){
    if(!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    pinch.s = clamp(dist(e.touches) / pinch.d0, MIN_ZOOM / pinch.z0, MAX_ZOOM / pinch.z0);
    els.pages.style.transform = 'scale(' + pinch.s + ')';
  }, { passive: false });
  function endPinch(e){
    if(!pinch || (e.touches && e.touches.length >= 2)) return;
    var p = pinch; pinch = null;
    els.pages.style.transform = '';
    els.pages.style.transformOrigin = '';
    if(Math.abs(p.s - 1) > 0.02) setZoom(p.z0 * p.s);
  }
  els.stage.addEventListener('touchend', endPinch, { passive: true });
  els.stage.addEventListener('touchcancel', endPinch, { passive: true });

  /* ---------- page nav ---------- */
  els.prev.addEventListener('click', function(){ goTo(state.current - 1); });
  els.next.addEventListener('click', function(){ goTo(state.current + 1); });
  els.page.addEventListener('change', function(){ goTo(parseInt(els.page.value, 10) || 1); });
  els.page.addEventListener('keydown', function(e){
    if(e.key === 'Enter'){ goTo(parseInt(els.page.value, 10) || 1); els.page.blur(); }
  });

  /* ---------- destinations (links + outline) ---------- */
  function resolveDest(dest){
    var p = typeof dest === 'string' ? state.pdf.getDestination(dest) : Promise.resolve(dest);
    return p.then(function(arr){
      if(!Array.isArray(arr)) return null;
      var ref = arr[0];
      if(ref && typeof ref === 'object') return state.pdf.getPageIndex(ref).then(function(i){ return i + 1; });
      if(Number.isInteger(ref)) return ref + 1;
      return null;
    }).catch(function(){ return null; });
  }
  function goDest(dest){
    resolveDest(dest).then(function(n){
      if(n){ goTo(n); if(isMobile()) setSidebar(false); }
    });
  }

  /* ---------- sidebar: contents + thumbnails ---------- */
  var outlineBuilt = false, thumbsBuilt = false, thumbObs = null, thumbQueue = [], thumbBusy = false;

  function setSidebar(open){
    els.sidebar.hidden = !open;
    els.backdrop.hidden = !(open && isMobile());
    els.sidebarToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    els.sidebarToggle.classList.toggle('on', open);
    if(open){
      if(!outlineBuilt) buildOutline();
      if(!els.panelThumbs.hidden) buildThumbs();
    }
  }
  function setTab(which){
    var thumbs = which === 'thumbs';
    els.tabOutline.classList.toggle('active', !thumbs);
    els.tabThumbs.classList.toggle('active', thumbs);
    els.tabOutline.setAttribute('aria-selected', thumbs ? 'false' : 'true');
    els.tabThumbs.setAttribute('aria-selected', thumbs ? 'true' : 'false');
    els.panelOutline.hidden = thumbs;
    els.panelThumbs.hidden = !thumbs;
    if(thumbs) buildThumbs();
  }
  els.sidebarToggle.addEventListener('click', function(){ setSidebar(els.sidebar.hidden); });
  els.backdrop.addEventListener('click', function(){ setSidebar(false); });
  els.tabOutline.addEventListener('click', function(){ setTab('outline'); });
  els.tabThumbs.addEventListener('click', function(){ setTab('thumbs'); });

  function buildOutline(){
    outlineBuilt = true;
    els.panelOutline.textContent = 'Loading\u2026';
    state.pdf.getOutline().then(function(items){
      els.panelOutline.textContent = '';
      if(!items || !items.length){
        var p = document.createElement('p');
        p.className = 'pdf-side-empty';
        p.textContent = 'This document has no table of contents. Use the Pages tab or search instead.';
        els.panelOutline.appendChild(p);
        return;
      }
      els.panelOutline.appendChild(outlineList(items));
    }).catch(function(){
      els.panelOutline.textContent = 'Contents unavailable.';
    });
  }
  function outlineList(items){
    var ul = document.createElement('ul');
    ul.className = 'pdf-ol';
    items.forEach(function(it){
      var li = document.createElement('li');
      var row = document.createElement('div');
      row.className = 'pdf-ol-row';
      var kids = it.items && it.items.length ? outlineList(it.items) : null;
      if(kids){
        kids.hidden = true;
        var t = document.createElement('button');
        t.type = 'button'; t.className = 'pdf-ol-toggle'; t.setAttribute('aria-expanded', 'false');
        t.setAttribute('aria-label', 'Expand section');
        t.textContent = '\u25B8';
        t.addEventListener('click', function(){
          kids.hidden = !kids.hidden;
          t.setAttribute('aria-expanded', kids.hidden ? 'false' : 'true');
          t.textContent = kids.hidden ? '\u25B8' : '\u25BE';
        });
        row.appendChild(t);
      }else{
        var sp = document.createElement('span'); sp.className = 'pdf-ol-toggle'; row.appendChild(sp);
      }
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'pdf-ol-link';
      b.textContent = it.title || '(untitled)';
      b.addEventListener('click', function(){
        if(it.dest) goDest(it.dest);
        else if(safeUrl(it.url)) window.open(it.url, '_blank', 'noopener,noreferrer');
      });
      row.appendChild(b);
      li.appendChild(row);
      if(kids) li.appendChild(kids);
      ul.appendChild(li);
    });
    return ul;
  }

  function buildThumbs(){
    if(thumbsBuilt){ markThumb(); return; }
    thumbsBuilt = true;
    var frag = document.createDocumentFragment();
    state.recs.forEach(function(rec){
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'pdf-thumb'; b.setAttribute('data-page', rec.num);
      b.setAttribute('aria-label', 'Go to page ' + rec.num);
      var box = document.createElement('div');
      box.className = 'pdf-thumb-box';
      box.style.paddingTop = (rec.ratio * 100) + '%';
      var lab = document.createElement('span');
      lab.textContent = rec.num;
      b.appendChild(box); b.appendChild(lab);
      b.addEventListener('click', function(){ goTo(rec.num); if(isMobile()) setSidebar(false); });
      frag.appendChild(b);
    });
    els.panelThumbs.appendChild(frag);
    if('IntersectionObserver' in window){
      thumbObs = new IntersectionObserver(function(entries){
        entries.forEach(function(e){
          if(e.isIntersecting && !e.target._done){ e.target._done = true; thumbQueue.push(e.target); }
        });
        pumpThumbs();
      }, { root: els.sidebar, rootMargin: '200px 0px' });
      Array.prototype.forEach.call(els.panelThumbs.children, function(c){ thumbObs.observe(c); });
    }
    markThumb();
  }
  function pumpThumbs(){
    if(thumbBusy || !thumbQueue.length) return;
    var btn = thumbQueue.shift();
    thumbBusy = true;
    var n = parseInt(btn.getAttribute('data-page'), 10);
    state.pdf.getPage(n).then(function(page){
      var rot = (page.rotate + state.rotation) % 360;
      var base = page.getViewport({ scale: 1, rotation: rot });
      var cssW = 150, dpr = Math.min(window.devicePixelRatio || 1, 2);
      var vp = page.getViewport({ scale: cssW * dpr / base.width, rotation: rot });
      var c = document.createElement('canvas');
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      return page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function(){
        var box = btn.querySelector('.pdf-thumb-box');
        box.style.paddingTop = '0';
        box.textContent = '';
        box.appendChild(c);
        page.cleanup();
      });
    }).catch(function(){}).then(function(){ thumbBusy = false; pumpThumbs(); });
  }
  function markThumb(){
    if(!thumbsBuilt) return;
    var cur = els.panelThumbs.querySelector('.pdf-thumb.current');
    if(cur) cur.classList.remove('current');
    var el = els.panelThumbs.children[state.current - 1];
    if(!el) return;
    el.classList.add('current');
    if(!els.sidebar.hidden && !els.panelThumbs.hidden){
      var top = el.offsetTop - els.sidebar.offsetTop;
      if(top < els.sidebar.scrollTop || top + el.offsetHeight > els.sidebar.scrollTop + els.sidebar.clientHeight){
        els.sidebar.scrollTop = Math.max(0, top - 60);
      }
    }
  }

  /* ---------- search ---------- */
  function escapeRe(s){ return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function buildRegex(){
    var f = state.find;
    if(!f.query) return null;
    var src = escapeRe(f.query);
    if(f.whole) src = '(?<![\\p{L}\\p{N}_])' + src + '(?![\\p{L}\\p{N}_])';
    try{ return new RegExp(src, 'gu' + (f.matchCase ? '' : 'i')); }
    catch(e){ try{ return new RegExp(escapeRe(f.query), 'g' + (f.matchCase ? '' : 'i')); }catch(e2){ return null; } }
  }

  function setFindCount(text){ els.findCount.textContent = text; }
  function updateFindCount(){
    var f = state.find;
    if(!f.query){ setFindCount(''); return; }
    if(!f.results.length){ setFindCount('No results'); return; }
    setFindCount((f.cur + 1) + ' of ' + f.results.length);
  }

  function runFind(){
    var f = state.find;
    var token = ++f.token;
    f.results = []; f.byPage = {}; f.cur = -1; f.pendingReveal = 0;
    repaintAll();
    var re = buildRegex();
    if(!re){ updateFindCount(); return; }
    var n = 1, startPage = state.current;
    function step(){
      if(token !== f.token) return;
      if(n > state.count){ finish(); return; }
      getText(n).then(function(info){
        if(token !== f.token) return;
        var m, list = [];
        re.lastIndex = 0;
        while((m = re.exec(info.joined)) !== null){
          if(m[0].length === 0){ re.lastIndex++; continue; }
          list.push({ page: n, s: m.index, e: m.index + m[0].length });
        }
        if(list.length){
          f.byPage[n] = list;
          var firstIdx = f.results.length;
          f.results = f.results.concat(list);
          if(f.cur < 0 && n >= startPage){ f.cur = firstIdx; showCurrent(); }
        }
        if(n % 8 === 0) setFindCount('Searching\u2026 ' + n + '/' + state.count + (f.results.length ? ' \u2022 ' + f.results.length + ' found' : ''));
        n++;
        step();
      }).catch(function(){ n++; step(); });
    }
    function finish(){
      if(!f.results.length){ updateFindCount(); return; }
      if(f.cur < 0){ f.cur = 0; showCurrent(); }
      updateFindCount();
      repaintAll();
    }
    setFindCount('Searching\u2026');
    step();
  }

  /* Wrap matched ranges of one rendered page's text layer in <mark>. */
  function paintPage(rec){
    var tl = rec.tl;
    if(!tl || !tl.ok) return;
    var info = state.texts[rec.num];
    tl.divs.forEach(function(d, i){
      if(d._hl){ d.textContent = tl.strs[i]; d._hl = false; }
    });
    var ms = state.find.byPage[rec.num];
    if(!ms || !ms.length) return;
    var curRes = state.find.results[state.find.cur];
    var segs = {};   // item index -> [{a,b,cur}]
    var i = 0;
    ms.forEach(function(m){
      while(i < info.starts.length - 1 && info.starts[i + 1] <= m.s) i++;
      for(var k = i; k < info.starts.length && info.starts[k] < m.e; k++){
        var a = Math.max(m.s, info.starts[k]) - info.starts[k];
        var b = Math.min(m.e, info.starts[k] + info.strs[k].length) - info.starts[k];
        if(b > a) (segs[k] = segs[k] || []).push({ a: a, b: b, cur: m === curRes });
      }
    });
    Object.keys(segs).forEach(function(k){
      var d = tl.divs[k], str = tl.strs[k], pos = 0;
      d.textContent = '';
      segs[k].sort(function(x, y){ return x.a - y.a; }).forEach(function(sg){
        if(sg.a > pos) d.appendChild(document.createTextNode(str.slice(pos, sg.a)));
        var mk = document.createElement('mark');
        mk.className = 'pdf-hl' + (sg.cur ? ' cur' : '');
        mk.textContent = str.slice(sg.a, sg.b);
        d.appendChild(mk);
        pos = sg.b;
      });
      if(pos < str.length) d.appendChild(document.createTextNode(str.slice(pos)));
      d._hl = true;
    });
  }
  function repaintAll(){ state.recs.forEach(function(rec){ if(rec.tl) paintPage(rec); }); }

  function scrollToMark(rec){
    var m = rec.el.querySelector('mark.cur');
    if(!m) return;
    var mr = m.getBoundingClientRect(), sr = els.stage.getBoundingClientRect();
    els.stage.scrollTop += mr.top - sr.top - sr.height / 3;
    if(els.stage.scrollWidth > els.stage.clientWidth){
      els.stage.scrollLeft += mr.left - sr.left - sr.width / 2;
    }
  }
  function showCurrent(){
    var f = state.find, r = f.results[f.cur];
    if(!r) return;
    var rec = state.recs[r.page - 1];
    repaintAll();
    updateFindCount();
    if(rec.tl && rec.el.querySelector('mark.cur')){ scrollToMark(rec); return; }
    f.pendingReveal = r.page;
    goTo(r.page);
  }
  function findStep(dir){
    var f = state.find;
    if(!f.results.length) return;
    f.cur = (f.cur + dir + f.results.length) % f.results.length;
    showCurrent();
  }

  var findTimer = null;
  function openFind(){
    els.findbar.hidden = false;
    els.findToggle.setAttribute('aria-expanded', 'true');
    els.findToggle.classList.add('on');
    var sel = '';
    try{ sel = String(window.getSelection()).trim(); }catch(e){}
    if(sel && sel.length <= 100 && sel.indexOf('\n') < 0) els.findInput.value = sel;
    els.findInput.focus();
    els.findInput.select();
    if(els.findInput.value && els.findInput.value !== state.find.query) onFindInput(true);
  }
  function closeFind(){
    els.findbar.hidden = true;
    els.findToggle.setAttribute('aria-expanded', 'false');
    els.findToggle.classList.remove('on');
    state.find.token++;
    state.find.results = []; state.find.byPage = {}; state.find.cur = -1; state.find.query = '';
    repaintAll();
    setFindCount('');
    els.stage.focus({ preventScroll: true });
  }
  function onFindInput(now){
    clearTimeout(findTimer);
    var go = function(){
      state.find.query = els.findInput.value;
      runFind();
    };
    if(now === true) go(); else findTimer = setTimeout(go, 220);
  }
  els.findToggle.addEventListener('click', function(){ if(els.findbar.hidden) openFind(); else closeFind(); });
  els.findClose.addEventListener('click', closeFind);
  els.findInput.addEventListener('input', function(){ onFindInput(); });
  els.findInput.addEventListener('keydown', function(e){
    if(e.key === 'Enter'){
      e.preventDefault();
      if(els.findInput.value !== state.find.query){ onFindInput(true); } else findStep(e.shiftKey ? -1 : 1);
    }
  });
  els.findNext.addEventListener('click', function(){ findStep(1); });
  els.findPrev.addEventListener('click', function(){ findStep(-1); });
  [['findCase', 'matchCase'], ['findWord', 'whole']].forEach(function(p){
    els[p[0]].addEventListener('click', function(){
      var on = els[p[0]].getAttribute('aria-pressed') !== 'true';
      els[p[0]].setAttribute('aria-pressed', on ? 'true' : 'false');
      state.find[p[1]] = on;
      if(els.findInput.value) onFindInput(true);
    });
  });

  /* ---------- menu, night mode, fullscreen ---------- */
  function closeMenu(){ els.menu.hidden = true; els.more.setAttribute('aria-expanded', 'false'); }
  els.more.addEventListener('click', function(e){
    e.stopPropagation();
    var open = els.menu.hidden;
    els.menu.hidden = !open;
    els.more.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  on(document, 'click', function(e){
    if(!els.menu.hidden && !els.menu.contains(e.target) && e.target !== els.more) closeMenu();
  });
  els.download.addEventListener('click', closeMenu);

  function setInvert(on){
    els.app.classList.toggle('is-invert', on);
    els.invert.setAttribute('aria-pressed', on ? 'true' : 'false');
    store('mca-pdf-invert', on ? '1' : '0');
  }
  els.invert.addEventListener('click', function(){ setInvert(!els.app.classList.contains('is-invert')); closeMenu(); });
  if(store('mca-pdf-invert') === '1') setInvert(true);

  var reqFs = els.app.requestFullscreen || els.app.webkitRequestFullscreen;
  if(!reqFs) els.fullscreen.hidden = true;
  els.fullscreen.addEventListener('click', function(){
    closeMenu();
    if(document.fullscreenElement || document.webkitFullscreenElement){
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    }else{
      reqFs.call(els.app);
    }
  });

  /* On phones the zoom controls live inside the "more" menu to keep the toolbar to one row. */
  var mq = window.matchMedia('(max-width:800px)');
  function placeZoom(){
    (mq.matches ? els.zoomMenuSlot : els.zoomSlot).appendChild(els.zoomGroup);
    els.zoomGroup.classList.toggle('in-menu', mq.matches);
  }
  placeZoom();
  on(mq, 'change', placeZoom);

  /* ---------- keyboard ---------- */
  function typing(e){
    var t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');
  }
  on(document, 'keydown', function(e){
    if(!state.pdf) return;
    var mod = e.ctrlKey || e.metaKey;
    if(mod && (e.key === 'f' || e.key === 'F')){ e.preventDefault(); openFind(); return; }
    if(mod && (e.key === '+' || e.key === '=')){ e.preventDefault(); stepZoom(1); return; }
    if(mod && (e.key === '-' || e.key === '_')){ e.preventDefault(); stepZoom(-1); return; }
    if(mod && e.key === '0'){ e.preventDefault(); setMode('page'); return; }
    if((e.key === 'F3' || (mod && (e.key === 'g' || e.key === 'G'))) && state.find.query){
      e.preventDefault(); findStep(e.shiftKey ? -1 : 1); return;
    }
    if(e.key === 'Escape'){
      if(!els.menu.hidden){ closeMenu(); return; }
      if(!els.findbar.hidden){ closeFind(); return; }
      if(!els.sidebar.hidden && isMobile()){ setSidebar(false); return; }
      closeViewer();
      return;
    }
    if(typing(e) || mod || e.altKey) return;
    var hScroll = els.stage.scrollWidth > els.stage.clientWidth + 2;
    if(e.key === 'Home'){ e.preventDefault(); goTo(1); }
    else if(e.key === 'End'){ e.preventDefault(); goTo(state.count); }
    else if(e.key === 'ArrowRight' && !hScroll){ e.preventDefault(); goTo(state.current + 1); }
    else if(e.key === 'ArrowLeft' && !hScroll){ e.preventDefault(); goTo(state.current - 1); }
    else if(e.key === 'PageDown' || e.key === 'PageUp' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp'){
      // Let the browser's own key scrolling act on the pages, not the page behind them.
      if(!els.stage.contains(document.activeElement) && !els.sidebar.contains(document.activeElement)){
        els.stage.focus({ preventScroll: true });
      }
    }
  });

  /* ---------- resize (window, sidebar open/close, rotation, fullscreen) ---------- */
  var lastW = 0, lastH = 0, resizeTimer = null;
  function onResize(){
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function(){
      if(!state.pdf || !state.recs.length) return;
      var w = contentWidth(), h = contentHeight();
      var wChanged = Math.abs(w - lastW) >= 2;
      var hChanged = Math.abs(h - lastH) >= 2 && state.mode === 'page';
      if(!wChanged && !hChanged) return;
      lastW = w; lastH = h;
      relayout();
    }, 150);
  }
  if('ResizeObserver' in window){
    var ro = new ResizeObserver(onResize);
    ro.observe(els.stage);
    cleanups.push(function(){ ro.disconnect(); });
  }else on(window, 'resize', onResize);

  /* ---------- load ---------- */
  var task = pdfjsLib.getDocument({
    url: fileUrl,
    disableRange: true,        // sw.js caches whole responses, not 206 partials
    disableFontFace: true,     // draw glyphs as paths: no data:/blob: fonts, works under our CSP
    isEvalSupported: false     // CSP has no 'unsafe-eval'
  });
  task.onProgress = function(p){
    if(p && p.total){
      els.progress.classList.remove('indeterminate');
      els.bar.style.width = Math.min(100, Math.round(p.loaded / p.total * 100)) + '%';
    }else{
      els.progress.classList.add('indeterminate');
    }
  };
  els.progress.classList.add('indeterminate');

  task.promise.then(function(pdf){
    if(dead){ try{ pdf.destroy(); }catch(e){} return; }
    state.pdf = pdf;
    state.count = pdf.numPages;
    return pdf.getPage(1).then(function(p1){
      var vp = p1.getViewport({ scale: 1 });
      state.ratio = vp.height / vp.width;
      p1.cleanup();
    });
  }).then(function(){
    els.progress.hidden = true;
    els.toolbar.hidden = false;
    els.body.hidden = false;
    els.page.max = state.count;
    els.total.textContent = '/ ' + state.count;
    lastW = contentWidth(); lastH = contentHeight();
    buildPages();
    var saved = parseInt(store(pageKey), 10);
    if(saved > 1 && saved <= state.count) goTo(saved);
    updateCurrent();
    try{ els.stage.focus({ preventScroll: true }); }catch(e){}
  }).catch(function(err){
    if(dead) return;
    var offline = !navigator.onLine;
    showFallback(offline
      ? 'You\u2019re offline and this PDF hasn\u2019t been opened on this device yet.'
      : 'This PDF couldn\u2019t be shown in the page.');
    if(window.console && console.warn) console.warn('PDF viewer:', err);
  });

    return {
      destroy: function(){
        dead = true;
        state.find.token++;
        clearTimeout(saveTimer); clearTimeout(findTimer); clearTimeout(resizeTimer);
        cleanups.forEach(function(f){ try{ f(); }catch(e){} });
        [nearObs, farObs, thumbObs].forEach(function(o){ if(o){ try{ o.disconnect(); }catch(e){} } });
        try{ task.destroy(); }catch(e){}
        if(document.fullscreenElement || document.webkitFullscreenElement){
          try{ (document.exitFullscreen || document.webkitExitFullscreen).call(document); }catch(e){}
        }
      }
    };
  }
})();
