
// ---- Single-file download rename (avoid duplicate files in Downloads) ----
const pendingDownloadRenames = [];

function enqueueDownloadRename(filename) {
  // Result must be: FlowOutputs/12855087_1.jpg
  // Never: FlowOutputs_12855087_1.jpg
  let raw = String(filename || 'flow-output.jpg').trim();
  raw = raw.replace(/\\/g, '/');
  let folder = 'FlowOutputs';
  let base = raw;
  if (raw.indexOf('/') !== -1) {
    const parts = raw.split('/').filter(Boolean);
    base = parts[parts.length - 1];
    if (parts.length > 1) {
      const f = parts[0].replace(/[^a-zA-Z0-9_-]/g, '');
      if (f) folder = f;
    }
  }
  base = String(base).replace(/[:*?"<>|]/g, '_').replace(/[/\\]/g, '_').replace(/^_+|_+$/g, '');
  if (!base) base = 'flow-output.jpg';
  if (!/\.(jpe?g|png|webp)$/i.test(base)) base += '.jpg';
  const full = folder + '/' + base;
  pendingDownloadRenames.push({ filename: full, at: Date.now() });
  while (pendingDownloadRenames.length > 8) pendingDownloadRenames.shift();
  return full;
}

function pruneDownloadRenames() {
  const now = Date.now();
  while (pendingDownloadRenames.length && now - pendingDownloadRenames[0].at > 90000) {
    pendingDownloadRenames.shift();
  }
}

try {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    pruneDownloadRenames();
    if (!pendingDownloadRenames.length) return;

    const url = String(item.finalUrl || item.url || '');
    const mime = String(item.mime || '');
    const looksImage = /^image\//i.test(mime) || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(url);
    const looksFlow =
      /flow-content\.google|googleusercontent\.com|ggpht\.com|labs\.google|googleapis\.com|ai-sandbox/i.test(url);

    const job = pendingDownloadRenames[0];
    const age = Date.now() - (job?.at || 0);
    if (!job || age > 45000) return;

    if (looksFlow || looksImage || age < 20000) {
      pendingDownloadRenames.shift();
      suggest({
        filename: job.filename,
        conflictAction: 'uniquify'
      });
    }
  });
} catch (e) {
  console.warn('FlowNest: onDeterminingFilename not available', e);
}

