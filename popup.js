const $ = id => document.getElementById(id);

const FORM_KEY = 'flownestFormV1';

function formatLog(log) {
  const time = log.t ? new Date(log.t).toLocaleTimeString() : '';
  const flag = log.ok === false ? ' (FAIL)' : log.ok ? ' (OK)' : '';
  const data = log.data != null ? ` | ${JSON.stringify(log.data)}` : '';
  return `[${time}] ${log.msg}${flag}${data}`;
}

function show(value) {
  $('status').textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

let latestLogs = [];
let currentMode = 'queue'; // 'queue' | 'single'
let saveTimer = null;

function readForm() {
  return {
    dkps: $('dkps').value || '',
    template: $('template').value || '',
    imageCount: String(parseInt($('imageCount').value, 10) || 1),
    mode: currentMode,
    singleDkp: $('singleDkp').value || ''
  };
}

async function saveForm() {
  try {
    await chrome.storage.local.set({ [FORM_KEY]: readForm() });
  } catch (_) {}
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveForm(); }, 250);
}

async function restoreForm() {
  try {
    const data = await chrome.storage.local.get(FORM_KEY);
    const form = data?.[FORM_KEY];
    if (!form) return;
    if (typeof form.dkps === 'string') $('dkps').value = form.dkps;
    if (typeof form.template === 'string') $('template').value = form.template;
    if (typeof form.singleDkp === 'string') $('singleDkp').value = form.singleDkp;
    if (form.mode === 'single' || form.mode === 'queue') currentMode = form.mode;
    if (form.imageCount) {
      const v = String(form.imageCount);
      if ([...$('imageCount').options].some(o => o.value === v)) $('imageCount').value = v;
    }
  } catch (_) {}
}

async function getStatus() {
  const response = await chrome.runtime.sendMessage({ type: 'QUEUE_STATUS' });
  if (!response?.ok) throw new Error(response?.error || 'Failed to read queue status');
  return response.result || {};
}

function renderStatus(s) {
  latestLogs = Array.isArray(s.logs) ? s.logs : [];
  const lines = [];
  lines.push(`status: ${s.status || 'idle'}${s.paused ? ' (PAUSED)' : ''}`);
  lines.push(`progress: ${s.index || 0}/${s.total || 0}`);
  if (s.imageCount) lines.push(`galleryImages: ${s.imageCount}`);
  if (s.currentDkp) lines.push(`currentDkp: ${s.currentDkp}`);
  if (s.stopRequested) lines.push('stopRequested: true');
  for (const log of latestLogs.slice(-20)) lines.push(formatLog(log));
  show(lines.join('\n'));
  $('fullLogs').value = latestLogs.map(formatLog).join('\n');
}

async function refreshQueueStatus() {
  renderStatus(await getStatus());
}

async function send(type, successText) {
  try {
    const response = await chrome.runtime.sendMessage({ type });
    if (!response?.ok) throw new Error(response?.error || `Failed: ${type}`);
    if (successText) show(successText);
    await refreshQueueStatus();
  } catch (e) { show('Error: ' + e.message); }
}

const MODES = {
  queue: { name: 'Auto Queue', hint: 'Auto Queue: batch of many DKPs, fully automatic. Click to switch to Quick Load.' },
  single: { name: 'Quick Load', hint: 'Quick Load: one DKP, only fills Flow with images + prompt. Click to switch to Auto Queue.' }
};

function applyMode() {
  const single = currentMode === 'single';
  $('queueDkpBlock').classList.toggle('hidden', single);
  $('queueButtons').classList.toggle('hidden', single);
  $('singleDkpBlock').classList.toggle('hidden', !single);
  $('singleButtons').classList.toggle('hidden', !single);
  $('modeName').textContent = MODES[currentMode].name;
  $('modeToggle').title = MODES[currentMode].hint;
}

$('modeToggle').addEventListener('click', () => {
  currentMode = currentMode === 'queue' ? 'single' : 'queue';
  applyMode();
  saveForm();
});

$('singleDkp').addEventListener('input', scheduleSave);
$('singleStart').addEventListener('click', async () => {
  try {
    await saveForm();
    const dkp = $('singleDkp').value.trim();
    if (!/^\d+$/.test(dkp)) throw new Error('DKP must be digits only.');
    show('Loading DKP ' + dkp + ' into Flow...');
    const response = await chrome.runtime.sendMessage({
      type: 'SINGLE_PREPARE',
      dkp,
      template: $('template').value,
      imageCount: parseInt($('imageCount').value, 10) || 1
    });
    if (!response?.ok) throw new Error(response?.error || 'Failed to start');
    show('Started. Keep the Google Flow tab open; watch the log below.');
    setTimeout(() => refreshQueueStatus().catch(() => {}), 1500);
  } catch (e) { show('Error: ' + e.message); }
});

$('dkps').addEventListener('input', scheduleSave);
$('template').addEventListener('input', scheduleSave);
$('imageCount').addEventListener('change', scheduleSave);

$('startQueue').addEventListener('click', async () => {
  try {
    await saveForm();
    show('Starting queue...');
    const response = await chrome.runtime.sendMessage({
      type: 'QUEUE_START',
      dkpsText: $('dkps').value,
      template: $('template').value,
      imageCount: parseInt($('imageCount').value, 10) || 1
    });
    if (!response?.ok) throw new Error(response?.error || 'Failed to start queue');
    show(`Queue started: ${response.result.total} item(s)\nKeep the Google Flow tab open.`);
    setTimeout(() => refreshQueueStatus().catch(() => {}), 500);
  } catch (e) { show('Error: ' + e.message); }
});

$('stopQueue').addEventListener('click', () => send('QUEUE_STOP', 'Stop requested.'));
$('pauseQueue').addEventListener('click', () => send('QUEUE_PAUSE', 'Pause requested.'));
$('resumeQueue').addEventListener('click', () => send('QUEUE_RESUME', 'Resume requested.'));
$('refreshStatus').addEventListener('click', () => refreshQueueStatus().catch(e => show('Error: ' + e.message)));

$('toggleLogs').addEventListener('click', () => {
  const panel = $('fullLogPanel');
  panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
  if (panel.style.display === 'block') refreshQueueStatus().catch(() => {});
});

$('copyLogs').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('fullLogs').value);
    show('Full logs copied to clipboard.');
  } catch (e) { show('Copy failed: ' + e.message); }
});

$('clearLogs').addEventListener('click', () => send('QUEUE_CLEAR_LOGS', 'Logs cleared.'));

(async () => {
  await restoreForm();
  applyMode();
  refreshQueueStatus().catch(() => {});
})();
