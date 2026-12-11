/* ==========================================================================
   pdf-viewer-core.js — the PDF reader itself (UI + rendering + annotations).
   Loaded by js/pdf-viewer.js the first time a document is opened, together
   with pdf.js and css/pdf-viewer.css. It is NOT part of the home page.

   Features: selectable/copyable text, search with highlights, contents
   (outline) and page thumbnails (Firefox-style sidebar), clickable links,
   single / two-page view, a draggable fast-scroll handle with a page pill
   (like Chrome's mobile PDF viewer), zoom (steps, fit width, fit page,
   Ctrl+wheel, pinch, double-tap), rotate
   clockwise / counterclockwise, go to first / last page, text-selection and
   hand tools, highlight / draw / text / eraser annotations (saved in this
   browser only), night reading, fullscreen, keyboard shortcuts, remembers the
   last page per document.

   Notes for maintainers:
   - Exposes window.mcaPdfCore.run(key, doc, root, closeViewer, session) and is
     driven entirely by js/pdf-viewer.js. `session.data` is a promise for the
     PDF bytes (already downloading while this file loads).
   - The scroll container is #pdf-stage. Pages are drawn lazily into <canvas>
     and freed again when far off-screen. Render order is nearest-page-first.
   - Zooming (pinch / wheel / buttons) only re-sizes the pages while the
     gesture runs (the old bitmaps are scaled by CSS) and re-renders sharp
     once it settles. The point under the fingers / cursor stays put.
   - Annotations are stored per document in localStorage
     ("mca-pdf-annots:<key>") in page-relative units, so they survive zoom,
     rotation and reloads. They are an overlay: the PDF file is never changed.
   - Font-face/eval are off in pdf.js so it works under the strict CSP.
   ========================================================================== */