function findImageUrl(value, depth = 0) {
  if (depth > 8 || value == null) return null;
  if (typeof value === 'string') {
    const s = value.trim();
    if (/^https?:\/\/[^\s"']+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"']*)?$/i.test(s)) return s;
    if (/^https?:\/\//i.test(s) && /(image|photo|picture|thumbnail|url|src)/i.test(s)) return s;
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findImageUrl(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    const priority = ['image', 'imageUrl', 'image_url', 'mainImage', 'main_image', 'thumbnail', 'thumbnailUrl', 'photo', 'url', 'src'];
    for (const key of priority) {
      if (key in value) {
        const found = findImageUrl(value[key], depth + 1);
        if (found) return found;
      }
    }
    for (const key of Object.keys(value)) {
      const found = findImageUrl(value[key], depth + 1);
      if (found) return found;
    }
  }
  return null;
}


function pickBestUrlFromList(urls) {
  if (!Array.isArray(urls) || !urls.length) return null;
  // Digikala often lists sizes; prefer last non-empty http URL
  for (let i = urls.length - 1; i >= 0; i--) {
    const s = String(urls[i] || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
  }
  return null;
}

function collectGalleryImageUrls(json, maxCount = 1) {
  const limit = Math.max(1, Math.min(8, Number(maxCount) || 1));
  const product = json?.data?.product || json?.product || null;
  const out = [];
  const seen = new Set();

  const add = (url) => {
    if (!url || typeof url !== 'string') return;
    const u = url.trim();
    if (!/^https?:\/\//i.test(u)) return;
    // skip tiny thumbs if path hints at it, still allow if nothing else
    const key = u.split('?')[0];
    if (seen.has(key)) return;
    seen.add(key);
    out.push(u);
  };

  const images = product?.images;
  if (images && typeof images === 'object') {
    // main first
    if (images.main) {
      if (Array.isArray(images.main.url)) add(pickBestUrlFromList(images.main.url));
      else if (typeof images.main.url === 'string') add(images.main.url);
      else add(findImageUrl(images.main));
    }
    // then gallery list
    if (Array.isArray(images.list)) {
      for (const item of images.list) {
        if (out.length >= limit) break;
        if (Array.isArray(item?.url)) add(pickBestUrlFromList(item.url));
        else if (typeof item?.url === 'string') add(item.url);
        else add(findImageUrl(item));
      }
    }
  }

  // fallback: any image in JSON
  if (!out.length) {
    const one = findImageUrl(json);
    if (one) out.push(one);
  }

  return out.slice(0, limit);
}

async function urlToPayload(imageUrl, filenameBase, index) {
  const imageResponse = await fetch(imageUrl, { credentials: 'include' });
  if (!imageResponse.ok) throw new Error(`Image download HTTP ${imageResponse.status}`);
  const blob = await imageResponse.blob();
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return {
    base64: btoa(binary),
    mime: blob.type || 'image/jpeg',
    filename: `${filenameBase}_${index + 1}.jpg`,
    imageUrl
  };
}

function extractProductInfo(json) {
  const product = json?.data?.product || json?.product || json?.data || null;
  if (!product || typeof product !== 'object') {
    return {
      id: null, title_fa: '', title_en: '', brand_fa: '', brand_en: '',
      category_fa: '', specsText: '', specsList: []
    };
  }

  const id = product.id ?? null;
  const title_fa = String(product.title_fa || product.title || '').trim();
  const title_en = String(product.title_en || '').trim();
  const brand = product.brand || {};
  const brand_fa = String(brand.title_fa || brand.title || '').trim();
  const brand_en = String(brand.title_en || '').trim();
  const category = product.category || {};
  const category_fa = String(category.title_fa || category.title || '').trim();

  const specsList = [];
  const specGroups = Array.isArray(product.specifications) ? product.specifications : [];
  for (const group of specGroups) {
    const attrs = Array.isArray(group?.attributes) ? group.attributes : [];
    for (const attr of attrs) {
      const key = String(attr?.title || '').trim();
      const values = Array.isArray(attr?.values)
        ? attr.values.map(v => String(v).trim()).filter(Boolean)
        : [];
      if (key && values.length) specsList.push({ key, value: values.join('، ') });
    }
  }
  if (!specsList.length && Array.isArray(product.review?.attributes)) {
    for (const attr of product.review.attributes) {
      const key = String(attr?.title || '').trim();
      const values = Array.isArray(attr?.values)
        ? attr.values.map(v => String(v).trim()).filter(Boolean)
        : [];
      if (key && values.length) specsList.push({ key, value: values.join('، ') });
    }
  }

  const limited = specsList.slice(0, 25);
  return {
    id, title_fa, title_en, brand_fa, brand_en, category_fa,
    specsText: limited.map(s => `${s.key}: ${s.value}`).join('\n'),
    specsList: limited
  };
}

function buildPromptFromProduct(product, userTemplate) {
  const title = product.title_fa || product.title_en || '';
  const brand = product.brand_fa || product.brand_en || '';
  const category = product.category_fa || '';
  const specsList = Array.isArray(product.specsList) ? product.specsList : [];
  const keyAttrs = specsList
    .filter(s => s && s.key && s.value && s.value !== '-')
    .slice(0, 8)
    .map(s => `${s.key}: ${s.value}`)
    .join(' | ');

  let base = String(userTemplate || '');
  base = base.split('{عنوان کامل محصول}').join(title);
  base = base.split('{دسته‌بندی محصول}').join(category);
  base = base.split('{در صورت نیاز، چند ویژگی کلیدی محصول را اینجا وارد کنید}').join(keyAttrs || brand || title);
  base = base.split('{{title}}').join(title);
  base = base.split('{{brand}}').join(brand);
  base = base.split('{{category}}').join(category);
  base = base.split('{{specs}}').join(keyAttrs);
  return base;
}

async function fetchProductBundle(dkp, imageCount = 1) {
  const url = `https://api.digikala.com/v2/product/${dkp}/`;
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`Digikala HTTP ${response.status} for DKP ${dkp}`);
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch (_) { throw new Error(`Invalid JSON for DKP ${dkp}`); }

  const product = extractProductInfo(json);
  const urls = collectGalleryImageUrls(json, imageCount);
  if (!urls.length) throw new Error(`No images found for DKP ${dkp}`);

  const payloads = [];
  for (let i = 0; i < urls.length; i++) {
    try {
      payloads.push(await urlToPayload(urls[i], dkp, i));
    } catch (e) {
      // skip failed image, continue
      if (!payloads.length && i === urls.length - 1) throw e;
    }
  }
  if (!payloads.length) throw new Error(`Could not download images for DKP ${dkp}`);

  return {
    product,
    payload: payloads[0],
    payloads,
    imageCount: payloads.length
  };
}

// All queue-state writes go through one lock so concurrent log lines can never overwrite each other.
let stateLock = Promise.resolve();
function withStateLock(fn) {
  const run = stateLock.then(fn, fn);
  stateLock = run.catch(() => {});
  return run;
}
const logKey = l => `${l && l.t}|${l && l.msg}`;
const DEFAULT_STATE = () => ({
  status: 'idle',
  total: 0,
  index: 0,
  currentDkp: null,
  logs: [],
  stopRequested: false,
  paused: false
});

async function readState() {
  return (await chrome.storage.local.get('queueState')).queueState || DEFAULT_STATE();
}

// opts.replaceLogs: true -> `partial.logs` replaces the log (start of a queue / clear logs).
// Otherwise a caller's possibly stale `logs` snapshot is merged: only its NEWEST entry is appended
// to the fresh log, so lines written meanwhile are never lost and cleared logs never come back.
async function setQueueState(partial, opts = {}) {
  return withStateLock(async () => {
    const current = (await chrome.storage.local.get('queueState')).queueState || {};
    const next = { ...current, ...partial, updatedAt: Date.now() };
    if (Array.isArray(partial.logs) && !opts.replaceLogs) {
      const have = new Set((current.logs || []).map(logKey));
      const last = partial.logs.slice(-1).filter(l => !have.has(logKey(l)));
      next.logs = [...(current.logs || []), ...last].slice(-5000);
    }
    await chrome.storage.local.set({ queueState: next });
    return next;
  });
}

async function getQueueState() {
  return readState();
}

async function appendQueueLog(msg, ok = undefined, extra = null) {
  return withStateLock(async () => {
    const state = await readState();
    const entry = { t: Date.now(), msg: String(msg) };
    if (ok !== undefined) entry.ok = ok;
    if (extra !== null && extra !== undefined) entry.data = extra;
    const logs = [...(state.logs || []), entry].slice(-5000);
    await chrome.storage.local.set({ queueState: { ...state, logs, updatedAt: Date.now() } });
    return entry;
  });
}

async function waitWhilePaused() {
  while (true) {
    const state = await getQueueState();
    if (!state.paused) return state;
    if (state.stopRequested || state.status === 'stopping' || state.status === 'stopped') return state;
    await new Promise(r => setTimeout(r, 500));
  }
}

async function findFlowTab() {
  const tabs = await chrome.tabs.query({});
  // Prefer active flow tab, then any matching tab
  const candidates = tabs.filter(t =>
    t.url && (
      t.url.includes('flow.google.com') ||
      t.url.includes('labs.google') ||
      /google\.com\/.*flow/i.test(t.url)
    )
  );
  if (!candidates.length) {
    throw new Error('تب Google Flow باز نیست. اول Flow را در یک تب باز کن و داخل پروژه بمان.');
  }
  return candidates.find(t => t.active) || candidates[0];
}

async function ensureContentScript(tabId) {
  // Always (re)inject so queue works even if content script was not loaded yet
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
  } catch (e) {
    // If page restricts injection, surface a clear error
    throw new Error('نتوانستم content script را روی تب Flow تزریق کنم: ' + (e.message || String(e)));
  }
  // small delay so listener is ready
  await new Promise(r => setTimeout(r, 400));
}

async function sendToContent(tabId, message, retries = 2) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      if (attempt > 0) await ensureContentScript(tabId);
      const response = await chrome.tabs.sendMessage(tabId, message);
      return response;
    } catch (e) {
      lastError = e;
      const msg = e?.message || String(e);
      // Classic symptom when content script is missing
      if (/Receiving end does not exist|Could not establish connection/i.test(msg)) {
        await ensureContentScript(tabId);
        continue;
      }
      throw e;
    }
  }
  throw lastError || new Error('ارتباط با تب Flow برقرار نشد.');
}

async function runOneInFlow(tabId, dkp, payloads, prompt) {
  await ensureContentScript(tabId);
  const list = Array.isArray(payloads) ? payloads : [payloads];
  const response = await sendToContent(tabId, {
    type: 'RUN_PREPARE_AND_GENERATE',
    payload: list[0],
    payloads: list,
    prompt,
    dkp
  });
  if (!response?.ok) throw new Error(response?.error || 'Flow run failed');
  return response.result;
}

let queueRunning = false;
let singleRunning = false;

async function processQueue() {
  if (queueRunning) return;
  queueRunning = true;

  try {
    let state = await getQueueState();
    if (state.status !== 'running') return;

    const tab = await findFlowTab();
    const template = state.template || '';
    const dkps = Array.isArray(state.dkps) ? state.dkps : [];

    for (let i = state.index || 0; i < dkps.length; i++) {
      state = await getQueueState();
      if (state.paused) {
        await appendQueueLog('Queue paused — waiting for Resume');
        state = await waitWhilePaused();
      }
      if (state.stopRequested || state.status === 'stopping' || state.status === 'stopped' || state.status !== 'running') {
        await setQueueState({ status: 'stopped', currentDkp: null, stopRequested: true });
        break;
      }

      const dkp = String(dkps[i]).trim();
      await setQueueState({
        status: 'running',
        index: i,
        currentDkp: dkp,
        logs: [...(state.logs || []).slice(-5000), { t: Date.now(), msg: `Start DKP ${dkp} (${i + 1}/${dkps.length})` }]
      });

      try {
        const imageCount = Math.max(1, Math.min(8, Number(state.imageCount) || 1));
        const bundle = await fetchProductBundle(dkp, imageCount);
        const prompt = buildPromptFromProduct(bundle.product, template);
        const result = await runOneInFlow(tab.id, dkp, bundle.payloads || [bundle.payload], prompt);

        state = await getQueueState();
        await setQueueState({
          index: i + 1,
          logs: [...(state.logs || []).slice(-5000), {
            t: Date.now(),
            msg: `Done DKP ${dkp}`,
            ok: true,
            downloads: result?.downloads || null
          }]
        });
      } catch (err) {
        const msg = err.message || String(err);
        state = await getQueueState();
        if (msg === 'STOPPED_BY_USER' || state.stopRequested || state.status === 'stopping') {
          await setQueueState({
            status: 'stopped',
            currentDkp: null,
            logs: [...(state.logs || []).slice(-5000), {
              t: Date.now(),
              msg: `متوقف شد توسط کاربر (DKP ${dkp})`,
              ok: false
            }]
          });
          break;
        }
        await setQueueState({
          index: i + 1,
          logs: [...(state.logs || []).slice(-5000), {
            t: Date.now(),
            msg: `خطا DKP ${dkp}: ${msg}`,
            ok: false
          }]
        });
        // continue to next DKP
      }

      // small pause between items
      await waitWhilePaused();
      await new Promise(r => setTimeout(r, 1500));
    }

    state = await getQueueState();
    if (state.status === 'running' && !state.stopRequested) {
      await setQueueState({ status: 'done', currentDkp: null });
    }
  } catch (err) {
    await setQueueState({
      status: 'error',
      currentDkp: null,
      logs: [...((await getQueueState()).logs || []).slice(-5000), {
        t: Date.now(),
        msg: `خطای صف: ${err.message || String(err)}`,
        ok: false
      }]
    });
  } finally {
    queueRunning = false;
  }
}


async function withDebugger(tabId, fn) {
  let attached = false;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attached = true;
    return await fn();
  } finally {
    if (attached) {
      try { await chrome.debugger.detach({ tabId }); } catch (_) {}
    }
  }
}

