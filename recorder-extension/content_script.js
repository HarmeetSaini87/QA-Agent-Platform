/**
 * content_script.js — QA Agent Recorder Extension v5
 *
 * Injected into the AUT tab when user starts recording.
 * Captures: click, dblclick, contextmenu, fill (blur), select (incl. multi),
 *           check/uncheck, file upload, hover, drag & drop, keyboard shortcuts,
 *           contenteditable, window.alert/confirm/prompt,
 *           deep shadow DOM (recursive + attachShadow monkey-patch),
 *           same-origin iframes (nested, with frameId context tagging).
 *
 * Each captured action POSTed to platformOrigin/api/recorder/step.
 * Notifies background.js via chrome.runtime.sendMessage for badge update.
 *
 * v4 additions:
 *   CR1. Click filtering — isActionableClick() + isVisibleElement() prevent
 *        recording junk clicks on blank areas and layout containers.
 *   CR2. Locator overhaul — 11-step bestSelector() with strict uniqueness
 *        enforcement; countMatches() everywhere; buildRelativeXPath() never
 *        generates absolute /html/body/... paths; label[for] captured.
 *   CR3. Natural language smartName — label[for] awareness for label elements.
 *   P1.  Self-Healing Phase 1 — healingProfile, alternatives[], importanceScore,
 *        pageKey captured on every step.
 *
 * v5 gap fixes:
 *   G1.  Iframe frame context — frameId/frameName/frameSrc tagged on every step
 *        from inside an iframe so codegenGenerator can wrap in frameLocator().
 *   G2.  Nested iframes — injectIntoIframe() now calls scanForIframes(doc)
 *        recursively so level-2+ iframes are injected.
 *   G3.  Deep shadow DOM — attachShadow monkey-patch in MAIN world catches
 *        dynamically created shadow roots on existing elements.
 *   G4.  Hover — mouseenter listener emits HOVER step for tooltip/menu triggers.
 *   G5.  Keyboard — keydown listener emits PRESS_KEY for Escape/Enter/Tab/F1-F12
 *        and common Ctrl/Meta shortcuts.
 *   G6.  contenteditable — FILL uses innerText instead of el.value for
 *        rich-text editors (Quill, ProseMirror, TipTap, Draft.js, etc.).
 *   G7.  Multi-select — SELECT step captures all selected option texts as array.
 *   G8.  Double-click — dblclick listener emits DBLCLICK step.
 *   G9.  Right-click — contextmenu listener emits RIGHT_CLICK step.
 *   G10. Drag & drop — mousedown+mousemove+mouseup sequence emits DRAG step.
 */
