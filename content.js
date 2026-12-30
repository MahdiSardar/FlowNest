(() => {
  if (window.__flowSingleDkpV20Loaded_1120) return;
  window.__flowSingleDkpV20Loaded_1120 = true;

  const clean = value => String(value || '').replace(/\u200b/g, '').replace(/\u00a0/g, ' ').trim();
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function debugLog(msg, data = null) {
    try { chrome.runtime.sendMessage({ type: 'FLOW_DEBUG_LOG', msg: String(msg), data }).catch(() => {}); } catch (_) {}
  }
  const visible = el => {
    if (!el) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  };
  const textOf = el => clean(el?.innerText || el?.textContent || '');

  // ---- Prompt field lookup (v1.1.19: tolerant of Flow UI changes) ----
  // Collects elements from the document AND open shadow roots.
  function queryAllDeep(selector, root = document, out = []) {
    try { out.push(...root.querySelectorAll(selector)); } catch (_) {}
    let all = [];
    try { all = root.querySelectorAll('*'); } catch (_) {}
    for (const el of all) {
      if (el.shadowRoot) queryAllDeep(selector, el.shadowRoot, out);
    }
    return out;
  }

  const CHIP_SELECTOR = 'flow-image-ingredient-chip, flow-ingredient-chip, [class*="ingredient-chip"]';

  const EDITABLE_SELECTOR = [
    'textarea',
    'input:not([type])', 'input[type="text"]', 'input[type="search"]',
    '[contenteditable]:not([contenteditable="false"])',
    '[role="textbox"]',
    '.ProseMirror', '.ql-editor'
  ].join(',');

  function isEditableEl(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea') return !el.disabled && !el.readOnly;
    if (tag === 'input') return !el.disabled && !el.readOnly;
    return !!el.isContentEditable;
  }

  // If a wrapper (e.g. role="textbox") is not itself editable, use the editable child.
  function resolveEditable(el) {
    if (isEditableEl(el)) return el;
    const inner = el.querySelector?.('[contenteditable]:not([contenteditable="false"]),textarea');
    return inner && isEditableEl(inner) ? inner : null;
  }

  // Hint = attributes only (+ short visible text, in case the placeholder is rendered as text).
  // NEVER the typed prompt: a prompt containing "search" must not look like a search box.
  function promptHintStrict(el) {
    const attrs = [el.getAttribute('aria-label'), el.getAttribute('placeholder'),
      el.getAttribute('data-placeholder'), el.getAttribute('aria-placeholder')].filter(Boolean).join(' ');
    const t = textOf(el);
    return attrs + ' ' + (t.length <= 60 ? t : '');
  }

  function isSearchField(el) {
    const attrs = [el.getAttribute('aria-label'), el.getAttribute('placeholder'),
      el.getAttribute('data-placeholder'), el.getAttribute('title')].filter(Boolean).join(' ');
    return el.getAttribute('type') === 'search' || el.getAttribute('role') === 'searchbox' ||
      /search|جستجو/i.test(attrs);
  }

  // Levels from `el` up to the nearest ancestor that also contains `other` (smaller = closer).
  // body/html do not count: they contain everything and say nothing.
  function lcaDepth(el, other, maxUp = 10) {
    let n = el;
    for (let i = 0; n && i <= maxUp; i++, n = n.parentElement) {
      if (n === document.body || n === document.documentElement) return 99;
      if (n.contains(other)) return i;
    }
    return 99;
  }

  function findPrompt() {
    const seen = new Set();
    const cands = [];
    for (const raw of queryAllDeep(EDITABLE_SELECTOR)) {
      const el = resolveEditable(raw);
      if (!el || seen.has(el) || !visible(el)) continue;
      seen.add(el);
      cands.push(el);
    }
    const nonSearch = cands.filter(el => !isSearchField(el));
    if (!nonSearch.length) return null;

    const hinted = nonSearch.filter(el => /what do you want to create|prompt/i.test(promptHintStrict(el)));
    const pool = hinted.length ? hinted : nonSearch;
    if (pool.length === 1) return pool[0];

    // Several candidates (e.g. tile-title inputs next to the composer): prefer the one closest to
    // the Generate button (nearest common container), then the big one (not a narrow input), then the lowest on the page.
    let gen = null;
    try { gen = findGenerateButton(); } catch (_) {}
    const score = el => {
      const r = el.getBoundingClientRect();
      const narrowInput = el.tagName.toLowerCase() === 'input' && r.width < 200;
      return [gen ? -lcaDepth(el, gen) : 0, narrowInput ? 0 : 1, Math.round(r.width * r.height), Math.round(r.top)];
    };
    pool.sort((x, y) => {
      const sx = score(x), sy = score(y);
      for (let i = 0; i < sx.length; i++) if (sx[i] !== sy[i]) return sy[i] - sx[i];
      return 0;
    });
    return pool[0];
  }

  // Diagnostic dump so a broken selector can be fixed from one log (no guessing).
  function describeEl(el) {
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      ce: el.getAttribute('contenteditable'),
      isCE: !!el.isContentEditable,
      role: el.getAttribute('role'),
      aria: (el.getAttribute('aria-label') || '').slice(0, 40),
      ph: (el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '').slice(0, 40),
      cls: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '').slice(0, 60),
      vis: visible(el),
      top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height)
    };
  }

  function dumpChipDom() {
    try {
      queryAllDeep(CHIP_SELECTOR).slice(0, 3).forEach((c, i) => {
        const html = (c.outerHTML || '').replace(/\s+/g, ' ').slice(0, 700);
        const par = c.parentElement;
        debugLog(`DOM-DUMP chip#${i}: <${c.tagName.toLowerCase()}> parent=<${par ? par.tagName.toLowerCase() : ''} class="${String(par?.className || '').slice(0, 60)}"> ${html}`);
      });
    } catch (e) { debugLog('DOM-DUMP chip failed: ' + (e.message || e)); }
  }

  function dumpFlowDom(reason) {
    try {
      const editables = queryAllDeep('textarea,input,[contenteditable],[role="textbox"],.ProseMirror,.ql-editor')
        .slice(0, 14).map(describeEl);
      const flowTags = {};
      for (const el of queryAllDeep('*')) {
        const t = el.tagName.toLowerCase();
        if (t.startsWith('flow-') || t.includes('-tile') || t.includes('chip')) flowTags[t] = (flowTags[t] || 0) + 1;
      }
      const buttons = queryAllDeep('button,[role="button"]').filter(visible)
        .map(b => (b.getAttribute('aria-label') || textOf(b) || '').slice(0, 30))
        .filter(Boolean).slice(-18);
      debugLog(`DOM-DUMP (${reason}) url=${location.pathname.slice(0, 40)}`);
      debugLog('DOM-DUMP editables: ' + JSON.stringify(editables));
      debugLog('DOM-DUMP flow tags: ' + JSON.stringify(flowTags));
      debugLog('DOM-DUMP buttons: ' + JSON.stringify(buttons));
    } catch (e) {
      debugLog('DOM-DUMP failed: ' + (e.message || e));
    }
  }

  function setPromptValue(el, value) {
    const v = String(value ?? '');
    el.focus();

    if (el.matches('input, textarea')) {
      const proto =
        el.tagName.toLowerCase() === 'textarea'
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, v);
      else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return;
    }

    // contenteditable / React composer:
    // 1) select all + delete
    // 2) insertText
    // 3) text paste event
    // 4) input/beforeinput events
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) {
      try { document.execCommand('selectAll', false, null); } catch (_) {}
    }

    try { document.execCommand('delete', false, null); } catch (_) {}

    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, v);
    } catch (_) {}

    if (!inserted || clean(textOf(el)) !== clean(v)) {
      try {
        el.textContent = '';
        el.focus();
        inserted = document.execCommand('insertText', false, v);
      } catch (_) {}
    }

    if (!inserted || clean(textOf(el)) !== clean(v)) {
      el.replaceChildren(document.createTextNode(v));
    }

    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', v);
      el.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      }));
    } catch (_) {}

    try {
      el.dispatchEvent(new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: 'insertText',
        data: v
      }));
    } catch (_) {}

    el.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      composed: true,
      inputType: 'insertText',
      data: v
    }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function clickByAria(label) {
    const el = [...document.querySelectorAll('button,[role="button"]')].find(x => visible(x) && x.getAttribute('aria-label') === label);
    if (!el) throw new Error(`کنترل با aria-label="${label}" پیدا نشد.`);
    el.click();
    return { tag: el.tagName.toLowerCase(), text: textOf(el), aria: label };
  }

  function findDropTargets() {
    const candidates = [...document.querySelectorAll('input[type="file"], [ondrop], [contenteditable="true"], button, [role="button"], div')].filter(visible);
    return candidates.filter(el => {
      const s = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), textOf(el), el.className].join(' ');
      return /drop|upload|ingredient|image|media|add/i.test(s);
    }).slice(0, 30).map(el => ({
      tag: el.tagName.toLowerCase(), aria: el.getAttribute('aria-label') || '',
      placeholder: el.getAttribute('placeholder') || '', text: textOf(el).slice(0, 120),
      contenteditable: el.getAttribute('contenteditable') || ''
    }));
  }

  function findAddToPromptButton() {
    const candidates = [...document.querySelectorAll('button,[role="button"],div')].filter(visible);
    const matches = candidates.filter(el => {
      const text = clean(textOf(el)).replace(/\s+/g, ' ');
      const aria = clean(el.getAttribute('aria-label'));
      return text === 'Add to prompt' || aria === 'Add to prompt' || /add\s+to\s+prompt/i.test(text);
    });
    if (!matches.length) return null;
    return matches.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return (ar.width * ar.height) - (br.width * br.height);
    })[0];
  }

  async function clickAddToPrompt() {
    await sleep(2500);
    const button = findAddToPromptButton();
    if (!button) throw new Error('تصویر وارد شد، اما دکمه Add to prompt پیدا نشد.');
    button.scrollIntoView({ block: 'center' });
    button.click();
    return { tag: button.tagName.toLowerCase(), text: textOf(button).slice(0, 120), clicked: true };
  }

  async function dragImageToTargets(payload) {
    const bytes = Uint8Array.from(atob(payload.base64), c => c.charCodeAt(0));
    const file = new File([bytes], payload.filename || 'reference.jpg', { type: payload.mime || 'image/jpeg' });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    const targets = [...document.querySelectorAll('input[type="file"], [ondrop], [contenteditable="true"], button, [role="button"], div')]
      .filter(visible)
      .filter(el => /drop|upload|ingredient|image|media|add/i.test([
        el.getAttribute('aria-label'), el.getAttribute('placeholder'), textOf(el), el.className
      ].join(' ')));
    if (!targets.length) throw new Error('هدف احتمالی Drag & Drop پیدا نشد. ابتدا منوی افزودن تصویر را باز کن.');
    const target = targets.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    }
    return { target: { tag: target.tagName.toLowerCase(), aria: target.getAttribute('aria-label') || '', text: textOf(target).slice(0, 160) } };
  }

  async function pasteImageIntoPrompt(payload) {
    const el = findPrompt();

    if (!el) {
      dumpFlowDom('prompt-not-found');
      throw new Error('Prompt پیدا نشد.');
    }

    el.scrollIntoView({ block: 'center' });
    el.focus();

    const bytes = Uint8Array.from(
      atob(payload.base64),
      c => c.charCodeAt(0)
    );

    const mime = payload.mime || 'image/jpeg';

    const blob = new Blob([bytes], {
      type: mime
    });

    const file = new File(
      [blob],
      payload.filename || 'reference.jpg',
      {
        type: mime
      }
    );

    const dt = new DataTransfer();
    dt.items.add(file);

    el.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      })
    );

    let clipboardWritten = false;

    try {
      if (
        navigator.clipboard?.write &&
        typeof ClipboardItem !== 'undefined'
      ) {
        await navigator.clipboard.write([
          new ClipboardItem({
            [mime]: blob
          })
        ]);

        clipboardWritten = true;
      }
    } catch (_) {}

    return {
      pastedEvent: true,
      clipboardWritten,
      filename: file.name,
      bytes: bytes.length
    };
  }

  // ---------- Image candidates ----------
  // Flow Inspector (2026-10-01): generated outputs appear as
  //   flow-image-tile > div.container > img.image
  //   src = https://flow-content.google/image/{UUID}?...
  // Thumbnail size in gallery is often ~268x268 — do NOT require 320+.
  // Pending tiles (flow-pending-tile) are temporary and fade out AFTER img.image exists.

  function srcKey(src) {
    const s = String(src || '');
    try {
      const u = new URL(s);
      return u.origin + u.pathname;
    } catch (_) {
      return s.split('?')[0];
    }
  }

  function isFlowContentImage(src) {
    return /flow-content\.google\/image\//i.test(String(src || ''));
  }

  function outputImageCandidates() {
    // Broad fallback for legacy callers — still prefer flow gallery tiles when present
    const fromTiles = galleryFlowImageCandidates();
    if (fromTiles.length) return fromTiles;

    return [...document.images]
      .filter(img => {
        if (!visible(img)) return false;
        if (img.naturalWidth < 100 || img.naturalHeight < 100) return false;
        const r = img.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) return false;
        return true;
      })
      .map((img, index) => ({
        index,
        element: img,
        src: img.currentSrc || img.src || '',
        alt: img.alt || '',
        width: img.naturalWidth,
        height: img.naturalHeight,
        rect: img.getBoundingClientRect().toJSON()
      }));
  }

  function galleryFlowImageCandidates() {
    // Primary selector confirmed by Flow Inspector capture
    const imgs = [...document.querySelectorAll('flow-image-tile img.image')];
    const out = [];
    for (const img of imgs) {
      if (!visible(img)) continue;
      const src = img.currentSrc || img.src || '';
      if (!src) continue;
      // Generated + many Flow gallery assets use this CDN
      // Keep non-flow images only if large enough (legacy tiles)
      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      const r = img.getBoundingClientRect();
      if (w > 0 && w < 80 && h > 0 && h < 80) continue; // chip thumbnails
      if (r.width < 40 || r.height < 40) continue;
      out.push({
        element: img,
        src,
        alt: img.alt || '',
        width: w,
        height: h,
        rect: r.toJSON(),
        isFlowCdn: isFlowContentImage(src),
        key: srcKey(src)
      });
    }
    return out;
  }

  function imageKey(item) {
    // Prefer stable URL key (ignore transient x/y which change on layout)
    if (item && item.key) return item.key;
    const srcKeyVal = srcKey(item?.src || '');
    if (srcKeyVal && /flow-content\.google/i.test(srcKeyVal)) return srcKeyVal;
    let src = item?.src || '';
    try {
      const u = new URL(src);
      src = u.origin + u.pathname;
    } catch (_) {}
    const rect = item?.rect || {};
    return `${src}|${Math.round(rect.x || 0)}|${Math.round(rect.y || 0)}|${item?.width || 0}x${item?.height || 0}`;
  }


  // ---------- Flow readiness detection (DOM-driven) ----------
  function flowPendingTiles() {
    return [...document.querySelectorAll('flow-pending-tile')].filter(visible);
  }

  function tileReady(tile) {
    const img = tile?.querySelector('img.image');
    return !!(img && (img.currentSrc || img.src) && img.complete && img.naturalWidth >= 1);
  }

  function flowReadyPendingCount() {
    return flowPendingTiles().filter(tileReady).length;
  }

  function flowPendingCount() {
    return flowPendingTiles().length;
  }

  async function waitIfPaused() {
    while (true) {
      try {
        const st = (await chrome.storage.local.get('queueState')).queueState;
        if (!st || !st.paused) return;
        debugLog('Paused — waiting for Resume');
        await sleep(500);
      } catch (_) { return; }
    }
  }

  function tileLabels(tile) {
    if (!tile) return '';
    const parts = [
      tile.getAttribute('title'),
      tile.getAttribute('aria-label'),
      tile.querySelector('.footer-title')?.textContent,
      tile.querySelector('[class*="footer-title"]')?.textContent,
      tile.querySelector('img')?.getAttribute('alt'),
      tile.textContent
    ].filter(Boolean).map(v => clean(String(v))).filter(Boolean);
    return [...new Set(parts)].join(' | ');
  }

  function tileProgressPercent(tile) {
    const text = tileLabels(tile);
    const nums = [...text.matchAll(/(\d{1,3})\s*%/g)].map(m => parseInt(m[1], 10));
    if (!nums.length) return null;
    return Math.max(...nums.filter(n => n >= 0 && n <= 100));
  }

  // Upload tiles are labelled just "imageN%". A tile that also carries long text is a GENERATION
  // tile (it shows the prompt) - e.g. created by a manual Generate click - and is not an upload.
  function isUploadTile(tile) {
    const stripped = tileLabels(tile)
      .replace(/\bimage\s*\d{1,3}\s*%/gi, ' ').replace(/\b\d{1,3}\s*%/g, ' ')
      .replace(/keyboard_return/gi, ' ').replace(/\s+/g, ' ').trim();
    return stripped.length <= 60;
  }

  function tileHasDisplayTitle(tile) {
    const raw = tileLabels(tile);
    if (!raw) return false;
    if (tileProgressPercent(tile) === 100) return true;
    let t = raw
      .replace(/\bimage\s*\d{1,3}\s*%/gi, ' ')
      .replace(/\b\d{1,3}\s*%/g, ' ')
      .replace(/keyboard_return/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return t.length >= 3;
  }

  function filenameStem(name) {
    return clean(String(name || '')).replace(/\.[^.]+$/, '').toLowerCase();
  }

  function ingredientChipCount() {
    return document.querySelectorAll(
      CHIP_SELECTOR
    ).length;
  }

  async function waitForUploadedTilesSettled(baselineTiles, payloads, timeoutMs = 180000) {
    // Flow: pending tiles show imageN% then disappear into ingredient chips.
    // Success = chips >= need AND no upload pending left (after we saw progress).
    // Do NOT require all tiles to show 100% at the same instant (they finish one-by-one).
    const need = payloads.length;
    const started = Date.now();
    let tracked = [];
    let lastLog = '';
    let maxConcurrent100 = 0;
    let maxTilesSeen = 0;
    let sawProgress = false;
    let sawAny100 = false;

    while (Date.now() - started < timeoutMs) {
      await waitIfPaused();
      const fresh = flowPendingTiles().filter(t => !baselineTiles.includes(t) && isUploadTile(t));
      if (fresh.length > maxTilesSeen) maxTilesSeen = fresh.length;

      if (fresh.length >= need) tracked = fresh.slice(-need);
      else if (fresh.length > 0) tracked = fresh.slice();
      else tracked = tracked.filter(t => t && t.isConnected);

      const percs = tracked.map(t => tileProgressPercent(t)).filter(t => t != null ? true : true);
      const percVals = tracked.map(t => tileProgressPercent(t));
      const at100 = percVals.filter(p => p === 100).length;
      if (at100 > maxConcurrent100) maxConcurrent100 = at100;
      if (percVals.some(p => p != null && p > 0)) sawProgress = true;
      if (at100 > 0) sawAny100 = true;

      const chips = ingredientChipCount();

      const line = `Upload wait: tiles=${fresh.length}/${need} at100=${at100} max100=${maxConcurrent100} chips=${chips} perc=[${percVals.map(p => p == null ? '?' : p + '%').join(',')}]`;
      if (line !== lastLog) {
        lastLog = line;
        debugLog(line);
        if (fresh.length) debugLog(`Upload titles: ${fresh.map(tileLabels).join(' || ').slice(0, 800)}`);
      }

      // A) All currently visible upload tiles at 100%
      if (fresh.length >= need && at100 >= need) {
        await sleep(400);
        return { ok: true, trackedCount: need, stillPending: fresh.length, elapsedMs: Date.now() - started, mode: 'all-100%' };
      }

      // B) Tiles gone, chips present — upload finished (most common Flow path)
      if (fresh.length === 0 && chips >= need && (sawAny100 || sawProgress)) {
        await sleep(500);
        return { ok: true, trackedCount: maxTilesSeen, stillPending: 0, elapsedMs: Date.now() - started, mode: 'chips-ready', chips };
      }

      // C) Partial: some 100% tiles already gone, remaining also 100%, chips catching up
      if (fresh.length > 0 && at100 >= fresh.length && chips + at100 >= need && sawAny100) {
        await sleep(600);
        // if still pending only 100% ones, treat as done soon
        if (fresh.every(t => tileProgressPercent(t) === 100)) {
          await sleep(400);
          return { ok: true, trackedCount: need, stillPending: fresh.length, elapsedMs: Date.now() - started, mode: 'remaining-100%' };
        }
      }

      // Fail fast: no upload tile ever appeared (paste ignored / old images blocking the composer).
      if (!sawProgress && fresh.length === 0 && Date.now() - started > 30000) {
        return { ok: false, reason: 'no-upload-started', trackedCount: 0, stillPending: 0, chips: ingredientChipCount(), maxConcurrent100, elapsedMs: Date.now() - started };
      }

      await sleep(300);
    }

    return {
      ok: false,
      reason: 'timeout',
      trackedCount: maxTilesSeen,
      stillPending: flowPendingTiles().filter(t => !baselineTiles.includes(t) && isUploadTile(t)).length,
      chips: ingredientChipCount(),
      maxConcurrent100,
      elapsedMs: Date.now() - started
    };
  }

  function tileImageCandidate(tile) {
    const img = tile?.querySelector('img.image');
    if (!img) return null;
    const src = img.currentSrc || img.src || '';
    if (!src) return null;
    const r = img.getBoundingClientRect();
    return {
      element: img,
      src,
      alt: img.alt || '',
      width: img.naturalWidth,
      height: img.naturalHeight,
      rect: r.toJSON(),
      isFlowCdn: isFlowContentImage(src),
      key: srcKey(src)
    };
  }

  async function ensureImageSize(item) {
    const img = item.element;
    if (!img) return item;
    if ((img.naturalWidth || 0) >= 64) {
      item.width = img.naturalWidth;
      item.height = img.naturalHeight;
      return item;
    }
    try { await img.decode(); } catch (_) {}
    await sleep(200);
    item.width = img.naturalWidth || 0;
    item.height = img.naturalHeight || 0;
    return item;
  }

  async function waitForNewGeneratedTiles(baselineTiles, baselineKeys, expectedCount = 2, timeoutMs = 180000) {
    // MUST see generation pending tiles for THIS run, wait until they finish, then take NEW images.
    const started = Date.now();
    const baselineSet = new Set(baselineKeys);
    let lastLog = '';
    let sawGenPending = false;
    let maxPending = 0;
    let saw100 = false;

    while (Date.now() - started < timeoutMs) {
      await waitIfPaused();

      const genPending = flowPendingTiles().filter(tile =>
        !baselineTiles.includes(tile) && !/fading-out/i.test(tile.className || '')
      );
      if (genPending.length > 0) {
        sawGenPending = true;
        maxPending = Math.max(maxPending, genPending.length);
        if (genPending.some(t => tileProgressPercent(t) === 100)) saw100 = true;
      }

      const percs = genPending.map(t => tileProgressPercent(t));

      let fresh = [];
      if (sawGenPending && (genPending.length === 0 || (genPending.length > 0 && percs.every(p => p === 100)))) {
        const gallery = galleryFlowImageCandidates();
        fresh = [];
        for (const item of gallery) {
          const k = item.key || srcKey(item.src);
          if (baselineSet.has(k)) continue;
          if (!item.isFlowCdn) continue;
          await ensureImageSize(item);
          if ((item.width || 0) < 64 || (item.height || 0) < 64) continue;
          fresh.push(item);
        }
        const seen = new Set();
        fresh = fresh.filter(item => {
          const k = item.key || srcKey(item.src);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        fresh.sort((a, b) => (b.width * b.height) - (a.width * a.height));
      }

      const line = `Generation wait: pending=${genPending.length} perc=[${percs.map(p => p == null ? '?' : p + '%').join(',')}] ready=${fresh.length}/${expectedCount} sawPending=${sawGenPending}`;
      if (line !== lastLog) {
        lastLog = line;
        debugLog(line);
      }

      if (sawGenPending && maxPending >= 1 && genPending.length === 0 && fresh.length >= expectedCount) {
        await sleep(500);
        return { ok: true, fresh: fresh.slice(0, expectedCount), pendingCount: 0, maxPending, elapsedMs: Date.now() - started, mode: 'pending-done' };
      }

      // pending still visible but all 100% and images ready
      if (sawGenPending && fresh.length >= expectedCount && percs.length && percs.every(p => p === 100)) {
        await sleep(500);
        return { ok: true, fresh: fresh.slice(0, expectedCount), pendingCount: genPending.length, maxPending, elapsedMs: Date.now() - started, mode: 'pending-100%' };
      }

      await sleep(400);
    }

    return {
      ok: false,
      fresh: [],
      pendingCount: flowPendingTiles().length,
      maxPending,
      sawGenPending,
      elapsedMs: Date.now() - started
    };
  }

  function visibleText(el) {
    return clean(textOf(el)).replace(/\s+/g, ' ');
  }

  function findMenuItem(label, exact = false) {
    const wanted = clean(label).toLowerCase();
    const candidates = [...document.querySelectorAll('button,[role="button"],a,[role="menuitem"],li,div,span')]
      .filter(visible)
      .map(el => ({
        el,
        text: visibleText(el).toLowerCase(),
        aria: clean(el.getAttribute('aria-label')).toLowerCase(),
        title: clean(el.getAttribute('title')).toLowerCase()
      }))
      .filter(item => {
        if (exact) return item.text === wanted || item.aria === wanted || item.title === wanted;
        return item.text.includes(wanted) || item.aria.includes(wanted) || item.title.includes(wanted);
      });
    if (!candidates.length) return null;
    return candidates.sort((a, b) => {
      const ar = a.el.getBoundingClientRect();
      const br = b.el.getBoundingClientRect();
      return (ar.width * ar.height) - (br.width * br.height);
    })[0].el;
  }

  function rightClick(element) {
    element.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = element.getBoundingClientRect();
    const init = {
      bubbles: true, cancelable: true, button: 2, buttons: 2,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      view: window
    };
    element.dispatchEvent(new MouseEvent('mousedown', init));
    element.dispatchEvent(new MouseEvent('mouseup', init));
    element.dispatchEvent(new MouseEvent('contextmenu', init));
  }

  // ========== PRIMARY DOWNLOAD PATH: Right-click → Download → 1K ==========
  async function downloadOneImageViaMenu1K(item) {
    rightClick(item.element);
    await sleep(700);

    const downloadItem = findMenuItem('Download', false);
    if (!downloadItem) {
      return { ok: false, stage: 'download-menu', image: imageKey(item) };
    }
    downloadItem.click();
    await sleep(700);

    // Prefer 1K exactly as user requested (then fall back to higher if 1K missing)
    let quality =
      findMenuItem('1K', true) ||
      findMenuItem('1K', false) ||
      findMenuItem('2K', true) ||
      findMenuItem('2K', false) ||
      findMenuItem('4K', true) ||
      findMenuItem('4K', false);

    if (!quality) {
      return { ok: false, stage: '1k-option', image: imageKey(item) };
    }

    const qualityText = visibleText(quality);
    quality.click();
    await sleep(1200);

    return {
      ok: true,
      method: 'context-menu-1k',
      quality: qualityText,
      image: imageKey(item)
    };
  }

  // Secondary: custom-name download (for rename) when URL is usable
  async function downloadWithCustomName(item, filename) {
    const src = item.src || '';
    if (/^https?:\/\//i.test(src) && !src.startsWith('blob:') && !src.startsWith('data:')) {
      try {
        const response = await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_WITH_NAME',
          url: src,
          filename
        });
        if (response?.ok) {
          return { ok: true, method: 'url-download', filename: response.result.filename, image: imageKey(item) };
        }
      } catch (_) {}
    }
    return { ok: false, method: 'url-download-failed', image: imageKey(item) };
  }

  async function downloadOutputImages(outputs, dkp) {
    // ONE file per output only:
    // 1) Register FlowOutputs/DKP_n.jpg with background
    // 2) Context-menu Download → 1K (quality)
    // 3) background onDeterminingFilename renames that single download
    // Never call DOWNLOAD_WITH_NAME in addition (that filled Downloads twice).
    const base = String(dkp || 'output').replace(/[\/:*?"<>|]/g, '_');
    const results = [];
    const images = outputs.slice(0, 2);

    for (let i = 0; i < images.length; i++) {
      const filename = `${base}_${i + 1}.jpg`;

      try {
        await chrome.runtime.sendMessage({
          type: 'REGISTER_DOWNLOAD_RENAME',
          filename  // basename only; background puts it under FlowOutputs/
        });
      } catch (_) {}

      const menuResult = await downloadOneImageViaMenu1K(images[i]);
      results.push({
        ...menuResult,
        requestedFilename: filename,
        savePath: `FlowOutputs/${filename}`, // folder/name — basename registered separately
        note: 'single-download-renamed'
      });

      // Fallback only if menu path failed — still a single download
      if (!menuResult?.ok) {
        try {
          const named = await downloadWithCustomName(images[i], filename);
          results.push({ ...named, requestedFilename: filename, note: 'fallback-only-no-menu' });
        } catch (_) {}
      }

      await sleep(1200);
    }
    return results;
  }


  function clearPromptField() {
    const el = findPrompt();
    if (!el) return { cleared: false };
    setPromptValue(el, '');
    return { cleared: true, value: textOf(el) };
  }

  const REMOVE_RE = /remove|delete|clear|close|dismiss|cancel|حذف|بستن/i;

  // Remove-buttons that belong to ONE chip: first inside the chip, then in up to 3 parents,
  // but never widen into a container that holds the prompt box or lots of chips.
  function removeButtonsFor(chip) {
    let promptEl = null;
    try { promptEl = findPrompt(); } catch (_) {}
    let scope = chip;
    for (let up = 0; scope && scope !== document.body && up <= 3; up++, scope = scope.parentElement) {
      if (up > 0 && ((promptEl && scope.contains(promptEl)) || scope.querySelectorAll(CHIP_SELECTOR).length > 8)) break;
      const found = [...scope.querySelectorAll('button,[role="button"]')].filter(el => {
        if (!visible(el) || el.querySelector('img')) return false;
        const label = [el.getAttribute('aria-label'), el.getAttribute('title'), textOf(el)].filter(Boolean).join(' ');
        return REMOVE_RE.test(label);
      });
      if (found.length) return found;
    }
    return [];
  }

  function tryRemoveIngredientChips() {
    // SAFE: only remove-buttons tied to ingredient chips; never other buttons on the page.
    const chips = [...document.querySelectorAll(CHIP_SELECTOR)];
    const clickedLabels = [];
    const clickedEls = new Set();
    for (const chip of chips.slice(0, 12)) {
      for (const btn of removeButtonsFor(chip)) {
        if (clickedEls.has(btn)) continue;
        clickedEls.add(btn);
        try {
          clickedLabels.push((btn.getAttribute('aria-label') || textOf(btn) || btn.tagName).slice(0, 40));
          btn.click();
        } catch (_) {}
      }
    }
    return { chipsFound: chips.length, clicked: clickedLabels.length, labels: clickedLabels };
  }

  async function resetFlowComposer() {
    let first = null;
    let clicked = 0;
    const labels = [];
    for (let pass = 0; pass < 3; pass++) {
      const r = tryRemoveIngredientChips();
      if (!first) first = r;
      clicked += r.clicked;
      labels.push(...r.labels);
      if (!r.chipsFound || !r.clicked) break;
      await sleep(450);
      if (!ingredientChipCount()) break;
    }
    const cleared = clearPromptField();
    await sleep(300);
    return { removed: { chipsFound: first.chipsFound, clicked, labels }, cleared, chipsAfter: ingredientChipCount() };
  }

  const normText = t => clean(t).replace(/\s+/g, ' ');

  // Makes sure the composer holds exactly this DKP's prompt. Tries: already-there, normal set,
  // retry, then a trusted (debugger) text insert. Never trusts a stale prompt of the previous DKP.
  async function ensurePromptText(finalPrompt, tag = '') {
    const want = clean(finalPrompt);
    const has = t => t.length > 0 && t.length >= Math.floor(want.length * 0.9);
    const read = el => (el ? clean(textOf(el)) : '');
    const label = tag ? tag + ' ' : '';
    let el = findPrompt();
    if (!el) { dumpFlowDom('prompt-missing-after-upload'); throw new Error('Prompt field not found.'); }
    debugLog(`${label}Prompt target: ${JSON.stringify(describeEl(el))} chars=${read(el).length}/${want.length}`);
    if (normText(read(el)) === normText(want)) return { el, chars: read(el).length, via: 'already-present' };

    const attempts = [
      ['set', async () => { setPromptValue(el, finalPrompt); await sleep(500); }],
      ['set-retry', async () => { el = findPrompt() || el; try { el.focus(); } catch (_) {} setPromptValue(el, finalPrompt); await sleep(600); }],
      ['trusted-insert', async () => {
        el = findPrompt() || el;
        try { el.focus(); } catch (_) {}
        const r = await chrome.runtime.sendMessage({ type: 'TRUSTED_INSERT_TEXT', text: finalPrompt });
        if (!r?.ok) throw new Error(r?.error || 'trusted insert failed');
        await sleep(700);
      }]
    ];
    for (const [name, run] of attempts) {
      try { await run(); } catch (e) { debugLog(`${label}Prompt ${name} error: ${e.message || e}`); }
      const now = findPrompt();
      const best = [el, now].filter(Boolean).map(x => ({ x, t: read(x) })).sort((p, q) => q.t.length - p.t.length)[0];
      debugLog(`${label}Prompt ${name}: chars=${best ? best.t.length : 0}/${want.length}`);
      if (best && has(best.t)) return { el: best.x, chars: best.t.length, via: name };
    }
    dumpFlowDom('prompt-empty');
    throw new Error('Prompt stayed empty after set (React may have rejected it).');
  }

  function findGenerateButton() {
    const candidates = [...document.querySelectorAll('button,[role="button"],input[type="submit"]')].filter(visible);
    return candidates.find(el =>
      el.matches('button.generate-icon-button[aria-label="Start generation"][type="submit"]')
    ) || candidates.find(el => el.getAttribute('aria-label') === 'Start generation') ||
      candidates.find(el => /generate|create/i.test(textOf(el)));
  }

  function generateButtonState() {
    const button = findGenerateButton();
    if (!button) return { found: false };
    const r = button.getBoundingClientRect();
    return {
      found: true,
      enabled: !button.disabled && button.getAttribute('aria-disabled') !== 'true',
      disabled: !!button.disabled || button.getAttribute('aria-disabled') === 'true',
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      text: textOf(button).slice(0, 120),
      aria: button.getAttribute('aria-label') || '',
      className: String(button.className || '')
    };
  }

  function clickGenerate() {
    const button = findGenerateButton();
    if (!button) throw new Error('دکمه Generate پیدا نشد.');
    button.scrollIntoView({ block: 'center' });
    button.click();
    return { ...generateButtonState(), clicked: true, method: 'dom-click' };
  }

  function pointerClickGenerate() {
    const button = findGenerateButton();
    if (!button) throw new Error('دکمه Generate پیدا نشد.');
    button.scrollIntoView({ block: 'center' });
    const r = button.getBoundingClientRect();
    const init = {
      bubbles: true, cancelable: true, view: window,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      button: 0, buttons: 1
    };
    button.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1, isPrimary: true }));
    button.dispatchEvent(new MouseEvent('mousedown', init));
    button.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerId: 1, isPrimary: true }));
    button.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    button.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
    return { ...generateButtonState(), clicked: true, method: 'synthetic-pointer-click' };
  }

  function submitGenerateForm() {
    const button = findGenerateButton();
    if (!button) throw new Error('دکمه Generate پیدا نشد.');
    const form = button.closest('form');
    if (!form) throw new Error('فرم Generate پیدا نشد.');
    if (typeof form.requestSubmit === 'function') form.requestSubmit(button);
    else form.submit();
    return { ...generateButtonState(), clicked: true, method: 'form-requestSubmit' };
  }

  function enterGenerate() {
    const prompt = findPrompt();
    if (!prompt) throw new Error('Prompt برای Enter پیدا نشد.');
    prompt.focus();
    const init = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    prompt.dispatchEvent(new KeyboardEvent('keydown', init));
    prompt.dispatchEvent(new KeyboardEvent('keypress', init));
    prompt.dispatchEvent(new KeyboardEvent('keyup', init));
    return { ...generateButtonState(), clicked: true, method: 'synthetic-enter' };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
      if (message.type === 'SET_FLOW_PROMPT') {
        const el = findPrompt();
        if (!el) throw new Error('Prompt پیدا نشد.');
        setPromptValue(el, message.value || '');
        sendResponse({ ok: true, result: { value: textOf(el) } });
      } else if (message.type === 'FOCUS_FLOW_PROMPT') {
        const el = findPrompt();
        if (!el) throw new Error('Prompt پیدا نشد.');
        el.scrollIntoView({ block: 'center' }); el.focus();
        sendResponse({ ok: true, result: { tag: el.tagName.toLowerCase(), contenteditable: el.getAttribute('contenteditable') || '' } });
      } else if (message.type === 'OPEN_INGREDIENTS') {
        sendResponse({ ok: true, result: clickByAria('Add ingredients to the prompt box') });
      } else if (message.type === 'SCAN_DROP_TARGETS') {
        sendResponse({ ok: true, result: findDropTargets() });
      } else if (message.type === 'DRAG_IMAGE') {
        const dropped = await dragImageToTargets(message.payload);
        const added = await clickAddToPrompt();
        sendResponse({ ok: true, result: { dropped, added } });
      } else if (message.type === 'PASTE_IMAGE_TO_PROMPT') {
        if (!message.payload) throw new Error('تصویر برای Paste آماده نیست.');
        const pasted = await pasteImageIntoPrompt(message.payload);
        sendResponse({ ok: true, result: pasted });
      } else if (message.type === 'CLICK_GENERATE') {
        const generated = clickGenerate();
        await sleep(1500);
        sendResponse({ ok: true, result: generated });
      } else if (message.type === 'RUN_PREPARE_ITEM') {
        if (!message.payload) throw new Error('تصویر برای این DKP آماده نیست.');
        if (!message.prompt || !String(message.prompt).trim()) throw new Error('Prompt خالی است.');
        const ingredients = clickByAria('Add ingredients to the prompt box');
        await sleep(900);
        const dropped = await dragImageToTargets(message.payload);
        const added = await clickAddToPrompt();
        await sleep(300);
        const el = findPrompt();
        if (!el) throw new Error('Prompt پیدا نشد.');
        setPromptValue(el, message.prompt);
        sendResponse({ ok: true, result: { ingredients, dropped, added, prompt: textOf(el) } });
      } else if (message.type === 'RUN_PREPARE_ONLY') {
        // Single DKP mode: paste gallery images + enter prompt. NO Generate, NO download.
        // Independent of queueState (no stop/pause checks) so a stale queue can never block it.
        const payloads = Array.isArray(message.payloads) ? message.payloads.filter(Boolean) : [];
        if (!payloads.length) throw new Error('No image payload.');
        const finalPrompt = String(message.prompt || '');
        if (!finalPrompt.trim()) throw new Error('Prompt is empty.');
        const dkp = String(message.dkp || '').trim();

        try {
          const resetInfo = await resetFlowComposer();
          debugLog(`[Single] Reset composer: chipsFound=${resetInfo?.removed?.chipsFound} clicked=${resetInfo?.removed?.clicked} chipsAfter=${resetInfo?.chipsAfter}`);
          if (resetInfo?.chipsAfter > 0) {
            dumpChipDom();
            debugLog(`[Single] WARNING: ${resetInfo.chipsAfter} old image chip element(s) still in the composer; delete them by hand if the upload does not start.`);
          }
          await sleep(400);
        } catch (_) {}

        const baselineTiles = flowPendingTiles().slice();
        debugLog(`[Single] DKP ${dkp}: baseline pending tiles=${baselineTiles.length}, images=${payloads.length}`);

        for (let i = 0; i < payloads.length; i++) {
          await pasteImageIntoPrompt(payloads[i]);
          debugLog(`[Single] Pasted gallery image ${i + 1}/${payloads.length}`);
          if (i === 0) {
            const promptEl = findPrompt();
            if (!promptEl) throw new Error('Prompt field not found.');
            setPromptValue(promptEl, finalPrompt);
            await sleep(150);
            debugLog(`[Single] Prompt entered (len=${finalPrompt.length}, field=${clean(textOf(promptEl)).length})`);
          }
          if (i < payloads.length - 1) await sleep(500);
        }

        const ingest = await waitForUploadedTilesSettled(baselineTiles, payloads, 120000);
        const uploadOk = !!ingest.ok;
        debugLog(uploadOk
          ? `[Single] All ${payloads.length} image(s) finished uploading.`
          : `[Single] Upload wait ended (${ingest.reason}): tracked ${ingest.trackedCount}/${payloads.length}, chips=${ingest.chips}`);

        // Make sure the composer holds this DKP's prompt (Flow sometimes clears it while ingesting).
        const promptRes = await ensurePromptText(finalPrompt, '[Single]');
        const promptChars = clean(textOf(promptRes.el)).length;
        debugLog(`[Single] Prompt verification: ${promptChars} chars (via ${promptRes.via}). Ready — Generate NOT pressed.`);

        sendResponse({ ok: true, result: { uploadOk, images: payloads.length, chips: ingredientChipCount(), promptChars } });
      } else if (message.type === 'RUN_PREPARE_AND_GENERATE') {
        // Paste one or more gallery images, wait for ingest, set prompt, generate, download.
        const payloads = Array.isArray(message.payloads) && message.payloads.length
          ? message.payloads
          : (message.payload ? [message.payload] : []);
        if (!payloads.length) throw new Error('No image payload.');
        if (!message.prompt || !String(message.prompt).trim()) throw new Error('Prompt is empty.');
        const dkp = String(message.dkp || payloads[0].filename?.replace(/\.(jpg|jpeg|png|webp)$/i, '') || 'output').trim();
        const finalPrompt = String(message.prompt);

        async function shouldStop() {
          try {
            const st = (await chrome.storage.local.get('queueState')).queueState;
            return !!(st && (st.stopRequested || st.status === 'stopped' || st.status === 'stopping'));
          } catch (_) { return false; }
        }

        // 0) Clear leftover chips from previous DKP so states don't cross-contaminate
        try {
          let resetInfo = await resetFlowComposer();
          debugLog(`Reset composer: chipsFound=${resetInfo?.removed?.chipsFound} clicked=${resetInfo?.removed?.clicked} chipsAfter=${resetInfo?.chipsAfter} labels=${JSON.stringify(resetInfo?.removed?.labels || [])}`);
          if (resetInfo?.chipsAfter > 0) {
            // Old images still in the composer: pasting on top of them silently fails. Don't burn the queue.
            dumpChipDom();
            dumpFlowDom('leftover-chips');
            debugLog(`Leftover images could not be removed automatically (${resetInfo.chipsAfter}). Queue PAUSED: delete the old images in Flow by hand, then press Resume.`);
            try { await chrome.runtime.sendMessage({ type: 'QUEUE_PAUSE' }); } catch (_) {}
            await waitIfPaused();
            resetInfo = await resetFlowComposer();
            debugLog(`Reset after resume: chipsAfter=${resetInfo?.chipsAfter}`);
          }
          await sleep(400);
        } catch (_) {}

        // 1) Snapshot existing Flow tiles BEFORE uploading.
        const baselineTiles = flowPendingTiles().slice();
        debugLog(`Start DKP ${dkp}: baseline pending tiles=${baselineTiles.length}, images=${payloads.length}`);

        // 2) Start uploads and set the prompt immediately after the first image is accepted.
        // Flow can process the images while the prompt is being entered.
        const pastedList = [];
        for (let i = 0; i < payloads.length; i++) {
          if (await shouldStop()) throw new Error('STOPPED_BY_USER');
          await waitIfPaused();
          const pasted = await pasteImageIntoPrompt(payloads[i]);
          pastedList.push(pasted);
          debugLog(`Pasted gallery image ${i + 1}/${payloads.length}`);
          if (i === 0) {
            let promptEl = findPrompt();
            if (!promptEl) throw new Error('Prompt field not found.');
            setPromptValue(promptEl, finalPrompt);
            await sleep(150);
            debugLog(`Prompt entered while images upload (len=${finalPrompt.length}, field=${clean(textOf(promptEl)).length})`);
          }
          if (i < payloads.length - 1) await sleep(500);
        }

        // 3) Wait for the NEW tiles specifically, not a global count.
        const ingest = await waitForUploadedTilesSettled(baselineTiles, payloads, 120000);
        if (!ingest.ok && ingest.reason === 'no-upload-started') {
          dumpChipDom();
          dumpFlowDom('no-upload-started');
          throw new Error('Flow did not start uploading: no upload tile appeared in 30s (old images still in the composer?).');
        }
        if (!ingest.ok) {
          throw new Error(`Flow image ingest timeout: tracked ${ingest.trackedCount}/${payloads.length}, still pending ${ingest.stillPending} after ${Math.round(ingest.elapsedMs / 1000)}s.`);
        }
        debugLog(`All ${payloads.length} uploaded image(s) finished ingest; moving to Generate.`);

        // 4) Make sure the composer holds THIS DKP's prompt (never a stale one).
        const promptRes = await ensurePromptText(finalPrompt);
        const promptNow = clean(textOf(promptRes.el));
        debugLog(`Prompt verification: ${promptNow.length} chars (via ${promptRes.via})`);

        // 4) Generate — try several mechanisms, but NEVER download old/input images
        // Baseline = current flow-image-tile img.image keys (URL path only)
        const baselineGallery = galleryFlowImageCandidates();
        const baselineKeys = baselineGallery.map(item => item.key || srcKey(item.src));
        const generationBaselineTiles = flowPendingTiles().slice();
        const baselineCount = baselineKeys.length;
        debugLog(`Ready to Generate: enabled=${generateButtonState().enabled}, baseline gallery images=${baselineCount}, baseline pending tiles=${generationBaselineTiles.length}`);
        const attempts = [];

        function generationSignal() {
          // ONLY real generation pending tiles count as started (never old gallery images).
          const pendingNow = flowPendingTiles().filter(tile =>
            !generationBaselineTiles.includes(tile) && !/fading-out/i.test(tile.className || '')
          );
          const state = generateButtonState();
          return {
            started: pendingNow.length > 0,
            newItems: [],
            state,
            pending: pendingNow.length
          };
        }

        async function tryGenerateMethod(name, fn) {
          try {
            debugLog(`Generate attempt: ${name}`);
            const result = await fn();
            attempts.push({ method: name, ok: true, result });
            // Wait up to 5s for REAL generation pending tiles only
            let signal = { started: false, pending: 0, state: generateButtonState() };
            for (let i = 0; i < 5; i++) {
              await sleep(1000);
              signal = generationSignal();
              if (signal.started) break;
            }
            attempts[attempts.length - 1].signal = {
              started: signal.started,
              pending: signal.pending,
              button: signal.state
            };
            debugLog(`Generate ${name}: started=${signal.started}, pending=${signal.pending}, buttonEnabled=${signal.state.enabled}`);
            if (signal.started) return { started: true, result, signal };
          } catch (e) {
            attempts.push({ method: name, ok: false, error: e.message || String(e) });
          }
          return { started: false };
        }

        let generated = null;
        // Soft wait for button — never abort before debugger
        const enabledWaitStarted = Date.now();
        while (Date.now() - enabledWaitStarted < 10000) {
          await waitIfPaused();
          if (await shouldStop()) throw new Error('STOPPED_BY_USER');
          const state = generateButtonState();
          if (state.found && state.enabled) break;
          await sleep(250);
        }
        const readyState = generateButtonState();
        debugLog(`Generate button state: found=${readyState.found}, enabled=${readyState.enabled}`);

        // Untrusted DOM clicks almost never work — go straight to trusted debugger Enter
        for (let attempt = 1; attempt <= 3 && !generated; attempt++) {
          if (await shouldStop()) throw new Error('STOPPED_BY_USER');
          try {
            const prompt = findPrompt();
            if (prompt) {
              prompt.scrollIntoView({ block: 'center' });
              prompt.focus();
            }
            await sleep(200);
            debugLog(`Trying trusted Enter (debugger) attempt ${attempt}/3`);
            const trustedEnter = await chrome.runtime.sendMessage({ type: 'TRUSTED_ENTER_GENERATE' });
            debugLog(`Debugger response: ok=${!!trustedEnter?.ok} err=${trustedEnter?.error || ''}`);
            attempts.push({ method: `cdp-trusted-enter-${attempt}`, ok: !!trustedEnter?.ok, result: trustedEnter?.result, error: trustedEnter?.error });
            let signal = { started: false, pending: 0 };
            for (let w = 0; w < 15; w++) {
              await sleep(1000);
              signal = generationSignal();
              if (signal.started) break;
            }
            attempts[attempts.length - 1].signal = {
              started: signal.started,
              pending: signal.pending,
              button: signal.state
            };
            debugLog(`Trusted Enter attempt ${attempt}: pending=${signal.pending} started=${signal.started}`);
            if (trustedEnter?.ok && signal.started) {
              generated = { method: 'cdp-trusted-enter', attempts };
              break;
            }
          } catch (e) {
            debugLog(`Trusted Enter error: ${e.message || e}`);
            attempts.push({ method: `cdp-trusted-enter-${attempt}`, ok: false, error: e.message || String(e) });
          }
        }

        if (!generated) {
          throw new Error(`Generate did not start. Tried: ${attempts.map(a => a.method + (a.ok ? '=no-signal' : '=failed')).join(', ') || 'none'}`);
        }

        // 5) Wait for Flow's NEW generation tiles to receive img.image.
        const generationWait = await waitForNewGeneratedTiles(generationBaselineTiles, baselineKeys, 2, 180000);
        let fresh = generationWait.fresh
          .sort((a, b) => (b.width * b.height) - (a.width * a.height))
          .slice(0, 2);

        if (fresh.length < 2) {
          throw new Error(`Generation started but only ${fresh.length} new output image(s) became ready after ${Math.round(generationWait.elapsedMs / 1000)}s; refusing to download old/input images.`);
        }

        const downloads = await downloadOutputImages(fresh, dkp);
        debugLog(`Completed DKP ${dkp}: generated=${fresh.length}, downloads=${downloads.length}`);

        sendResponse({
          ok: true,
          result: {
            dkp,
            imageCount: payloads.length,
            pastedList,
            promptLen: promptNow.length,
            promptPreview: promptNow.slice(0, 120),
            generated,
            generateAttempts: attempts,
            baselineCount: baselineKeys.length,
            waitedAfterGenerateMs: generationWait.elapsedMs,
            ingestWaitMode: 'flow-dom-ready',
            ingest: { ...ingest },
            generationWait: { ...generationWait, fresh: undefined },
            outputs: {
              found: fresh.length >= 1,
              count: fresh.length,
              keys: fresh.map(imageKey)
            },
            downloads
          }
        });
      } else if (message.type === 'DOWNLOAD_EXISTING_OUTPUTS') {
        const dkp = String(message.dkp || 'output').trim();
        const all = outputImageCandidates();
        all.sort((a, b) => (b.width * b.height) - (a.width * a.height));
        const downloads = await downloadOutputImages(all.slice(0, 2), dkp);
        sendResponse({ ok: true, result: { dkp, count: all.length, downloads } });
      } else {
        throw new Error('Unknown command.');
      }
    })().catch(error => { debugLog(`FlowNest ERROR: ${error.message || String(error)}`); sendResponse({ ok: false, error: error.message || String(error) }); });
    return true;
  });
})();