async function trustedInsertText(tabId, text) {
  try { await chrome.tabs.update(tabId, { active: true }); } catch (_) {}
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
  } catch (_) {}

  return withDebugger(tabId, async () => {
    // select everything inside the focused field, then replace it with a trusted text insert
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
      expression: `(function(){var a=document.activeElement; if(!a||a===document.body) return false; if(/^(TEXTAREA|INPUT)$/.test(a.tagName)){a.select();return true;} var r=document.createRange(); r.selectNodeContents(a); var s=window.getSelection(); s.removeAllRanges(); s.addRange(r); return true;})()`,
      returnByValue: true
    });
    await chrome.debugger.sendCommand({ tabId }, 'Input.insertText', { text });
    return { method: 'cdp-insert-text', chars: text.length };
  });
}

async function trustedEnterGenerate(tabId) {
  try { await chrome.tabs.update(tabId, { active: true }); } catch (_) {}
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
  } catch (_) {}

  return withDebugger(tabId, async () => {
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression: `(function(){ const a=document.activeElement; if(a && (a.isContentEditable || /^(TEXTAREA|INPUT)$/.test(a.tagName) || a.getAttribute('role')==='textbox')) return true; const el=document.querySelector('[contenteditable]:not([contenteditable="false"]),textarea,[role="textbox"]'); if(el) el.focus(); return true; })()`,
        returnByValue: true
      });
    } catch (_) {}
    await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13
    });
    await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13
    });
    return { method: 'cdp-trusted-enter' };
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'TRUSTED_ENTER_GENERATE') {
    (async () => {
      if (!sender.tab?.id) throw new Error('تب Flow پیدا نشد.');
      const result = await trustedEnterGenerate(sender.tab.id);
      sendResponse({ ok: true, result });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'TRUSTED_INSERT_TEXT') {
    (async () => {
      if (!sender.tab?.id) throw new Error('تب Flow پیدا نشد.');
      const text = String(message.text || '');
      if (!text || text.length > 200000) throw new Error('متن نامعتبر است.');
      const result = await trustedInsertText(sender.tab.id, text);
      sendResponse({ ok: true, result });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'FETCH_DIGIKALA_SOURCE') {
    (async () => {
      const url = String(message.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('URL معتبر نیست.');
      const response = await fetch(url, { credentials: 'include' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      let json;
      try { json = JSON.parse(text); } catch (_) {
        sendResponse({ ok: true, result: { imageUrl: findImageUrl(text), product: extractProductInfo(null), rawType: 'text' } });
        return;
      }
      const imageUrl = findImageUrl(json);
      if (!imageUrl) throw new Error('از پاسخ API لینک تصویر پیدا نشد.');
      sendResponse({ ok: true, result: { imageUrl, product: extractProductInfo(json), rawType: 'json' } });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }


  if (message?.type === 'REGISTER_DOWNLOAD_RENAME') {
    try {
      const full = enqueueDownloadRename(message.filename);
      sendResponse({ ok: true, result: { filename: full, queue: pendingDownloadRenames.length } });
    } catch (error) {
      sendResponse({ ok: false, error: error.message || String(error) });
    }
    return true;
  }

  if (message?.type === 'DOWNLOAD_WITH_NAME') {
    (async () => {
      const url = String(message.url || '').trim();
      let filename = String(message.filename || 'flow-output.jpg').trim();
      filename = (filename.split('/').filter(Boolean).pop() || 'flow-output.jpg')
        .replace(/[:*?"<>|]/g, '_');
      if (!url) throw new Error('URL تصویر خالی است.');
      const downloadId = await chrome.downloads.download({
        url,
        filename: `FlowOutputs/${filename}`,
        conflictAction: 'uniquify',
        saveAs: false
      });
      sendResponse({ ok: true, result: { downloadId, filename: `FlowOutputs/${filename}` } });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'DOWNLOAD_BLOB_WITH_NAME') {
    (async () => {
      const { base64, mime, filename } = message;
      if (!base64) throw new Error('base64 خالی است.');
      const safeName = String(filename || 'flow-output.jpg').replace(/[\\/:*?"<>|]/g, '_');
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: mime || 'image/jpeg' });
      const objectUrl = URL.createObjectURL(blob);
      try {
        const downloadId = await chrome.downloads.download({
          url: objectUrl,
          filename: `FlowOutputs/${safeName}`,
          conflictAction: 'uniquify',
          saveAs: false
        });
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
        sendResponse({ ok: true, result: { downloadId, filename: `FlowOutputs/${safeName}` } });
      } catch (e) {
        URL.revokeObjectURL(objectUrl);
        throw e;
      }
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'FLOW_DEBUG_LOG') {
    (async () => {
      const prefix = sender.tab?.id ? `[Flow tab ${sender.tab.id}] ` : '[Flow] ';
      await appendQueueLog(prefix + String(message.msg || ''), undefined, message.data ?? null);
      sendResponse({ ok: true });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'QUEUE_PAUSE') {
    (async () => {
      const state = await setQueueState({ paused: true, status: 'paused' });
      await appendQueueLog('Queue paused by user');
      sendResponse({ ok: true, result: { paused: true, status: state.status } });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'QUEUE_RESUME') {
    (async () => {
      const state = await getQueueState();
      if (state.stopRequested) throw new Error('Queue is stopping/stopped; start a new queue.');
      await setQueueState({ paused: false, status: 'running' });
      await appendQueueLog('Queue resumed by user');
      if (!queueRunning) processQueue();
      sendResponse({ ok: true, result: { paused: false, status: 'running' } });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'QUEUE_CLEAR_LOGS') {
    (async () => {
      const state = await getQueueState();
      await setQueueState({ logs: [] }, { replaceLogs: true });
      sendResponse({ ok: true });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'SINGLE_PREPARE') {
    (async () => {
      const state = await getQueueState();
      if (queueRunning || ['running', 'paused', 'stopping'].includes(state.status)) {
        throw new Error('صف در حال اجراست. اول Stop بزن یا صبر کن تمام شود، بعد حالت تک‌کالا را اجرا کن.');
      }
      if (singleRunning) throw new Error('یک کالا همین الان در حال بارگذاری است.');

      const dkp = String(message.dkp || '').trim();
      if (!/^\d+$/.test(dkp)) throw new Error('DKP معتبر نیست (فقط عدد).');
      const template = String(message.template || '').trim();
      if (!template) throw new Error('قالب پرامپت خالی است.');
      const imageCount = Math.max(1, Math.min(8, parseInt(message.imageCount, 10) || 1));

      singleRunning = true;
      // run without blocking the popup; progress goes to the normal log
      (async () => {
        try {
          await appendQueueLog(`[Single] Start DKP ${dkp}, ${imageCount} gallery image(s)`);
          const tab = await findFlowTab();
          const bundle = await fetchProductBundle(dkp, imageCount);
          const prompt = buildPromptFromProduct(bundle.product, template);
          await ensureContentScript(tab.id);
          const response = await sendToContent(tab.id, {
            type: 'RUN_PREPARE_ONLY',
            payloads: bundle.payloads || [bundle.payload],
            prompt,
            dkp
          });
          if (!response?.ok) throw new Error(response?.error || 'Single prepare failed');
          const r = response.result || {};
          await appendQueueLog(
            r.uploadOk === false
              ? `[Single] DKP ${dkp}: prompt entered, but image upload did not finish cleanly (chips=${r.chips}/${r.images}). Check Flow, then press Generate yourself.`
              : `[Single] DKP ${dkp}: ${r.images} image(s) + prompt are in Flow. Press Generate when ready.`,
            r.uploadOk === false ? false : true
          );
        } catch (err) {
          await appendQueueLog(`[Single] خطا DKP ${dkp}: ${err.message || String(err)}`, false);
        } finally {
          singleRunning = false;
        }
      })();

      sendResponse({ ok: true, result: { started: true, dkp } });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'QUEUE_START') {
    (async () => {
      if (singleRunning) throw new Error('حالت تک‌کالا هنوز در حال بارگذاری است؛ چند لحظه صبر کن.');
      const raw = String(message.dkpsText || '');
      const dkps = raw
        .split(/[\n,;]+/)
        .map(s => s.trim())
        .filter(s => /^\d+$/.test(s));
      if (!dkps.length) throw new Error('هیچ DKP معتبری پیدا نشد.');
      const template = String(message.template || '').trim();
      if (!template) throw new Error('قالب پرامپت خالی است.');

      const imageCount = Math.max(1, Math.min(8, parseInt(message.imageCount, 10) || 1));
      await setQueueState({
        status: 'running',
        dkps,
        template,
        imageCount,
        total: dkps.length,
        index: 0,
        currentDkp: null,
        stopRequested: false,
        paused: false,
        logs: [{ t: Date.now(), msg: `Queue started: ${dkps.length} item(s), ${imageCount} gallery image(s) each` }]
      }, { replaceLogs: true });

      // kick off without blocking response
      processQueue();
      sendResponse({ ok: true, result: { total: dkps.length } });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'QUEUE_STOP') {
    (async () => {
      await setQueueState({ stopRequested: true, status: 'stopping', paused: false });
      sendResponse({ ok: true, result: { stopping: true } });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'QUEUE_STATUS') {
    (async () => {
      const state = await getQueueState();
      sendResponse({ ok: true, result: state });
    })().catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }
});