(function () {
  'use strict';

  // Guard: don't double-inject
  if (window.__qaRecorderActive) return;
  window.__qaRecorderActive = true;

  let _token          = null;
  let _platformOrigin = null;
  let _active         = false;
  let frameworkHints  = null;  // Phase 2: populated at recording start (detectFramework)
  let _lastClick      = { sel: '', ts: 0, stateHash: '' };
  const CLICK_DEBOUNCE_MS = 800;   // raised from 300ms — covers accidental double-clicks
  const FILL_MERGE_MS     = 600;   // inactivity window before FILL is emitted
  // Tracks the last SELECT change event target — suppresses the post-selection
  // browser-synthesised click that fires on the same <select> after value chosen
  let _lastSelectChange = { el: null, ts: 0 };
  const SELECT_CLICK_SUPPRESS_MS = 600;

  // ── CR2: Central dedup state ──────────────────────────────────────────────────
  let _lastEmitted = { eventType: '', selector: '', value: '', ts: 0 };
  let _pendingFill = null;  // { el, loc, value, timer } — buffered until typing stops

  // ── G1: Iframe context registry — maps document → frame descriptor ────────────
  // When events are captured inside an iframe, we tag every step with frameId/
  // frameName/frameSrc so codegenGenerator can wrap selectors in frameLocator().
  const _iframeContextMap = new WeakMap(); // document → { frameId, frameName, frameSrc }

  // G1-AUTO: set when this content_script runs inside an iframe (self-registration path).
  // _getFrameContext returns null for main-frame scripts (doc === document AND _selfFrameCtx === null).
  // For iframe scripts: doc === document AND _selfFrameCtx is non-null → return it.
  let _selfFrameCtx = null;

  function _getFrameContext(doc) {
    // OLD: if (doc === document) return null; // main frame — no wrapping needed
    // NEW: doc === document is true for BOTH main frame AND iframe (each has its own `document`).
    // Use _selfFrameCtx to distinguish: null = main frame, non-null = we ARE inside an iframe.
    if (doc === document) return _selfFrameCtx; // null for main, frameCtx for iframe self
    return _iframeContextMap.get(doc) || null;
  }

  // ── G1-AUTO: Frame-boundary auto-emission ─────────────────────────────────────
  // Tracks the last frame context key posted so we can detect boundary crossings
  // and auto-inject SWITCH FRAME / SWITCH MAIN steps without user interaction.
  // Enterprise pattern: one step per logical boundary crossing; same-frame
  // consecutive steps never re-emit (debounced by key comparison).
  //
  // Key priority (matches Playwright frameLocator selector priority):
  //   id (stable, non-dynamic) → name → src pathname → null (main frame)
  let _lastPostedFrameKey = null; // null = main frame
  let _didEnterFrame      = false; // true once we've emitted at least one SWITCH FRAME

  // Returns a stable, human-readable key for the frame context (or null = main).
  function _frameKey(frameCtx) {
    if (!frameCtx) return null;
    const id = frameCtx.frameId;
    if (id && !isDynamicId(id)) return `id:${id}`;
    if (frameCtx.frameName) return `name:${frameCtx.frameName}`;
    if (frameCtx.frameSrc) {
      try { return `src:${new URL(frameCtx.frameSrc).pathname}`; } catch { return `src:${frameCtx.frameSrc}`; }
    }
    return '__frame__';
  }

  // Best CSS selector for a same-origin iframe element — mirrors cross-origin _emitSwitchFrame.
  // Priority: #id → [name] → [src*=pathname] → iframe (last resort).
  // Selector for a single <iframe> ELEMENT (one hop). Same priority as _iframeSelector.
  function _iframeElSelector(fe) {
    try {
      if (fe.id && !isDynamicId(fe.id)) return `#${fe.id}`;
      if (fe.name) return `iframe[name="${fe.name}"]`;
      const src = fe.getAttribute && fe.getAttribute('src');
      if (src) {
        try { return `iframe[src*="${new URL(src, location.href).pathname}"]`; }
        catch { return `iframe[src*="${src}"]`; }
      }
    } catch {}
    return 'iframe';
  }

  // NESTED FRAMES: walk every hop from this window up to the top, collecting one
  // selector per level, outermost first, joined with ' >> '.
  // window.frameElement is a SINGLE hop -- a script inside #pact3 (itself inside
  // #pact1) only ever knew "#pact3", which page.frameLocator('#pact3') cannot
  // resolve because #pact3 does not exist in the top document. codegen already
  // understands the chain form (buildLocatorExpr splits on '>>' and reduces into
  // nested frameLocator calls); the recorder simply never produced it.
  // Cross-origin hops throw on frameElement access -- we stop there and return the
  // deepest chain we could prove, which is still better than a bare inner id.
  // startWin defaults to this window (self-registration path). Pass an iframe's
  // contentWindow to compute the chain for a frame we are injecting INTO.
  function _buildFramePath(startWin) {
    const parts = [];
    try {
      let win = startWin || window, guard = 0;
      while (win && win !== window.top && guard++ < 10) {
        let fe = null;
        try { fe = win.frameElement; } catch { fe = null; } // cross-origin boundary
        if (!fe) break;
        parts.unshift(_iframeElSelector(fe));
        win = win.parent;
      }
    } catch {}
    return parts.length ? parts.join(' >> ') : null;
  }

  function _iframeSelector(frameCtx) {
    // Prefer the full ancestor chain when we resolved one at registration time.
    if (frameCtx && frameCtx.framePath) return { sel: frameCtx.framePath, type: 'css' };
    const id = frameCtx.frameId;
    if (id && !isDynamicId(id)) return { sel: `#${id}`, type: 'css' };
    if (frameCtx.frameName) return { sel: `iframe[name="${frameCtx.frameName}"]`, type: 'css' };
    if (frameCtx.frameSrc) {
      try {
        const p = new URL(frameCtx.frameSrc).pathname;
        return { sel: `iframe[src*="${p}"]`, type: 'css' };
      } catch { return { sel: `iframe[src*="${frameCtx.frameSrc}"]`, type: 'css' }; }
    }
    return { sel: 'iframe', type: 'css' };
  }

  // Check if an iframe is visible and interactable (skip invisible/analytics frames).
  function _iframeIsVisible(frameCtx) {
    try {
      // Find the iframe element in the top document using the same selector priority.
      const loc = _iframeSelector(frameCtx);
      const el = document.querySelector(loc.sel);
      if (!el) return true; // can't find element — assume visible (fail-open)
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return false; // pixel-tracker sized
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      return true;
    } catch { return true; } // any access error — fail-open
  }

  // Auto-emit SWITCH FRAME for same-origin iframes (before the first step from that frame).
  function _autoEmitSwitchFrame(frameCtx) {
    if (!_iframeIsVisible(frameCtx)) return; // skip invisible/analytics iframes
    const loc  = _iframeSelector(frameCtx);
    const name = frameCtx.frameName || frameCtx.frameId || frameCtx.frameSrc || '';
    // Use postStep directly with a synthetic payload — bypass shouldEmit (which guards user gestures).
    // Guard against duplicate emission within same recording session.
    const key = _frameKey(frameCtx);
    if (key === _lastPostedFrameKey) return; // already in this frame
    _didEnterFrame = true;
    if (!chrome.runtime?.id) return;
    try {
      chrome.runtime.sendMessage({
        type: 'POST_STEP',
        platformOrigin: _platformOrigin,
        token: _token,
        payload: {
          eventType:    'SWITCH_FRAME',
          selector:     loc.sel,
          selectorType: loc.type,
          value:        name,
          smartName:    `Switch to frame: ${name || loc.sel}`,
          tagName:      'iframe',
          url:          location.href,
          frameContext: frameCtx,
        },
      }, () => { void chrome.runtime.lastError; });
    } catch { /* extension context gone */ }
  }

  // Auto-emit SWITCH MAIN when returning from an iframe to the main document.
  function _autoEmitSwitchMain() {
    if (!_didEnterFrame) return; // never entered a frame — no SWITCH MAIN needed
    if (!chrome.runtime?.id) return;
    try {
      chrome.runtime.sendMessage({
        type: 'POST_STEP',
        platformOrigin: _platformOrigin,
        token: _token,
        payload: {
          eventType:    'SWITCH_MAIN',
          selector:     '',
          selectorType: 'css',
          value:        '',
          smartName:    'Switch to main frame',
          tagName:      '',
          url:          location.href,
        },
      }, () => { void chrome.runtime.lastError; });
    } catch { /* extension context gone */ }
  }

  // ── G3: attachShadow monkey-patch request (main world) ────────────────────────
  // Ask background.js to inject the shadow root patcher in MAIN world so that
  // el.attachShadow() calls on existing elements are intercepted and we receive
  // a __qa_shadowroot custom event for each newly created shadow root.
  let _shadowPatcherInjected = false;
  function injectShadowPatcher() {
    if (_shadowPatcherInjected) return;
    _shadowPatcherInjected = true;
    if (chrome.runtime?.id) try { chrome.runtime.sendMessage({ type: 'INJECT_SHADOW_PATCHER' }, () => { void chrome.runtime.lastError; }); } catch {}
  }

  // ── G10: Drag tracking state ──────────────────────────────────────────────────
  let _dragState = null; // { el, loc, startX, startY, moved, isCanvas, isRF, rfCtx }

  // ── Self-init from chrome.storage (survives SSO redirects + race conditions) ─
  chrome.storage.local.get(['recorderState'], (result) => {
    const state = result.recorderState;
    if (state && state.active && state.token && state.platformOrigin) {
      _token          = state.token;
      _platformOrigin = state.platformOrigin;
      _active         = true;
      // G1-AUTO: self-register if running inside an iframe (storage restore path)
      try {
        const fe = window.frameElement;
        console.info('[QA Recorder][G1-AUTO] storage restore: frameElement=', fe ? fe.id || fe.src : 'null', 'href=', window.location.href);
        if (fe) {
          // OLD: _iframeContextMap.set(document, {...})
          // NEW: also set _selfFrameCtx so _getFrameContext(document) returns it
          _selfFrameCtx = {
            frameId:   fe.id   || null,
            frameName: fe.name || null,
            frameSrc:  (() => { try { return window.location.href; } catch { return fe.src || null; } })(),
            framePath: _buildFramePath(),   // full '#outer >> #inner' chain for nested iframes
          };
          _iframeContextMap.set(document, _selfFrameCtx);
          console.info('[QA Recorder][G1-AUTO] storage: registered _selfFrameCtx id=', fe.id, 'src=', window.location.href);
        }
      } catch(e) { console.warn('[QA Recorder][G1-AUTO] storage frameElement error:', e.message); }
      frameworkHints = detectFramework(document);
      attachListeners();
      console.info('[QA Recorder] Active on', window.location.hostname);
      showToast('QA Recorder active — recording');
    }
  });

  // ── Listen for messages from background (start/stop while page is open) ──────
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'RECORDER_INIT') {
      _token          = msg.token;
      _platformOrigin = msg.platformOrigin;
      _active         = true;

      // G1-AUTO: self-register on RECORDER_INIT regardless of frameInfo
      // window.frameElement is non-null when this script runs inside an iframe (same-origin).
      // This is the reliable path: runs synchronously on init, no async dependency.
      console.info('[QA Recorder][G1-AUTO] RECORDER_INIT: frameInfo=', JSON.stringify(msg.frameInfo), 'frameElement=', window.frameElement ? (window.frameElement.id || window.frameElement.src) : 'null');
      try {
        const fe = window.frameElement;
        if (fe) {
          const frameId   = fe.id   || null;
          const frameName = fe.name || null;
          const frameSrc  = (() => { try { return window.location.href; } catch { return fe.src || null; } })();
          // OLD: _iframeContextMap.set(document, { frameId, frameName, frameSrc });
          // NEW: set _selfFrameCtx so _getFrameContext(document) returns it for THIS iframe script
          _selfFrameCtx = { frameId, frameName, frameSrc, framePath: _buildFramePath() };
          _iframeContextMap.set(document, _selfFrameCtx); // keep map for parent-injected path compat
          console.info('[QA Recorder][G1-AUTO] RECORDER_INIT: registered _selfFrameCtx id=', frameId, 'src=', frameSrc);
        } else if (msg.frameInfo) {
          // Fallback: cross-origin — use background-supplied frameInfo.
          // MUST still attempt the chain. This branch had no framePath, so a nested
          // frame registered here reported the bare inner id ('#pact3') while the
          // same frame reached through another path reported '#pact1 >> #pact3'.
          // The normalizer then saw two different chains for ONE frame and emitted a
          // switch for each -- and the bare one cannot resolve from the top document.
          // _buildFramePath walks frameElement and stops at the first hop it cannot
          // read, so on a genuinely cross-origin frame it simply yields null here.
          _selfFrameCtx = {
            frameId:   msg.frameInfo.frameId   || null,
            frameName: msg.frameInfo.frameName || null,
            frameSrc:  msg.frameInfo.frameSrc  || null,
            framePath: _buildFramePath(),
          };
          _iframeContextMap.set(document, _selfFrameCtx); // keep map in sync
          console.info('[QA Recorder][G1-AUTO] RECORDER_INIT: registered _selfFrameCtx from frameInfo=', JSON.stringify(msg.frameInfo));
        }
      } catch(e) { console.warn('[QA Recorder][G1-AUTO] RECORDER_INIT frameElement error:', e.message); }

      frameworkHints = detectFramework(document);
      attachListeners();
      console.info('[QA Recorder] Active — recording started on', window.location.hostname);
      showToast('QA Recorder active — recording started');
    }
    if (msg.type === 'RECORDER_STOP') {
      _active = false;
      window.__qaRecorderActive = false;
      detachListeners();
      console.info('[QA Recorder] Stopped.');
      showToast('QA Recorder stopped');
    }
  });

  // ── POST step to platform ─────────────────────────────────────────────────────
  // Route through background service worker to avoid Mixed Content blocks.
  // AUT may be HTTPS while platform is HTTP — browsers block direct HTTPS→HTTP
  // fetch. The extension background worker is not subject to this restriction.
  // G1: attach frameContext when step originates inside an iframe.
  function postStep(payload, sourceDoc) {
    if (!_active || !_token || !_platformOrigin) return;
    const frameCtx = _getFrameContext(sourceDoc || document);
    if (frameCtx) {
      const _ifSel = _iframeSelector(frameCtx);
      Object.assign(payload, { frameContext: frameCtx, iframeSelector: _ifSel ? _ifSel.sel : null });
    }

    // G1-AUTO: detect frame boundary crossing and auto-inject SWITCH FRAME / SWITCH MAIN
    // Skip auto-emit for steps that ARE frame-switch steps (avoid recursion).
    const evtType = payload.eventType;
    if (evtType !== 'SWITCH_FRAME' && evtType !== 'SWITCH_MAIN') {
      const currentKey = _frameKey(frameCtx);
      console.info('[QA Recorder][G1-AUTO] postStep evt=', evtType, 'frameCtx=', JSON.stringify(frameCtx), 'currentKey=', currentKey, 'lastKey=', _lastPostedFrameKey);
      if (currentKey !== _lastPostedFrameKey) {
        if (currentKey !== null) {
          // entering same-origin iframe — emit SWITCH FRAME before this step
          _autoEmitSwitchFrame(frameCtx);
        } else {
          // returning to main frame — emit SWITCH MAIN before this step
          _autoEmitSwitchMain();
        }
        _lastPostedFrameKey = currentKey;
      }
    }

    // Guard: chrome.runtime.id goes undefined when extension context is invalidated
    if (!chrome.runtime?.id) {
      _active = false;
      console.error('[QA Recorder][ERROR] Extension reloaded while tab was open — recording stopped. Refresh this page (F5) to resume.');
      return;
    }
    try {
      chrome.runtime.sendMessage({
        type: 'POST_STEP',
        platformOrigin: _platformOrigin,
        token: _token,
        payload,
      // No-op callback converts unhandled promise rejection → handled callback error
      }, () => { void chrome.runtime.lastError; });
    } catch { /* synchronous throw fallback */ }
  }

  // ── Phase 2: Widget Pattern Engine ────────────────────────────────────────────
  // WIDGET_RULES: ordered array — first matching rule wins.
  // Each rule: { name, match(el, hints) → boolean }
  const WIDGET_RULES = [
    // TOGGLE: switch/checkbox with ARIA role
    {
      name: 'TOGGLE',
      match: (el, _hints) =>
        el.getAttribute('role') === 'switch' ||
        (el.tagName === 'INPUT' && (el.getAttribute('type') === 'checkbox' || el.getAttribute('type') === 'radio')),
    },
    // RICH TEXT: contenteditable editors (Quill, TipTap, CKEditor, Froala)
    {
      name: 'RICH TEXT',
      match: (el, _hints) =>
        el.getAttribute('contenteditable') === 'true' &&
        (el.classList.contains('ql-editor') ||        // Quill
         el.classList.contains('ProseMirror') ||       // TipTap
         el.classList.contains('cke_editable') ||      // CKEditor 4
         el.classList.contains('fr-element') ||        // Froala
         el.getAttribute('data-lexical-editor') != null), // Lexical
    },
    // MULTISELECT: listbox with multi-select semantics
    {
      name: 'MULTISELECT',
      match: (el, _hints) =>
        el.getAttribute('role') === 'listbox' &&
        el.getAttribute('aria-multiselectable') === 'true',
    },
    // STAR RATING: element whose aria-label contains "star" and a number
    {
      name: 'STAR RATING',
      match: (el, _hints) => {
        const label = (el.getAttribute('aria-label') || '').toLowerCase();
        return /\d+\s+stars?/.test(label);
      },
    },
  ];

  // detectFramework: called once at recording start; detects JS framework from DOM/window globals
  function detectFramework(doc) {
    const body = doc.body;
    const html = doc.documentElement;
    const w = window;
    const hints = {
      angular:         !!(body && body.hasAttribute('ng-version')),
      react:           !!(w.__REACT_DEVTOOLS_GLOBAL_HOOK__),
      vue:             !!(w.__VUE__),
      primeng:         !!doc.querySelector('p-button, p-table, p-calendar, p-dropdown'),
      materialAngular: !!doc.querySelector('mat-button, mat-input, mat-select'),
      materialReact:   !!(w.MaterialUI),
      antDesign:       !!doc.querySelector('.ant-btn, .ant-input, .ant-select'),
      reactFlow:       !!doc.querySelector('.react-flow'),
      jquery:          !!(w.jQuery || w.$),
      jqueryUi:        !!(w.jQuery && w.jQuery.ui),
      knockout:        !!(w.ko && w.ko.bindingHandlers),
      extjs:           !!(w.Ext && w.Ext.define),
      salesforceLwc:   !!(html && html.hasAttribute('data-sfdc-binding')),
      salesforceAura:  !!(w.$A),
      sapUi5:          !!(w.sap && w.sap.ui),
      blazor:          !!doc.querySelector('[_bl_]'),
      aspNetWebForms:  !!doc.querySelector('#__VIEWSTATE, input[name="__VIEWSTATE"]'),
      telerik:         !!(w.Telerik),
      syncfusion:      !!(w.ej),
      nextJs:          !!doc.getElementById('__NEXT_DATA__'),
      nuxtJs:          !!doc.getElementById('__nuxt'),
      unknown:         false,
    };
    hints.unknown = !Object.keys(hints).filter(function(k) { return k !== 'unknown'; }).some(function(k) { return hints[k]; });
    return hints;
  }

  // resolveWidget: returns the first matching WIDGET_RULES rule name, or null
  function resolveWidget(el, hints) {
    for (var i = 0; i < WIDGET_RULES.length; i++) {
      if (WIDGET_RULES[i].match(el, hints)) return WIDGET_RULES[i].name;
    }
    return null;
  }

  // ── Dynamic ID detection — never use generated IDs as locators ───────────────
  const DYNAMIC_ID_PATTERNS = [
    /^ember\d+$/i,
    /^mat-.+-\d+$/i,
    /^:\w+:$/,
    /^ng-.+-\d+$/i,
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
    /^\d+$/,
    /^[a-z]+-\d{4,}$/i,
    /^__/,
    // PrimeNG auto-increment component id (e.g. pn_id_249, pn_id_249_0) — counter resets/shifts
    // every page load depending on how many PrimeNG components mounted before it; confirmed live
    // on qa.bmchealth.in Gender dropdown: same option rendered pn_id_1180_1 in one session and
    // pn_id_249_0 in another. 2026-06-16 BM-03 RCA.
    /^pn_id_\d+(_\d+)?$/i,
    // PrimeNG compound panel/content/tooltip IDs (e.g. pn_id_627_panel, pn_id_654_content,
    // pn_id_592_tooltip) — all session-scoped, counter changes per page load.
    /^pn_id_\d+_/i,
    // Angular/PrimeNG session-scoped short IDs: ny3, ny12 etc.
    /^ny\d+$/i,
  ];

  function isDynamicId(id) {
    if (!id) return true;
    return DYNAMIC_ID_PATTERNS.some(rx => rx.test(id));
  }

  // ── Interactive element sets ──────────────────────────────────────────────────
  const INTERACTIVE_TAGS  = new Set(['button', 'a', 'label', 'summary', 'details']);
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'tab', 'checkbox', 'radio', 'switch', 'option', 'treeitem',
    'gridcell', 'columnheader', 'rowheader',
    // 'combobox' was missing — PrimeNG p-dropdown triggers expose role="combobox" but were
    // never guaranteed to be captured by isActionableClick(), so recordings could skip the
    // "open dropdown" click and jump straight to the option click (BM-04 Title/Gender RCA,
    // 2026-06-16): the option click then times out because the panel was never opened.
    'combobox',
  ]);

  // Container tags — never themselves actionable unless they have interaction signals
  const CONTAINER_TAGS = new Set([
    'div', 'span', 'section', 'article', 'aside', 'header', 'footer',
    'nav', 'main', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th',
    'form', 'fieldset', 'figure', 'figcaption', 'blockquote',
    'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'i', 'em', 'strong', 'small', 'b', 'u', 's',
    'img',
    // SVG structural containers — actionable SVGs handled separately via isSvgActionable()
    'svg', 'g', 'defs', 'symbol', 'marker',
    // SVG shape primitives — not actionable unless they have data-testid/aria-label/title
    'path', 'circle', 'rect', 'polygon', 'polyline', 'line', 'ellipse',
  ]);

  // SVG tags that can be meaningfully actionable (icon buttons, text, use elements)
  const SVG_ACTIONABLE_TAGS = new Set(['text', 'tspan', 'use', 'image', 'foreignobject']);

  // G11: SVG actionability check — true if the SVG element should be recorded
  function isSvgActionable(el) {
    const tag = (el.tagName || '').toLowerCase();
    if (SVG_ACTIONABLE_TAGS.has(tag)) return true;
    if (el.hasAttribute('data-testid') || el.hasAttribute('aria-label')) return true;
    if (el.getAttribute('role')) return true;
    // SVG root with onclick or iconid — treat as an icon button
    if (el.hasAttribute('onclick') || el.hasAttribute('iconid')) return true;
    try { if (window.getComputedStyle(el).cursor === 'pointer') return true; } catch {}
    // Flow builder connector detection — SVG <path>/<line>/<polyline> that has
    // a stroke (visible line) and is inside a flow/graph/diagram container.
    if (['path', 'line', 'polyline', 'ellipse', 'circle', 'rect'].includes(tag)) {
      const stroke = el.getAttribute('stroke') || (el.style && el.style.stroke) || '';
      const hasStroke = stroke && stroke !== 'none' && stroke !== 'transparent';
      if (hasStroke) {
        // Check if inside a flow builder container (React Flow, JointJS, GoJS, Mermaid)
        const flowParent = el.closest && el.closest(
          '[class*="react-flow"],[class*="joint"],[class*="gojs"],[class*="mermaid"],' +
          '[class*="flow-graph"],[class*="diagram"],[class*="canvas-container"],' +
          '[data-testid*="flow"],[data-testid*="graph"],[data-testid*="canvas"]'
        );
        if (flowParent) return true;
        // Fallback: any stroked path with an id or data attribute is likely intentional
        if (el.id || el.getAttribute('data-id') || el.getAttribute('data-edge-id') ||
            el.getAttribute('data-link-id') || el.getAttribute('data-connector-id')) return true;
      }
    }
    return false;
  }

  // G11: Build a Playwright-compatible SVG locator
  // Priority: data-testid → connector ids → aria-label → title child → <use> href → ancestor
  function buildSvgLocator(el) {
    const tid = el.getAttribute('data-testid');
    if (tid) return { sel: `[data-testid="${tid}"]`, type: 'testid' };

    // Flow builder connector / edge identifiers (React Flow, JointJS, GoJS, draw.io)
    for (const attr of ['data-edge-id', 'data-link-id', 'data-connector-id', 'data-id', 'data-cell-id']) {
      const v = el.getAttribute(attr);
      if (v) return { sel: `[${attr}="${v}"]`, type: 'css' };
    }
    // Stable element id on connector path
    if (el.id && !isDynamicId(el.id)) return { sel: `#${el.id}`, type: 'css' };

    const al = el.getAttribute('aria-label');
    if (al && al.trim()) return { sel: `//*[@aria-label="${al.trim()}"]`, type: 'xpath' };

    // SVG <title> child element — Playwright getByTitle / aria-label fallback
    const titleEl = el.querySelector && el.querySelector('title');
    if (titleEl) {
      const t = (titleEl.textContent || '').trim();
      if (t) return { sel: `svg[title="${t}"], [aria-label="${t}"]`, type: 'css' };
    }

    // <use href="#icon-name"> — extract icon id as semantic label
    if ((el.tagName || '').toLowerCase() === 'use') {
      const href = el.getAttribute('href') || el.getAttribute('xlink:href') || '';
      if (href.startsWith('#')) {
        return { sel: `use[href="${href}"]`, type: 'css' };
      }
    }

    // Nearest SVG ancestor with a stable attribute
    let svgAncestor = el;
    while (svgAncestor && (svgAncestor.tagName || '').toUpperCase() !== 'SVG' && svgAncestor !== document.body) {
      svgAncestor = svgAncestor.parentElement;
    }
    if (svgAncestor && svgAncestor !== document.body) {
      const svgTid = svgAncestor.getAttribute('data-testid');
      if (svgTid) return { sel: `[data-testid="${svgTid}"]`, type: 'testid' };
      const svgAl = svgAncestor.getAttribute('aria-label');
      if (svgAl) return { sel: `//*[@aria-label="${svgAl}"]`, type: 'xpath' };
      // Custom iconid attribute — used by SelectorHub-style inline SVG icon buttons
      const iconId = svgAncestor.getAttribute('iconid');
      if (iconId) return { sel: `svg[iconid="${iconId}"]`, type: 'css' };
      // onclick handler on SVG — use it as the locator anchor
      const onclickVal = svgAncestor.getAttribute('onclick');
      if (onclickVal) {
        const fnMatch = onclickVal.match(/^(\w+)\s*\(/);
        if (fnMatch) return { sel: `svg[onclick^="${fnMatch[1]}"]`, type: 'css' };
      }
    }

    // Positional fallback — warn developer
    console.warn('[QA Recorder][WARN] SVG element lacks stable locator — add data-testid or aria-label');
    return { sel: buildRelativeXPath(el), type: 'xpath' };
  }

  // ── CR1: Visibility guard ─────────────────────────────────────────────────────
  function isVisibleElement(el) {
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      return true;
    } catch { return true; }
  }

  // ── Interactive-target guard ─────────────────────────────────────────────────
  // Used by toast interception: if the clicked element IS an interactive control
  // (button, link, role=button, etc.) inside a toast/dialog container, do NOT
  // treat it as a toast assertion — let it fall through to normal CLICK recording.
  // WHY: [role="alertdialog"] covers both notifications (inert text) and confirmation
  // dialogs (Yes/No buttons). stopPropagation on button clicks silently swallows them.
  function _isInteractiveTarget(el) {
    if (!el) return false;
    const tag  = (el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'A') return true;
    if (tag === 'INPUT') {
      const t = (el.type || '').toLowerCase();
      if (t === 'button' || t === 'submit' || t === 'reset') return true;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    return ['button', 'link', 'menuitem', 'option', 'tab', 'checkbox', 'radio', 'switch'].includes(role);
  }

  // ── CR1: Actionable click guard ───────────────────────────────────────────────
  function isActionableClick(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag  = (el.tagName || '').toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();

    // Native interactive tags — always record
    if (INTERACTIVE_TAGS.has(tag)) return true;
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return true;

    // Explicit ARIA roles
    if (INTERACTIVE_ROLES.has(role)) return true;

    // <a> with href
    if (tag === 'a' && el.getAttribute('href') != null) return true;

    // SVG elements — use dedicated SVG actionability check
    if (el.namespaceURI === 'http://www.w3.org/2000/svg' || SVG_ACTIONABLE_TAGS.has(tag)) {
      return isSvgActionable(el);
    }

    // Container tags need an explicit interaction signal
    if (CONTAINER_TAGS.has(tag)) {
      if (el.hasAttribute('onclick') || el.hasAttribute('onmousedown')) return true;
      if (el.hasAttribute('data-testid') || el.hasAttribute('data-qa') || el.hasAttribute('data-cy')) return true;
      const tabindex = el.getAttribute('tabindex');
      if (tabindex !== null && tabindex !== '-1') return true;
      if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) return true;
      if (
        el.hasAttribute('aria-expanded') ||
        el.hasAttribute('aria-pressed')  ||
        el.hasAttribute('aria-selected') ||
        el.hasAttribute('aria-checked')  ||
        el.hasAttribute('aria-haspopup')
      ) return true;
      try { if (window.getComputedStyle(el).cursor === 'pointer') return true; } catch {}
      return false;
    }

    // Any other tag — record if testid, role, or pointer cursor
    if (el.hasAttribute('data-testid') || el.hasAttribute('data-qa')) return true;
    if (INTERACTIVE_ROLES.has(role)) return true;
    try { if (window.getComputedStyle(el).cursor === 'pointer') return true; } catch {}
    return false;
  }

  // ── Associated label lookup ───────────────────────────────────────────────────
  function getAssociatedLabel(el) {
    if (el.id && !isDynamicId(el.id)) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) {
        const text = (lbl.innerText || lbl.textContent || '').trim().replace(/\s+/g, ' ').replace(/[*:]+$/, '').trim();
        if (text && text.length > 1 && text.length <= 60) return text;
      }
    }
    const parent = el.closest('label');
    if (parent) {
      const clone = parent.cloneNode(true);
      clone.querySelectorAll('input,select,textarea').forEach(n => n.remove());
      const text = (clone.innerText || clone.textContent || '').trim().replace(/\s+/g, ' ').replace(/[*:]+$/, '').trim();
      if (text && text.length > 1 && text.length <= 60) return text;
    }
    const lblId = el.getAttribute('aria-labelledby');
    if (lblId) {
      const lblEl = document.getElementById(lblId);
      if (lblEl) {
        const text = (lblEl.innerText || lblEl.textContent || '').trim().replace(/\s+/g, ' ');
        if (text && text.length > 1 && text.length <= 60) return text;
      }
    }
    return null;
  }

  // ── Uniqueness check ──────────────────────────────────────────────────────────
  function countMatches(selector, root) {
    try { return (root || document).querySelectorAll(selector).length; } catch { return 0; }
  }

  var PORTAL_CONTAINER_SELECTORS = [
    '.p-dropdown-panel',
    '.p-overlay-panel',
    '.p-connected-overlay',
    '.p-multiselect-panel',
    '.p-autocomplete-panel',
    '.p-tieredmenu',
    '.p-menu',
    '.p-contextmenu',
    '.cdk-overlay-container',
    '.cdk-overlay-pane',
    '.mat-autocomplete-panel',
    '.mat-select-panel',
    '.mat-menu-content',
    '.mat-option-list',
    '.ant-select-dropdown',
    '.ant-dropdown',
    '.ng-dropdown-panel',
  ];
  var PORTAL_CONTAINER_SELECTOR_STR = PORTAL_CONTAINER_SELECTORS.join(', ');

  // ── Shadow DOM hosting check ──────────────────────────────────────────────────
  function isShadowHosted(el) {
    let node = el.parentNode;
    while (node) {
      if (node instanceof ShadowRoot) return true;
      node = node.parentNode;
    }
    return false;
  }

  function bestStableHostSelector(host) {
    var dt = host.getAttribute && host.getAttribute('data-testid');
    if (dt) return '[data-testid="' + dt.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
    if (host.id && !isDynamicId(host.id)) return '#' + host.id;
    return null; // tagName alone is ambiguous — caller treats null as "no stable host" → discard
  }

  // WP-6: canonical outermost→innermost shadow host CHAIN for an element, or null when the
  // element isn't shadow-hosted OR any host in the chain is unstable. Single source of truth
  // for both snapshotElement and the healing-profile fingerprint. Recorder invariants:
  //   I1 canonical order (outermost → innermost)   I4 canonical ' >>> ' separator
  //   I2 stable hosts only (bestStableHostSelector) I5 no duplicate host (WeakSet insurance)
  //   I3 any unstable host → discard WHOLE chain    I6 depth-1 → single selector, no separator
  function shadowHostChain(el) {
    if (!isShadowHosted(el)) return null;
    var chainHosts = [];
    var visitedHosts = (typeof WeakSet !== 'undefined') ? new WeakSet() : null;
    var node = el.parentNode;
    while (node) {
      if (node instanceof ShadowRoot) {
        var host = node.host;
        if (visitedHosts) { if (visitedHosts.has(host)) return null; visitedHosts.add(host); } // I5
        var hsel = bestStableHostSelector(host); // I2
        if (!hsel) return null;                  // I3: any unstable host → discard whole chain
        chainHosts.push(hsel);                   // innermost-first
        node = host.parentNode;                  // continue above the host (may cross more boundaries)
      } else {
        node = node.parentNode;
      }
    }
    if (!chainHosts.length) return null;
    chainHosts.reverse();                        // I1: outermost → innermost
    return chainHosts.join(' >>> ');             // I4; depth-1 → single selector, no separator (I6)
  }

  // Inner selector builder for shadow root context — mirrors bestSelector strategy 1-6
  // but uses the shadow root as the query root instead of document.
  function _bestSelectorInRoot(el, sr) {
    const tag = el.tagName.toLowerCase();
    function cnt(sel) { try { return sr.querySelectorAll(sel).length; } catch { return 0; } }

    // 1. data-testid
    for (const attr of ['data-testid', 'data-cy', 'data-qa', 'data-automation']) {
      const v = el.getAttribute(attr);
      if (v && v.trim()) {
        const css = '[' + attr + '="' + v.trim().replace(/"/g, '\\"') + '"]';
        if (cnt(css) === 1) return { sel: css, type: 'css' };
      }
    }
    // 2. Stable id
    if (el.id && !isDynamicId(el.id)) {
      const css = '#' + el.id;
      if (cnt(css) === 1) return { sel: css, type: 'css' };
    }
    // 3. name attribute
    const nm = el.getAttribute('name');
    if (nm) {
      const css = tag + '[name="' + nm.replace(/"/g, '\\"') + '"]';
      if (cnt(css) === 1) return { sel: css, type: 'css' };
    }
    // 4. aria-label
    const al = el.getAttribute('aria-label');
    if (al && al.trim()) {
      const css = '[aria-label="' + al.trim().replace(/"/g, '\\"') + '"]';
      if (cnt(css) === 1) return { sel: css, type: 'css' };
    }
    // 5. placeholder
    const ph = el.getAttribute('placeholder');
    if (ph && ph.trim() && !/^[_\/ ]+$/.test(ph.trim())) {
      const css = tag + '[placeholder="' + ph.trim().replace(/"/g, '\\"') + '"]';
      if (cnt(css) === 1) return { sel: css, type: 'css' };
    }
    // 6. type attribute (for inputs)
    const elType = el.getAttribute('type');
    if (elType && tag === 'input') {
      const css = 'input[type="' + elType + '"]';
      if (cnt(css) === 1) return { sel: css, type: 'css' };
    }
    // 7. tag alone
    if (cnt(tag) === 1) return { sel: tag, type: 'css' };
    // Fallback: tag with nth-child positional
    const allOfTag = Array.from(sr.querySelectorAll(tag));
    const idx = allOfTag.indexOf(el);
    if (idx >= 0) return { sel: tag + ':nth-of-type(' + (idx + 1) + ')', type: 'css' };
    return { sel: tag, type: 'css' };
  }

  // WP-6: hostSelector may be a multi-hop chain 'hostA >>> hostB'. Walk each shadow
  // boundary in order, then count innerSelector matches in the innermost shadow roots.
  // Single-hop input walks exactly one boundary → byte-identical to pre-WP-6 behavior (I6).
  function countMatchesShadow(hostSelector, innerSelector) {
    try {
      var hostParts = hostSelector.split(' >>> ').map(function (s) { return s.trim(); }).filter(Boolean);
      if (!hostParts.length) return 0;
      var currentRoots = [document];
      for (var h = 0; h < hostParts.length; h++) {
        var nextRoots = [];
        for (var r = 0; r < currentRoots.length; r++) {
          var hostsAtLevel = currentRoots[r].querySelectorAll(hostParts[h]);
          for (var i = 0; i < hostsAtLevel.length; i++) {
            if (hostsAtLevel[i].shadowRoot) nextRoots.push(hostsAtLevel[i].shadowRoot);
          }
        }
        currentRoots = nextRoots;
        if (!currentRoots.length) return 0; // a host in the chain was not reachable
      }
      var total = 0;
      for (var k = 0; k < currentRoots.length; k++) {
        total += currentRoots[k].querySelectorAll(innerSelector).length;
      }
      return total;
    } catch (e) { return 0; }
  }

  // ── Element snapshot for comparison ───────────────────────────────────────────
  function snapshotElement(el) {
    var attrs = {};
    for (var i = 0; i < el.attributes.length; i++) {
      attrs[el.attributes[i].name] = el.attributes[i].value;
    }
    var shadowHosted = isShadowHosted(el);
    // WP-6: full nested host CHAIN (outermost → innermost), or null if unstable/partial.
    // OLD (pre-WP-6, innermost host only — unreachable locator at depth >= 2):
    //   var shadowHostSelector = null;
    //   if (shadowHosted) { var node = el.parentNode; while (node) { if (node instanceof ShadowRoot) { shadowHostSelector = bestStableHostSelector(node.host); break; } node = node.parentNode; } }
    var shadowHostSelector = shadowHosted ? shadowHostChain(el) : null;
    var portalEl = el.closest && el.closest(PORTAL_CONTAINER_SELECTOR_STR);
    var portalContainer = null;
    if (portalEl) {
      for (var j = 0; j < PORTAL_CONTAINER_SELECTORS.length; j++) {
        try { if (portalEl.matches(PORTAL_CONTAINER_SELECTORS[j])) { portalContainer = PORTAL_CONTAINER_SELECTORS[j]; break; } } catch (e) {}
      }
    }
    return {
      tag:                (el.tagName || '').toLowerCase(),
      id:                 el.id || null,
      innerText:          (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' '),
      attrs:              attrs,
      shadowHosted:       shadowHosted,
      shadowHostSelector: shadowHostSelector,
      portalContainer:    portalContainer,
    };
  }

  function buildUniversalAlternatives(elSnap, primarySel, opts) {
    var fullScan = opts && opts.fullScan;
    var tag = elSnap.tag;
    var attrs = elSnap.attrs || {};
    var seen = new Set([primarySel]);
    // Also block alternatives that are the raw value of a typed primary selector.
    // e.g. primary = 'placeholder:Enter email' → block alt = 'Enter email' (placeholder type)
    // e.g. primary = 'text:Submit' → block alt = 'Submit' (text type)
    // This prevents the alternatives list from containing the same effective locator as primary.
    var _typedMatch = primarySel && primarySel.match(/^(placeholder|text|label|role):(.+)$/);
    if (_typedMatch) seen.add(_typedMatch[2]);
    // Block CSS '#id' when primary is raw id (type='id', no # prefix) to prevent duplicate entries
    if (primarySel && !primarySel.startsWith('#') && elSnap.id && primarySel === elSnap.id) seen.add('#' + primarySel);
    var candidates = [];
    var discarded = [];

    // ── Shadow DOM piercing path (Phase 1b-i) ─────────────────────────────────────
    var shadowHost = elSnap.shadowHostSelector || null;
    // ── Portal scoping path (Phase 1b-i) ──────────────────────────────────────────
    var portalScope = elSnap.portalContainer || null;
    function scopedCssLocator(innerSelector) {
      if (shadowHost) return shadowHost + ' >>> ' + innerSelector;
      if (portalScope) return portalScope + ' ' + innerSelector;
      return innerSelector;
    }
    function scopedCssType() {
      return shadowHost ? 'shadow-css' : 'css';
    }

    function cssAttrVal(v) { return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }
    function xpathStr(s) {
      if (s.indexOf('"') === -1) return '"' + s + '"';
      if (s.indexOf("'") === -1) return "'" + s + "'";
      return 'concat("' + s.split('"').join('",\'"\',\"') + '")';
    }

    function tryCandidate(locator, selectorType, score) {
      if (!locator || seen.has(locator)) return;
      seen.add(locator);

      var matchCount = 0;
      try {
        if (selectorType === 'shadow-css') {
          // WP-6: multi-hop chains 'hostA >>> hostB >>> inner'. The LAST segment is the
          // inner selector; everything before it is the host chain. (OLD: first-split only,
          // which mis-parsed depth >= 2 chains.)
          var __scParts = locator.split(' >>> ');
          if (__scParts.length >= 2) {
            var __scInner = __scParts[__scParts.length - 1].trim();
            var __scHostChain = __scParts.slice(0, __scParts.length - 1).join(' >>> ');
            matchCount = countMatchesShadow(__scHostChain, __scInner);
          }
          // < 2 parts means malformed locator → matchCount stays 0 → discarded below
        } else if (selectorType === 'xpath') {
          matchCount = document.evaluate(
            locator, document, null,
            XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null
          ).snapshotLength;
        } else if (selectorType === 'placeholder') {
          // A placeholder IS countable at record time -- the old blanket assumption below
          // stamped it uniqueAtRecordTime=true without looking, so a page with 4 identical
          // <input placeholder="Enter your company"> recorded as unique and then failed at
          // play time with "strict mode violation: resolved to 4 elements". Playwright does
          // the counting we skipped; do it here instead so a non-unique placeholder is
          // discarded and the next strategy wins.
          matchCount = document.querySelectorAll(
            '[placeholder="' + String(locator).replace(/"/g, '\\"') + '"]'
          ).length;
        } else if (selectorType === 'role' || selectorType === 'label' ||
                   selectorType === 'text') {
          // OLD: 'placeholder' was in this list -- see the placeholder branch above.
          // These remaining types genuinely cannot be verified via querySelectorAll at record
          // time (role/text/label resolve through the accessibility tree and label association,
          // not attribute matching). Assign matchCount=1 (uniqueAtRecordTime=true); verified
          // at T2 play-time by healer.
          matchCount = 1;
        } else {
          matchCount = document.querySelectorAll(locator).length;
        }
      } catch (e) { matchCount = 0; }

      if (matchCount === 0) {
        discarded.push({
          locator: locator, selectorType: selectorType, score: score,
          discardedReason: (selectorType === 'shadow-css') ? 'shadow-host-not-reachable' : (elSnap.shadowHosted ? 'shadow-dom-not-supported' : 'match-count-zero'),
        });
        return;
      }
      var uniqueAtRecordTime = matchCount === 1;
      var effectiveScore = uniqueAtRecordTime ? score : score * 0.6;
      candidates.push({
        locator: locator,
        selector: locator,            // backward-compat alias — healing engine uses this field
        selectorType: selectorType,
        score: score, effectiveScore: effectiveScore,
        uniqueAtRecordTime: uniqueAtRecordTime, matchCount: matchCount,
      });
    }

    // ── Strategy 1: test-authored data attributes (score 95) ─────────────────────
    var testAttrs = ['data-testid', 'data-cy', 'data-qa', 'data-automation'];
    for (var i = 0; i < testAttrs.length; i++) {
      var val = attrs[testAttrs[i]];
      if (val && val.trim()) tryCandidate(scopedCssLocator('[' + testAttrs[i] + '="' + cssAttrVal(val.trim()) + '"]'), scopedCssType(), 95);
    }

    // ── Strategy 2: aria-label CSS attribute selector (score 88) ─────────────────
    var ariaLabel = attrs['aria-label'];
    if (ariaLabel && ariaLabel.trim()) {
      tryCandidate(scopedCssLocator('[aria-label="' + cssAttrVal(ariaLabel.trim()) + '"]'), scopedCssType(), 88);
    }

    // ── Strategy 7: stable id (score 80) ─────────────────────────────────────────
    if (elSnap.id && !isDynamicId(elSnap.id)) {
      tryCandidate(scopedCssLocator('#' + elSnap.id), scopedCssType(), 80);
    }

    if (!fullScan) {
      // Sync phase only — return top-3 fast candidates (O(1) attribute reads)
      candidates.sort(function(a, b) { return b.effectiveScore - a.effectiveScore; });
      return candidates.slice(0, 3);
    }

    // ── Full scan (deferred phase) — strategies 3–10 ─────────────────────────────

    // Strategy 3: getByRole + accessible name (score 85)
    var implicitRoleMap = {
      button: 'button', a: 'link', select: 'combobox', textarea: 'textbox',
      h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading',
      h5: 'heading', h6: 'heading', nav: 'navigation', main: 'main',
    };
    var inputType = (attrs['type'] || '').toLowerCase();
    var implicitInputRole = inputType === 'checkbox' ? 'checkbox'
      : inputType === 'radio' ? 'radio' : 'textbox';
    var elRole = attrs['role'] || (tag === 'input' ? implicitInputRole : implicitRoleMap[tag]) || null;
    if (elRole) {
      var accessibleName = null;
      if (ariaLabel && ariaLabel.trim()) {
        accessibleName = ariaLabel.trim();
      } else if (attrs['aria-labelledby']) {
        var labelledByEl = document.getElementById(attrs['aria-labelledby']);
        if (labelledByEl) {
          accessibleName = (labelledByEl.innerText || labelledByEl.textContent || '').trim().replace(/\s+/g, ' ');
        }
      } else if (elSnap.innerText && elSnap.innerText.length >= 2 && elSnap.innerText.length <= 60) {
        accessibleName = elSnap.innerText;
      }
      if (accessibleName) {
        // Format: "role:roleName:accessibleName" — decodeSelector in recorderParser strips the
        // leading "role:" prefix before handing to buildLocatorExpr which uses split+join(':').
        tryCandidate('role:' + elRole + ':' + accessibleName, 'role', 85);
      }
    }

    // Strategy 4: label[for] association → getByLabel (score 82) + implicit label (score 78)
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (elSnap.id) {
        var labelForEl = null;
        try { labelForEl = document.querySelector('label[for="' + cssAttrVal(elSnap.id) + '"]'); } catch(e) {}
        if (labelForEl) {
          var labelForText = (labelForEl.innerText || labelForEl.textContent || '').trim();
          if (labelForText) tryCandidate('label:' + labelForText, 'label', 82);
        }
      }
      // Implicit wrapping label — re-query live element via data attribute
      if (!elSnap.id) {
        var implicitTid = attrs['data-testid'] || attrs['data-cy'];
        var liveByAttr = implicitTid
          ? document.querySelector('[data-testid="' + implicitTid + '"], [data-cy="' + implicitTid + '"]')
          : null;
        var wrappingLabel = liveByAttr ? liveByAttr.closest('label') : null;
        if (wrappingLabel) {
          var fullLabelText = (wrappingLabel.innerText || wrappingLabel.textContent || '').trim();
          var stripTarget = (attrs['value'] || attrs['placeholder'] || '').trim();
          var labelText = stripTarget ? fullLabelText.split(stripTarget).join('').trim() : fullLabelText;
          if (labelText) tryCandidate('label:' + labelText, 'label', 78);
        }
      }
    }

    // Strategy 5: placeholder attribute (score 75)
    var ph = attrs['placeholder'];
    if (ph && ph.trim()) tryCandidate(ph.trim(), 'placeholder', 75);

    // Strategy 6: name attribute (score 70)
    var nm = attrs['name'];
    if (nm && nm.trim()) tryCandidate(scopedCssLocator(tag + '[name="' + cssAttrVal(nm.trim()) + '"]'), scopedCssType(), 70);

    // Strategy 8: text content exact match (score 65)
    if (tag === 'button' || tag === 'a' || attrs['role'] === 'button' || attrs['role'] === 'link') {
      var btnText = elSnap.innerText;
      var wordCount = btnText ? btnText.split(/\s+/).length : 0;
      if (btnText && btnText.length >= 2 && btnText.length <= 50 && wordCount <= 8 && !/^\d+$/.test(btnText)) {
        tryCandidate(btnText, 'text', 65);
      }
    }

    // Strategy 9: nth-child relational anchor (score 50) — requires live DOM re-query
    {
      // If element has no id and no data-testid/data-cy, liveEl stays null.
      // Strategy 9 simply produces no candidate — this is correct behavior, not a bug.
      var liveEl9 = elSnap.id ? document.getElementById(elSnap.id) : null;
      if (!liveEl9) {
        var tid9 = attrs['data-testid'] || attrs['data-cy'];
        if (tid9) liveEl9 = document.querySelector('[data-testid="' + tid9 + '"], [data-cy="' + tid9 + '"]');
      }
      if (liveEl9) {
        var anchor = liveEl9.parentElement;
        var climb = 0;
        while (anchor && anchor !== document.body && climb < 5) {
          var anchorTestId = anchor.getAttribute('data-testid') || anchor.getAttribute('data-cy');
          var anchorId = anchor.id && !isDynamicId(anchor.id) ? anchor.id : null;
          if (anchorTestId || anchorId) {
            var anchorSel = anchorTestId ? '[data-testid="' + cssAttrVal(anchorTestId) + '"]' : '#' + anchorId;
            var siblings9 = Array.from(anchor.children).filter(function(c) { return c.tagName.toLowerCase() === tag; });
            var idx9 = siblings9.indexOf(liveEl9);
            if (idx9 >= 0) {
              tryCandidate(scopedCssLocator(anchorSel + ' ' + tag + ':nth-of-type(' + (idx9 + 1) + ')'), scopedCssType(), 50);
            }
            break;
          }
          anchor = anchor.parentElement;
          climb++;
        }
      }
    }

    // Strategy 10: XPath with text() (score 40)
    if (tag === 'button' || tag === 'a' || tag === 'h1' || tag === 'h2' ||
        tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
      var xpText = elSnap.innerText;
      if (xpText && xpText.length >= 2 && xpText.length <= 60) {
        tryCandidate('//' + tag + '[normalize-space(text())=' + xpathStr(xpText) + ']', 'xpath', 40);
      }
    }

    candidates.sort(function(a, b) { return b.effectiveScore - a.effectiveScore; });
    return candidates.slice(0, 10);
  }

  function scheduleUniversalEnrichment(el, stepRef, primarySel) {
    // stepRef is the meta object returned by buildStepMeta — mutated in place by the rIC callback.
    // Using object reference avoids stepId index lookup and push-order ambiguity.
    var elSnap = snapshotElement(el);
    var rIC = window.requestIdleCallback
      || function(fn, opts) { setTimeout(fn, (opts && opts.timeout) || 200); };
    rIC(function() {
      var enriched = buildUniversalAlternatives(elSnap, primarySel, { fullScan: true });
      var existing = Array.isArray(stepRef.alternatives) ? stepRef.alternatives : [];
      var seen = new Set(existing.map(function(a) { return a.locator || a.selector; }));
      var merged = existing.slice();
      for (var i = 0; i < enriched.length; i++) {
        var key = enriched[i].locator || enriched[i].selector;
        if (key && !seen.has(key)) { seen.add(key); merged.push(enriched[i]); }
      }
      merged.sort(function(a, b) { return (b.effectiveScore || b.score || 0) - (a.effectiveScore || a.score || 0); });
      stepRef.alternatives = merged.slice(0, 10);
    }, { timeout: 200 });
  }

  // ── Parent context qualifier — makes a non-unique selector unique ─────────────
  function addParentContext(baseCSS, el, maxClimb) {
    let parent = el.parentElement;
    let depth  = 0;
    while (parent && parent !== document.body && depth < maxClimb) {
      const ptag = parent.tagName.toLowerCase();
      if (parent.id && !isDynamicId(parent.id)) {
        const q = `#${parent.id} ${baseCSS}`;
        if (countMatches(q) === 1) return { sel: q, type: 'css' };
      }
      const pName = parent.getAttribute('name');
      if (pName) {
        const q = `${ptag}[name="${pName}"] ${baseCSS}`;
        if (countMatches(q) === 1) return { sel: q, type: 'css' };
      }
      const pTid = parent.getAttribute('data-testid');
      if (pTid) {
        const q = `[data-testid="${pTid}"] ${baseCSS}`;
        if (countMatches(q) === 1) return { sel: q, type: 'css' };
      }
      parent = parent.parentElement;
      depth++;
    }
    return null;
  }

  // ── Row-anchored XPath for table cells ───────────────────────────────────────
  function buildRowAnchoredXPath(el) {
    let row = el;
    while (row && row.tagName !== 'TR') row = row.parentElement;
    if (!row) return null;
    const cells = Array.from(row.querySelectorAll('td'));
    let anchor = null;
    for (const cell of cells) {
      if (cell.contains(el)) continue;
      const text = (cell.innerText || cell.textContent || '').trim().replace(/\s+/g, ' ');
      if (text && text.length >= 2 && text.length <= 50 && !/^\d+$/.test(text)) { anchor = text; break; }
    }
    if (!anchor) return null;
    const tag = el.tagName.toLowerCase();
    const al  = el.getAttribute('aria-label');
    const nm  = el.getAttribute('name');
    const tid = el.getAttribute('data-testid');
    const innerSel = al  ? `*[@aria-label="${al}"]`   :
                     nm  ? `${tag}[@name="${nm}"]`     :
                     tid ? `*[@data-testid="${tid}"]`  : tag;
    return `//tr[td[normalize-space(.)="${anchor}"]]//${innerSel}`;
  }

  // ── CR2: Relative XPath — always attribute-based, never /html/body/... ────────
  function buildRelativeXPath(el) {
    const tag = el.tagName.toLowerCase();
    const xpUnique = (expr) => {
      try {
        const res = document.evaluate(`count(${expr})`, document, null, XPathResult.NUMBER_TYPE, null);
        return res.numberValue === 1;
      } catch { return false; }
    };

    // 1. Stable id
    if (el.id && !isDynamicId(el.id)) {
      const x = `//*[@id="${el.id}"]`;
      if (xpUnique(x)) return x;
    }
    // 2. name
    const nm = el.getAttribute('name');
    if (nm) {
      const x = `//${tag}[@name="${nm}"]`;
      if (xpUnique(x)) return x;
    }
    // 3. data-testid / data-qa / data-cy
    for (const attr of ['data-testid', 'data-qa', 'data-cy']) {
      const v = el.getAttribute(attr);
      if (v) { const x = `//*[@${attr}="${v}"]`; if (xpUnique(x)) return x; }
    }
    // 4. aria-label
    const al = el.getAttribute('aria-label');
    if (al && al.trim()) {
      const x = `//*[@aria-label="${al.trim()}"]`;
      if (xpUnique(x)) return x;
    }
    // 5. for attribute (label elements)
    if (tag === 'label') {
      const forAttr = el.getAttribute('for');
      if (forAttr) { const x = `//label[@for="${forAttr}"]`; if (xpUnique(x)) return x; }
    }
    // 6. placeholder / title
    const ph = el.getAttribute('placeholder');
    if (ph && ph.trim()) { const x = `//${tag}[@placeholder="${ph.trim()}"]`; if (xpUnique(x)) return x; }
    const title = el.getAttribute('title');
    if (title && title.trim()) { const x = `//${tag}[@title="${title.trim()}"]`; if (xpUnique(x)) return x; }
    // 7. value attribute (buttons/inputs)
    const val = el.getAttribute('value');
    if (val && val.trim() && (tag === 'button' || tag === 'input')) {
      const x = `//${tag}[@value="${val.trim()}"]`; if (xpUnique(x)) return x;
    }
    // 8. Text content — uniqueness-verified; refined with parent anchor if ambiguous
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    if (text && text.length >= 2 && text.length <= 60) {
      const xSimple = `//${tag}[normalize-space(.)="${text}"]`;
      if (xpUnique(xSimple)) return xSimple;
      // Not unique — try anchoring to nearest stable ancestor
      let anc = el.parentElement, ad = 0;
      while (anc && anc !== document.body && ad < 4) {
        if (anc.id && !isDynamicId(anc.id)) {
          const x = `//*[@id="${anc.id}"]//${tag}[normalize-space(.)="${text}"]`;
          if (xpUnique(x)) return x;
        }
        const ancName = anc.getAttribute('name');
        if (ancName) {
          const x = `//${anc.tagName.toLowerCase()}[@name="${ancName}"]//${tag}[normalize-space(.)="${text}"]`;
          if (xpUnique(x)) return x;
        }
        anc = anc.parentElement; ad++;
      }
    }
    // 9. Relative positional within nearest stable ancestor (last resort)
    let anchor = el.parentElement, ad2 = 0;
    while (anchor && anchor !== document.body && ad2 < 6) {
      if ((anchor.id && !isDynamicId(anchor.id)) || anchor.getAttribute('data-testid') || anchor.getAttribute('name')) {
        const ancId = anchor.id && !isDynamicId(anchor.id)
          ? `@id="${anchor.id}"`
          : anchor.getAttribute('data-testid')
            ? `@data-testid="${anchor.getAttribute('data-testid')}"`
            : `@name="${anchor.getAttribute('name')}"`;
        const siblings = Array.from(anchor.querySelectorAll(tag));
        const idx      = siblings.indexOf(el) + 1;
        const x        = idx > 0 ? `//*[${ancId}]//${tag}[${idx}]` : `//*[${ancId}]//${tag}`;
        if (xpUnique(x)) {
          console.warn('[QA Recorder][WARN] Relative positional XPath — add data-testid or id for stability:', x);
          return x;
        }
      }
      anchor = anchor.parentElement; ad2++;
    }
    // Absolute last resort — anchored chain from nearest stable node
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.body) {
      const t    = node.nodeName.toLowerCase();
      const sibs = Array.from(node.parentElement?.children || []).filter(c => c.tagName === node.tagName);
      const pos  = sibs.indexOf(node) + 1;
      parts.unshift(sibs.length > 1 ? `${t}[${pos}]` : t);
      node = node.parentElement;
      if (node && node !== document.body && ((node.id && !isDynamicId(node.id)) || node.getAttribute('data-testid'))) {
        const anId = node.id && !isDynamicId(node.id)
          ? `@id="${node.id}"`
          : `@data-testid="${node.getAttribute('data-testid')}"`;
        parts.unshift(`//*[${anId}]`);
        console.warn('[QA Recorder][WARN] Anchored positional XPath:', parts.join('/'));
        return parts.join('/');
      }
    }
    console.warn('[QA Recorder][WARN] No stable locator — add data-testid, id, or aria-label');
    return '//' + parts.join('/');
  }

  // ── CR2: Master selector strategy ────────────────────────────────────────────
  //
  // Priority (CSS-first for direct stable attributes, semantic fallbacks after):
  //   1. data-testid / data-qa / data-cy   — explicit automation marker
  //   2. Stable id (#id)                   — direct, unique CSS (was working before)
  //   3. name attribute                    — stable form attribute
  //   4. aria-label                        — explicit accessibility label
  //   5. placeholder                       — stable form hint text
  //   6. for attribute on label            — label[for="X"] pattern
  //   7. Stable attribute CSS              — type+value, href, title, aria-controls
  //   7b. Scoped class CSS                 — nav-style a/button, stable class + ancestor class
  //                                           (avoids unreliable role:link on JS-driven anchors;
  //                                           see 2026-06-16 OPD Work RCA)
  //   8. Role + accessible name            — semantic fallback (text can change)
  //   9. Associated label text             — text-based fallback
  //  10. Row-anchored XPath               — table cells
  //  11. Relative XPath                   — last resort, never /html/body/...
  //
  // ── Signal Collection Layer ───────────────────────────────────────────────────
  // Phase 1: Passive semantic observation. Purely read-only. Framework-agnostic.
  //
  // Architecture:
  //   • collectSignals(el) iterates SIGNAL_PROVIDERS in priority order, merges
  //     results, and returns a typed signal map — never modifies the DOM.
  //   • Each provider is a self-describing object { name, priority, collect(ctx) }.
  //   • Adding a new signal type = push a new provider. collectSignals() never changes.
  //   • Provider failures are fully isolated — a crash in any provider cannot
  //     stop recording.
  //   • Signals are stored in postStep payloads (Phase 1) and persisted to
  //     locators.json (Phase 2) for use by the confidence-based resolver (Phase 3).
  //
  // Does NOT affect: locator generation, execution, healing, suppression, dedup.
  // Compatible with: Angular, React, Vue, Svelte, Web Components, Shadow DOM,
  //                  iframes, PrimeNG, Material UI, Ant Design, Fluent UI, plain HTML.

  const SIGNAL_SCHEMA_VERSION = 1;

  // Provider context — passed to every provider instead of raw element.
  // Phase 5 (Context Collector) will extend this with: shadowChain, iframeChain,
  // viewport rect, scrollContainer — without changing any provider signatures.
  function _buildSignalCtx(el) {
    return {
      element:  el,
      tagName:  el.tagName.toLowerCase(),
      document: el.ownerDocument || document,
      window:   (el.ownerDocument || document).defaultView || window,
      isShadow: !!(el.getRootNode && el.getRootNode() instanceof ShadowRoot),
      parent:   el.parentElement,
    };
  }

  // Signal providers — self-describing, sorted by priority at collection time.
  // Higher priority = more semantically authoritative. Deferred: React/Angular/
  // Vue/AG Grid/React Flow/Monaco providers belong in future phases.
  const SIGNAL_PROVIDERS = [
    {
      name: 'ARIA',
      priority: 100,
      collect(ctx) {
        const el = ctx.element;
        const results = [];
        const al = el.getAttribute('aria-label');
        if (al && al.trim()) results.push({ name: 'ariaLabel', value: al.trim(), confidence: 100 });
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          const refEl = ctx.document.getElementById(labelledBy.trim());
          const refText = refEl ? (refEl.innerText || refEl.textContent || '').trim().replace(/\s+/g, ' ') : '';
          if (refText && refText.length >= 2) results.push({ name: 'ariaLabelledbyText', value: refText, confidence: 98 });
        }
        const role = el.getAttribute('role');
        if (role && role.trim()) results.push({ name: 'role', value: role.trim(), confidence: 90 });
        return results;
      },
    },
    {
      name: 'Image',
      priority: 80,
      collect(ctx) {
        const img = ctx.element.querySelector('img[alt]');
        if (!img) return [];
        const alt = img.getAttribute('alt');
        return (alt && alt.trim()) ? [{ name: 'imgAlt', value: alt.trim(), confidence: 95 }] : [];
      },
    },
    {
      name: 'SVG',
      priority: 75,
      collect(ctx) {
        const el = ctx.element;
        const results = [];
        // Element itself is an SVG
        if (ctx.tagName === 'svg') {
          const selfAl = el.getAttribute('aria-label');
          if (selfAl && selfAl.trim()) {
            results.push({ name: 'svgAriaLabel', value: selfAl.trim(), confidence: 92 });
            return results;
          }
        }
        // Descendant SVG (light DOM)
        const svg = el.querySelector('svg[aria-label]');
        if (svg) {
          const svgAl = svg.getAttribute('aria-label');
          if (svgAl && svgAl.trim()) results.push({ name: 'svgAriaLabel', value: svgAl.trim(), confidence: 92 });
        }
        // Shadow root SVG (one level — deep traversal deferred to Phase 5)
        if (el.shadowRoot) {
          const shadowSvg = el.shadowRoot.querySelector('svg[aria-label]');
          if (shadowSvg) {
            const shadowAl = shadowSvg.getAttribute('aria-label');
            if (shadowAl && shadowAl.trim()) results.push({ name: 'svgAriaLabel', value: shadowAl.trim(), confidence: 88 });
          }
        }
        return results;
      },
    },
    {
      name: 'Form',
      priority: 70,
      collect(ctx) {
        const el = ctx.element;
        const results = [];
        const ph = el.getAttribute('placeholder');
        if (ph && ph.trim()) results.push({ name: 'placeholder', value: ph.trim(), confidence: 85 });
        const title = el.getAttribute('title');
        if (title && title.trim()) results.push({ name: 'title', value: title.trim(), confidence: 75 });
        if (el.id) {
          const lbl = ctx.document.querySelector(`label[for="${el.id}"]`);
          if (lbl) {
            const lblText = (lbl.innerText || lbl.textContent || '').trim().replace(/\s+/g, ' ');
            if (lblText && lblText.length >= 2) results.push({ name: 'labelText', value: lblText, confidence: 90 });
          }
        }
        return results;
      },
    },
    {
      name: 'Text',
      priority: 50,
      collect(ctx) {
        const el = ctx.element;
        const results = [];
        const innerText = (el.innerText || '').trim().replace(/\s+/g, ' ');
        const textContent = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (innerText) results.push({ name: 'innerText', value: innerText, confidence: 80 });
        if (textContent && textContent !== innerText) results.push({ name: 'textContent', value: textContent, confidence: 70 });
        return results;
      },
    },
    {
      name: 'Class',
      priority: 30,
      collect(ctx) {
        const el = ctx.element;
        const results = [];
        const stableClasses = Array.from(el.classList).filter(c =>
          c && !/\d{3,}|ng-tns|ng-star|active|selected|hover|focus|open|show|hide/.test(c));
        if (stableClasses.length) results.push({ name: 'classTokens', value: stableClasses, confidence: 40 });
        const parent = ctx.parent;
        if (parent) {
          results.push({ name: 'parentTag', value: parent.tagName.toLowerCase(), confidence: 30 });
          const parentStable = Array.from(parent.classList).filter(c =>
            c && !/\d{3,}|ng-tns|ng-star|active|selected|hover|focus|open|show|hide/.test(c));
          if (parentStable.length) results.push({ name: 'parentClassTokens', value: parentStable, confidence: 30 });
        }
        return results;
      },
    },
  ];

  // collectSignals(el) — single pass over providers, returns typed signal map + diagnostics.
  // Returns: { signals: SignalMap, signalCollection: SignalCollectionMeta }
  // Never throws — provider failures are fully isolated.
  function collectSignals(el) {
    if (!el || el.nodeType !== 1) return { signals: {}, signalCollection: { providersExecuted: 0, providersSucceeded: 0, providersFailed: 0, durationMs: 0 } };
    const ctx = _buildSignalCtx(el);
    const sorted = SIGNAL_PROVIDERS.slice().sort((a, b) => b.priority - a.priority);
    const signals = {};
    let succeeded = 0, failed = 0;
    const t0 = performance.now();
    for (const provider of sorted) {
      try {
        for (const hit of provider.collect(ctx)) {
          if (hit.value !== undefined && hit.value !== null && hit.value !== '') {
            signals[hit.name] = { value: hit.value, provider: provider.name, confidence: hit.confidence };
          }
        }
        succeeded++;
      } catch (_) {
        failed++;
        /* provider failure is isolated — never crashes the recorder */
      }
    }
    const durationMs = Math.round((performance.now() - t0) * 10) / 10;
    return {
      signals,
      signalCollection: { providersExecuted: sorted.length, providersSucceeded: succeeded, providersFailed: failed, durationMs },
    };
  }

  // Rule: CSS with a direct stable attribute always beats semantic/text selectors.
  function bestSelector(el, root) {
    if (!el || el.nodeType !== 1) return { sel: '', type: 'css' };
    const r   = root || document;
    const tag = el.tagName.toLowerCase();

    // Shadow DOM: element is inside a shadow root — build shadow-css locator.
    // Standard document.querySelectorAll() cannot pierce shadow roots so all
    // uniqueness checks below would return 0 and fall to XPath (which also fails).
    // Instead: resolve the shadow host, get a stable inner selector via the inner
    // shadow root, then compose "hostCSS >>> innerCSS" as the primary selector.
    if (isShadowHosted(el)) {
      // Find the immediate shadow root host
      let _srNode = el.parentNode;
      let _shadowRoot = null;
      while (_srNode) {
        if (_srNode instanceof ShadowRoot) { _shadowRoot = _srNode; break; }
        _srNode = _srNode.parentNode;
      }
      if (_shadowRoot && _shadowRoot.host) {
        const hostSel = bestStableHostSelector(_shadowRoot.host);
        if (hostSel) {
          // Build inner selector using shadow root as query root
          const innerResult = _bestSelectorInRoot(el, _shadowRoot);
          if (innerResult && innerResult.sel) {
            return { sel: hostSel + ' >>> ' + innerResult.sel, type: 'shadow-css' };
          }
        }
      }
      // No stable host — fall through to generic path (will likely produce poor selector but won't crash)
    }

    // G11: SVG elements — use dedicated SVG locator strategy before generic CSS
    if (el.namespaceURI === 'http://www.w3.org/2000/svg' || SVG_ACTIONABLE_TAGS.has(tag)) {
      return buildSvgLocator(el);
    }

    // G12: RF canvas node — el or any ancestor has rf__node-* testid (dynamic, not stable)
    // Walk up to find the RF node wrapper, use scoped CSS :has-text() to avoid matching
    // sidebar items that share the same label text (e.g. "Start" appears in both sidebar and canvas).
    {
      let rfAncestor = el;
      while (rfAncestor && rfAncestor !== document.body) {
        const tid = rfAncestor.getAttribute && rfAncestor.getAttribute('data-testid');
        if (tid && /^rf__node-/.test(tid)) {
          // OLD: return { sel: `text:${nodeText}`, type: 'text' };
          // text:X is ambiguous — sidebar nodes share same label text as canvas nodes
          const nodeText = (rfAncestor.innerText || rfAncestor.textContent || '').trim().replace(/\s+/g, ' ');
          if (nodeText && nodeText.length >= 2 && nodeText.length <= 80)
            return { sel: `.react-flow__node:has-text("${nodeText}")`, type: 'css' };
          break; // found wrapper but no text — fall through
        }
        rfAncestor = rfAncestor.parentElement;
      }
    }

    // 1. data-* automation attributes — gold standard
    for (const attr of ['data-testid', 'data-qa', 'data-cy', 'data-id', 'data-automation']) {
      const v = el.getAttribute(attr);
      if (v && v.trim()) {
        if (attr === 'data-testid') {
          // OLD: return { sel: `[data-testid="${v.trim()}"]`, type: 'testid' };
          // RF canvas nodes have dynamic IDs (rf__node-node_N) — not stable across sessions
          if (/^rf__node-/.test(v.trim())) {
            const nodeText = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
            if (nodeText && nodeText.length >= 2 && nodeText.length <= 80)
              return { sel: `.react-flow__node:has-text("${nodeText}")`, type: 'css' };
          }
          return { sel: `[data-testid="${v.trim()}"]`, type: 'testid' };
        }
        const css = `[${attr}="${v.trim()}"]`;
        if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
      }
    }

    // 2. Stable id — emit as type:'id' (raw value, no #) for Playwright getBy* parity
    if (el.id && !isDynamicId(el.id)) {
      const cssId = `#${el.id}`;
      if (countMatches(cssId, r) === 1) return { sel: el.id, type: 'id' };
      // ID not unique — qualify with tag as CSS fallback
      const cssTagId = `${tag}#${el.id}`;
      if (countMatches(cssTagId, r) === 1) return { sel: cssTagId, type: 'css' };
    }

    // 2.5. Disabled input with placeholder — name attribute is often shared across siblings
    // when inputs are disabled at record time (e.g. enabled by JS onclick). Use placeholder
    // as primary locator since it's unique and stable, skipping the ambiguous name check.
    if (tag === 'input' && el.disabled) {
      const ph = el.getAttribute('placeholder');
      if (ph && ph.trim()) {
        const cssPh = `input[placeholder="${ph.trim().replace(/"/g, '\\"')}"]`;
        if (countMatches(cssPh, r) === 1) return { sel: cssPh, type: 'css' };
        // Placeholder not unique — qualify with class
        const cls = el.getAttribute('class');
        if (cls) {
          const cssCls = `.${cls.trim().split(/\s+/)[0]}[placeholder="${ph.trim().replace(/"/g, '\\"')}"]`;
          if (countMatches(cssCls, r) === 1) return { sel: cssCls, type: 'css' };
        }
      }
    }

    // 3. name attribute — uniqueness verified
    // SKIP name if a visible associated label disagrees (e.g. SelectorHub nameField() reuses
    // input[name="email"] but shows it as "First Name" — prefer the label locator instead).
    const nm = el.getAttribute('name');
    if (nm) {
      // Check for a contradicting visible label before committing to name
      let labelDisagrees = false;
      if (el.id && !isDynamicId(el.id)) {
        const lbl = document.querySelector(`label[for="${el.id}"]`);
        const lblText = lbl ? (lbl.textContent || '').trim().toLowerCase() : '';
        if (lblText && lblText.length >= 2 && !lblText.includes(nm.toLowerCase())) {
          labelDisagrees = true;
        }
      }
      if (!labelDisagrees) {
        const cssName = `${tag}[name="${nm}"]`;
        if (countMatches(cssName, r) === 1) return { sel: cssName, type: 'name' };
        const parentCtx = addParentContext(cssName, el, 3);
        if (parentCtx) return parentCtx;
      }
    }

    // 3.5. Combobox role: PrimeNG p-dropdown trigger has role="combobox".
    // Return combobox:<ariaLabel> BEFORE step 4 so N15 collapse in recorderParser fires.
    // When no aria-label (unselected dropdown), fall back to placeholder span text and emit
    // combobox-ph:<text> instead. Codegen generates :has-text() CSS for this variant.
    {
      const cbRole = el.getAttribute('role');
      if (cbRole === 'combobox') {
        const cbAl = (el.getAttribute('aria-label') || '').trim();
        if (cbAl) return { sel: `combobox:${cbAl}`, type: 'role' };
        // No aria-label: try placeholder span (unselected PrimeNG p-dropdown)
        const phEl = el.querySelector && el.querySelector('.p-dropdown-label, .p-placeholder');
        const phText = phEl ? (phEl.textContent || '').trim().replace(/\s+/g, ' ') : '';
        if (phText) return { sel: `combobox-ph:${phText}`, type: 'role' };
        // No aria-label AND no visible placeholder (e.g. app-dropdown custom wrapper with no
        // ariaLabel binding) — walk ancestors to find a custom component with formcontrolname
        // and emit customTag[formcontrolname="X"] [role="combobox"] as a scoped CSS locator.
        // Example: app-dropdown[formcontrolname="martialStatus"] [role="combobox"]
        //          app-dropdown[formcontrolname="careProfessionalSpecialtyGroupIDP"] [role="combobox"]
        {
          let cbAnc = el.parentElement;
          let cbClimb = 0;
          while (cbAnc && cbAnc !== document.body && cbClimb < 10) {
            const cbAncTag = (cbAnc.tagName || '').toLowerCase();
            const cbFc = cbAnc.getAttribute('formcontrolname');
            if (cbFc && cbFc !== 'null' && cbFc !== '' && cbAncTag.includes('-')) {
              const css = `${cbAncTag}[formcontrolname="${cbFc}"] [role="combobox"]`;
              if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
              break; // found custom ancestor but not unique — stop climbing
            }
            cbAnc = cbAnc.parentElement;
            cbClimb++;
          }
        }
      }
    }

    // 4. aria-label — uniqueness verified via XPath count
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim()) {
      try {
        const xAria = `//*[@aria-label="${ariaLabel.trim()}"]`;
        const cnt   = document.evaluate(`count(${xAria})`, document, null, XPathResult.NUMBER_TYPE, null);
        if (cnt.numberValue === 1) return { sel: xAria, type: 'xpath' };
        const xTagAria = `//${tag}[@aria-label="${ariaLabel.trim()}"]`;
        const cnt2     = document.evaluate(`count(${xTagAria})`, document, null, XPathResult.NUMBER_TYPE, null);
        if (cnt2.numberValue === 1) return { sel: xTagAria, type: 'xpath' };
      } catch {}
    }

    // 4.5. Angular/PrimeNG custom component ancestor with formcontrolname — for input elements
    // that lack id/name/aria-label. Generalised from the original p-calendar-only check.
    // Strategy A: formcontrolname directly on the input itself (e.g. <input formcontrolname="aadhaarNumber">)
    // Strategy B: custom component ancestor (tag with hyphen) that carries formcontrolname
    //             e.g. <p-calendar formcontrolname="dob"><input>  →  p-calendar[formcontrolname="dob"] input
    //                  <app-input formcontrolname="mobile"><input> → app-input[formcontrolname="mobile"] input
    if (tag === 'input' || tag === 'textarea') {
      // Strategy A — direct attribute on element
      const directFc = el.getAttribute('formcontrolname');
      if (directFc && directFc !== 'null' && directFc !== '') {
        const css = `${tag}[formcontrolname="${directFc}"]`;
        if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
      }
      // Strategy B — custom component ancestor
      let fcAnc = el.parentElement;
      let fcClimb = 0;
      while (fcAnc && fcAnc !== document.body && fcClimb < 8) {
        const fcAncTag = (fcAnc.tagName || '').toLowerCase();
        const fc = fcAnc.getAttribute('formcontrolname') || fcAnc.getAttribute('ng-reflect-name');
        if (fc && fc !== 'null' && fc !== '' && fcAncTag.includes('-')) {
          const css = `${fcAncTag}[formcontrolname="${fc}"] ${tag}`;
          if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
          break;
        }
        fcAnc = fcAnc.parentElement;
        fcClimb++;
      }
    }

    // 5. Placeholder — uniqueness verified (many pages repeat placeholder text across multiple inputs)
    const ph = el.getAttribute('placeholder');
    if (ph && ph.trim() && !/^[_\/ ]+$/.test(ph.trim())) {
      const phCss = `${tag}[placeholder="${ph.trim().replace(/"/g, '\\"')}"]`;
      if (countMatches(phCss, r) === 1) return { sel: `placeholder:${ph.trim()}`, type: 'placeholder' };
      // OLD (REMOVED -- the premise was false): a visible-only count fallback, justified as
      // "Playwright getByPlaceholder() filters to visible elements, so emit placeholder: type
      // when exactly 1 visible element matches". Playwright does NOT filter locators by
      // visibility -- strict mode counts EVERY match and throws before any visibility check.
      // So when a page had 4 identical <input placeholder="Enter your company"> with 3 hidden
      // at record time, visibleCount===1 emitted placeholder:, and playback failed with
      // "strict mode violation: resolved to 4 elements". The full-DOM count on the line above
      // is the only safe test; a non-unique placeholder must fall through to the
      // parent-context / row-anchored XPath strategies below, which disambiguate properly.
      // OLD: try {
      // OLD:   const visibleCount = Array.from((r || document).querySelectorAll(phCss))
      // OLD:     .filter(e => e.offsetParent !== null).length;
      // OLD:   if (visibleCount === 1) return { sel: `placeholder:${ph.trim()}`, type: 'placeholder' };
      // OLD: } catch {}
      // Not unique even visibly — try scoping to nearest stable ancestor
      const phCtx = addParentContext(phCss, el, 4);
      if (phCtx) return phCtx;
      // Fall through to row-anchored XPath (step 10) which handles repeated table rows
    }

    // 6. for attribute on label → label[for="X"]
    if (tag === 'label') {
      const forAttr = el.getAttribute('for');
      if (forAttr) {
        const cssFor = `label[for="${forAttr}"]`;
        if (countMatches(cssFor, r) === 1) return { sel: cssFor, type: 'css' };
      }
    }

    // 7. Stable attribute CSS (type+value, href, title, aria-controls)
    const elType = el.getAttribute('type');
    const elVal  = el.getAttribute('value');
    if (elType && elVal) {
      const css = `${tag}[type="${elType}"][value="${elVal}"]`;
      if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
    }
    if (elType && (tag === 'input' || tag === 'button')) {
      const css = `${tag}[type="${elType}"]`;
      if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
    }
    const href = el.getAttribute('href');
    if (tag === 'a' && href && !href.startsWith('#') && href.length <= 80) {
      const css = `a[href="${href}"]`;
      if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
    }
    const titleAttr = el.getAttribute('title');
    if (titleAttr && titleAttr.trim()) {
      const css = `${tag}[title="${titleAttr.trim()}"]`;
      if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
    }
    const ariaControls = el.getAttribute('aria-controls');
    if (ariaControls) {
      const css = `[aria-controls="${ariaControls}"]`;
      if (countMatches(css, r) === 1) return { sel: css, type: 'css' };
    }

    // 7b. Scoped class CSS for nav-style anchors/buttons with no other stable attribute.
    // WHY: elements like sidebar menu items (href="javascript:void(0)") have no testid/id/
    // name/aria-label/href-value, so they used to fall straight to step 8 (role:link/role:button).
    // role:link is unreliable for these — confirmed live on qa.bmchealth.in: the "OPD Work"
    // sidebar anchor's Chromium-computed accessible role is "generic", not "link", even though
    // the tag is <a>. The page also renders a SECOND hidden flattened nav tree with its own
    // "OPD Work" entry, so an unscoped role/text locator can collide with it. Scoping to the
    // nearest ancestor's stable class (e.g. .sidebar-menu-wrapper) avoids that collision.
    // Narrow on purpose: only a/button tags that already failed steps 1-7, so unrelated
    // elements (inputs, divs with testid, etc.) are completely unaffected.
    if (tag === 'a' || tag === 'button') {
      const stableElClasses = Array.from(el.classList).filter(c =>
        c && !/\d{3,}|active|selected|hover|focus|open|show|hide|ng-star-inserted|p-ripple|p-element/.test(c));
      const navText = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      if (stableElClasses.length && navText && navText.length >= 2 && navText.length <= 60) {
        let ancestor = el.parentElement;
        let climb = 0;
        while (ancestor && ancestor !== document.body && climb < 4) {
          const ancClasses = Array.from(ancestor.classList).filter(c =>
            c && !/\d{3,}|active|selected|hover|focus|open|show|hide/.test(c));
          if (ancClasses.length) {
            const baseSel = `.${ancClasses[0]} ${tag}.${stableElClasses[0]}`;
            // :has-text() is a Playwright-only pseudo — querySelectorAll throws on it in the
            // browser. Use innerText matching on pre-queried siblings as the disambiguation
            // mechanism instead of a :has-text() querySelectorAll call.
            let scopedSel;
            try {
              // Collect all same-class sibling links via standard CSS (no :has-text here — invalid in browser).
              // Then check if navText is a prefix of any sibling's text.
              // Playwright's :has-text() does SUBSTRING matching, so "Registration & Billing" would
              // also match "Registration & Billing - New". Add :not(:has-text("longer")) to exclude those.
              const candidateSiblings = Array.from(document.querySelectorAll(baseSel));
              const allTexts = candidateSiblings.map(s => (s.innerText || s.textContent || '').trim().replace(/\s+/g, ' '));
              const longerTexts = allTexts.filter(t => t !== navText && t.startsWith(navText));
              if (longerTexts.length > 0) {
                const notPart = longerTexts.map(t => `:not(:has-text("${t}"))`).join('');
                scopedSel = `${baseSel}:has-text("${navText}")${notPart}`;
              } else {
                scopedSel = `${baseSel}:has-text("${navText}")`;
              }
            } catch (_e) {
              scopedSel = `${baseSel}:has-text("${navText}")`;
            }
            return { sel: scopedSel, type: 'css' };
          }
          ancestor = ancestor.parentElement;
          climb++;
        }
      }
    }

    // 8. Role + accessible name — semantic fallback (only when no stable CSS found)
    const elRole = el.getAttribute('role') || (
      tag === 'button' ? 'button' : tag === 'a' ? 'link' : tag === 'select' ? 'combobox' : null
    );
    if (elRole) {
      const al = el.getAttribute('aria-label');
      if (al && al.trim()) return { sel: `role:${elRole}:${al.trim()}`, type: 'role' };
      const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      if (text && text.length >= 2 && text.length <= 60) return { sel: `role:${elRole}:${text}`, type: 'role' };
    }

    // 9. Associated label text — text-based fallback (only when no stable CSS found)
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const lbl = getAssociatedLabel(el);
      if (lbl) return { sel: `label:${lbl}`, type: 'label' };
    }

    // 9b. nth / last — positional CSS when element is in a small, stable set
    // Only triggers when all earlier strategies failed (no stable id/name/label/role).
    // Format: "cssSelector:N" for nth, "cssSelector" for last — decoded by codegenGenerator.
    {
      const stableClasses = Array.from(el.classList).filter(c => !/\d{3,}|active|selected|hover|focus|open|show|hide/.test(c));
      const shortCss      = stableClasses.length ? `${tag}.${stableClasses[0]}` : tag;
      const siblings      = Array.from((r || document).querySelectorAll(shortCss));
      const total         = siblings.length;
      if (total >= 2 && total <= 20) {
        const idx = siblings.indexOf(el);
        if (idx !== -1) {
          if (idx === total - 1 && total <= 10) {
            return { sel: shortCss, type: 'last' };
          }
          if (idx <= 4) {
            return { sel: `${shortCss}:${idx}`, type: 'nth' };
          }
        }
      }
    }

    // 10. Row-anchored XPath for table cells
    const rowXPath = buildRowAnchoredXPath(el);
    if (rowXPath) return { sel: rowXPath, type: 'xpath' };

    // 11. Relative XPath — always attribute-based, never /html/body/...
    return { sel: buildRelativeXPath(el), type: 'xpath' };
  }

  // ── P1: Self-Healing helpers ──────────────────────────────────────────────────

  function normalizePageKey(url) {
    try {
      const u = new URL(url);
      const path = u.pathname
        .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
        .replace(/\/\d+/g, '/:id');
      return u.hostname + path;
    } catch { return url; }
  }

  function computeImportanceScore(el) {
    if (!el || el.nodeType !== 1) return 0;
    let score = 50;
    const tid  = el.getAttribute('data-testid');
    const al   = el.getAttribute('aria-label');
    const role = el.getAttribute('role') ||
      (el.tagName.toLowerCase() === 'button' ? 'button' :
       el.tagName.toLowerCase() === 'a'      ? 'link'   : null);
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    if (tid)                                          score += 50;
    if (al && al.trim())                              score += 40;
    if (text && text.length >= 2 && text.length <= 60) score += 35;
    if (role)                                         score += 30;
    if (el.id && !isDynamicId(el.id))                 score += 25;
    else if (el.id && isDynamicId(el.id))             score -= 20;
    return Math.max(0, Math.min(100, score));
  }

  function buildHealingProfile(el) {
    if (!el || el.nodeType !== 1) return null;
    const parent   = el.parentElement;
    const siblings = parent ? Array.from(parent.children) : [];
    let depth = 0, node = el;
    while (node && node !== document.body) { depth++; node = node.parentElement; }
    const classes = Array.from(el.classList)
      .filter(c => c && c.length >= 2 && c.length <= 50 && !/^\d+$/.test(c) && !/[a-f0-9]{6,}/.test(c))
      .slice(0, 8);
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    const parentCls = parent && typeof parent.className === 'string'
      ? parent.className.split(/\s+/).filter(c => c && c.length >= 2 && c.length <= 40)[0] || null
      : null;
    // Resolve shadow host CHAIN for elements inside shadow roots (WP-6: full chain, not innermost only)
    // OLD (pre-WP-6): single innermost host via a local walk — see shadowHostChain() for the shared impl.
    var _isShadow = isShadowHosted(el);
    var _shadowHostSel = _isShadow ? shadowHostChain(el) : null;
    return {
      tag:                el.tagName.toLowerCase(),
      text:               text && text.length <= 100 ? text : null,
      ariaLabel:          el.getAttribute('aria-label') || null,
      role:               el.getAttribute('role') || null,
      classes,
      placeholder:        el.getAttribute('placeholder') || null,
      testId:             el.getAttribute('data-testid') || null,
      // Extended fingerprint fields (v5+ recorder)
      name:               el.getAttribute('name') || null,
      id:                 (el.id && !isDynamicId(el.id)) ? el.id : null,
      type:               el.getAttribute('type') || null,
      dataid:             el.getAttribute('data-id') || el.getAttribute('dataid') || null,
      isShadow:           _isShadow,
      shadowHostSelector: _shadowHostSel,
      widgetRule:         resolveWidget(el, frameworkHints) || null,
      parentTag:          parent ? parent.tagName.toLowerCase() : null,
      parentId:           (parent && parent.id && !isDynamicId(parent.id)) ? parent.id : null,
      parentClass:        parentCls,
      domDepth:           depth,
      siblingIndex:       siblings.indexOf(el),
      capturedAt:         new Date().toISOString(),
      capturedFrom:       'recorder',
    };
  }

  function buildAlternatives(el, primarySel) {
    if (!el || el.nodeType !== 1) return [];
    var elSnap = snapshotElement(el);
    // Run full scan synchronously — postStep() serializes immediately so deferred enrichment
    // via rIC would be too late (step already POSTed to server by the time rIC fires).
    return buildUniversalAlternatives(elSnap, primarySel, { fullScan: true });
  }

  function buildStepMeta(el, primarySel) {
    if (!el || el.nodeType !== 1) return {};
    var meta = {
      healingProfile:  buildHealingProfile(el),
      alternatives:    buildAlternatives(el, primarySel),
      importanceScore: computeImportanceScore(el),
      pageKey:         normalizePageKey(location.href),
    };
    return meta;
  }

  // ── CR3: Smart human-readable name ───────────────────────────────────────────
  function smartName(el) {
    if (!el) return '';
    const al = el.getAttribute('aria-label');
    if (al && al.trim()) return al.trim();
    const title = el.getAttribute('title');
    if (title && title.trim()) return title.trim();
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    if (text && text.length <= 60) return text;
    // For <label> elements: use the "for" attribute to derive the referenced field's name
    if (el.tagName.toLowerCase() === 'label') {
      const forAttr = el.getAttribute('for');
      if (forAttr) {
        const field = document.getElementById(forAttr);
        if (field) {
          const fieldAl = field.getAttribute('aria-label');
          if (fieldAl && fieldAl.trim()) return fieldAl.trim();
          const fieldPh = field.getAttribute('placeholder');
          if (fieldPh && fieldPh.trim()) return fieldPh.trim();
          const fieldNm = field.getAttribute('name');
          if (fieldNm) return fieldNm.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        }
        return forAttr.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      }
    }
    const lbl = getAssociatedLabel(el);
    if (lbl) return lbl;
    const tid = el.getAttribute('data-testid');
    if (tid) return tid.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    if (el.id && !isDynamicId(el.id)) return el.id.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const ph = el.getAttribute('placeholder');
    if (ph && ph.trim()) return ph.trim();
    const nm = el.getAttribute('name');
    if (nm) return nm.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const role = el.getAttribute('role');
    return `${el.tagName.toLowerCase()}${role ? ' (' + role + ')' : ''}`;
  }

  // ── CR3: Spinner / AJAX detection ────────────────────────────────────────────
  // Returns true if the page currently has a visible loading spinner or AJAX indicator.
  // Used to delay FILL emit — if user types and submits before spinner clears,
  // the FILL is still buffered and will emit when typing stops (via flushPendingFill).
  const SPINNER_SEL = [
    '[role="progressbar"]', '[aria-busy="true"]', '.fa-spin',
    'mat-spinner', 'mat-progress-spinner',
    '[class*="spinner"]', '[class*="skeleton"]', '[class*="shimmer"]',
    '[class*="loader"]:not([class*="preloader"])',
  ].join(',');

  // ── Toast / Validation / Flash message selectors ────────────────────────────
  // Covers: Toastr, SweetAlert2, Material Snackbar, Bootstrap Toast/Alert,
  //         Angular Material, Ant Design message, Semantic UI, inline validation errors.
  const TOAST_SEL = [
    // ARIA roles — framework-agnostic
    '[role="alert"]', '[role="status"]', '[role="log"]',
    // Common toast libraries
    '.toast', '.toast-message', '.toast-container .toast-body',
    '.toastr', '.ngx-toastr',
    '.mat-snack-bar-container', '.mat-simple-snackbar',
    '.swal2-popup .swal2-html-container', '.swal2-toast',
    '.ant-message-notice-content', '.ant-notification-notice-message',
    '.p-toast-message', '.p-toast-detail',   // PrimeNG
    '.iziToast-message',
    // Bootstrap alerts / toasts
    '.alert:not(.alert-dismissible .btn)', '.bs-toast',
    // Generic flash / notification patterns
    '[class*="notification"]:not([class*="icon"])',
    '[class*="flash-message"]', '[class*="flash-notice"]',
    '[class*="banner-message"]',
    '[data-notify]', '[data-alert]',
    // Modal / dialog content — capture text when dialog appears
    '[role="dialog"] .modal-body', '[role="dialog"] .dialog-content',
    '[role="alertdialog"]',
    '.modal.show .modal-body', '.modal.show .modal-title',
    '.mat-dialog-container .mat-dialog-content',
    '.p-dialog-content',                   // PrimeNG dialog
    '.cdk-overlay-container .mat-dialog-content',
    // Tooltip validation messages
    '[role="tooltip"]',
    '[class*="tooltip"]:not([class*="tooltip-arrow"]):not([class*="tooltip-inner"])',
    '.tippy-content',                       // Tippy.js
    '.p-tooltip-text',                      // PrimeNG tooltip
  ].join(',');

  const VALIDATION_SEL = [
    // ARIA invalid fields
    '[aria-invalid="true"]',
    // Common validation error patterns
    '.invalid-feedback', '.field-error', '.error-message',
    '.mat-error', '.mat-form-field-subscript-wrapper .mat-error',
    '.ant-form-item-explain-error',
    '.p-error',               // PrimeNG
    '.form-error', '.form__error',
    '[class*="validation-error"]', '[class*="error-text"]',
    '[class*="help-block"][class*="error"]',
    '.ng-invalid ~ .error', '.ng-touched.ng-invalid + span',
  ].join(',');

  // Dedup window for toast asserts — don't re-emit same text within 2s
  let _lastToastEmit = { text: '', ts: 0 };

  // Set of nodes already seen in this toast-detection pass (cleared per mutation batch)
  const _seenToastNodes = new WeakSet();

  // Debounce timer for mutation-triggered toast scan
  let _toastScanTimer = null;

  function _getVisibleText(el) {
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function _isToastVisible(el) {
    try {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) < 0.05) return false;
      return true;
    } catch { return false; }
  }

  // Check whether el is a QA Recorder's own toast (purple overlay) — never capture these
  function _isRecorderOwnToast(el) {
    try {
      const style = window.getComputedStyle(el);
      return style.background.includes('124, 58, 237') ||   // rgb(124,58,237)
             style.backgroundColor.includes('124, 58, 237') ||
             (el.style.background && el.style.background.includes('#7c3aed'));
    } catch { return false; }
  }

  function _emitToastAssert(text, selector, selectorType) {
    const now = Date.now();
    if (_lastToastEmit.text === text && now - _lastToastEmit.ts < 5000) return; // deduplicate (5s window prevents React re-render bursts)
    _lastToastEmit = { text, ts: now };
    if (!shouldEmit('ASSERT_TOAST', selector, text)) return;
    recordEmit('ASSERT_TOAST', selector, text);
    postStep({
      eventType:    'ASSERT_TOAST',
      selector,
      selectorType: selectorType || 'css',
      value:        text,
      smartName:    'Assert Toast Message',
      tagName:      '',
      url:          location.href,
    });
  }

  function _emitValidationAssert(text, selector, selectorType) {
    const now = Date.now();
    if (!shouldEmit('ASSERT_TEXT', selector, text)) return;
    recordEmit('ASSERT_TEXT', selector, text);
    postStep({
      eventType:    'ASSERT_TEXT',
      selector,
      selectorType: selectorType || 'css',
      value:        text,
      smartName:    'Assert Validation Message',
      tagName:      '',
      url:          location.href,
    });
  }

  // Scan for newly appeared toast/validation nodes and emit asserts
  function _scanForToastsAndValidation(addedNodes) {
    if (!_active) return;

    // 1. Check toast-role nodes added to DOM
    addedNodes.forEach(node => {
      if (!node || node.nodeType !== 1) return;
      if (_seenToastNodes.has(node)) return;

      // Match node itself or any descendant matching TOAST_SEL
      const candidates = [];
      if (node.matches && node.matches(TOAST_SEL)) candidates.push(node);
      if (node.querySelectorAll) {
        node.querySelectorAll(TOAST_SEL).forEach(c => candidates.push(c));
      }

      candidates.forEach(el => {
        if (_seenToastNodes.has(el)) return;
        // OLD: _seenToastNodes.add(el) before visibility check — permanently blocked re-show detection
        if (!_isToastVisible(el)) return;
        if (_isRecorderOwnToast(el)) return;

        // RC4: skip PrimeNG sidebar nav tooltip panels (pn_id_XXX_tooltip, pn_id_XXX_content).
        // These are nav menu overlays that become visible when the sidebar renders, not real toasts.
        const elId = el.id || '';
        if (/^pn_id_\d+_(tooltip|panel|content)/i.test(elId)) return;
        const tooltipAncestor = el.closest && el.closest('[id]');
        if (tooltipAncestor && /^pn_id_\d+_(tooltip|panel|content)/i.test(tooltipAncestor.id || '')) return;

        // For PrimeNG toasts (.p-toast-message, .p-toast-detail): bestSelector falls to
        // XPath normalize-space(.) which includes icon + close-button text and breaks at
        // playback. Instead, always use the stable .p-toast-summary span as the text source
        // and .p-toast-message-content as the locator — unambiguous and works with toContainText.
        const isPrimeNgToast = el.classList.contains('p-toast-message') ||
                               el.classList.contains('p-toast-detail') ||
                               el.classList.contains('p-toast-message-content') ||
                               el.classList.contains('p-toast-summary');
        if (isPrimeNgToast) {
          const summaryEl = el.classList.contains('p-toast-summary')
            ? el
            : el.querySelector('.p-toast-summary') ||
              el.closest('.p-toast-message')?.querySelector('.p-toast-summary');
          const toastText = summaryEl
            ? (summaryEl.textContent || '').trim()
            : _getVisibleText(el);
          if (!toastText || toastText.length < 2) return;
          _seenToastNodes.add(el);
          _emitToastAssert(toastText, '.p-toast-message-content', 'css');
          return;
        }

        const text = _getVisibleText(el);
        if (!text || text.length < 2) return;

        _seenToastNodes.add(el); // only mark seen after confirmed visible + has text
        const loc = bestSelector(el);
        _emitToastAssert(text, loc.sel, loc.type);
      });

      // Match inline validation errors
      const valCandidates = [];
      if (node.matches && node.matches(VALIDATION_SEL)) valCandidates.push(node);
      if (node.querySelectorAll) {
        node.querySelectorAll(VALIDATION_SEL).forEach(c => valCandidates.push(c));
      }
      valCandidates.forEach(el => {
        if (_seenToastNodes.has(el)) return;
        // OLD: _seenToastNodes.add(el) before visibility check — permanently blocked re-show detection
        if (!_isToastVisible(el)) return;

        const text = _getVisibleText(el);
        if (!text || text.length < 2) return;

        _seenToastNodes.add(el); // only mark seen after confirmed visible + has text
        const loc = bestSelector(el);
        _emitValidationAssert(text, loc.sel, loc.type);
      });
    });

    // 2. Also scan existing DOM for any toast that became visible (attribute mutation)
    // Debounced to avoid hammering on rapid attribute changes
    clearTimeout(_toastScanTimer);
    _toastScanTimer = setTimeout(() => {
      if (!_active) return;
      // Scan toasts
      document.querySelectorAll(TOAST_SEL).forEach(el => {
        if (_seenToastNodes.has(el)) return;
        if (!_isToastVisible(el)) return;
        if (_isRecorderOwnToast(el)) return;
        const isPrimeNgToast2 = el.classList.contains('p-toast-message') ||
                                el.classList.contains('p-toast-detail') ||
                                el.classList.contains('p-toast-message-content') ||
                                el.classList.contains('p-toast-summary');
        if (isPrimeNgToast2) {
          const summaryEl2 = el.classList.contains('p-toast-summary')
            ? el
            : el.querySelector('.p-toast-summary') ||
              el.closest('.p-toast-message')?.querySelector('.p-toast-summary');
          const toastText2 = summaryEl2
            ? (summaryEl2.textContent || '').trim()
            : _getVisibleText(el);
          if (!toastText2 || toastText2.length < 2) return;
          _seenToastNodes.add(el);
          _emitToastAssert(toastText2, '.p-toast-message-content', 'css');
          return;
        }
        const text = _getVisibleText(el);
        if (!text || text.length < 2) return;
        _seenToastNodes.add(el);
        const loc = bestSelector(el);
        _emitToastAssert(text, loc.sel, loc.type);
      });
      // Scan validation errors — same toggle-visibility pattern as toasts
      document.querySelectorAll(VALIDATION_SEL).forEach(el => {
        if (_seenToastNodes.has(el)) return;
        if (!_isToastVisible(el)) return;
        const text = _getVisibleText(el);
        if (!text || text.length < 2) return;
        _seenToastNodes.add(el);
        const loc = bestSelector(el);
        _emitValidationAssert(text, loc.sel, loc.type);
      });
    }, 300);
  }

  function isPageLoading() {
    try {
      const spinners = document.querySelectorAll(SPINNER_SEL);
      for (const s of spinners) {
        const r = s.getBoundingClientRect();
        if (r.width >= 4 || r.height >= 4) return true;
      }
    } catch {}
    return false;
  }

  // ── CR2: Deduplication helpers ────────────────────────────────────────────────

  // Snapshot of element's interactive state — allows re-recording same element
  // when its state changes (accordion toggle, checkbox, tab selection, etc.)
  function elementStateHash(el) {
    return [
      el.getAttribute('aria-expanded'),
      el.getAttribute('aria-checked'),
      el.getAttribute('aria-selected'),
      el.getAttribute('aria-pressed'),
      el.checked,
      el.value,
    ].join('|');
  }

  // Central emit gate — blocks cross-event noise and exact duplicates
  function shouldEmit(eventType, selector, value) {
    const now  = Date.now();
    const last = _lastEmitted;
    // Block exact duplicate (same type + selector + value within 2s)
    if (last.eventType === eventType && last.selector === selector && last.value === value && now - last.ts < 2000) return false;
    // Block CLICK immediately after FILL on same element (FILL already implies interaction)
    if (eventType === 'CLICK' && last.eventType === 'FILL' && last.selector === selector && now - last.ts < 1500) return false;
    // Block CLICK immediately after SELECT on same element (browser synthetic post-select click)
    if (eventType === 'CLICK' && last.eventType === 'SELECT' && last.selector === selector && now - last.ts < 1500) return false;
    // Block FILL with identical value on same selector (re-focused without changing)
    if (eventType === 'FILL' && last.eventType === 'FILL' && last.selector === selector && last.value === value) return false;
    // Block duplicate ASSERT (text/toast/visible) with same value within 5s regardless of selector
    const assertTypes = new Set(['ASSERT_TEXT', 'ASSERT_TOAST', 'ASSERT_VISIBLE']);
    if (assertTypes.has(eventType) && assertTypes.has(last.eventType) && last.value === value && now - last.ts < 5000) return false;
    return true;
  }

  function recordEmit(eventType, selector, value) {
    _lastEmitted = { eventType, selector, value, ts: Date.now() };
  }

  // Smart FILL merge — emit buffered fill (called when timer fires or focus moves away)
  // CR3: if page is still loading (spinner visible), reschedule and wait for idle.
  function flushPendingFill() {
    if (!_pendingFill) return;
    clearTimeout(_pendingFill.timer);
    const f = _pendingFill;

    // CR3: spinner guard — page is still loading, retry after 300ms
    if (isPageLoading()) {
      f.timer = setTimeout(flushPendingFill, 300);
      return;
    }

    _pendingFill = null;
    if (!shouldEmit('FILL', f.loc.sel, f.value)) return;
    recordEmit('FILL', f.loc.sel, f.value);
    postStep({
      eventType:    'FILL',
      selector:     f.loc.sel,
      selectorType: f.loc.type,
      value:        f.value,
      smartName:    smartName(f.el),
      tagName:      f.el.tagName.toLowerCase(),
      url:          location.href,
      ...collectSignals(f.el),
      signalSchemaVersion: SIGNAL_SCHEMA_VERSION,
      ...buildStepMeta(f.el, f.loc.sel),
    }, f.srcDoc || document);
  }

  // ── Event handlers ────────────────────────────────────────────────────────────
  // Tags that are purely decorative children — clicks should be attributed to
  // the nearest interactive ancestor (button, a, [role=button], etc.) so that
  // bestSelector / healing profiles are built on the stable parent, not the icon.
  // svg/use/path intentionally excluded — handled by dedicated isSvgActionable/buildSvgLocator path
  const TRANSPARENT_CHILD_TAGS = new Set(['i', 'em', 'b', 'strong', 'small', 'span']);

  function resolveClickTarget(el) {
    if (!el || el.nodeType !== 1) return el;

    // RC1 fix: if click lands on a child of a PrimeNG p-dropdown trigger (e.g. chevron SVG,
    // label span, filter input), bubble up to [role="combobox"] so the trigger is recorded
    // with a stable role:combobox:<name> locator. Guard: skip if inside an options overlay
    // panel (body-appended) — those clicks are option selections, not trigger opens.
    // The options panel has class p-dropdown-panel / p-overlay-panel / p-connected-overlay.
    const isInsideOptionsPanel = el.closest &&
      el.closest('.p-dropdown-panel, .p-overlay-panel, .p-connected-overlay, [id*="overlay"]');
    // Only bubble up to a combobox ancestor when inside a real PrimeNG .p-dropdown component.
    // Without this scope guard, any nav <a> inside 5 levels of ANY role=combobox element
    // (e.g. a sidebar search autocomplete nearby) would get redirected and then suppressed.
    const isInsidePDropdown = el.closest && el.closest('.p-dropdown, p-dropdown, .p-select, p-select');
    if (!isInsideOptionsPanel && isInsidePDropdown) {
      let cb = el;
      let cbClimb = 0;
      while (cb && cb !== document.body && cbClimb < 5) {
        if (cb.getAttribute && cb.getAttribute('role') === 'combobox') return cb;
        cb = cb.parentElement;
        cbClimb++;
      }
    }

    const tag = (el.tagName || '').toLowerCase();
    if (!TRANSPARENT_CHILD_TAGS.has(tag)) return el;
    // Only bubble if the element itself has no stable identity
    if (el.id && !isDynamicId(el.id)) return el;
    if (el.getAttribute('data-testid') || el.getAttribute('aria-label')) return el;
    // Determine RF root boundary — never bubble past it (RF nodes have their own ID scheme)
    const rfRoot = el.closest && el.closest(RF_SELECTORS.root);
    let p = el.parentElement;
    while (p && p !== document.body) {
      // Stop if we'd cross out of the RF root into the outer page
      if (rfRoot && !rfRoot.contains(p)) break;
      const ptag = (p.tagName || '').toLowerCase();
      if (INTERACTIVE_TAGS.has(ptag) || p.getAttribute('role') === 'button' || p.getAttribute('role') === 'link') return p;
      if ((p.id && !isDynamicId(p.id)) || p.getAttribute('data-testid')) return p;
      p = p.parentElement;
    }
    return el; // no stable ancestor found — fall through to original
  }

  // ── QA Recorder debug logger — set window.__qaRecorderDebug=true in DevTools to enable ──
  function _dbg(reason, el) {
    if (!window.__qaRecorderDebug) return;
    const tag  = (el?.tagName || '').toLowerCase();
    const id   = el?.id || '';
    const cls  = (typeof el?.className === 'string' ? el.className : '').substring(0, 60);
    const role = el?.getAttribute?.('role') || '';
    const txt  = (el?.innerText || el?.textContent || '').trim().substring(0, 40);
    console.log(`%c[QA-REC] ${reason}`, 'color:#f59e0b;font-weight:bold',
      `| <${tag}${id ? '#'+id : ''}${cls ? '.'+cls.split(' ')[0] : ''}${role ? ' role='+role : ''}> "${txt}"`);
  }

  // G2 landmark helpers (Fix A). Shared by the pre-click snapshot and the +800ms scan
  // so both sides use identical matching rules -- a mismatch would make every landmark
  // look "new" and reintroduce the stray assert.
  const G2_LANDMARK_SEL = 'h1, h2, [role="main"] h1, [role="main"] h2, .dashboard-title, .page-title, [data-testid*="heading"], [data-testid*="title"]';

  // Identity key for a landmark. Deliberately NOT node identity: frameworks like React
  // replace DOM nodes on re-render, so a WeakSet of nodes would report an unchanged
  // heading as newly appeared. tag + normalized text survives re-render.
  function _g2LandmarkKey(n) {
    try {
      return (n.tagName || '') + '|' + (n.textContent || '').replace(/\s+/g, ' ').trim().substring(0, 80);
    } catch { return ''; }
  }

  function _g2VisibleLandmarks() {
    // Law 7: isolated -- a throw here must never interrupt recording.
    try {
      return Array.from(document.querySelectorAll(G2_LANDMARK_SEL)).filter(n => {
        try {
          const rect = n.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return false;
          if (n.closest('form')) return false;
          const style = window.getComputedStyle(n);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          return true;
        } catch { return false; }
      });
    } catch { return []; }
  }

  function _g2VisibleLandmarkKeys() {
    const set = new Set();
    _g2VisibleLandmarks().forEach(n => set.add(_g2LandmarkKey(n)));
    return set;
  }

  function handleClick(e) {
    if (!_active) return;
    const raw = e.target;
    _dbg(`RAW CLICK on <${(raw?.tagName||'').toLowerCase()}> role="${raw?.getAttribute?.('role')||''}" class="${(typeof raw?.className==='string'?raw.className:'').substring(0,50)}"`, raw);
    // OLD: const el = e.target;
    const el = resolveClickTarget(raw);
    if (!el || el.nodeType !== 1) return;
    if (el !== raw) _dbg(`resolveClickTarget redirected <${(raw.tagName||'').toLowerCase()}> → <${(el.tagName||'').toLowerCase()}>`, el);
    if (el.type === 'file') return; // handled by change
    // G1-AUTO: derive sourceDoc from element so iframe clicks carry frame context
    const _srcDoc = el.ownerDocument || document;

    // Toast/validation click interception — emit ASSERT_TOAST instead of CLICK
    // when user explicitly clicks on a toast/alert container.
    // INTERACTIVE GUARD: if the click target is a button/link inside the toast/dialog
    // (e.g. Yes/No in [role="alertdialog"]), fall through to normal CLICK recording
    // so the step is captured in the platform UI. Do NOT stopPropagation on those.
    const toastAncestor = el.closest && (el.closest(TOAST_SEL));
    if (toastAncestor && !_isRecorderOwnToast(toastAncestor) && _isToastVisible(toastAncestor)) {
      if (!_isInteractiveTarget(el)) {
        // Inert content click (text body, container) — record as toast assertion
        const text = _getVisibleText(toastAncestor);
        if (text && text.length >= 2) {
          const loc2 = bestSelector(toastAncestor);
          _emitToastAssert(text, loc2.sel, loc2.type);
          e.stopPropagation();
          return;
        }
      }
      // Interactive target (button/link) — fall through to normal CLICK recording below
    }

    // Cross-origin iframe click — emit SWITCH_FRAME instead of CLICK
    // User clicking the iframe element itself signals intent to interact inside it.
    if (el.tagName === 'IFRAME' && _crossOriginIframes.has(el)) {
      _emitSwitchFrame(el);
      return;
    }
    // Also check if click landed on a cross-origin iframe via closest()
    const iframeAncestor = el.closest && el.closest('iframe');
    if (iframeAncestor && _crossOriginIframes.has(iframeAncestor)) {
      _emitSwitchFrame(iframeAncestor);
      return;
    }

    // Canvas click — capture pointer coordinates relative to canvas bounds
    if (el.tagName === 'CANVAS') {
      _emitCanvasClick(el, e);
      return;
    }

    // CR1: reject invisible elements and non-actionable containers
    if (!isVisibleElement(el)) { _dbg('DROPPED: not visible', el); return; }
    if (!isActionableClick(el)) { _dbg('DROPPED: not actionable (isActionableClick=false)', el); return; }

    // CR-CAL: suppress clicks inside datepicker popups — PrimeNG AND jQuery UI.
    // The actual date value is captured by the FILL step on the calendar input — recording
    // internal calendar navigation (Prev/Next month, day cells, year dropdowns) produces
    // noisy, fragile XPath steps (Steps 16-17 BM-11).
    if (el.closest && el.closest(
      '.p-datepicker, .p-datepicker-panel, ' +       // PrimeNG
      '#ui-datepicker-div, .ui-datepicker, ' +       // jQuery UI
      '.flatpickr-calendar, .datepicker, ' +          // Flatpickr / Bootstrap Datepicker
      '[class*="react-datepicker"], [class*="pikaday"]' // React Datepicker / Pikaday
    )) { _dbg('DROPPED: inside datepicker popup', el); return; }

    // ── PrimeNG COMBOBOX_SELECT: detect option-click inside a body-appended panel ──────────
    // When the user clicks li[role="option"] inside a PrimeNG dropdown panel, emit a single
    // COMBOBOX_SELECT step directly — locator is the trigger combobox, value is the option text.
    // This avoids the two-step (trigger CLICK + option CLICK) pattern that N15 tried to normalise
    // and was unreliable when the trigger had no aria-label (unselected dropdown).
    {
      const inPanel = el.closest && el.closest('.p-dropdown-panel, .p-overlay-panel, .p-connected-overlay');
      // FIX: resolveClickTarget may return a child span inside li[role="option"] (span has no role),
      // so check el itself AND walk up to the nearest [role="option"] ancestor.
      const optionEl = ((el.getAttribute('role') || '').toLowerCase() === 'option')
        ? el
        : (el.closest && el.closest('[role="option"]'));
      if (inPanel && optionEl) {
        const optionText = (optionEl.getAttribute('aria-label') || optionEl.textContent || '').trim().replace(/\s+/g, ' ');
        if (optionText) {
          // Find the open combobox trigger. Try multiple strategies because PrimeNG components
          // differ: some triggers have role="combobox", others role="button" with aria-haspopup.
          //
          // Strategy 1: standard role=combobox with aria-expanded=true
          let openCb = document.querySelector('[role="combobox"][aria-expanded="true"]');
          //
          // Strategy 2: PrimeNG role=button trigger (e.g. Marital Status, some dropdown variants)
          //   The trigger button does NOT have role=combobox but DOES have aria-haspopup.
          if (!openCb) openCb = document.querySelector('[aria-haspopup][aria-expanded="true"]');
          //
          // Strategy 3: use the panel's own id — the trigger has aria-controls="panelId".
          //   Most reliable across all PrimeNG versions; works even when aria-expanded is absent.
          if (!openCb && inPanel.id) {
            openCb = document.querySelector('[aria-controls="' + CSS.escape(inPanel.id) + '"]');
          }

          if (openCb) {
            // FIX: use bestSelector(openCb) to get a stable CSS/formcontrolname selector
            // instead of aria-label/placeholder text which is often absent or generic ("Select").
            const cbSel     = bestSelector(openCb);
            const cbAl      = (openCb.getAttribute('aria-label') || '').trim();
            const phEl      = openCb.querySelector && openCb.querySelector('.p-dropdown-label, .p-placeholder');
            const cbPh      = cbAl || (phEl ? (phEl.textContent || '').trim().replace(/\s+/g, ' ') : '');
            const cbLoc     = (cbSel && cbSel.sel) ? cbSel.sel : (cbAl ? `combobox:${cbAl}` : (cbPh ? `combobox-ph:${cbPh}` : ''));
            const cbSelType = (cbSel && cbSel.sel) ? cbSel.type : 'role';
            if (!cbLoc) return; // can't identify the combobox — skip
            const cbName = `Select "${optionText}" from ${cbPh || cbLoc} combobox`;
            if (!shouldEmit('COMBOBOX_SELECT', cbLoc, optionText)) return;
            recordEmit('COMBOBOX_SELECT', cbLoc, optionText);
            postStep({
              eventType:    'COMBOBOX_SELECT',
              selector:     cbLoc,
              selectorType: cbSelType,
              value:        optionText,
              smartName:    cbName,
              tagName:      (openCb.tagName || 'div').toLowerCase(),
              url:          location.href,
              ...collectSignals(openCb),
              signalSchemaVersion: SIGNAL_SCHEMA_VERSION,
              ...buildStepMeta(openCb, cbLoc),
            }, _srcDoc);
            return;
          }
        }
      }
    }

    // ── Suppress combobox trigger CLICK: COMBOBOX_SELECT (emitted above on option click) replaces it ──
    // When the user clicks the trigger to open the dropdown, record nothing — the complete
    // interaction is captured as a single COMBOBOX_SELECT when the option is selected.
    //
    // IMPORTANT: Only suppress when element is provably a PrimeNG dropdown trigger, NOT a nav link.
    // Suppression criteria (ALL must be scoped to real dropdown context):
    //   a) role="combobox" AND inside a .p-dropdown container — standard PrimeNG outer trigger
    //   b) aria-controls pointing to a listbox panel — PrimeNG inner trigger button
    //   c) aria-haspopup="listbox" — explicit listbox popup signal (NOT "true" which is nav menus)
    //   d) aria-label="dropdown trigger" — explicit labelling of dropdown open button
    //
    // Do NOT suppress: nav <a> links, sidebar accordions, any element without a real dropdown panel.
    {
      const role     = (el.getAttribute('role') || '').toLowerCase();
      const hasPopup = (el.getAttribute('aria-haspopup') || '').toLowerCase();
      const ariaCtrl = el.getAttribute('aria-controls');

      // Path a: role=combobox but ONLY when inside a real PrimeNG .p-dropdown component
      if (role === 'combobox' && el.closest && el.closest('.p-dropdown, p-dropdown, .p-select, p-select')) { _dbg('DROPPED: path-a combobox inside .p-dropdown', el); return; }

      // Path b: aria-controls → listbox or dropdown panel
      if (ariaCtrl) {
        const ctrlEl = document.getElementById(ariaCtrl);
        if (ctrlEl && (ctrlEl.getAttribute('role') === 'listbox' || (ctrlEl.classList && ctrlEl.classList.contains('p-dropdown-panel')))) { _dbg('DROPPED: path-b aria-controls→listbox/panel', el); return; }
      }

      // Path c: aria-haspopup="listbox" ONLY (not "true" — that's used by nav accordions)
      if (hasPopup === 'listbox') { _dbg('DROPPED: path-c aria-haspopup=listbox', el); return; }

      // Path d: explicit "dropdown trigger" label
      if ((el.getAttribute('aria-label') || '').toLowerCase() === 'dropdown trigger') { _dbg('DROPPED: path-d aria-label=dropdown trigger', el); return; }
    }

    const loc       = bestSelector(el);
    const now       = Date.now();
    const stateHash = elementStateHash(el);

    // CR2: flush any pending fill on a DIFFERENT element before recording click
    if (_pendingFill && _pendingFill.loc.sel !== loc.sel) flushPendingFill();

    // Suppress post-selection click on <select> — browser fires a click on the
    // same SELECT element after the user picks a value; that click is junk (Step 3 duplicate).
    // The real selection is already captured by the change/SELECT event (Step 2).
    if (el.tagName === 'SELECT' && _lastSelectChange.el === el && now - _lastSelectChange.ts < SELECT_CLICK_SUPPRESS_MS) return;

    // CR2: state-aware click dedup — allow re-recording if element state changed
    // (e.g. accordion toggle, checkbox, tab — same element but new state)
    if (loc.sel === _lastClick.sel && stateHash === _lastClick.stateHash && now - _lastClick.ts < CLICK_DEBOUNCE_MS) return;
    _lastClick = { sel: loc.sel, ts: now, stateHash };

    if (el.type === 'checkbox' || el.type === 'radio') {
      const evType = el.checked ? 'CHECK' : 'UNCHECK';
      if (!shouldEmit(evType, loc.sel, '')) return;
      recordEmit(evType, loc.sel, '');
      postStep({
        eventType:    evType,
        selector:     loc.sel,
        selectorType: loc.type,
        value:        '',
        smartName:    smartName(el),
        tagName:      el.tagName.toLowerCase(),
        url:          location.href,
        ...buildStepMeta(el, loc.sel),
      }, _srcDoc);
      return;
    }

    // CR2: cross-event dedup — suppress click if fill was just emitted on same element
    if (!shouldEmit('CLICK', loc.sel, '')) { _dbg('DROPPED: shouldEmit dedup (CLICK)', el); return; }
    _dbg(`EMITTING CLICK → ${loc.type}:"${loc.sel}"`, el);
    recordEmit('CLICK', loc.sel, '');
    const _widgetRule = frameworkHints ? resolveWidget(el, frameworkHints) : null;
    postStep({
      eventType:    'CLICK',
      selector:     loc.sel,
      selectorType: loc.type,
      value:        '',
      smartName:    smartName(el),
      tagName:      el.tagName.toLowerCase(),
      url:          location.href,
      widgetRule:   _widgetRule,
      frameworkHints: frameworkHints,
      ...collectSignals(el),
      signalSchemaVersion: SIGNAL_SCHEMA_VERSION,
      ...buildStepMeta(el, loc.sel),
    }, _srcDoc);

    // ── G2: Post-submit / post-navigation landmark ASSERT VISIBLE ────────────
    // After clicking a submit/save/login button, wait briefly then look for a
    // newly visible landmark element (heading, main region, dashboard widget).
    // This converts the recorded flow into a real test case by verifying the
    // expected page/state actually appeared.
    // D1 FIX: the old test read el.textContent, which on a non-leaf element includes
    // ALL descendant text -- so any clicked container whose subtree happened to mention
    // "add"/"next"/"ok" qualified as submit-like. Now: the element must actually be an
    // interactive control, and only its OWN action label is matched (aria-label, value,
    // or own text capped at 40 chars -- real button labels are short).
    // OLD: const isSubmitLike = (
    // OLD:   el.type === 'submit' ||
    // OLD:   /\b(submit|save|login|sign.?in|confirm|continue|next|proceed|ok|apply|create|add|update|delete|remove|send|publish)\b/i
    // OLD:     .test((el.textContent || el.value || el.getAttribute('aria-label') || '').trim())
    // OLD: );
    const _g2Label = (
      el.getAttribute('aria-label') || el.value || el.textContent || ''
    ).replace(/\s+/g, ' ').trim();
    const isSubmitLike = (
      el.type === 'submit' ||
      (_isInteractiveTarget(el) && _g2Label.length <= 40 &&
        /\b(submit|save|login|sign.?in|confirm|continue|next|proceed|ok|apply|create|add|update|delete|remove|send|publish)\b/i
          .test(_g2Label))
    );
    if (isSubmitLike) {
      // D2 FIX: snapshot the landmarks visible BEFORE the click. The old code took
      // candidates[0] -- first in DOM order -- with no time dimension at all, so on a
      // page that never changed state it re-asserted the static hero heading on every
      // submit-like click (the stray "Find out how to automate" assert). Now a landmark
      // only qualifies if it was not visible before this click.
      const _g2Before = _g2VisibleLandmarkKeys();
      setTimeout(() => {
        if (!_active) return;
        // Look for a visible heading or main landmark that isn't the current form
        const candidates = _g2VisibleLandmarks()
          .filter(n => !_g2Before.has(_g2LandmarkKey(n)));
        if (candidates.length > 0) {
          const target = candidates[0];
          const text   = (target.textContent || '').trim().substring(0, 80);
          const lSel   = bestSelector(target);
          if (text && text.length >= 2 && shouldEmit('ASSERT_VISIBLE', lSel.sel, text)) {
            recordEmit('ASSERT_VISIBLE', lSel.sel, text);
            postStep({
              eventType:    'ASSERT_VISIBLE',
              selector:     lSel.sel,
              selectorType: lSel.type,
              value:        text,
              smartName:    `Assert visible: ${text.substring(0, 40)}`,
              tagName:      target.tagName.toLowerCase(),
              url:          location.href,
            });
          }
        }
      }, 800);
    }
  }

  function handleChange(e) {
    if (!_active) return;
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    const _srcDoc = el.ownerDocument || document;
    const loc = bestSelector(el);

    // CR2: flush any pending fill before recording a change on a different element
    if (_pendingFill && _pendingFill.loc.sel !== loc.sel) flushPendingFill();

    if (el.type === 'file' && el.files?.length > 0) {
      const files = Array.from(el.files).map(f => f.name).join(', ');
      postStep({
        eventType:    'UPLOAD',
        selector:     loc.sel,
        selectorType: loc.type,
        value:        files,
        smartName:    smartName(el),
        tagName:      el.tagName.toLowerCase(),
        url:          location.href,
        ...buildStepMeta(el, loc.sel),
      }, _srcDoc);
      return;
    }
    if (el.tagName === 'SELECT') {
      // G7: multi-select — capture all selected option texts as comma-separated string
      const selectedTexts = el.multiple
        ? Array.from(el.selectedOptions).map(o => o.text || o.value).join(', ')
        : (el.options[el.selectedIndex]?.text || el.value);
      // Mark this SELECT so handleClick suppresses the post-selection browser click
      _lastSelectChange = { el, ts: Date.now() };
      postStep({
        eventType:    'SELECT',
        selector:     loc.sel,
        selectorType: loc.type,
        value:        selectedTexts,
        smartName:    smartName(el),
        tagName:      'select',
        url:          location.href,
        ...collectSignals(el),
        signalSchemaVersion: SIGNAL_SCHEMA_VERSION,
        ...buildStepMeta(el, loc.sel),
      }, _srcDoc);
    }
  }

  // CR2: Smart FILL merge — blur fires on both blur and focusout; buffer the emit
  // so that if the user briefly loses and re-gains focus on the same field
  // (common in React/Angular with synthetic events), only one FILL is recorded.
  // If the user moves to a different field, the pending fill is flushed first.
  // G6: contenteditable — use innerText instead of el.value for rich-text editors.
  function handleBlur(e) {
    if (!_active) return;
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    const _srcDoc = el.ownerDocument || document;
    const tag  = el.tagName.toLowerCase();
    const type = (el.type || '').toLowerCase();
    const isContentEditable = el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '';
    const fillable = ['text', 'email', 'password', 'search', 'url', 'tel', 'number', ''];
    if (!((tag === 'input' && fillable.includes(type)) || tag === 'textarea' || isContentEditable)) return;

    // G6: contenteditable uses innerText; inputs use .value
    const value = isContentEditable
      ? (el.innerText || el.textContent || '').trim()
      : el.value;
    if (!value && value !== '0') return;
    // RC6: skip p-calendar mask placeholder — e.g. "__/__/____" is the initial masked state,
    // not a user-typed value. pressSequentially will type the real date character-by-character.
    if (/^[_\/\s]+$/.test(value)) return;

    const loc = bestSelector(el);
    _dbg(`BLUR/FILL el → sel:"${loc.sel}" type:"${loc.type}" value:"${value.substring(0,30)}"`, el);

    if (_pendingFill && _pendingFill.loc.sel === loc.sel) {
      // Same field blurred again — update value and reset merge timer
      clearTimeout(_pendingFill.timer);
      _pendingFill.value = value;
      _pendingFill.el    = el;
    } else {
      // Different field — flush any existing pending fill first
      flushPendingFill();
      _pendingFill = { el, loc, value, srcDoc: _srcDoc };
    }

    // Schedule the actual emit after FILL_MERGE_MS of inactivity
    _pendingFill.timer = setTimeout(flushPendingFill, FILL_MERGE_MS);
  }

  // ── G8: Double-click handler ──────────────────────────────────────────────────
  function handleDblClick(e) {
    if (!_active) return;
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    if (!isVisibleElement(el)) return;
    const _srcDoc = el.ownerDocument || document;
    const loc = bestSelector(el);
    if (!shouldEmit('DBLCLICK', loc.sel, '')) return;
    recordEmit('DBLCLICK', loc.sel, '');
    postStep({
      eventType:    'DBLCLICK',
      selector:     loc.sel,
      selectorType: loc.type,
      value:        '',
      smartName:    smartName(el),
      tagName:      el.tagName.toLowerCase(),
      url:          location.href,
      ...buildStepMeta(el, loc.sel),
    }, _srcDoc);
  }

  // ── G9: Right-click (context menu) handler ───────────────────────────────────
  function handleContextMenu(e) {
    if (!_active) return;
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    if (!isVisibleElement(el) || !isActionableClick(el)) return;
    const _srcDoc = el.ownerDocument || document;
    const loc = bestSelector(el);
    if (!shouldEmit('RIGHT_CLICK', loc.sel, '')) return;
    recordEmit('RIGHT_CLICK', loc.sel, '');
    postStep({
      eventType:    'RIGHT_CLICK',
      selector:     loc.sel,
      selectorType: loc.type,
      value:        '',
      smartName:    smartName(el),
      tagName:      el.tagName.toLowerCase(),
      url:          location.href,
      ...buildStepMeta(el, loc.sel),
    }, _srcDoc);
  }

  // ── G4: Hover handler ─────────────────────────────────────────────────────────
  // Only emit HOVER for elements that likely trigger UI changes (tooltips, menus).
  // Debounce: suppress rapid mouse-over noise — only emit after 400ms dwell.
  let _hoverTimer = null;
  let _hoverEl    = null;
  function handleMouseEnter(e) {
    if (!_active) return;
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    if (!isVisibleElement(el)) return;
    // Only hover on elements that have a hover-reveal signal
    const hasHoverSignal = (
      el.hasAttribute('title') ||
      el.hasAttribute('data-tooltip') ||
      el.hasAttribute('aria-describedby') ||
      el.hasAttribute('data-toggle') ||
      el.hasAttribute('data-bs-toggle') ||
      (el.getAttribute('role') === 'tooltip') ||
      el.matches && el.matches('[class*="tooltip"],[class*="dropdown-toggle"],[class*="has-submenu"]') ||
      // CSS-only hover dropdowns: button/element whose sibling or child has hover-revealed content
      (el.matches && el.matches('button,a,[role="button"]') && (() => {
        const parent = el.parentElement;
        if (!parent) return false;
        const sibling = parent.querySelector('[class*="dropdown-content"],[class*="dropdown-menu"],[class*="submenu"]');
        return !!sibling;
      })())
    );
    if (!hasHoverSignal) return;
    clearTimeout(_hoverTimer);
    const _srcDoc = el.ownerDocument || document;
    _hoverEl    = el;
    _hoverTimer = setTimeout(() => {
      if (!_active || _hoverEl !== el) return;
      const loc = bestSelector(el);
      if (!shouldEmit('HOVER', loc.sel, '')) return;
      recordEmit('HOVER', loc.sel, '');
      postStep({
        eventType:    'HOVER',
        selector:     loc.sel,
        selectorType: loc.type,
        value:        '',
        smartName:    smartName(el),
        tagName:      el.tagName.toLowerCase(),
        url:          location.href,
        ...buildStepMeta(el, loc.sel),
      }, _srcDoc);
    }, 400);
  }
  function handleMouseLeave() {
    clearTimeout(_hoverTimer);
    _hoverEl = null;
  }

  // ── G5: Keyboard handler ──────────────────────────────────────────────────────
  // Capture structural keys (Escape, Enter, Tab, F-keys) and common shortcuts.
  // Suppress plain printable-character keystrokes — those are captured via FILL.
  const KEY_CAPTURE = new Set([
    'Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'Delete', 'Backspace', 'Home', 'End', 'PageUp', 'PageDown',
    'F1','F2','F3','F4','F5','F6','F7','F8','F9','F10','F11','F12',
  ]);
  function handleKeyDown(e) {
    if (!_active) return;
    const el  = e.target;
    const key = e.key;
    // Ctrl/Meta + letter shortcut (e.g. Ctrl+A, Ctrl+S)
    const isShortcut = (e.ctrlKey || e.metaKey) && key.length === 1;
    if (!KEY_CAPTURE.has(key) && !isShortcut) return;
    // Suppress Enter/Tab on <input> — those just move focus; FILL captures the value
    if ((key === 'Enter' || key === 'Tab') && el && el.tagName === 'INPUT' && !el.getAttribute('role')) return;

    const modifiers = [
      e.ctrlKey  ? 'Control' : '',
      e.metaKey  ? 'Meta'    : '',
      e.altKey   ? 'Alt'     : '',
      e.shiftKey ? 'Shift'   : '',
    ].filter(Boolean);
    const chord = [...modifiers, key].join('+');
    const loc   = el && el.nodeType === 1 ? bestSelector(el) : { sel: 'body', type: 'css' };
    if (!shouldEmit('PRESS_KEY', chord, '')) return;
    recordEmit('PRESS_KEY', chord, '');
    postStep({
      eventType:    'PRESS_KEY',
      selector:     loc.sel,
      selectorType: loc.type,
      value:        chord,
      smartName:    `Press ${chord}`,
      tagName:      (el && el.tagName ? el.tagName.toLowerCase() : ''),
      url:          location.href,
    });
  }

  // ── React Flow Engine ─────────────────────────────────────────────────────────
  // Detects React Flow canvas context and converts screen↔flow coordinates.
  // React Flow applies transform: translate(tx,ty) scale(zoom) on .react-flow__viewport
  // All node positions are in FLOW SPACE — must normalize before storing.

  const RF_SELECTORS = {
    root:       '.react-flow',
    pane:       '.react-flow__pane',
    viewport:   '.react-flow__viewport',
    node:       '.react-flow__node',
    handle:     '.react-flow__handle',
    edge:       '.react-flow__edge',
    edgePath:   '.react-flow__edge-path',
    minimap:    '.react-flow__minimap',
    controls:   '.react-flow__controls',
  };

  // Parse "translate(tx, ty) scale(z)" or matrix(...) from viewport element
  function _rfParseTransform(viewport) {
    if (!viewport) return null;
    try {
      const raw = viewport.style.transform || getComputedStyle(viewport).transform || '';
      // translate(Xpx, Ypx) scale(Z)
      const t = raw.match(/translate\(\s*([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/);
      if (t) return { tx: parseFloat(t[1]), ty: parseFloat(t[2]), zoom: parseFloat(t[3]) };
      // matrix(a,b,c,d,e,f) — CSS matrix: a=scale, e=translateX, f=translateY
      const m = raw.match(/matrix\(([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\)/);
      if (m) return { tx: parseFloat(m[5]), ty: parseFloat(m[6]), zoom: parseFloat(m[1]) };
    } catch {}
    return null;
  }

  // Screen pixel → React Flow flow-space coordinate
  function _rfScreenToFlow(screenX, screenY, rfRect, vp) {
    if (!vp) return { x: Math.round(screenX - rfRect.left), y: Math.round(screenY - rfRect.top) };
    const flowX = (screenX - rfRect.left - vp.tx) / vp.zoom;
    const flowY = (screenY - rfRect.top  - vp.ty) / vp.zoom;
    return { x: Math.round(flowX), y: Math.round(flowY) };
  }

  // Capture full React Flow context at event time
  function _rfGetContext() {
    const root     = document.querySelector(RF_SELECTORS.root);
    if (!root) return null;
    const viewport = root.querySelector(RF_SELECTORS.viewport);
    const vp       = _rfParseTransform(viewport);
    const rfRect   = root.getBoundingClientRect();
    return { root, viewport, vp, rfRect };
  }

  // Get stable node identifier: data-id → aria-label → text label → fallback
  function _rfNodeId(nodeEl) {
    if (!nodeEl) return null;
    return nodeEl.getAttribute('data-id') ||
           nodeEl.getAttribute('data-nodeid') ||
           nodeEl.getAttribute('data-testid') ||
           nodeEl.getAttribute('aria-label') ||
           (nodeEl.querySelector('.react-flow__node-label,label,[class*="label"],[class*="title"]')?.textContent || '').trim().substring(0, 60) ||
           nodeEl.id || null;
  }

  // Extract semantic metadata from a .react-flow__node element for stable cross-session identification.
  // Priority: data-testid > aria-label > visible label text > data-id (ephemeral fallback).
  function _rfNodeMeta(nodeEl) {
    if (!nodeEl) return null;
    const dataId   = nodeEl.getAttribute('data-id') || nodeEl.getAttribute('data-nodeid') || null;
    const testId   = nodeEl.getAttribute('data-testid') || null;
    const ariaLbl  = nodeEl.getAttribute('aria-label') || null;
    const labelEl  = nodeEl.querySelector('.react-flow__node-label,label,[class*="label"],[class*="title"],p,span');
    const label    = (labelEl?.textContent || nodeEl.textContent || '').trim().replace(/\s+/g,' ').substring(0, 80) || null;
    // Stable selector: prefer testId → ariaLabel → label text → dataId
    const stableSel = testId   ? `[data-testid="${testId}"]`
                    : ariaLbl  ? `[aria-label="${ariaLbl}"]`
                    : label    ? `.react-flow__node:has-text("${label}")`
                    : dataId   ? `.react-flow__node[data-id="${dataId}"]`
                    : null;
    return { dataId, testId, ariaLabel: ariaLbl, label, stableSel };
  }

  // Get handle position: 'source' or 'target' + side (top/right/bottom/left)
  function _rfHandleInfo(handleEl) {
    if (!handleEl) return null;
    const pos  = handleEl.getAttribute('data-handlepos') || handleEl.getAttribute('data-position') || '';
    const type = handleEl.getAttribute('data-handletype') || handleEl.getAttribute('data-type') ||
                 (handleEl.classList.contains('source') ? 'source' : handleEl.classList.contains('target') ? 'target' : '');
    const id   = handleEl.getAttribute('data-handleid') || handleEl.getAttribute('id') || '';
    return { type, position: pos, id };
  }

  // Classify drag action from element context
  function _rfClassifyAction(el, rfCtx) {
    if (!el || !rfCtx) return null;
    const node   = el.closest(RF_SELECTORS.node);
    const handle = el.closest(RF_SELECTORS.handle);
    const pane   = el.closest(RF_SELECTORS.pane);
    if (handle) return 'connectNodes';    // dragging from a handle = edge creation
    if (node)   return 'dragNode';        // dragging a node body
    if (pane)   return 'panCanvas';       // dragging blank pane = pan
    return null;
  }

  // HTML5 DnD — sidebar → canvas node drop
  let _rfDndNodeType = null; // captured from dragstart dataTransfer
  function _handleDragStart(e) {
    if (!_active) return;
    // dataTransfer values are empty at dragstart (React clears them after synthetic event)
    // Read node type from the DOM element itself instead
    const el = e.target;
    if (!el) return;
    // Try data attributes first, then label text, then class name
    const nodeType =
      el.getAttribute('data-node-type') ||
      el.getAttribute('data-type')      ||
      el.getAttribute('data-nodetype')  ||
      // nodelabel sibling/child text — app uses 'nodelabel' as dataTransfer key
      (el.querySelector('[class*="label"],[class*="title"],p,span')?.textContent?.trim()) ||
      el.getAttribute('aria-label')     ||
      (el.textContent?.trim()?.substring(0, 40)) ||
      el.className?.split(' ').find(c => c && !c.includes('node-box') && !c.includes('drag')) ||
      null;
    if (nodeType) _rfDndNodeType = nodeType;
  }

  // ── G10: Drag & drop handlers ─────────────────────────────────────────────────
  const DRAG_THRESHOLD_PX = 10;

  function handleMouseDown(e) {
    if (!_active || e.button !== 0) return;
    // OLD: const el = e.target;
    const el = resolveClickTarget(e.target);
    if (!el || el.nodeType !== 1) return;

    const isCanvas = el.tagName === 'CANVAS';
    const rfCtx    = _rfGetContext();
    const isRF     = !!(rfCtx && el.closest(RF_SELECTORS.root));

    if (!isCanvas && !isRF && (!isVisibleElement(el) || !isActionableClick(el))) return;

    _dragState = {
      el,
      loc:    bestSelector(el),
      startX: e.clientX,
      startY: e.clientY,
      moved:  false,
      isCanvas,
      isRF,
      rfCtx,  // snapshot of viewport transform at mousedown time
    };
  }

  function handleMouseMove(e) {
    if (!_dragState) return;
    const dx = Math.abs(e.clientX - _dragState.startX);
    const dy = Math.abs(e.clientY - _dragState.startY);
    if (dx > DRAG_THRESHOLD_PX || dy > DRAG_THRESHOLD_PX) _dragState.moved = true;
  }

  function handleMouseUp(e) {
    if (!_dragState) return;
    const ds = _dragState;
    _dragState = null;
    if (!ds.moved) return;

    // ── React Flow semantic drag ──────────────────────────────────────────────
    if (ds.isRF && ds.rfCtx) {
      const { rfCtx } = ds;
      const action = _rfClassifyAction(ds.el, rfCtx);

      if (action === 'connectNodes') {
        // Edge creation: handle → handle drag
        const srcHandle = ds.el.closest(RF_SELECTORS.handle);
        const srcNode   = srcHandle?.closest(RF_SELECTORS.node);
        const tgtEl     = e.target;
        const tgtHandle = tgtEl?.closest(RF_SELECTORS.handle);
        const tgtNode   = tgtHandle?.closest(RF_SELECTORS.node) || tgtEl?.closest(RF_SELECTORS.node);

        const srcNodeId   = _rfNodeId(srcNode)   || 'unknown';
        const tgtNodeId   = _rfNodeId(tgtNode)   || 'unknown';
        const srcHandleInfo = _rfHandleInfo(srcHandle) || {};
        const tgtHandleInfo = _rfHandleInfo(tgtHandle) || {};
        // Semantic metadata for stable cross-session replay
        const srcMeta = _rfNodeMeta(srcNode);
        const tgtMeta = _rfNodeMeta(tgtNode);

        const payload = {
          sourceNode:       srcNodeId,
          sourceNodeLabel:  srcMeta?.label    || srcNodeId,
          sourceNodeTestId: srcMeta?.testId   || null,
          sourceNodeAriaLabel: srcMeta?.ariaLabel || null,
          sourceNodeStableSel: srcMeta?.stableSel || null,
          sourceHandle:     srcHandleInfo.type || 'source',
          sourcePosition:   srcHandleInfo.position || '',
          targetNode:       tgtNodeId,
          targetNodeLabel:  tgtMeta?.label    || tgtNodeId,
          targetNodeTestId: tgtMeta?.testId   || null,
          targetNodeAriaLabel: tgtMeta?.ariaLabel || null,
          targetNodeStableSel: tgtMeta?.stableSel || null,
          targetHandle:     tgtHandleInfo.type || 'target',
          targetPosition:   tgtHandleInfo.position || '',
          // Fallback flow coords if handles not found
          fromFlow: _rfScreenToFlow(ds.startX, ds.startY, rfCtx.rfRect, rfCtx.vp),
          toFlow:   _rfScreenToFlow(e.clientX, e.clientY, rfCtx.rfRect, rfCtx.vp),
          viewport: rfCtx.vp,
        };
        const srcLabel = srcMeta?.label || srcNodeId;
        const tgtLabel = tgtMeta?.label || tgtNodeId;
        const key = `${srcNodeId}→${tgtNodeId}`;
        if (!shouldEmit('RF_CONNECT', key, '')) return;
        recordEmit('RF_CONNECT', key, '');
        postStep({
          eventType:    'RF_CONNECT',
          selector:     srcMeta?.stableSel || (srcHandle ? bestSelector(srcHandle).sel : ds.loc.sel),
          selectorType: srcMeta?.testId ? 'testid' : srcMeta?.ariaLabel ? 'css' : 'css',
          value:        JSON.stringify(payload),
          smartName:    `Connect "${srcLabel}" → "${tgtLabel}"`,
          tagName:      'div',
          url:          location.href,
          rfAction:     payload,
        });

      } else if (action === 'dragNode') {
        // Node reposition: record nodeId + flow-space target position
        const nodeEl  = ds.el.closest(RF_SELECTORS.node);
        const nodeId  = _rfNodeId(nodeEl) || 'unknown';
        const nodeMeta = _rfNodeMeta(nodeEl);
        const nodeLabel = nodeMeta?.label || nodeId;
        const toFlow  = _rfScreenToFlow(e.clientX, e.clientY, rfCtx.rfRect, rfCtx.vp);
        const fromFlow = _rfScreenToFlow(ds.startX, ds.startY, rfCtx.rfRect, rfCtx.vp);

        const payload = {
          nodeId,
          nodeLabel,
          nodeTestId:   nodeMeta?.testId   || null,
          nodeAriaLabel: nodeMeta?.ariaLabel || null,
          nodeStableSel: nodeMeta?.stableSel || null,
          fromFlow,
          toFlow,
          deltaFlow: { x: Math.round(toFlow.x - fromFlow.x), y: Math.round(toFlow.y - fromFlow.y) },
          viewport: rfCtx.vp,
        };
        const key = `${nodeId}:${toFlow.x},${toFlow.y}`;
        if (!shouldEmit('RF_NODE_DRAG', key, '')) return;
        recordEmit('RF_NODE_DRAG', key, '');
        const nodeSel = nodeMeta?.stableSel || (nodeEl ? bestSelector(nodeEl).sel : ds.loc.sel);
        postStep({
          eventType:    'RF_NODE_DRAG',
          selector:     nodeSel,
          selectorType: 'css',
          value:        JSON.stringify(payload),
          smartName:    `Move node "${nodeLabel}" by (${payload.deltaFlow.x}, ${payload.deltaFlow.y})`,
          tagName:      'div',
          url:          location.href,
          rfAction:     payload,
          ...buildStepMeta(nodeEl || ds.el, nodeSel),
        });

      } else if (action === 'panCanvas') {
        // Canvas pan: record viewport delta in screen px (pan is screen-space)
        const dx = Math.round(e.clientX - ds.startX);
        const dy = Math.round(e.clientY - ds.startY);
        const payload = { dx, dy, viewport: rfCtx.vp };
        if (!shouldEmit('RF_PAN', `${dx},${dy}`, '')) return;
        recordEmit('RF_PAN', `${dx},${dy}`, '');
        postStep({
          eventType:    'RF_PAN',
          selector:     RF_SELECTORS.pane,
          selectorType: 'css',
          value:        JSON.stringify(payload),
          smartName:    `Pan canvas (${dx > 0 ? '+' : ''}${dx}, ${dy > 0 ? '+' : ''}${dy})`,
          tagName:      'div',
          url:          location.href,
          rfAction:     payload,
        });
      }
      return;
    }

    // ── Raw canvas drag (non-ReactFlow) ──────────────────────────────────────
    if (ds.isCanvas) {
      const rect  = ds.el.getBoundingClientRect();
      const fromX = Math.round(ds.startX - rect.left);
      const fromY = Math.round(ds.startY - rect.top);
      const toX   = Math.round(e.clientX  - rect.left);
      const toY   = Math.round(e.clientY  - rect.top);
      const coords = JSON.stringify({ fromX, fromY, toX, toY });
      if (!shouldEmit('CANVAS_DRAG', ds.loc.sel, coords)) return;
      recordEmit('CANVAS_DRAG', ds.loc.sel, coords);
      postStep({
        eventType:    'CANVAS_DRAG',
        selector:     ds.loc.sel,
        selectorType: ds.loc.type,
        value:        coords,
        smartName:    `Canvas drag (${fromX},${fromY}) → (${toX},${toY})`,
        tagName:      'canvas',
        url:          location.href,
        canvasDrag:   { fromX, fromY, toX, toY },
        ...buildStepMeta(ds.el, ds.loc.sel),
      });
      return;
    }

    // ── Normal DOM drag ───────────────────────────────────────────────────────
    const dropEl = e.target;
    if (!dropEl || dropEl === ds.el || dropEl.nodeType !== 1) return;
    const toLoc = bestSelector(dropEl);
    if (!shouldEmit('DRAG', ds.loc.sel, toLoc.sel)) return;
    recordEmit('DRAG', ds.loc.sel, toLoc.sel);
    postStep({
      eventType:    'DRAG',
      selector:     ds.loc.sel,
      selectorType: ds.loc.type,
      value:        toLoc.sel,
      smartName:    `Drag ${smartName(ds.el)} → ${smartName(dropEl)}`,
      tagName:      ds.el.tagName.toLowerCase(),
      url:          location.href,
      toSelector:   toLoc.sel,
      toSelectorType: toLoc.type,
      ...buildStepMeta(ds.el, ds.loc.sel),
    });
  }

  // ── Canvas coordinate click ───────────────────────────────────────────────────
  // Captures click position relative to canvas top-left.
  // Playwright needs locator.click({ position: { x, y } }) for canvas UIs.
  function _emitCanvasClick(canvas, e) {
    const rect = canvas.getBoundingClientRect();
    const x    = Math.round(e.clientX - rect.left);
    const y    = Math.round(e.clientY - rect.top);
    const loc  = bestSelector(canvas);
    const key  = `${loc.sel}:${x},${y}`;
    if (!shouldEmit('CLICK_AT_COORDS', key, '')) return;
    recordEmit('CLICK_AT_COORDS', key, '');
    postStep({
      eventType:    'CLICK_AT_COORDS',
      selector:     loc.sel,
      selectorType: loc.type,
      value:        JSON.stringify({ x, y }),
      smartName:    `Click canvas at (${x}, ${y})`,
      tagName:      'canvas',
      url:          location.href,
      position:     { x, y },
      ...buildStepMeta(canvas, loc.sel),
    });
  }

  // ── Scroll capture ────────────────────────────────────────────────────────────
  // Debounced — emits SCROLL after 600ms of scroll inactivity.
  // Captures scrollLeft/scrollTop of the scrolled element (or window).
  let _scrollTimer   = null;
  let _scrollTarget  = null;
  let _scrollLastPos = { x: 0, y: 0 };

  function handleScroll(e) {
    if (!_active) return;
    const el   = e.target;
    const isWin = !el || el === document || el === document.documentElement || el === document.body;
    const scrollX = isWin ? window.scrollX : el.scrollLeft;
    const scrollY = isWin ? window.scrollY : el.scrollTop;

    // Suppress sub-pixel noise
    if (Math.abs(scrollX - _scrollLastPos.x) < 5 && Math.abs(scrollY - _scrollLastPos.y) < 5) return;
    _scrollLastPos = { x: scrollX, y: scrollY };
    _scrollTarget  = isWin ? null : el;

    clearTimeout(_scrollTimer);
    _scrollTimer = setTimeout(() => {
      // Law 7 (provider isolation): this anonymous callback was the only unguarded
      // one on the capture path. It runs 600ms AFTER the scroll, by which time the
      // scrolled element may be detached or inside a torn-down frame -- bestSelector
      // then throws from a setTimeout, where nothing can catch it, surfacing as a bare
      // "(anonymous function)" and killing that scroll emit. A throw here must never
      // interrupt recording.
      try {
      if (!_active) return;
      const target = _scrollTarget;
      const sx     = isWin ? window.scrollX : (target ? target.scrollLeft : 0);
      const sy     = isWin ? window.scrollY : (target ? target.scrollTop  : 0);
      let loc = { sel: 'window', type: 'css' };
      if (target && target.nodeType === 1) loc = bestSelector(target);
      // Suppress if movement from last emitted position is trivial (<100px) — avoids initial-zero pairs
      if (Math.abs(sx - _scrollLastEmitted.x) < 100 && Math.abs(sy - _scrollLastEmitted.y) < 100) return;
      if (!shouldEmit('SCROLL', loc.sel, `${sx},${sy}`)) return;
      _scrollLastEmitted = { x: sx, y: sy };
      recordEmit('SCROLL', loc.sel, `${sx},${sy}`);
      postStep({
        eventType:    'SCROLL',
        selector:     loc.sel,
        selectorType: loc.type,
        value:        JSON.stringify({ x: sx, y: sy }),
        smartName:    `Scroll to (${sx}, ${sy})`,
        tagName:      target ? (target.tagName || '').toLowerCase() : 'window',
        url:          location.href,
        scrollPosition: { x: sx, y: sy },
      });
      } catch (err) { _dbg && _dbg(`SCROLL emit skipped: ${err && err.message}`); }
    }, 600);
  }

  // ── Attach / detach ──────────────────────────────────────────────────────────
  // ── HTML5 DnD drop handler — sidebar → ReactFlow canvas node creation ────────
  function _handleDrop(e) {
    if (!_active) return;
    // OLD: const rfCtx = _rfGetContext(); if (!rfCtx) return;
    // Before first node drop, .react-flow__pane may not exist yet (React hasn't rendered it).
    // rfCtx can be null on first drop — fall through if _rfDndNodeType is set (DnD in progress).
    let rfCtx = _rfGetContext();
    if (!rfCtx && !_rfDndNodeType) return;
    // Only fire if drop lands inside React Flow pane
    // OLD: const pane = e.target?.closest(RF_SELECTORS.pane) || e.target?.closest(RF_SELECTORS.root); if (!pane) return;
    // Before first drop, pane/root may not exist in DOM — allow if we have a pending node type
    const pane = e.target?.closest(RF_SELECTORS.pane) || e.target?.closest(RF_SELECTORS.root);
    if (!pane && !_rfDndNodeType) return;

    let nodeType = _rfDndNodeType;
    _rfDndNodeType = null;
    // Also try reading from event directly (same-origin DnD)
    try {
      nodeType = nodeType ||
        e.dataTransfer?.getData('application/reactflow') ||
        e.dataTransfer?.getData('nodelabel')             ||
        e.dataTransfer?.getData('text/plain')            || null;
    } catch {}
    // Always record the drop even if node type unresolved — use 'unknown' fallback
    if (!nodeType) nodeType = 'unknown';

    // rfCtx may be null on first-ever drop (canvas not yet rendered); use fallback rect/vp
    const rfRect   = rfCtx?.rfRect || (pane ? pane.getBoundingClientRect() : { left: 0, top: 0 });
    const vp       = rfCtx?.vp     || null;
    const dropFlow = _rfScreenToFlow(e.clientX, e.clientY, rfRect, vp);
    const payload  = { nodeType, dropFlow, viewport: vp };
    const key      = `${nodeType}:${dropFlow.x},${dropFlow.y}`;
    if (!shouldEmit('RF_DROP_NODE', key, '')) return;
    recordEmit('RF_DROP_NODE', key, '');

    // Snapshot existing node data-ids so we can identify the NEW node after React renders it
    const _rfRoot = document.querySelector(RF_SELECTORS.root);
    const _existingIds = new Set(
      Array.from(document.querySelectorAll(RF_SELECTORS.node)).map(n => n.getAttribute('data-id'))
    );

    // Post the step immediately (so recording isn't blocked), then enrich via mutation callback
    const stepBase = {
      eventType:    'RF_DROP_NODE',
      selector:     RF_SELECTORS.pane,
      selectorType: 'css',
      value:        JSON.stringify(payload),
      smartName:    `Drop node "${nodeType}" at flow (${dropFlow.x}, ${dropFlow.y})`,
      tagName:      'div',
      url:          location.href,
      rfAction:     payload,
    };
    postStep(stepBase);

    // One-shot observer: when React renders the new node element, enrich the last posted step
    // with stable semantic metadata (label, testId, ariaLabel, stableSel).
    // 800ms timeout — if node doesn't appear, silently give up (step already recorded above).
    if (_rfRoot) {
      const _dropObs = new MutationObserver(() => {
        const newNode = Array.from(document.querySelectorAll(RF_SELECTORS.node))
          .find(n => !_existingIds.has(n.getAttribute('data-id')));
        if (!newNode) return;
        _dropObs.disconnect();
        clearTimeout(_dropObsTimer);
        const meta = _rfNodeMeta(newNode);
        if (!meta) return;
        const enriched = Object.assign({}, payload, {
          placedNodeDataId:    meta.dataId,
          placedNodeLabel:     meta.label,
          placedNodeTestId:    meta.testId,
          placedNodeAriaLabel: meta.ariaLabel,
          placedNodeStableSel: meta.stableSel,
        });
        // Re-post as an enrichment patch — server /api/recorder/step handles this via enrichRfDrop flag
        postStep({
          ...stepBase,
          value:     JSON.stringify(enriched),
          smartName: `Drop node "${meta.label || nodeType}" at flow (${dropFlow.x}, ${dropFlow.y})`,
          rfAction:  enriched,
          enrichRfDrop: true,  // signal to server: update the last RF_DROP_NODE step value
        });
      });
      const _dropObsTimer = setTimeout(() => _dropObs.disconnect(), 800);
      _dropObs.observe(_rfRoot, { childList: true, subtree: true });
    }
  }

  function attachToRoot(root) {
    root.addEventListener('click',       handleClick,       true);
    root.addEventListener('dblclick',    handleDblClick,    true);
    root.addEventListener('contextmenu', handleContextMenu, true);
    root.addEventListener('change',      handleChange,      true);
    root.addEventListener('blur',        handleBlur,        true);
    root.addEventListener('focusout',    handleBlur,        true);
    root.addEventListener('mouseenter',  handleMouseEnter,  true);
    root.addEventListener('mouseleave',  handleMouseLeave,  true);
    root.addEventListener('keydown',     handleKeyDown,     true);
    root.addEventListener('mousedown',   handleMouseDown,   true);
    root.addEventListener('mousemove',   handleMouseMove,   true);
    root.addEventListener('mouseup',     handleMouseUp,     true);
    root.addEventListener('dragstart',   _handleDragStart,  true);
    root.addEventListener('drop',        _handleDrop,       true);
    root.addEventListener('scroll',      handleScroll,      false);
  }
  function detachFromRoot(root) {
    root.removeEventListener('click',       handleClick,       true);
    root.removeEventListener('dblclick',    handleDblClick,    true);
    root.removeEventListener('contextmenu', handleContextMenu, true);
    root.removeEventListener('change',      handleChange,      true);
    root.removeEventListener('blur',        handleBlur,        true);
    root.removeEventListener('focusout',    handleBlur,        true);
    root.removeEventListener('mouseenter',  handleMouseEnter,  true);
    root.removeEventListener('mouseleave',  handleMouseLeave,  true);
    root.removeEventListener('keydown',     handleKeyDown,     true);
    root.removeEventListener('mousedown',   handleMouseDown,   true);
    root.removeEventListener('mousemove',   handleMouseMove,   true);
    root.removeEventListener('mouseup',     handleMouseUp,     true);
    root.removeEventListener('dragstart',   _handleDragStart,  true);
    root.removeEventListener('drop',        _handleDrop,       true);
    root.removeEventListener('scroll',      handleScroll,      false);
  }

  // ── G3: Deep shadow DOM — recursive injection ─────────────────────────────────
  // injectIntoShadowRoot scans shadow root for nested shadow roots recursively.
  function injectIntoShadowRoot(sr) {
    if (sr.__qaInjected) return;
    sr.__qaInjected = true;
    attachToRoot(sr);
    // Scan for already-existing nested shadow hosts
    sr.querySelectorAll('*').forEach(el => { if (el.shadowRoot) injectIntoShadowRoot(el.shadowRoot); });
    new MutationObserver(muts => muts.forEach(m => m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.shadowRoot) injectIntoShadowRoot(n.shadowRoot);
      if (n.querySelectorAll) n.querySelectorAll('*').forEach(c => { if (c.shadowRoot) injectIntoShadowRoot(c.shadowRoot); });
    }))).observe(sr, { childList: true, subtree: true });
  }

  // ── G1+G2: Iframe injection with frame context tagging + nested recursion ─────
  // Registers the iframe's document in _iframeContextMap so any step emitted from
  // within carries frameId/frameName/frameSrc for Playwright frameLocator() wrapping.
  // Cross-origin iframes: cannot inject inside, but register the iframe element
  // itself so handleClick() can emit SWITCH_FRAME when user clicks on it.
  const _crossOriginIframes = new WeakSet(); // iframe elements that are cross-origin

  function _doInjectIntoIframeDoc(iframe) {
    try {
      const doc = iframe.contentDocument;
      if (!doc || doc.readyState === 'uninitialized') return;
      if (doc.__qaInjected) return;
      doc.__qaInjected = true;
      _iframeContextMap.set(doc, {
        frameId:   iframe.id   || null,
        frameName: iframe.name || null,
        // PARENT-INJECTED PATH: this registration had no framePath, so steps captured
        // through it carried only the innermost id (e.g. '#pact3'), which cannot be
        // resolved from the top document. Compute the absolute chain from the frame's
        // own window, same as the self-registration path.
        framePath: _buildFramePath(iframe.contentWindow),
        frameSrc:  (() => { try { return iframe.contentWindow.location.href; } catch { return iframe.src || null; } })(),
      });
      attachToRoot(doc);
      scanShadow(doc);
      scanForIframes(doc);
    } catch { _crossOriginIframes.add(iframe); }
  }

  function injectIntoIframe(iframe) {
    try {
      const doc = iframe.contentDocument;
      if (!doc) {
        // null doc = cross-origin — mark the element for SWITCH_FRAME emission
        _crossOriginIframes.add(iframe);
        return;
      }
      // If iframe not yet loaded, wait for load event then inject into final document.
      // No {once:true} — iframe may reload (e.g. React canvas re-render reloads src)
      // and we must re-inject each time into the fresh document.
      if (doc.readyState === 'loading' || doc.readyState === 'uninitialized' || doc.URL === 'about:blank') {
        if (!iframe.__qaLoadWatcher) {
          iframe.__qaLoadWatcher = true;
          iframe.addEventListener('load', () => {
            // Clear injected flag on old doc — new document needs fresh injection
            try { if (iframe.contentDocument) delete iframe.contentDocument.__qaInjected; } catch {}
            _doInjectIntoIframeDoc(iframe);
          });
        }
        return;
      }
      if (doc.__qaInjected) return;
      doc.__qaInjected = true;
      // Register frame context so steps from this document carry frame metadata
      _iframeContextMap.set(doc, {
        frameId:   iframe.id   || null,
        frameName: iframe.name || null,
        // PARENT-INJECTED PATH: this registration had no framePath, so steps captured
        // through it carried only the innermost id (e.g. '#pact3'), which cannot be
        // resolved from the top document. Compute the absolute chain from the frame's
        // own window, same as the self-registration path.
        framePath: _buildFramePath(iframe.contentWindow),
        frameSrc:  (() => { try { return iframe.contentWindow.location.href; } catch { return iframe.src || null; } })(),
      });
      attachToRoot(doc);
      scanShadow(doc);
      // G2: recurse into nested iframes inside this iframe
      scanForIframes(doc);
    } catch {
      // cross-origin access denied — mark for SWITCH_FRAME
      _crossOriginIframes.add(iframe);
    }
  }

  // ── Cross-origin: emit SWITCH_FRAME when user clicks the iframe element ───────
  // Playwright handles cross-origin frames via page.frameLocator(selector).
  // We emit a SWITCH_FRAME step so codegen knows to wrap subsequent steps.
  function _emitSwitchFrame(iframe) {
    const loc  = bestSelector(iframe);
    const name = iframe.name || iframe.id || iframe.src || '';
    if (!shouldEmit('SWITCH_FRAME', loc.sel, name)) return;
    recordEmit('SWITCH_FRAME', loc.sel, name);
    postStep({
      eventType:    'SWITCH_FRAME',
      selector:     loc.sel,
      selectorType: loc.type,
      value:        name,
      smartName:    `Switch to frame: ${name || loc.sel}`,
      tagName:      'iframe',
      url:          location.href,
      frameContext: {
        frameId:   iframe.id   || null,
        frameName: iframe.name || null,
        frameSrc:  iframe.src  || null,
      },
    });
  }

  // G2: scan a document for all iframes and inject into each
  function scanForIframes(root) {
    root.querySelectorAll('iframe').forEach(injectIntoIframe);
  }

  function scanShadow(root) {
    root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) injectIntoShadowRoot(el.shadowRoot); });
  }

  let _domObserver = null;

  // ── Dialog interceptor ────────────────────────────────────────────────────────
  // Must patch window.alert/confirm/prompt in the PAGE's main world, not the
  // isolated world. Inline <script> injection is blocked by Chrome MV3 CSP.
  // Instead, ask background.js to inject the patcher via chrome.scripting
  // executeScript({ world: 'MAIN' }) — which is CSP-safe and executes in the
  // page's own JS context. The patcher fires custom DOM events (__qa_dialog)
  // which cross the isolated-world boundary because both worlds share the DOM.
  let _dialogInterceptorInjected = false;
  function injectDialogInterceptor() {
    if (_dialogInterceptorInjected) return;
    _dialogInterceptorInjected = true;
    if (chrome.runtime?.id) try { chrome.runtime.sendMessage({ type: 'INJECT_DIALOG_PATCHER' }, () => { void chrome.runtime.lastError; }); } catch {}
  }

  function attachListeners() {
    attachToRoot(document);
    scanShadow(document);
    document.querySelectorAll('iframe').forEach(injectIntoIframe);
    // Window-level scroll (page scroll) — does not bubble through document root
    window.addEventListener('scroll', handleScroll, { passive: true });
    // STEP ORDER ACROSS FRAMES: handleBlur only BUFFERS the fill (FILL_MERGE_MS, so
    // re-focusing the same field merges instead of emitting twice). When focus moves
    // into an iframe, that frame runs its OWN content_script instance and posts its
    // SWITCH FRAME immediately -- so the parent's still-queued FILL arrived AFTER it,
    // and the recorded sequence showed the frame switch one step too early.
    // window 'blur' fires on the parent document the moment focus enters an iframe:
    // flush there so the buffered FILL is posted before any step from the new frame.
    // Same-document field-to-field merging is untouched (window blur does not fire).
    // Registered here, not in attachToRoot -- that runs once per shadow root.
    window.addEventListener('blur', () => { if (_active) flushPendingFill(); });
    injectShadowPatcher(); // G3: main-world attachShadow monkey-patch
    // Listen for dynamically created shadow roots reported by MAIN world patcher
    document.addEventListener('__qa_shadowroot', (e) => {
      const host = e.detail && e.detail.host;
      if (host && host.shadowRoot) injectIntoShadowRoot(host.shadowRoot);
    });

    const _allAddedNodes = [];
    _domObserver = new MutationObserver(muts => {
      _allAddedNodes.length = 0;
      let hasAttrMutation = false;
      muts.forEach(m => {
        if (m.type === 'childList') {
          m.addedNodes.forEach(n => {
            if (!n || n.nodeType !== 1) return;
            _allAddedNodes.push(n);
            if (n.shadowRoot) injectIntoShadowRoot(n.shadowRoot);
            if (n.tagName === 'IFRAME') injectIntoIframe(n);
            if (n.querySelectorAll) {
              n.querySelectorAll('*').forEach(c => { if (c.shadowRoot) injectIntoShadowRoot(c.shadowRoot); });
              n.querySelectorAll('iframe').forEach(injectIntoIframe);
            }
          });
        } else if (m.type === 'attributes') {
          // style/class/hidden changed on existing node — may be a toggle-visible toast
          // (e.g. div#MessageAlert toggling display:none → display:block)
          if (m.target && m.target.nodeType === 1) hasAttrMutation = true;
        }
      });
      // Toast/validation detection: run on new nodes OR attribute-triggered visibility changes
      if (_allAddedNodes.length > 0) _scanForToastsAndValidation(_allAddedNodes);
      else if (hasAttrMutation) _scanForToastsAndValidation([]);
    });
    _domObserver.observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'] });

    // ── G1: SPA URL-change → ASSERT URL ──────────────────────────────────────
    // Capture pushState / replaceState / popstate / hashchange and emit ASSERT_URL
    // so the recorded script verifies the app actually navigated to the right route.
    // Debounced 400ms to let the page settle before capturing the final URL.
    let _urlAssertTimer = null;
    let _lastAssertedUrl = location.href;
    function _onUrlChange() {
      if (!_active) return;
      clearTimeout(_urlAssertTimer);
      _urlAssertTimer = setTimeout(() => {
        const newUrl = location.href;
        if (newUrl === _lastAssertedUrl) return;
        _lastAssertedUrl = newUrl;
        // Emit a partial-path assert — strip origin, keep path+query for portability
        let partial = newUrl;
        // OLD: only captured pathname+search — hash-based routing (e.g. /#HomeMenu#Home) always gave "/"
        try { const u = new URL(newUrl); partial = u.pathname + (u.search || '') + (u.hash || ''); } catch {}
        if (!shouldEmit('ASSERT_URL', partial, partial)) return;
        recordEmit('ASSERT_URL', partial, partial);
        postStep({
          eventType:    'ASSERT_URL',
          selector:     '',
          selectorType: 'css',
          value:        partial,
          smartName:    `Assert URL: ${partial.substring(0, 60)}`,
          tagName:      '',
          url:          newUrl,
        });
      }, 400);
    }
    // Hook pushState / replaceState in MAIN world via the dialog patcher mechanism
    // (background.js already executes in MAIN world — we piggyback via a separate message)
    window.addEventListener('popstate',    _onUrlChange);
    window.addEventListener('hashchange',  _onUrlChange);
    // pushState/replaceState must be hooked in main world — request injection
    if (chrome.runtime?.id) try { chrome.runtime.sendMessage({ type: 'INJECT_URL_PATCHER' }, () => { void chrome.runtime.lastError; }); } catch {}
    document.addEventListener('__qa_urlchange', _onUrlChange);

    injectDialogInterceptor();
    document.addEventListener('__qa_dialog', (e) => {
      if (!_active) return;
      const dlgText = String(e.detail.value ?? '').trim();
      // Auto-emit ASSERT_TEXT for the dialog message before the action step,
      // so the recorded flow verifies the correct message appeared.
      if (dlgText && dlgText.length >= 2 && shouldEmit('ASSERT_TEXT', 'dialog', dlgText)) {
        recordEmit('ASSERT_TEXT', 'dialog', dlgText);
        postStep({
          eventType:    'ASSERT_TEXT',
          selector:     'body',
          selectorType: 'css',
          value:        dlgText,
          smartName:    `Assert dialog: ${dlgText.substring(0, 40)}`,
          tagName:      '',
          url:          location.href,
        });
      }
      postStep({
        eventType:    e.detail.type,
        selector:     '',
        selectorType: 'css',
        value:        dlgText,
        smartName:    e.detail.smartName || 'Dialog',
        tagName:      '',
        url:          location.href,
      });
    });
  }

  function detachListeners() {
    flushPendingFill();  // CR2: emit any buffered fill before stopping
    detachFromRoot(document);
    window.removeEventListener('scroll', handleScroll, { passive: true });
    clearTimeout(_scrollTimer);
    clearTimeout(_hoverTimer);
    _dragState = null;
    if (_domObserver) { _domObserver.disconnect(); _domObserver = null; }
  }

  // ── Toast notification ────────────────────────────────────────────────────────
  function showToast(msg) {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;bottom:20px;right:20px;background:#7c3aed;color:#fff;padding:10px 18px;border-radius:8px;font-family:sans-serif;font-size:13px;font-weight:600;z-index:2147483647;box-shadow:0 4px 20px rgba(0,0,0,.3);transition:opacity .4s';
    document.body.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 400); }, 2500);
  }
})();