(function(){
  'use strict';

  var STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  var MIN_ZOOM = 0.25, MAX_ZOOM = 5;
  var MAX_CANVAS_PIXELS = 12e6;   // keeps phones from running out of memory
  var MAX_PARALLEL_RENDERS = 2;
  var THUMB_W = 104;              // keep in sync with --tw in css/pdf-viewer.css
  var GAP = 10;                   // px between pages; keep in sync with .pdf-pages.is-spread gap in css/pdf-viewer.css
  var SC_THUMB = 44;              // fast-scroll handle size; keep in sync with .pdf-scroll-thumb in css/pdf-viewer.css
  var INK_W = [0.0022, 0.0045, 0.009];          // stroke widths, in page-widths
  var TEXT_S = [0.017, 0.024, 0.034];           // text sizes, in page-widths
  var PALETTE = {
    highlight: ['#ffd400', '#7ee787', '#5ec8ff', '#ff9ed2', '#ffa94d'],
    draw:      ['#e5254b', '#2563eb', '#16a34a', '#111827', '#f59e0b'],
    text:      ['#111827', '#e5254b', '#2563eb', '#16a34a', '#f59e0b']
  };
  var ANNOT_TOOLS = ['highlight', 'draw', 'text', 'erase'];
  var NS = 'http://www.w3.org/2000/svg';
  var COLOR_RE = /^#[0-9a-f]{6}$/i;

  function store(k, v){ try{ if(v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); }catch(e){} return null; }
  function clamp(n, a, b){ return Math.min(b, Math.max(a, n)); }
  function r4(n){ return Math.round(n * 10000) / 10000; }
  function cap(s){ return s.charAt(0).toUpperCase() + s.slice(1); }

  /* ---------- markup ---------- */
  function ic(inner){ return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>'; }
  var IC = {
    close: ic('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
    sidebar: ic('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/>'),
    up: ic('<polyline points="18 15 12 9 6 15"/>'),
    down: ic('<polyline points="6 9 12 15 18 9"/>'),
    minus: ic('<line x1="5" y1="12" x2="19" y2="12"/>'),
    plus: ic('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
    search: ic('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.5" y2="16.5"/>'),
    more: ic('<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>'),
    pen: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
    highlight: ic('<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>'),
    pencil: ic('<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>'),
    type: ic('<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/>'),
    eraser: ic('<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>'),
    undo: ic('<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>'),
    redo: ic('<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/>'),
    check: ic('<polyline points="20 6 9 17 4 12"/>'),
    first: ic('<polyline points="17 11 12 6 7 11"/><polyline points="17 18 12 13 7 18"/>'),
    last: ic('<polyline points="7 6 12 11 17 6"/><polyline points="7 13 12 18 17 13"/>'),
    cw: ic('<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>'),
    ccw: ic('<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>'),
    cursor: ic('<path d="M9 4h6"/><path d="M9 20h6"/><path d="M12 4v16"/>'),
    hand: ic('<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>'),
    moon: ic('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
    full: ic('<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>'),
    dl: ic('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>'),
    single: ic('<rect x="6" y="3" width="12" height="18" rx="2"/>'),
    spread: ic('<rect x="2.5" y="4" width="8.5" height="16" rx="1.5"/><rect x="13" y="4" width="8.5" height="16" rx="1.5"/>'),
    updown: ic('<polyline points="7 9 12 4 17 9"/><polyline points="7 15 12 20 17 15"/>'),
    trash: ic('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>')
  };
  function btn(id, label, icon, attrs){
    return '<button type="button" class="pdf-btn" id="pdf-' + id + '" aria-label="' + label + '" title="' + label + '"' + (attrs || '') + '>' + icon + '</button>';
  }
  function mi(id, label, icon, attrs){
    return '<button type="button" class="pdf-menu-item" id="pdf-' + id + '"' + (attrs || ' role="menuitem"') + '>' + icon + '<span>' + label + '</span></button>';
  }
  function tool(id, label, icon, short){
    return '<button type="button" class="pdf-btn pdf-tool" id="pdf-tool-' + id + '" data-tool="' + id + '" aria-pressed="false" aria-label="' + label + '" title="' + label + '">' + icon + '<span class="pdf-tool-l">' + short + '</span></button>';
  }
  function sz(i, d, label){
    return '<button type="button" class="pdf-size" data-size="' + i + '" aria-pressed="false" aria-label="' + label + '" title="' + label + '"><i style="--d:' + d + 'px"></i></button>';
  }
  function template(){
    return '<div class="pdf-app" id="pdf-app" data-tool="select">' +
      '<div class="pdf-toolbar" id="pdf-toolbar" role="toolbar" aria-label="PDF controls" hidden>' +
        btn('close', 'Close document (Esc)', IC.close) +
        btn('sidebar-toggle', 'Toggle sidebar', IC.sidebar, ' aria-expanded="false"') +
        '<div class="pdf-tb-group pdf-nav">' + btn('prev', 'Previous page', IC.up) +
          '<input type="number" class="pdf-page-input" id="pdf-page" min="1" value="1" inputmode="numeric" aria-label="Page number">' +
          '<span class="pdf-page-total" id="pdf-total">/ 1</span>' + btn('next', 'Next page', IC.down) + '</div>' +
        '<span class="pdf-doc-title" id="pdf-doc-title"></span>' +
        '<div class="pdf-tb-group" id="pdf-zoom-slot"><div class="pdf-tb-group" id="pdf-zoom-group">' + btn('zoom-out', 'Zoom out', IC.minus) +
          '<select class="pdf-zoom-select" id="pdf-zoom-select" aria-label="Zoom level"><option value="width">Fit width</option><option value="page">Fit page</option><option value="0.5">50%</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option><option value="2">200%</option><option value="3">300%</option><option value="4">400%</option><option value="custom" hidden>100%</option></select>' +
          btn('zoom-in', 'Zoom in', IC.plus) + '</div></div>' +
        '<div class="pdf-tb-group">' + btn('annot-toggle', 'Annotate: highlight, draw, text', IC.pen, ' aria-pressed="false"') +
          btn('find-toggle', 'Search (Ctrl+F)', IC.search, ' aria-expanded="false"') +
          btn('more', 'Tools', IC.more, ' aria-expanded="false" aria-haspopup="true"') + '</div>' +
      '</div>' +
      '<div class="pdf-menu" id="pdf-menu" role="menu" hidden>' +
        '<div id="pdf-zoom-menu-slot"></div>' +
        mi('view-single', 'Single page', IC.single, ' role="menuitemradio" aria-checked="true"') +
        mi('view-spread', 'Two-page view', IC.spread, ' role="menuitemradio" aria-checked="false"') + '<hr>' +
        mi('first', 'Go to first page', IC.first) + mi('last', 'Go to last page', IC.last) + '<hr>' +
        mi('rotate-cw', 'Rotate clockwise', IC.cw) + mi('rotate-ccw', 'Rotate counterclockwise', IC.ccw) + '<hr>' +
        mi('tool-select', 'Text selection tool', IC.cursor, ' role="menuitemradio" aria-checked="true"') +
        mi('tool-hand', 'Hand tool', IC.hand, ' role="menuitemradio" aria-checked="false"') + '<hr>' +
        mi('invert', 'Night reading', IC.moon, ' role="menuitem" aria-pressed="false"') + mi('fullscreen', 'Fullscreen', IC.full) +
        '<a class="pdf-menu-item" role="menuitem" id="pdf-download" href="#" download>' + IC.dl + '<span>Download</span></a>' +
        mi('clear-annots', 'Clear annotations', IC.trash) +
      '</div>' +
      '<div class="pdf-annotbar" id="pdf-annotbar" role="toolbar" aria-label="Annotation tools" hidden>' +
        '<div class="pdf-tb-group">' + tool('highlight', 'Highlight text', IC.highlight, 'Highlight') + tool('draw', 'Draw', IC.pencil, 'Draw') + tool('text', 'Add text', IC.type, 'Text') + tool('erase', 'Eraser (click an annotation)', IC.eraser, 'Erase') + '</div>' +
        '<span class="pdf-sep" aria-hidden="true"></span>' +
        '<div class="pdf-swatches" id="pdf-swatches" role="group" aria-label="Color"></div>' +
        '<div class="pdf-sizes" id="pdf-sizes" role="group" aria-label="Size">' + sz(0, 4, 'Small') + sz(1, 8, 'Medium') + sz(2, 12, 'Large') + '</div>' +
        '<div class="pdf-tb-group pdf-annot-actions">' + btn('undo', 'Undo (Ctrl+Z)', IC.undo) + btn('redo', 'Redo (Ctrl+Shift+Z)', IC.redo) + btn('annot-done', 'Done', IC.check) + '</div>' +
      '</div>' +
      '<div class="pdf-findbar" id="pdf-findbar" hidden>' +
        '<input type="search" class="pdf-find-input" id="pdf-find-input" placeholder="Search in document" aria-label="Search in document" autocomplete="off" spellcheck="false">' +
        '<button type="button" class="pdf-chip-toggle" id="pdf-find-case" aria-pressed="false" title="Match case">Aa</button>' +
        '<button type="button" class="pdf-chip-toggle" id="pdf-find-word" aria-pressed="false" title="Whole words">W</button>' +
        '<span class="pdf-find-count" id="pdf-find-count" role="status" aria-live="polite"></span>' +
        btn('find-prev', 'Previous match (Shift+Enter)', IC.up) + btn('find-next', 'Next match (Enter)', IC.down) + btn('find-close', 'Close search (Esc)', IC.close) +
      '</div>' +
      '<div class="pdf-progress" id="pdf-progress" role="status" aria-live="polite">' +
        '<div class="progress-track"><div class="progress-fill" id="pdf-bar" style="width:0%"></div></div>' +
        '<div class="hint" id="pdf-status">Loading document\u2026</div>' +
      '</div>' +
      '<div class="pdf-body" id="pdf-body" hidden>' +
        '<aside class="pdf-sidebar" id="pdf-sidebar" hidden aria-label="Document sidebar">' +
          '<div class="pdf-side-tabs" role="tablist">' +
            '<button type="button" class="pdf-side-tab active" id="pdf-tab-outline" role="tab" aria-selected="true">Contents</button>' +
            '<button type="button" class="pdf-side-tab" id="pdf-tab-thumbs" role="tab" aria-selected="false">Pages</button>' +
          '</div>' +
          '<div class="pdf-side-panel" id="pdf-panel-outline" role="tabpanel"></div>' +
          '<div class="pdf-side-panel" id="pdf-panel-thumbs" role="tabpanel" hidden></div>' +
        '</aside>' +
        '<div class="pdf-backdrop" id="pdf-backdrop" hidden></div>' +
        '<div class="pdf-stage" id="pdf-stage" tabindex="0" aria-label="Document pages"><div class="pdf-pages" id="pdf-pages"></div></div>' +
        '<div class="pdf-scroller" id="pdf-scroller" aria-hidden="true" hidden><div class="pdf-scroll-handle" id="pdf-scroll-handle"><span class="pdf-scroll-pill" id="pdf-scroll-pill">1 / 1</span><div class="pdf-scroll-thumb" id="pdf-scroll-thumb">' + IC.updown + '</div></div></div>' +
        '<button type="button" class="pdf-hlpop" id="pdf-hlpop" hidden>' + IC.highlight + '<span>Highlight</span></button>' +
      '</div>' +
      '<div class="pdf-toast" id="pdf-toast" role="status" aria-live="polite" hidden></div>' +
      '<div class="callout error" id="pdf-error" hidden></div>' +
    '</div>';
  }

  /* ======================================================================
     One viewer per opened document
     ====================================================================== */
  function run(key, doc, root, closeViewer, sess){
    root.innerHTML = template();
    var dead = false, cleanups = [];
    function on(target, ev, fn, opts){
      if(target.addEventListener){
        target.addEventListener(ev, fn, opts);
        cleanups.push(function(){ target.removeEventListener(ev, fn, opts); });
      }else if(target.addListener){          // very old MediaQueryList
        target.addListener(fn);
        cleanups.push(function(){ target.removeListener(fn); });
      }
    }

    var els = {};
    ['app','close','toolbar','prev','next','page','total','docTitle','zoomSlot','zoomGroup','zoomIn','zoomOut','zoomSelect',
     'findToggle','annotToggle','more','menu','zoomMenuSlot','first','last','rotateCw','rotateCcw','toolSelect','toolHand',
     'invert','fullscreen','download','clearAnnots',
     'annotbar','toolHighlight','toolDraw','toolText','toolErase','swatches','sizes','undo','redo','annotDone','hlpop',
     'findbar','findInput','findCase','findWord','findCount','findPrev','findNext','findClose',
     'progress','bar','status','body','sidebar','sidebarToggle','tabOutline','tabThumbs','panelOutline','panelThumbs',
     'backdrop','stage','pages','error','toast',
     'viewSingle','viewSpread','scroller','scrollHandle','scrollThumb','scrollPill'].forEach(function(n){
      els[n] = root.querySelector('#pdf-' + n.replace(/[A-Z]/g, function(c){ return '-' + c.toLowerCase(); }));
    });

    var fileUrl = 'docs/' + doc.file;
    els.docTitle.textContent = doc.title;
    els.download.href = fileUrl;
    els.download.setAttribute('download', doc.file);
    on(els.close, 'click', closeViewer);

    function showFallback(message){
      els.progress.hidden = true;
      els.body.hidden = true;
      els.findbar.hidden = true;
      els.annotbar.hidden = true;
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
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'js/vendor/pdfjs/pdf.worker.min.js?v=2026111501';

    /* ---------- state ---------- */
    var state = {
      pdf: null, count: 0,
      mode: 'page',             // 'page' (default) | 'width' | 'custom'
      spread: false,            // two-page view: pages sit two per row; state.cssW is always ONE page's width
      zoom: 1, rotation: 0,
      cssW: 600, ratio: 1.414,
      recs: [], current: 1,
      texts: {},                // page number -> { tc, strs, starts, joined } (cached text content)
      find: { query: '', matchCase: false, whole: false, results: [], byPage: {}, cur: -1, token: 0, pendingReveal: 0 },
      tool: 'select',           // select | hand | highlight | draw | text | erase
      lastAnnotTool: 'highlight',
      gesture: false            // true while pinch / wheel zoom is in progress (no re-render until it settles)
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
    function safeUrl(u){ return typeof u === 'string' && /^(https?:|mailto:|tel:)/i.test(u); }
    function isMobile(){ return window.matchMedia('(max-width:800px)').matches; }
    function isAnnot(t){ return ANNOT_TOOLS.indexOf(t) >= 0; }
    function focusStage(){ try{ els.stage.focus({ preventScroll: true }); }catch(e){} }
    var toastTimer = 0;
    function toast(msg){
      els.toast.textContent = msg;
      els.toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function(){ els.toast.hidden = true; }, 2600);
    }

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
      if(dead || state.gesture) return;
      if(rec.state !== 'idle' || rec.queued || !rec.visible) return;
      rec.queued = true;
      queue.push(rec);
      pump();
    }
    function pump(){
      if(dead || state.gesture) return;
      while(active < MAX_PARALLEL_RENDERS && queue.length){
        // nearest page to the reader first, so what you're looking at appears first
        var bi = 0, bd = Infinity, i;
        for(i = 0; i < queue.length; i++){
          var d = Math.abs(queue[i].num - state.current);
          if(d < bd){ bd = d; bi = i; }
        }
        var rec = queue.splice(bi, 1)[0];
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
        var task = page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: vp, background: '#ffffff' });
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
          if(isAnnot(state.tool) || hasAnn(rec.num)) ensureAnnot(rec);
          else if(rec.annot) layoutAnnot(rec);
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
        var rec = { num: i, el: el, state: 'idle', gen: 0, task: null, queued: false, visible: false, ratio: state.ratio, tl: null, annot: null };
        el._rec = rec;
        state.recs.push(rec);
      }
      applySizes();
      observe();
    }

    function applySizes(){
      var w = contentWidth();
      if(state.mode === 'page'){
        var r = (state.recs[state.current - 1] || { ratio: state.ratio }).ratio;
        // one page fills the height; in two-page view a whole row of two pages does
        var fit = state.spread ? (2 * contentHeight() / r + GAP) / w : contentHeight() / (w * r);
        state.zoom = Math.min(1, fit);
      }else if(state.mode === 'width'){
        state.zoom = 1;
      }
      var total = Math.round(w * state.zoom);
      state.cssW = state.spread ? Math.max(40, Math.floor((total - GAP) / 2)) : total;
      els.pages.style.width = (state.spread ? state.cssW * 2 + GAP : total) + 'px';
      els.pages.style.setProperty('--col', state.cssW + 'px');
      state.recs.forEach(function(rec){
        rec.el.style.height = Math.round(state.cssW * rec.ratio) + 'px';
        if(rec.annot) layoutAnnot(rec);
      });
      syncZoomUI();
    }

    /* Anchor = "which spot of which page is at this screen position". It survives
       any re-layout, so zoom / rotate / resize keep the reader exactly where they were. */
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
    function anchorAt(cx, cy){
      var recs = state.recs;
      if(!recs.length) return null;
      var sr = els.stage.getBoundingClientRect();
      var y = els.stage.scrollTop + (cy - sr.top);
      var lo = 0, hi = recs.length - 1;
      while(lo < hi){
        var mid = (lo + hi + 1) >> 1;
        if(recs[mid].el.offsetTop <= y) lo = mid; else hi = mid - 1;
      }
      var rec = recs[lo], pw = els.pages;
      return {
        num: lo + 1,
        fy: (y - rec.el.offsetTop) / (rec.el.offsetHeight || 1),
        fx: (els.stage.scrollLeft + (cx - sr.left) - pw.offsetLeft) / (pw.offsetWidth || 1)
      };
    }
    function placeAnchor(a, cx, cy){
      if(!a) return;
      var rec = state.recs[a.num - 1];
      if(!rec) return;
      var sr = els.stage.getBoundingClientRect();
      els.stage.scrollTop = rec.el.offsetTop + a.fy * rec.el.offsetHeight - (cy - sr.top);
      els.stage.scrollLeft = els.pages.offsetLeft + a.fx * els.pages.offsetWidth - (cx - sr.left);
    }

    /* Throw away stale layers and draw every on-screen page sharp at the current size. */
    function commitRender(){
      state.recs.forEach(function(rec){
        dropLayers(rec);
        // On-screen pages keep their old canvas (stretched by CSS) until the sharp one
        // replaces it; off-screen pages are released to free memory.
        if(rec.visible) cancel(rec); else release(rec);
      });
      state.recs.forEach(request);
      updateCurrent();
    }
    /* Re-layout (rotate / resize / fit modes) while keeping the reader on the same spot. */
    function relayout(anchor){
      anchor = anchor || anchorPoint();
      applySizes();
      commitRender();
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
      // at the very bottom the last page counts as current even if it is too short to reach the top
      if(els.stage.scrollTop + els.stage.clientHeight >= els.stage.scrollHeight - 2 && els.stage.scrollTop > 0) n = recs.length;
      if(state.spread){
        if(n % 2 === 0) n--;                                 // a row is named after its left page
        if(state.current === n + 1 && state.current <= recs.length) n = state.current;   // keep a right page the reader jumped to
      }
      if(n !== state.current){
        state.current = n;
        markThumb();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function(){ store(pageKey, String(state.current)); }, 400);
      }
      if(document.activeElement !== els.page) els.page.value = n;
      syncNav(n);
      updateScroller();
    }
    function syncNav(n){
      els.prev.disabled = n <= 1;
      els.next.disabled = (state.spread ? Math.min(n + 1, state.count) : n) >= state.count;
    }
    function pageStep(){ return state.spread ? 2 : 1; }
    on(els.stage, 'scroll', function(){
      pingScroller();
      if(!ticking){ ticking = true; window.requestAnimationFrame(updateCurrent); }
    }, { passive: true });

    function goTo(n){
      n = clamp(n | 0, 1, state.count);
      var rec = state.recs[n - 1];
      if(!rec) return;
      els.stage.scrollTop = rec.el.offsetTop - 8;
      state.current = n;
      els.page.value = n;
      syncNav(n);
      markThumb();
    }

    /* ---------- zoom ---------- */
    function syncZoomUI(){
      var v = state.mode === 'custom' ? String(Math.round(state.zoom * 100) / 100) : state.mode;
      var has = Array.prototype.some.call(els.zoomSelect.options, function(o){ return o.value === v && o.value !== 'custom'; });
      if(!has){
        var c = els.zoomSelect.querySelector('option[value="custom"]');
        c.textContent = Math.round(state.zoom * 100) + '%';
        v = 'custom';
      }
      if(els.zoomSelect.value !== v) els.zoomSelect.value = v;
      els.zoomOut.disabled = state.zoom <= MIN_ZOOM + 0.001;
      els.zoomIn.disabled = state.zoom >= MAX_ZOOM - 0.001;
    }

    /* While a zoom gesture runs we only resize the pages (the existing bitmaps are
       scaled by CSS, text layers hidden) — cheap, so it follows the fingers at full
       frame rate. When the gesture settles, every visible page is re-rendered sharp. */
    var settleTimer = 0, animRaf = 0;
    function beginGesture(){
      clearTimeout(settleTimer);
      if(!state.gesture){ state.gesture = true; els.app.classList.add('is-zooming'); }
    }
    function settle(delay){
      clearTimeout(settleTimer);
      settleTimer = setTimeout(function(){
        if(dead) return;
        state.gesture = false;
        els.app.classList.remove('is-zooming');
        commitRender();
      }, delay);
    }
    function zoomLive(z, a, cx, cy){
      beginGesture();
      state.mode = 'custom';
      state.zoom = clamp(z, MIN_ZOOM, MAX_ZOOM);
      applySizes();
      placeAnchor(a, cx, cy);
      updateCurrent();
    }
    function stageCenter(){
      var r = els.stage.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    function animateZoom(target, cx, cy, done){
      target = clamp(target, MIN_ZOOM, MAX_ZOOM);
      var from = state.zoom;
      if(Math.abs(target - from) < 0.001){ if(done) done(); return; }
      var a = anchorAt(cx, cy), t0 = performance.now(), dur = 170;
      cancelAnimationFrame(animRaf);
      (function tick(now){
        if(dead) return;
        var p = clamp((now - t0) / dur, 0, 1), e = 1 - Math.pow(1 - p, 3);
        zoomLive(from * Math.pow(target / from, e), a, cx, cy);   // geometric steps look even to the eye
        if(p < 1){ animRaf = requestAnimationFrame(tick); }
        else{ settle(0); if(done) done(); }
      })(t0);
    }
    function setMode(m){
      cancelAnimationFrame(animRaf);
      state.mode = m;
      relayout();
    }
    function stepZoom(dir){
      var z = state.zoom, next = null, i;
      if(dir > 0){ for(i = 0; i < STEPS.length; i++){ if(STEPS[i] > z * 1.001){ next = STEPS[i]; break; } } }
      else { for(i = STEPS.length - 1; i >= 0; i--){ if(STEPS[i] < z * 0.999){ next = STEPS[i]; break; } } }
      if(next !== null){ var c = stageCenter(); animateZoom(next, c.x, c.y); }
    }
    on(els.zoomIn, 'click', function(){ stepZoom(1); });
    on(els.zoomOut, 'click', function(){ stepZoom(-1); });
    on(els.zoomSelect, 'change', function(){
      var v = els.zoomSelect.value;
      if(v === 'width' || v === 'page') setMode(v);
      else if(v !== 'custom'){ var c = stageCenter(); animateZoom(parseFloat(v), c.x, c.y); }
      // Give the choice back: the dropdown must not stay highlighted/focused after picking.
      els.zoomSelect.blur();
      focusStage();
      if(mq.matches) closeMenu();
    });

    /* ---------- rotate ---------- */
    function rotate(delta){
      cancelAnimationFrame(animRaf);
      state.rotation = (state.rotation + delta + 360) % 360;
      state.ratio = 1 / state.ratio;
      state.recs.forEach(function(rec){ rec.ratio = 1 / rec.ratio; });
      resetThumbs();
      closeMenu();
      relayout();
    }
    on(els.rotateCw, 'click', function(){ rotate(90); });
    on(els.rotateCcw, 'click', function(){ rotate(-90); });
    on(els.first, 'click', function(){ closeMenu(); goTo(1); focusStage(); });
    on(els.last, 'click', function(){ closeMenu(); goTo(state.count); focusStage(); });

    /* Ctrl/Cmd + wheel (also trackpad pinch) zooms the document around the cursor. */
    var wheelAcc = 0, wheelRaf = 0, wheelPt = null;
    on(els.stage, 'wheel', function(e){
      if(!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      wheelAcc += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      wheelPt = { x: e.clientX, y: e.clientY };
      if(wheelRaf) return;
      wheelRaf = window.requestAnimationFrame(function(){
        wheelRaf = 0;
        var f = Math.pow(1.0025, -wheelAcc);
        wheelAcc = 0;
        cancelAnimationFrame(animRaf);
        zoomLive(state.zoom * f, anchorAt(wheelPt.x, wheelPt.y), wheelPt.x, wheelPt.y);
        settle(180);
      });
    }, { passive: false });

    /* Two-finger pinch: the spot between your fingers stays under them (and follows
       them if you drag), the page re-renders sharp when you let go. */
    var pinch = null;
    function mid2(t){ return { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 }; }
    function dist(t){ var dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY; return Math.sqrt(dx * dx + dy * dy); }
    function pinchFrame(){
      if(!pinch) return;
      pinch.raf = 0;
      var l = pinch.last;
      if(l) zoomLive(l.z, pinch.a, l.m.x, l.m.y);
    }
    var tap0 = null, lastTap = null;
    on(els.stage, 'touchstart', function(e){
      if(e.touches.length === 2){
        cancelStroke();
        cancelAnimationFrame(animRaf);
        tap0 = null; lastTap = null;
        var m = mid2(e.touches);
        pinch = { d0: dist(e.touches) || 1, z0: state.zoom, a: anchorAt(m.x, m.y), raf: 0, last: null };
        beginGesture();
      }else if(e.touches.length === 1){
        tap0 = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
      }else{ tap0 = null; }
    }, { passive: true });
    on(els.stage, 'touchmove', function(e){
      if(tap0 && e.touches.length === 1 && Math.abs(e.touches[0].clientX - tap0.x) + Math.abs(e.touches[0].clientY - tap0.y) > 12) tap0 = null;
      if(!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      pinch.last = { z: clamp(pinch.z0 * dist(e.touches) / pinch.d0, MIN_ZOOM, MAX_ZOOM), m: mid2(e.touches) };
      if(!pinch.raf) pinch.raf = window.requestAnimationFrame(pinchFrame);
    }, { passive: false });
    function endPinch(e){
      if(!pinch || (e.touches && e.touches.length >= 2)) return;
      if(pinch.raf){ cancelAnimationFrame(pinch.raf); pinchFrame(); }
      pinch = null;
      settle(60);
    }
    on(els.stage, 'touchend', function(e){
      endPinch(e);
      // double-tap: zoom in on that spot, or back to fit width
      if(!tap0 || e.touches.length || e.changedTouches.length !== 1) return;
      if(state.tool !== 'select' && state.tool !== 'hand') return;
      var t = e.changedTouches[0], now = Date.now();
      if(now - tap0.t > 300 || (e.target.closest && e.target.closest('.pdf-link'))){ tap0 = null; return; }
      if(lastTap && now - lastTap.t < 320 && Math.abs(t.clientX - lastTap.x) + Math.abs(t.clientY - lastTap.y) < 40){
        e.preventDefault();
        lastTap = null; tap0 = null;
        try{ window.getSelection().removeAllRanges(); }catch(err){}
        if(state.zoom < 1.2) animateZoom(2.2, t.clientX, t.clientY);
        else animateZoom(1, t.clientX, t.clientY, function(){ state.mode = 'width'; syncZoomUI(); });
      }else{
        lastTap = { x: t.clientX, y: t.clientY, t: now };
      }
      tap0 = null;
    }, { passive: false });
    on(els.stage, 'touchcancel', endPinch, { passive: true });

    /* ---------- hand tool (mouse drag to pan; touch already pans natively) ---------- */
    var drag = null, suppressClick = false;
    on(els.stage, 'pointerdown', function(e){
      if(state.tool !== 'hand' || e.pointerType === 'touch' || e.button !== 0) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, l: els.stage.scrollLeft, t: els.stage.scrollTop, moved: false };
      try{ els.stage.setPointerCapture(e.pointerId); }catch(err){}
      els.stage.classList.add('is-grabbing');
      e.preventDefault();
    });
    on(els.stage, 'pointermove', function(e){
      if(!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if(Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      els.stage.scrollLeft = drag.l - dx;
      els.stage.scrollTop = drag.t - dy;
    });
    function endDrag(e){
      if(!drag || e.pointerId !== drag.id) return;
      suppressClick = drag.moved;
      drag = null;
      els.stage.classList.remove('is-grabbing');
      if(suppressClick) setTimeout(function(){ suppressClick = false; }, 0);
    }
    on(els.stage, 'pointerup', endDrag);
    on(els.stage, 'pointercancel', endDrag);
    on(els.stage, 'click', function(e){ if(suppressClick){ e.preventDefault(); e.stopPropagation(); } }, true);

    /* ---------- page nav ---------- */
    on(els.prev, 'click', function(){ goTo(state.current - pageStep()); });
    on(els.next, 'click', function(){ goTo(state.current + pageStep()); });
    on(els.page, 'change', function(){ goTo(parseInt(els.page.value, 10) || 1); });
    on(els.page, 'keydown', function(e){
      if(e.key === 'Enter'){ goTo(parseInt(els.page.value, 10) || 1); els.page.blur(); focusStage(); }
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

    /* ---------- sidebar: contents + thumbnails (Firefox-style) ---------- */
    var outlineBuilt = false, thumbsBuilt = false, thumbObs = null, thumbFar = null, thumbQueue = [], thumbBusy = false, thumbTimer = 0;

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
    function setTab(which, remember){
      var thumbs = which === 'thumbs';
      els.tabOutline.classList.toggle('active', !thumbs);
      els.tabThumbs.classList.toggle('active', thumbs);
      els.tabOutline.setAttribute('aria-selected', thumbs ? 'false' : 'true');
      els.tabThumbs.setAttribute('aria-selected', thumbs ? 'true' : 'false');
      els.panelOutline.hidden = thumbs;
      els.panelThumbs.hidden = !thumbs;
      if(remember) store('mca-pdf-tab', which);
      if(thumbs && !els.sidebar.hidden) buildThumbs();
    }
    on(els.sidebarToggle, 'click', function(){ setSidebar(els.sidebar.hidden); });
    on(els.backdrop, 'click', function(){ setSidebar(false); });
    on(els.tabOutline, 'click', function(){ setTab('outline', true); });
    on(els.tabThumbs, 'click', function(){ setTab('thumbs', true); });
    on(els.panelThumbs, 'click', function(e){
      var b = e.target.closest ? e.target.closest('.pdf-thumb') : null;
      if(!b) return;
      goTo(parseInt(b.getAttribute('data-page'), 10));
      if(isMobile()) setSidebar(false);
    });

    /* The contents come from data/pdf-toc.json (built from each PDF's printed contents page by
       scripts/pdf-toc.py): these PDFs have no usable bookmarks of their own. Only if that file has
       no entry for this document (or can't be loaded) do we fall back to the PDF's own outline. */
    function loadCuratedToc(){
      if(!window.fetch) return Promise.resolve(null);
      return fetch('data/pdf-toc.json').then(function(r){
        return r.ok ? r.json() : null;
      }).then(function(all){
        var list = all && Object.prototype.hasOwnProperty.call(all, key) ? all[key] : null;
        return Array.isArray(list) && list.length ? normToc(list) : null;
      }).catch(function(){ return null; });
    }
    function normToc(list){
      return list.map(function(n){
        var o = { title: n.t, code: n.c || '', page: Math.min(Math.max(1, n.p | 0), state.count) };
        if(n.k && n.k.length) o.items = normToc(n.k);
        return o;
      });
    }
    function buildOutline(){
      outlineBuilt = true;
      els.panelOutline.textContent = 'Loading\u2026';
      loadCuratedToc().then(function(toc){
        if(toc) return { items: toc, curated: true };
        return state.pdf.getOutline().then(function(items){ return { items: items, curated: false }; });
      }).then(function(res){
        els.panelOutline.textContent = '';
        if(!res.items || !res.items.length){
          var p = document.createElement('p');
          p.className = 'pdf-side-empty';
          p.textContent = 'This document has no table of contents. Use the Pages tab or search instead.';
          els.panelOutline.appendChild(p);
          if(store('mca-pdf-tab') === null) setTab('thumbs', false);   // nothing to show here, so open Pages
          return;
        }
        els.panelOutline.appendChild(outlineList(res.items, res.curated, true));
      }).catch(function(){
        els.panelOutline.textContent = 'Contents unavailable.';
      });
    }
    // curated: show everything open (the list is short and is the whole point); top: styles the first level
    function outlineList(items, open, top){
      var ul = document.createElement('ul');
      ul.className = 'pdf-ol' + (top ? ' pdf-ol-top' : '');
      items.forEach(function(it){
        var li = document.createElement('li');
        var row = document.createElement('div');
        row.className = 'pdf-ol-row';
        var kids = it.items && it.items.length ? outlineList(it.items, open, false) : null;
        if(kids){
          kids.hidden = !open;
          var t = document.createElement('button');
          t.type = 'button'; t.className = 'pdf-ol-toggle'; t.setAttribute('aria-expanded', open ? 'true' : 'false');
          t.setAttribute('aria-label', 'Expand or collapse section');
          t.textContent = open ? '\u25BE' : '\u25B8';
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
        if(it.code){
          var cs = document.createElement('span'); cs.className = 'pdf-ol-code'; cs.textContent = it.code;
          b.appendChild(cs);
        }
        b.appendChild(document.createTextNode(it.title || '(untitled)'));
        b.addEventListener('click', function(){
          if(it.page){ goTo(it.page); if(isMobile()) setSidebar(false); }
          else if(it.dest) goDest(it.dest);
          else if(safeUrl(it.url)) window.open(it.url, '_blank', 'noopener,noreferrer');
        });
        row.appendChild(b);
        li.appendChild(row);
        if(kids) li.appendChild(kids);
        ul.appendChild(li);
      });
      return ul;
    }

    /* Thumbnails: a fixed-size box per page (so nothing overlaps or jumps), the
       picture drawn into it only when it scrolls into view, freed again when far away. */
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
        box.style.height = Math.round(THUMB_W * rec.ratio) + 'px';
        var lab = document.createElement('span');
        lab.className = 'pdf-thumb-n';
        lab.textContent = rec.num;
        b.appendChild(box); b.appendChild(lab);
        frag.appendChild(b);
      });
      els.panelThumbs.appendChild(frag);
      if('IntersectionObserver' in window){
        thumbObs = new IntersectionObserver(function(entries){
          entries.forEach(function(e){
            if(e.isIntersecting && !e.target._done){ e.target._done = true; thumbQueue.push(e.target); }
          });
          pumpThumbs();
        }, { root: els.sidebar, rootMargin: '150px 0px' });
        thumbFar = new IntersectionObserver(function(entries){
          entries.forEach(function(e){
            var t = e.target;
            if(e.isIntersecting || !t._done) return;
            t._done = false;
            var qi = thumbQueue.indexOf(t);
            if(qi >= 0) thumbQueue.splice(qi, 1);
            var c = t.querySelector('canvas');
            if(c){ c.width = 0; c.height = 0; c.remove(); }
          });
        }, { root: els.sidebar, rootMargin: '1500px 0px' });
        Array.prototype.forEach.call(els.panelThumbs.children, function(c){ thumbObs.observe(c); thumbFar.observe(c); });
      }
      markThumb();
    }
    function resetThumbs(){
      if(!thumbsBuilt) return;
      thumbsBuilt = false; thumbQueue = [];
      clearTimeout(thumbTimer);
      [thumbObs, thumbFar].forEach(function(o){ if(o) o.disconnect(); });
      els.panelThumbs.textContent = '';
      if(!els.sidebar.hidden && !els.panelThumbs.hidden) buildThumbs();
    }
    function pumpThumbs(){
      if(dead || thumbBusy || !thumbQueue.length) return;
      // Page rendering always goes first; thumbnails fill in while the reader is idle.
      if(active || queue.length || state.gesture){
        clearTimeout(thumbTimer);
        thumbTimer = setTimeout(pumpThumbs, 120);
        return;
      }
      var bi = 0, bd = Infinity;
      thumbQueue.forEach(function(t, i){
        var d = Math.abs(parseInt(t.getAttribute('data-page'), 10) - state.current);
        if(d < bd){ bd = d; bi = i; }
      });
      var btn = thumbQueue.splice(bi, 1)[0];
      thumbBusy = true;
      var n = parseInt(btn.getAttribute('data-page'), 10);
      state.pdf.getPage(n).then(function(page){
        var rot = (page.rotate + state.rotation) % 360;
        var base = page.getViewport({ scale: 1, rotation: rot });
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var vp = page.getViewport({ scale: THUMB_W * dpr / base.width, rotation: rot });
        var c = document.createElement('canvas');
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
        return page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, background: '#ffffff' }).promise.then(function(){
          page.cleanup();
          if(dead || !btn._done) return;
          var box = btn.firstChild;
          box.style.height = Math.round(THUMB_W * base.height / base.width) + 'px';
          var old = box.querySelector('canvas');
          if(old) old.remove();
          box.appendChild(c);
        });
      }).catch(function(){}).then(function(){ thumbBusy = false; pumpThumbs(); });
    }
    function markThumb(){
      if(!thumbsBuilt) return;
      var cur = els.panelThumbs.querySelector('.pdf-thumb.current');
      if(cur){ cur.classList.remove('current'); cur.removeAttribute('aria-current'); }
      var el = els.panelThumbs.children[state.current - 1];
      if(!el) return;
      el.classList.add('current');
      el.setAttribute('aria-current', 'page');
      if(!els.sidebar.hidden && !els.panelThumbs.hidden){
        var tabsH = els.sidebar.querySelector('.pdf-side-tabs').offsetHeight;
        var top = el.offsetTop, bottom = top + el.offsetHeight, st = els.sidebar.scrollTop, vh = els.sidebar.clientHeight;
        if(top < st + tabsH || bottom > st + vh){
          els.sidebar.scrollTop = Math.max(0, top - tabsH - Math.max(0, (vh - tabsH - el.offsetHeight) / 2));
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
        if(dead || token !== f.token) return;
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
      syncLastSize();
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
      syncLastSize();
      els.findToggle.setAttribute('aria-expanded', 'false');
      els.findToggle.classList.remove('on');
      state.find.token++;
      state.find.results = []; state.find.byPage = {}; state.find.cur = -1; state.find.query = '';
      repaintAll();
      setFindCount('');
      focusStage();
    }
    function onFindInput(now){
      clearTimeout(findTimer);
      var go = function(){
        state.find.query = els.findInput.value;
        runFind();
      };
      if(now === true) go(); else findTimer = setTimeout(go, 220);
    }
    on(els.findToggle, 'click', function(){ if(els.findbar.hidden) openFind(); else closeFind(); });
    on(els.findClose, 'click', closeFind);
    on(els.findInput, 'input', function(){ onFindInput(); });
    on(els.findInput, 'keydown', function(e){
      if(e.key === 'Enter'){
        e.preventDefault();
        if(els.findInput.value !== state.find.query){ onFindInput(true); } else findStep(e.shiftKey ? -1 : 1);
      }
    });
    on(els.findNext, 'click', function(){ findStep(1); });
    on(els.findPrev, 'click', function(){ findStep(-1); });
    [['findCase', 'matchCase'], ['findWord', 'whole']].forEach(function(p){
      on(els[p[0]], 'click', function(){
        var onn = els[p[0]].getAttribute('aria-pressed') !== 'true';
        els[p[0]].setAttribute('aria-pressed', onn ? 'true' : 'false');
        state.find[p[1]] = onn;
        if(els.findInput.value) onFindInput(true);
      });
    });

    /* ======================================================================
       Annotations: highlight / draw / text / eraser.
       Stored per document in this browser (localStorage), in page-relative
       units (x: 0..1 of the page width, y: same unit), so they follow zoom and
       rotation. They are an overlay; the PDF file itself is never modified.
       ====================================================================== */
    var A = {
      data: {}, undo: [], redo: [], nextId: 1, size: 1,
      color: { highlight: PALETTE.highlight[0], draw: PALETTE.draw[0], text: PALETTE.text[0] }
    };
    var annKey = 'mca-pdf-annots:' + key, annTimer = 0;

    function num(v, d){ v = +v; return isFinite(v) ? v : d; }
    function sanitize(a){
      if(!a || typeof a !== 'object' || typeof a.c !== 'string' || !COLOR_RE.test(a.c)) return null;
      var id = A.nextId++;
      if(a.t === 'h' && Array.isArray(a.r)){
        var rs = a.r.slice(0, 400).map(function(r){
          return Array.isArray(r) && r.length === 4 ? r.map(function(x){ return r4(num(x, 0)); }) : null;
        }).filter(Boolean);
        return rs.length ? { id: id, t: 'h', c: a.c, r: rs, k: 1 } : null;
      }
      if(a.t === 'i' && Array.isArray(a.p) && a.p.length >= 2){
        var p = a.p.slice(0, 20000).map(function(x){ return r4(num(x, 0)); });
        if(p.length % 2) p.pop();
        return { id: id, t: 'i', c: a.c, w: clamp(num(a.w, INK_W[1]), 0.001, 0.03), p: p, k: 1 };
      }
      if(a.t === 't' && typeof a.v === 'string'){
        return { id: id, t: 't', c: a.c, s: clamp(num(a.s, TEXT_S[1]), 0.008, 0.08), x: r4(num(a.x, 0)), y: r4(num(a.y, 0)), v: a.v.slice(0, 2000), k: 1 };
      }
      return null;
    }
    (function loadAnnots(){
      var raw = store(annKey), o;
      if(!raw) return;
      try{ o = JSON.parse(raw); }catch(e){ return; }
      if(!o || o.v !== 1 || !o.pages || typeof o.pages !== 'object') return;
      Object.keys(o.pages).forEach(function(n){
        var list = o.pages[n];
        if(!Array.isArray(list)) return;
        var clean = list.map(sanitize).filter(Boolean);
        if(clean.length) A.data[n] = clean;
      });
    })();

    function cleanAnn(a){
      if(a.t === 'h') return { t: 'h', c: a.c, r: a.r };
      if(a.t === 'i') return { t: 'i', c: a.c, w: a.w, p: a.p };
      return { t: 't', c: a.c, s: a.s, x: a.x, y: a.y, v: a.v };
    }
    function scheduleSave(){ clearTimeout(annTimer); annTimer = setTimeout(saveAnnots, 500); }
    function saveAnnots(){
      clearTimeout(annTimer); annTimer = 0;
      var pages = {}, any = false;
      Object.keys(A.data).forEach(function(n){
        var l = A.data[n].filter(function(a){ return a.t !== 't' || a.v.trim(); }).map(cleanAnn);
        if(l.length){ pages[n] = l; any = true; }
      });
      try{
        if(any){
          var s = JSON.stringify({ v: 1, pages: pages });
          if(s.length > 2.5e6) throw new Error('too big');
          localStorage.setItem(annKey, s);
        }else{
          localStorage.removeItem(annKey);
        }
      }catch(e){ toast('Couldn\u2019t save annotations on this device (storage is full).'); }
    }

    function hasAnn(n){ var l = A.data[n]; return !!(l && l.length); }
    function annList(n){ return A.data[n] || (A.data[n] = []); }
    function pageBaseH(rec){ return state.rotation % 180 === 0 ? rec.ratio : 1 / rec.ratio; }
    function svgEl(name, attrs){
      var e = document.createElementNS(NS, name);
      for(var k in attrs) e.setAttribute(k, attrs[k]);
      return e;
    }
    function pathD(p){
      var n = p.length / 2;
      if(n === 1) return 'M' + p[0] + ' ' + p[1] + 'l0.0001 0';
      var d = 'M' + p[0] + ' ' + p[1];
      if(n === 2) return d + 'L' + p[2] + ' ' + p[3];
      for(var i = 1; i < n - 1; i++){
        d += 'Q' + p[2 * i] + ' ' + p[2 * i + 1] + ' ' + r4((p[2 * i] + p[2 * i + 2]) / 2) + ' ' + r4((p[2 * i + 1] + p[2 * i + 3]) / 2);
      }
      return d + 'L' + p[2 * n - 2] + ' ' + p[2 * n - 1];
    }

    /* The overlay is laid out in the page's own (unrotated) orientation and turned
       into place with a CSS transform, so rotating the document never touches the data. */
    function ensureAnnot(rec){
      if(rec.annot) return rec.annot;
      var el = document.createElement('div');
      el.className = 'pdf-annot';
      var svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('aria-hidden', 'true');
      el.appendChild(svg);
      rec.el.appendChild(el);
      rec.annot = { el: el, svg: svg, H: -1 };
      layoutAnnot(rec);
      return rec.annot;
    }
    function layoutAnnot(rec){
      var a = rec.annot;
      if(!a) return;
      var rot = state.rotation, swap = rot % 180 !== 0;
      var cssW = state.cssW, cssH = Math.round(cssW * rec.ratio);
      var W0 = swap ? cssH : cssW, H0 = swap ? cssW : cssH;
      var st = a.el.style;
      st.width = W0 + 'px';
      st.height = H0 + 'px';
      st.setProperty('--pw', W0 + 'px');
      st.transform = rot === 0 ? '' :
        rot === 90 ? 'translate(' + cssW + 'px,0) rotate(90deg)' :
        rot === 180 ? 'translate(' + cssW + 'px,' + cssH + 'px) rotate(180deg)' :
        'translate(0,' + cssH + 'px) rotate(270deg)';
      var H = pageBaseH(rec);
      if(Math.abs(H - a.H) > 1e-6){ a.H = H; drawAnnot(rec); }
    }
    function applyAnnotMode(rec){
      if(!rec.annot) return;
      var edit = state.tool === 'text' ? 'true' : 'false';
      var tas = rec.annot.el.querySelectorAll('.pdf-ta');
      for(var i = 0; i < tas.length; i++) tas[i].setAttribute('contenteditable', edit);
    }
    function drawAnnot(rec){
      var a = rec.annot;
      if(!a) return;
      a.svg.setAttribute('viewBox', '0 0 1 ' + r4(a.H));
      a.svg.textContent = '';
      var old = a.el.querySelectorAll('.pdf-ta');
      for(var i = 0; i < old.length; i++) old[i].remove();
      (A.data[rec.num] || []).forEach(function(an){ renderOne(rec, an); });
      applyAnnotMode(rec);
    }
    function renderOne(rec, an){
      var a = rec.annot;
      if(an.t === 'h'){
        var g = svgEl('g', { 'class': 'hl', 'data-id': an.id, fill: an.c });
        an.r.forEach(function(r){ g.appendChild(svgEl('rect', { x: r[0], y: r[1], width: r[2], height: r[3], rx: r4(r[3] * 0.12) })); });
        a.svg.appendChild(g);
      }else if(an.t === 'i'){
        var gi = svgEl('g', { 'class': 'ink', 'data-id': an.id, fill: 'none' });
        var d = pathD(an.p);
        gi.appendChild(svgEl('path', { d: d, stroke: an.c, 'stroke-width': an.w }));
        gi.appendChild(svgEl('path', { d: d, stroke: 'transparent', 'stroke-width': Math.max(an.w, 0.014), 'class': 'hit' }));
        a.svg.appendChild(gi);
      }else{
        var ta = document.createElement('div');
        ta.className = 'pdf-ta';
        ta.setAttribute('data-id', an.id);
        ta.setAttribute('role', 'textbox');
        ta.setAttribute('aria-label', 'Text annotation');
        ta.style.left = r4(an.x * 100) + '%';
        ta.style.top = r4(an.y / a.H * 100) + '%';
        ta.style.maxWidth = Math.max(5, (1 - an.x) * 100) + '%';
        ta.style.color = an.c;
        ta.style.setProperty('--fs', an.s);
        ta.textContent = an.v;
        a.el.appendChild(ta);
      }
    }
    function redrawPage(n){
      var rec = state.recs[n - 1];
      if(!rec) return;
      if(rec.annot) drawAnnot(rec);
      else if(hasAnn(n) && rec.state === 'done') ensureAnnot(rec);
    }

    /* client (screen) coordinates -> page units, undoing the document rotation */
    function toPage(rec, cx, cy){
      var r = rec.el.getBoundingClientRect();
      var px = (cx - r.left) / (r.width || 1), py = (cy - r.top) / (r.height || 1), u, v;
      switch(state.rotation){
        case 90:  u = py;     v = 1 - px; break;
        case 180: u = 1 - px; v = 1 - py; break;
        case 270: u = 1 - py; v = px;     break;
        default:  u = px;     v = py;
      }
      return { x: u, y: v * pageBaseH(rec) };
    }

    /* ---------- undo / redo ---------- */
    function syncUndoUI(){ els.undo.disabled = !A.undo.length; els.redo.disabled = !A.redo.length; }
    function pushUndo(op){
      A.undo.push(op);
      if(A.undo.length > 100) A.undo.shift();
      A.redo.length = 0;
      syncUndoUI();
    }
    function applyOp(op, inverse){
      var add = (op.op === 'add') !== !!inverse, pages = {};
      op.items.forEach(function(it){
        var list = annList(it.n), idx = list.indexOf(it.an);
        if(add){ if(idx < 0) list.push(it.an); }
        else if(idx >= 0) list.splice(idx, 1);
        pages[it.n] = 1;
      });
      Object.keys(pages).forEach(function(n){ redrawPage(+n); });
      scheduleSave();
    }
    function undo(){ var op = A.undo.pop(); if(!op) return; applyOp(op, true); A.redo.push(op); syncUndoUI(); }
    function redo(){ var op = A.redo.pop(); if(!op) return; applyOp(op, false); A.undo.push(op); syncUndoUI(); }
    on(els.undo, 'click', undo);
    on(els.redo, 'click', redo);

    /* ---------- draw ---------- */
    var stroke = null;
    function cancelStroke(){
      if(!stroke) return;
      cancelAnimationFrame(stroke.raf);
      if(stroke.path.parentNode) stroke.path.remove();
      stroke = null;
    }
    on(els.pages, 'pointerdown', function(e){
      if(state.tool !== 'draw' || e.button > 0 || !e.isPrimary) return;
      var pe = e.target.closest ? e.target.closest('.pdf-page') : null;
      if(!pe || !pe._rec || !pe._rec.annot) return;
      var rec = pe._rec, pt = toPage(rec, e.clientX, e.clientY);
      var an = { id: A.nextId++, t: 'i', c: A.color.draw, w: INK_W[A.size], p: [r4(pt.x), r4(pt.y)], k: 1 };
      var path = svgEl('path', { d: pathD(an.p), stroke: an.c, 'stroke-width': an.w, fill: 'none', 'class': 'live' });
      rec.annot.svg.appendChild(path);
      stroke = { rec: rec, an: an, path: path, id: e.pointerId, raf: 0 };
      try{ rec.annot.el.setPointerCapture(e.pointerId); }catch(err){}
      e.preventDefault();
    });
    on(els.pages, 'pointermove', function(e){
      if(!stroke || e.pointerId !== stroke.id) return;
      var evs = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      if(!evs || !evs.length) evs = [e];
      var p = stroke.an.p;
      evs.forEach(function(ev){
        var pt = toPage(stroke.rec, ev.clientX, ev.clientY), x = r4(pt.x), y = r4(pt.y);
        if(Math.abs(x - p[p.length - 2]) + Math.abs(y - p[p.length - 1]) >= 0.0012) p.push(x, y);
      });
      if(!stroke.raf) stroke.raf = requestAnimationFrame(function(){
        if(!stroke) return;
        stroke.raf = 0;
        stroke.path.setAttribute('d', pathD(stroke.an.p));
      });
    });
    on(els.pages, 'pointerup', function(e){
      if(!stroke || e.pointerId !== stroke.id) return;
      var s = stroke;
      stroke = null;
      cancelAnimationFrame(s.raf);
      annList(s.rec.num).push(s.an);
      pushUndo({ op: 'add', items: [{ n: s.rec.num, an: s.an }] });
      s.path.remove();
      drawAnnot(s.rec);
      scheduleSave();
    });
    on(els.pages, 'pointercancel', function(e){ if(stroke && e.pointerId === stroke.id) cancelStroke(); });

    /* ---------- text + eraser ---------- */
    function findAnn(node){
      var g = node.closest ? node.closest('[data-id]') : null;
      var pe = node.closest ? node.closest('.pdf-page') : null;
      if(!g || !pe || !pe._rec) return null;
      var id = parseInt(g.getAttribute('data-id'), 10), list = A.data[pe._rec.num] || [];
      for(var i = 0; i < list.length; i++){
        if(list[i].id === id) return { an: list[i], n: pe._rec.num, rec: pe._rec, node: g };
      }
      return null;
    }
    function addText(rec, cx, cy){
      var pt = toPage(rec, cx, cy), s = TEXT_S[A.size];
      var an = { id: A.nextId++, t: 't', c: A.color.text, s: s, x: r4(clamp(pt.x, 0, 0.92)), y: r4(Math.max(0, pt.y - s * 0.7)), v: '', k: 0 };
      annList(rec.num).push(an);
      drawAnnot(rec);
      var ta = rec.annot.el.querySelector('.pdf-ta[data-id="' + an.id + '"]');
      if(ta) ta.focus();
    }
    function eraseNode(node){
      var f = findAnn(node);
      if(!f) return;
      var list = A.data[f.n];
      list.splice(list.indexOf(f.an), 1);
      pushUndo({ op: 'del', items: [{ n: f.n, an: f.an }] });
      drawAnnot(f.rec);
      scheduleSave();
    }
    on(els.pages, 'click', function(e){
      var t = state.tool;
      if(t === 'erase'){
        var g = e.target.closest ? e.target.closest('[data-id]') : null;
        if(g) eraseNode(g);
      }else if(t === 'text'){
        if(e.target.closest && e.target.closest('.pdf-ta')) return;
        var pe = e.target.closest ? e.target.closest('.pdf-page') : null;
        if(pe && pe._rec && pe._rec.annot) addText(pe._rec, e.clientX, e.clientY);
      }
    });
    function readTa(ta){
      var t = (ta.innerText || ta.textContent || '').replace(/\n+$/, '');
      return t.length > 2000 ? t.slice(0, 2000) : t;
    }
    on(els.pages, 'input', function(e){
      var ta = e.target.closest ? e.target.closest('.pdf-ta') : null;
      var f = ta && findAnn(ta);
      if(!f) return;
      f.an.v = readTa(ta);
      scheduleSave();
    });
    on(els.pages, 'focusout', function(e){
      var ta = e.target.closest ? e.target.closest('.pdf-ta') : null;
      var f = ta && findAnn(ta);
      if(!f) return;
      if(!f.an.v.trim()){            // an empty box is not an annotation
        var l = A.data[f.n];
        l.splice(l.indexOf(f.an), 1);
        ta.remove();
        scheduleSave();
        return;
      }
      if(!f.an.k){ f.an.k = 1; pushUndo({ op: 'add', items: [{ n: f.n, an: f.an }] }); }
    });
    on(els.pages, 'paste', function(e){
      var ta = e.target.closest ? e.target.closest('.pdf-ta') : null;
      if(!ta) return;
      e.preventDefault();
      var t = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, t);
    });
    on(els.pages, 'keydown', function(e){
      if(e.key === 'Escape' && e.target.closest && e.target.closest('.pdf-ta')){ e.stopPropagation(); e.target.blur(); }
    });

    /* ---------- highlight (from a text selection) ---------- */
    function mergeRects(list){
      var out = [];
      list.forEach(function(r){
        for(var i = 0; i < out.length; i++){
          var p = out[i], h = Math.min(p.bottom - p.top, r.height);
          var overlap = Math.min(p.bottom, r.bottom) - Math.max(p.top, r.top);
          if(overlap > h * 0.6 && r.left <= p.right + h * 0.6 && r.right >= p.left - h * 0.6){
            p.left = Math.min(p.left, r.left); p.right = Math.max(p.right, r.right);
            p.top = Math.min(p.top, r.top); p.bottom = Math.max(p.bottom, r.bottom);
            return;
          }
        }
        out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      });
      return out;
    }
    function gatherSelection(){
      var sel = window.getSelection();
      if(!sel || sel.isCollapsed || !sel.rangeCount) return null;
      var boxes = [];
      state.recs.forEach(function(rec){
        if(rec.visible && rec.tl) boxes.push({ rec: rec, b: rec.el.getBoundingClientRect() });
      });
      var by = {};
      for(var i = 0; i < sel.rangeCount; i++){
        var range = sel.getRangeAt(i);
        if(!els.pages.contains(range.commonAncestorContainer)) continue;
        var rs = range.getClientRects();
        for(var j = 0; j < rs.length; j++){
          var r = rs[j];
          if(r.width < 1 || r.height < 1) continue;
          var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          for(var k = 0; k < boxes.length; k++){
            var b = boxes[k].b;
            if(cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom){
              // skip whole-container rects; real text lines are a few percent of the page height
              if(r.height <= b.height * 0.08) (by[boxes[k].rec.num] = by[boxes[k].rec.num] || []).push(r);
              break;
            }
          }
        }
      }
      var pages = {}, last = null, any = false;
      Object.keys(by).forEach(function(n){
        pages[n] = mergeRects(by[n]);
        last = pages[n][pages[n].length - 1];
        any = true;
      });
      return any ? { pages: pages, last: last } : null;
    }
    function commitHighlight(){
      var g = gatherSelection();
      if(!g) return;
      var items = [];
      Object.keys(g.pages).forEach(function(n){
        var rec = state.recs[n - 1];
        if(!rec) return;
        var rs = g.pages[n].map(function(r){
          var p1 = toPage(rec, r.left, r.top), p2 = toPage(rec, r.right, r.bottom);
          return [r4(Math.min(p1.x, p2.x)), r4(Math.min(p1.y, p2.y)), r4(Math.abs(p2.x - p1.x)), r4(Math.abs(p2.y - p1.y))];
        });
        var an = { id: A.nextId++, t: 'h', c: A.color.highlight, r: rs, k: 1 };
        annList(+n).push(an);
        items.push({ n: +n, an: an });
      });
      if(!items.length) return;
      pushUndo({ op: 'add', items: items });
      items.forEach(function(it){ if(!state.recs[it.n - 1].annot) ensureAnnot(state.recs[it.n - 1]); redrawPage(it.n); });
      try{ window.getSelection().removeAllRanges(); }catch(e){}
      hidePop();
      scheduleSave();
    }
    function hidePop(){ els.hlpop.hidden = true; }
    function updatePop(){
      var g = gatherSelection();
      if(!g){ hidePop(); return; }
      var br = els.body.getBoundingClientRect(), lr = g.last;
      els.hlpop.hidden = false;
      var w = els.hlpop.offsetWidth || 110;
      var top = lr.bottom - br.top + 10;
      if(top + 44 > br.height) top = lr.top - br.top - 48;
      els.hlpop.style.left = clamp(lr.left - br.left, 8, Math.max(8, br.width - w - 8)) + 'px';
      els.hlpop.style.top = Math.max(4, top) + 'px';
    }
    var lastPtr = 'mouse', selTimer = 0;
    on(els.stage, 'pointerdown', function(e){ lastPtr = e.pointerType; }, { capture: true, passive: true });
    on(els.stage, 'pointerup', function(e){
      // mouse / pen: highlight as soon as the selection is made; touch: tap the floating button
      if(state.tool === 'highlight' && e.pointerType !== 'touch') setTimeout(commitHighlight, 0);
    });
    on(document, 'selectionchange', function(){
      if(state.tool !== 'highlight' || lastPtr !== 'touch') return;
      clearTimeout(selTimer);
      selTimer = setTimeout(updatePop, 200);
    });
    on(els.hlpop, 'mousedown', function(e){ e.preventDefault(); });
    on(els.hlpop, 'click', commitHighlight);

    /* ---------- annotation bar: tools, colors, sizes ---------- */
    function renderSwatches(){
      var t = state.tool;
      els.swatches.textContent = '';
      if(!PALETTE[t]) return;
      PALETTE[t].forEach(function(c){
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'pdf-sw';
        b.setAttribute('data-c', c);
        b.setAttribute('aria-label', 'Color ' + c);
        b.setAttribute('aria-pressed', A.color[t] === c ? 'true' : 'false');
        var i = document.createElement('i');
        i.style.setProperty('--c', c);
        b.appendChild(i);
        els.swatches.appendChild(b);
      });
    }
    function syncSizes(){
      Array.prototype.forEach.call(els.sizes.children, function(b){
        b.setAttribute('aria-pressed', parseInt(b.getAttribute('data-size'), 10) === A.size ? 'true' : 'false');
      });
    }
    function focusedTa(){
      var ta = els.pages.querySelector('.pdf-ta:focus');
      return ta ? { ta: ta, f: findAnn(ta) } : null;
    }
    on(els.annotbar, 'mousedown', function(e){ e.preventDefault(); });   // keep a text box focused while styling it
    on(els.swatches, 'click', function(e){
      var b = e.target.closest ? e.target.closest('.pdf-sw') : null;
      if(!b) return;
      var c = b.getAttribute('data-c');
      A.color[state.tool] = c;
      renderSwatches();
      var ft = focusedTa();
      if(ft && ft.f && state.tool === 'text'){ ft.f.an.c = c; ft.ta.style.color = c; scheduleSave(); }
    });
    on(els.sizes, 'click', function(e){
      var b = e.target.closest ? e.target.closest('.pdf-size') : null;
      if(!b) return;
      A.size = parseInt(b.getAttribute('data-size'), 10);
      syncSizes();
      var ft = focusedTa();
      if(ft && ft.f && state.tool === 'text'){ ft.f.an.s = TEXT_S[A.size]; ft.ta.style.setProperty('--fs', ft.f.an.s); scheduleSave(); }
    });
    ANNOT_TOOLS.forEach(function(t){ on(els['tool' + cap(t)], 'click', function(){ setTool(t); }); });
    on(els.annotDone, 'click', function(){ setTool('select'); });
    on(els.annotToggle, 'click', function(){ setTool(isAnnot(state.tool) ? 'select' : state.lastAnnotTool); });
    on(els.toolSelect, 'click', function(){ closeMenu(); setTool('select'); });
    on(els.toolHand, 'click', function(){ closeMenu(); setTool('hand'); });
    on(els.clearAnnots, 'click', function(){
      closeMenu();
      var pages = Object.keys(A.data).filter(function(n){ return hasAnn(+n); });
      if(!pages.length){ toast('There are no annotations to clear.'); return; }
      if(!window.confirm('Remove all annotations from this document on this device?')) return;
      A.data = {}; A.undo.length = 0; A.redo.length = 0;
      syncUndoUI();
      pages.forEach(function(n){ redrawPage(+n); });
      saveAnnots();
    });

    function setTool(t){
      cancelStroke();
      state.tool = t;
      if(isAnnot(t)) state.lastAnnotTool = t;
      var an = isAnnot(t);
      els.app.setAttribute('data-tool', t);
      els.app.classList.toggle('is-annot', an);
      els.annotbar.hidden = !an;
      syncLastSize();                     // the bar must not trigger a re-render in "fit page"
      els.annotToggle.classList.toggle('on', an);
      els.annotToggle.setAttribute('aria-pressed', an ? 'true' : 'false');
      ANNOT_TOOLS.forEach(function(n){
        var b = els['tool' + cap(n)];
        b.classList.toggle('on', n === t);
        b.setAttribute('aria-pressed', n === t ? 'true' : 'false');
      });
      els.toolSelect.setAttribute('aria-checked', t === 'select' ? 'true' : 'false');
      els.toolHand.setAttribute('aria-checked', t === 'hand' ? 'true' : 'false');
      els.toolSelect.classList.toggle('on', t === 'select');
      els.toolHand.classList.toggle('on', t === 'hand');
      els.swatches.hidden = !PALETTE[t];
      els.sizes.hidden = !(t === 'draw' || t === 'text');
      renderSwatches();
      syncSizes();
      hidePop();
      if(t !== 'highlight'){ try{ window.getSelection().removeAllRanges(); }catch(e){} }
      var ae = document.activeElement;
      if(ae && ae.isContentEditable && t !== 'text') ae.blur();
      state.recs.forEach(function(rec){
        if(an && rec.state === 'done') ensureAnnot(rec);
        applyAnnotMode(rec);
      });
      syncUndoUI();
    }

    /* ---------- menu, night mode, fullscreen ---------- */
    function closeMenu(){ els.menu.hidden = true; els.more.setAttribute('aria-expanded', 'false'); els.more.classList.remove('on'); }
    on(els.more, 'click', function(e){
      e.stopPropagation();
      var open = els.menu.hidden;
      els.menu.hidden = !open;
      els.more.setAttribute('aria-expanded', open ? 'true' : 'false');
      els.more.classList.toggle('on', open);
    });
    on(document, 'click', function(e){
      if(!els.menu.hidden && !els.menu.contains(e.target) && !els.more.contains(e.target)) closeMenu();
    });
    on(els.download, 'click', closeMenu);

    function setInvert(onn){
      els.app.classList.toggle('is-invert', onn);
      els.invert.setAttribute('aria-pressed', onn ? 'true' : 'false');
      store('mca-pdf-invert', onn ? '1' : '0');
    }
    on(els.invert, 'click', function(){ setInvert(!els.app.classList.contains('is-invert')); closeMenu(); });
    if(store('mca-pdf-invert') === '1') setInvert(true);

    var reqFs = els.app.requestFullscreen || els.app.webkitRequestFullscreen;
    if(!reqFs) els.fullscreen.hidden = true;
    on(els.fullscreen, 'click', function(){
      closeMenu();
      if(document.fullscreenElement || document.webkitFullscreenElement){
        (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      }else{
        reqFs.call(els.app);
      }
    });

    /* On phones the zoom controls live inside the "Tools" menu to keep the toolbar to one row. */
    var mq = window.matchMedia('(max-width:800px)');
    function placeZoom(){
      (mq.matches ? els.zoomMenuSlot : els.zoomSlot).appendChild(els.zoomGroup);
      els.zoomGroup.classList.toggle('in-menu', mq.matches);
    }
    placeZoom();
    on(mq, 'change', placeZoom);

    /* ---------- single page / two-page view ---------- */
    function syncViewUI(){
      els.viewSingle.setAttribute('aria-checked', state.spread ? 'false' : 'true');
      els.viewSpread.setAttribute('aria-checked', state.spread ? 'true' : 'false');
      els.viewSingle.classList.toggle('on', !state.spread);
      els.viewSpread.classList.toggle('on', state.spread);
    }
    function setSpread(spread, remember){
      spread = !!spread;
      closeMenu();
      if(spread === state.spread) return;
      cancelAnimationFrame(animRaf);
      var a = state.recs.length ? anchorPoint() : null;      // measured before the layout changes
      state.spread = spread;
      els.pages.classList.toggle('is-spread', spread);
      syncViewUI();
      if(remember) store('mca-pdf-spread', spread ? '1' : '0');
      if(state.recs.length) relayout(a);
    }
    on(els.viewSingle, 'click', function(){ setSpread(false, true); focusStage(); });
    on(els.viewSpread, 'click', function(){ setSpread(true, true); focusStage(); });

    /* ---------- fast scroller: drag the round handle to fly through the document ---------- */
    var scDrag = null, scHideTimer = 0, hintTimer = 0;
    function rowRange(n){
      if(!state.spread) return String(n);
      var l = n % 2 ? n : n - 1, r = Math.min(l + 1, state.count);
      return l === r ? String(l) : l + '\u2013' + r;
    }
    function updateScroller(){
      if(!state.recs.length) return;
      var st = els.stage, max = st.scrollHeight - st.clientHeight;
      var show = max > 24;                                    // nothing to scroll through, nothing to show
      if(els.scroller.hidden === show) els.scroller.hidden = !show;
      if(!show) return;
      els.scrollPill.textContent = rowRange(state.current) + ' / ' + state.count;
      els.scroller.style.right = (st.offsetWidth - st.clientWidth + 6) + 'px';   // clear a desktop scrollbar
      if(scDrag) return;                                      // while dragging the handle follows the finger itself
      var track = Math.max(1, st.clientHeight - SC_THUMB);
      els.scrollHandle.style.transform = 'translateY(' + Math.round(clamp(st.scrollTop / max, 0, 1) * track) + 'px)';
    }
    function pingScroller(){
      if(els.scroller.hidden) return;
      els.scroller.classList.add('is-active');
      clearTimeout(scHideTimer);
      if(!scDrag) scHideTimer = setTimeout(function(){ els.scroller.classList.remove('is-active'); }, 1600);
    }
    on(els.scrollThumb, 'pointerdown', function(e){
      if(e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      var r = els.scrollThumb.getBoundingClientRect();
      scDrag = { id: e.pointerId, off: e.clientY - r.top };
      try{ els.scrollThumb.setPointerCapture(e.pointerId); }catch(err){}
      clearTimeout(scHideTimer);
      els.scroller.classList.add('is-active', 'is-dragging');
    });
    on(els.scrollThumb, 'pointermove', function(e){
      if(!scDrag || e.pointerId !== scDrag.id) return;
      var st = els.stage, max = st.scrollHeight - st.clientHeight, track = Math.max(1, st.clientHeight - SC_THUMB);
      var y = clamp(e.clientY - st.getBoundingClientRect().top - scDrag.off, 0, track);
      els.scrollHandle.style.transform = 'translateY(' + Math.round(y) + 'px)';
      st.scrollTop = y / track * max;
    });
    function endScDrag(e){
      if(!scDrag || (e && e.pointerId !== scDrag.id)) return;
      scDrag = null;
      els.scroller.classList.remove('is-dragging');
      updateScroller();
      pingScroller();
    }
    on(els.scrollThumb, 'pointerup', endScDrag);
    on(els.scrollThumb, 'pointercancel', endScDrag);
    on(els.scrollThumb, 'lostpointercapture', endScDrag);

    /* First visit only: nudge people toward the pencil, since the annotation tools sit behind it. */
    function hintAnnot(){
      if(dead || store('mca-pdf-hint') === '1') return;
      store('mca-pdf-hint', '1');
      els.annotToggle.classList.add('pulse');
      toast('Tip: tap the pencil to annotate');
    }
    on(els.annotToggle, 'animationend', function(){ els.annotToggle.classList.remove('pulse'); });
    on(els.annotToggle, 'click', function(){ els.annotToggle.classList.remove('pulse'); });

    /* ---------- keyboard ---------- */
    function typing(e){
      var t = e.target;
      return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    }
    on(document, 'keydown', function(e){
      if(!state.pdf) return;
      var mod = e.ctrlKey || e.metaKey;
      if(mod && (e.key === 'f' || e.key === 'F')){ e.preventDefault(); openFind(); return; }
      if(mod && (e.key === '+' || e.key === '=')){ e.preventDefault(); stepZoom(1); return; }
      if(mod && (e.key === '-' || e.key === '_')){ e.preventDefault(); stepZoom(-1); return; }
      if(mod && e.key === '0'){ e.preventDefault(); setMode('page'); return; }
      if(mod && !typing(e) && (e.key === 'z' || e.key === 'Z')){ e.preventDefault(); if(e.shiftKey) redo(); else undo(); return; }
      if(mod && !typing(e) && (e.key === 'y' || e.key === 'Y')){ e.preventDefault(); redo(); return; }
      if((e.key === 'F3' || (mod && (e.key === 'g' || e.key === 'G'))) && state.find.query){
        e.preventDefault(); findStep(e.shiftKey ? -1 : 1); return;
      }
      if(e.key === 'Escape'){
        if(!els.menu.hidden){ closeMenu(); return; }
        if(!els.findbar.hidden){ closeFind(); return; }
        if(!els.sidebar.hidden && isMobile()){ setSidebar(false); return; }
        if(isAnnot(state.tool) || state.tool === 'hand'){ setTool('select'); return; }
        closeViewer();
        return;
      }
      if(typing(e) || mod || e.altKey) return;
      var hScroll = els.stage.scrollWidth > els.stage.clientWidth + 2;
      if(e.key === 'Home'){ e.preventDefault(); goTo(1); }
      else if(e.key === 'End'){ e.preventDefault(); goTo(state.count); }
      else if(e.key === 'r'){ rotate(90); }
      else if(e.key === 'R'){ rotate(-90); }
      else if(e.key === 's' || e.key === 'S'){ setTool('select'); }
      else if(e.key === 'h' || e.key === 'H'){ setTool('hand'); }
      else if(e.key === 'ArrowRight' && !hScroll){ e.preventDefault(); goTo(state.current + pageStep()); }
      else if(e.key === 'ArrowLeft' && !hScroll){ e.preventDefault(); goTo(state.current - pageStep()); }
      else if(e.key === 'PageDown' || e.key === 'PageUp' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp'){
        // Let the browser's own key scrolling act on the pages, not the page behind them.
        if(!els.stage.contains(document.activeElement) && !els.sidebar.contains(document.activeElement)){
          focusStage();
        }
      }
    });

    /* ---------- resize (window, sidebar open/close, rotation, fullscreen) ---------- */
    var lastW = 0, lastH = 0, resizeTimer = null;
    function syncLastSize(){ lastW = contentWidth(); lastH = contentHeight(); }
    function onResize(){
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function(){
        if(dead || state.gesture || !state.pdf || !state.recs.length) return;
        var w = contentWidth(), h = contentHeight();
        var typingNow = document.activeElement && document.activeElement.isContentEditable;   // on-screen keyboard
        var wChanged = Math.abs(w - lastW) >= 2;
        var hChanged = Math.abs(h - lastH) >= 2 && state.mode === 'page' && !typingNow;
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
    on(window, 'pagehide', function(){ if(annTimer) saveAnnots(); });

    /* ---------- load ---------- */
    sess.onProgress = function(loaded, total){
      if(dead) return;
      if(total){
        els.progress.classList.remove('indeterminate');
        els.bar.style.width = Math.min(100, Math.round(loaded / total * 100)) + '%';
      }else{
        els.progress.classList.add('indeterminate');
      }
    };
    els.progress.classList.add('indeterminate');
    if(sess.prog.total) sess.onProgress(sess.prog.loaded, sess.prog.total);

    var task = null;
    sess.data.then(function(bytes){
      if(dead) return null;
      task = pdfjsLib.getDocument({
        data: bytes,
        disableFontFace: true,     // draw glyphs as paths: no data:/blob: fonts, works under our CSP
        isEvalSupported: false     // CSP has no 'unsafe-eval'
      });
      return task.promise;
    }).then(function(pdf){
      if(dead || !pdf){ if(pdf){ try{ pdf.destroy(); }catch(e){} } return; }
      state.pdf = pdf;
      state.count = pdf.numPages;
      return pdf.getPage(1).then(function(p1){
        var vp = p1.getViewport({ scale: 1 });
        state.ratio = vp.height / vp.width;
        p1.cleanup();
        els.progress.hidden = true;
        els.toolbar.hidden = false;
        els.body.hidden = false;
        els.page.max = state.count;
        els.total.textContent = '/ ' + state.count;
        syncLastSize();
        if(store('mca-pdf-spread') === '1'){ state.spread = true; els.pages.classList.add('is-spread'); }
        syncViewUI();
        buildPages();
        syncUndoUI();
        if(store('mca-pdf-tab') === 'thumbs') setTab('thumbs', false);
        var saved = parseInt(store(pageKey), 10);
        if(saved > 1 && saved <= state.count) goTo(saved);
        updateCurrent();
        pingScroller();                      // show the scroll handle briefly so it gets noticed
        hintTimer = setTimeout(hintAnnot, 1400);
        focusStage();
      });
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
        if(annTimer) saveAnnots();
        [saveTimer, findTimer, resizeTimer, settleTimer, thumbTimer, toastTimer, selTimer, scHideTimer, hintTimer].forEach(function(t){ clearTimeout(t); });
        cancelAnimationFrame(animRaf);
        cancelStroke();
        cleanups.forEach(function(f){ try{ f(); }catch(e){} });
        [nearObs, farObs, thumbObs, thumbFar].forEach(function(o){ if(o){ try{ o.disconnect(); }catch(e){} } });
        try{ if(task) task.destroy(); }catch(e){}
        if(document.fullscreenElement || document.webkitFullscreenElement){
          try{ (document.exitFullscreen || document.webkitExitFullscreen).call(document); }catch(e){}
        }
      }
    };
  }

  window.mcaPdfCore = { run: run };
})();
