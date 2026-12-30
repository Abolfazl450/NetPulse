const api = window.netwatch;

/* boot/readiness state: the loading screen leaves only when the window is
   shown, the core UI state is applied, the collector status is known and the
   startup firewall cleanup has reported its result */
const BOOT_MIN_VISIBLE_MS = 350;
const COLLECTOR_START_GRACE_MS = 5000;
const BOOT_CLEANUP_DEADLINE_MS = 20000;
const bootState = {
  settings: false,
  theme: false,
  block: false,
  collector: false,
  shown: false,
  frame: false,
  startupReady: false,
  hidden: false,
  shownAt: 0,
  cleanupDone: false,
  cleanupTimedOut: false,
  cleanupError: '',
  cleanupDeadlineTimer: null,
  slow: false,
  slowTimer: null,
  minTimer: null
};
let collectorRunning = false;
let collectorStarting = false;
let collectorFirstTickAt = 0;
let lastCleanupErrorShown = '';

const el = {
  status: document.getElementById('status'),
  statusText: document.getElementById('statusText'),
  totalRate: document.getElementById('totalRate'),
  rateIn: document.getElementById('rateIn'),
  rateOut: document.getElementById('rateOut'),
  todayTotal: document.getElementById('todayTotal'),
  todayIn: document.getElementById('todayIn'),
  todayOut: document.getElementById('todayOut'),
  activeCount: document.getElementById('activeCount'),
  topList: document.getElementById('topList'),
  topEmpty: document.getElementById('topEmpty'),
  fgCount: document.getElementById('fgCount'),
  bgCount: document.getElementById('bgCount'),
  appList: document.getElementById('appList'),
  bgList: document.getElementById('bgList'),
  emptyState: document.getElementById('emptyState'),
  bgEmpty: document.getElementById('bgEmpty'),
  dayList: document.getElementById('dayList'),
  dayTitle: document.getElementById('dayTitle'),
  dayRange: document.getElementById('dayRange'),
  dayIn: document.getElementById('dayIn'),
  dayOut: document.getElementById('dayOut'),
  daySum: document.getElementById('daySum'),
  hourChart: document.getElementById('hourChart'),
  dayApps: document.getElementById('dayApps'),
  dayEmpty: document.getElementById('dayEmpty'),
  pingChart: document.getElementById('pingChart'),
  statPing: document.getElementById('statPing'),
  statLoss: document.getElementById('statLoss'),
  statJitter: document.getElementById('statJitter'),
  statQuality: document.getElementById('statQuality'),
  statBars: document.getElementById('statBars'),
  statsHost: document.getElementById('statsHost'),
  pingHostBtn: document.getElementById('pingHostBtn'),
  pingHostLabel: document.getElementById('pingHostLabel'),
  pingMenu: document.getElementById('pingMenu'),
  pickList: document.getElementById('pickList'),
  pickEmpty: document.getElementById('pickEmpty'),
  pickCount: document.getElementById('pickCount'),
  optHotkey: document.getElementById('optHotkey'),
  optTimer: document.getElementById('optTimer'),
  hotkeyBody: document.getElementById('hotkeyBody'),
  hotkeyInput: document.getElementById('hotkeyInput'),
  hotkeyClear: document.getElementById('hotkeyClear'),
  hotkeyNote: document.getElementById('hotkeyNote'),
  timerBody: document.getElementById('timerBody'),
  timerValue: document.getElementById('timerValue'),
  timerUnit: document.getElementById('timerUnit'),
  timerStart: document.getElementById('timerStart'),
  blockToggle: document.getElementById('blockToggle'),
  blockState: document.getElementById('blockState'),
  blockError: document.getElementById('blockError'),
  adminNote: document.getElementById('adminNote'),
  elevateBtn: document.getElementById('elevateBtn'),
  proxyNote: document.getElementById('proxyNote'),
  quickLabel: document.getElementById('quickLabel'),
  connType: document.getElementById('connType'),
  appSearch: document.getElementById('appSearch'),
  sortSelect: document.getElementById('sortSelect'),
  udpNote: document.getElementById('udpNote'),
  sumToday: document.getElementById('sumToday'),
  sumCompare: document.getElementById('sumCompare'),
  sumYesterday: document.getElementById('sumYesterday'),
  sumPeak: document.getElementById('sumPeak'),
  sumPeakDate: document.getElementById('sumPeakDate'),
  sumAvg: document.getElementById('sumAvg'),
  sumRange: document.getElementById('sumRange'),
  dayChart: document.getElementById('dayChart'),
  daySearch: document.getElementById('daySearch'),
  dayCount: document.getElementById('dayCount'),
  exportCsvBtn: document.getElementById('exportCsvBtn'),
  exportJsonBtn: document.getElementById('exportJsonBtn'),
  backupBtn: document.getElementById('backupBtn'),
  exportNote: document.getElementById('exportNote'),
  optAutoStart: document.getElementById('optAutoStart'),
  optStartHidden: document.getElementById('optStartHidden'),
  optPauseHidden: document.getElementById('optPauseHidden'),
  resetTodayBtn: document.getElementById('resetTodayBtn'),
  resetConfirm: document.getElementById('resetConfirm'),
  resetYes: document.getElementById('resetYes'),
  resetNo: document.getElementById('resetNo'),
  resetNote: document.getElementById('resetNote'),
  dataStatus: document.getElementById('dataStatus'),
  appVersion: document.getElementById('appVersion'),
  checkUpdateBtn: document.getElementById('checkUpdateBtn'),
  updateNote: document.getElementById('updateNote'),
  updateModal: document.getElementById('updateModal'),
  updateCloseBtn: document.getElementById('updateCloseBtn'),
  updateTitle: document.getElementById('updateTitle'),
  updateCurrent: document.getElementById('updateCurrent'),
  updateLatest: document.getElementById('updateLatest'),
  updateNotes: document.getElementById('updateNotes'),
  updateStatus: document.getElementById('updateStatus'),
  updateProgressWrap: document.getElementById('updateProgressWrap'),
  updateProgressBar: document.getElementById('updateProgressBar'),
  updateActions: document.getElementById('updateActions'),
  updateDownloadBtn: document.getElementById('updateDownloadBtn'),
  updateInstallBtn: document.getElementById('updateInstallBtn'),
  updateCancelBtn: document.getElementById('updateCancelBtn'),
  updateRetryBtn: document.getElementById('updateRetryBtn'),
  updateViewBtn: document.getElementById('updateViewBtn'),
  updateLaterBtn: document.getElementById('updateLaterBtn'),
  collectorNote: document.getElementById('collectorNote'),
  optUnblockClosed: document.getElementById('optUnblockClosed'),
  ruleList: document.getElementById('ruleList'),
  ruleCount: document.getElementById('ruleCount'),
  langGate: document.getElementById('langGate'),
  langGateFa: document.getElementById('langGateFa'),
  langGateEn: document.getElementById('langGateEn'),
  langGateError: document.getElementById('langGateError')
};

/* ---------------- language ---------------- */

let lang = 'fa';
let updateViewState = null;
let updateModalOpen = false;
let updateDismissedKey = '';
let lastUpdateResult = null;

function t(key, params) {
  const table = STRINGS[lang] || STRINGS.fa;
  let text = table[key] !== undefined ? table[key] : STRINGS.fa[key] !== undefined ? STRINGS.fa[key] : key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

function locale() {
  return lang === 'fa' ? 'fa-IR' : 'en-US';
}

function percentText(value, digits = 1) {
  const number = faNumber(value, digits);
  return lang === 'fa' ? `${number}٪` : `${number}%`;
}

function hostName(item) {
  return lang === 'fa' ? item.fa : item.en;
}

function applyLanguage(next) {
  lang = next === 'en' ? 'en' : 'fa';
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
  numberFormats.clear();
  for (const key of Object.keys(dateFormats)) delete dateFormats[key];
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  }
  for (const node of document.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
  for (const button of document.querySelectorAll('.lang-btn')) {
    button.classList.toggle('is-on', button.dataset.lang === lang);
  }
  if (onlineState !== null) setStatus(onlineState);
  else el.statusText.textContent = t('status.connecting');
  renderQuick();
  renderStats();
  if (lastSnapshot) renderLive(lastSnapshot);
  renderPingMenu();
  renderPicks(true);
  renderRules();
  syncBlockControls();
  renderUpdateDialog();
  if (el.updateNote && updateViewState && updateViewState.mode === 'nsis' && updateViewState.phase === 'ready') {
    el.updateNote.textContent = t('update.readyNote', { latest: updateViewState.latest || '' });
  } else if (lastUpdateResult) {
    showUpdateResult(lastUpdateResult, { openModal: false });
  }
  renderCollectorNote();
  renderDataStatus();
  if (historySummary) {
    renderHistorySummary(historySummary);
    renderDayList(historySummary);
    if (historyState.selected) showDay(historyState.selected);
  }
}

/* ---------------- theme ---------------- */

const THEMES = ['teal', 'rose'];
let theme = 'teal';

function pickTheme(name) {
  theme = THEMES.includes(name) ? name : 'teal';
  document.documentElement.dataset.theme = theme;
  for (const button of document.querySelectorAll('.theme-item')) {
    const on = button.dataset.theme === theme;
    button.classList.toggle('is-on', on);
    const mark = button.querySelector('.theme-mark');
    if (mark) mark.textContent = on ? '✓' : '';
  }
}

pickTheme('teal');

/* ---------------- appearance settings ---------------- */

const appSettings = {
  autoStart: false,
  startHidden: false,
  pauseHidden: true,
  language: 'fa',
  languageChosen: true,
  dataWarnings: []
};

function syncLanguageGate() {
  if (!el.langGate) return;
  const needChoice = bootState.settings && appSettings.languageChosen === false;
  el.langGate.hidden = !needChoice;
  document.body.classList.toggle('lang-gate-open', needChoice);
}

function renderDataStatus() {
  if (!el.dataStatus) return;
  const warnings = Array.isArray(appSettings.dataWarnings) ? appSettings.dataWarnings : [];
  const seen = new Set();
  const parts = [];
  for (const item of warnings) {
    if (!item || !item.file) continue;
    const key = item.level === 'recovered' ? 'data.recovered' : item.level === 'migration' ? 'data.migration' : 'data.invalid';
    const line = t(key, { file: item.file });
    if (seen.has(line)) continue;
    seen.add(line);
    parts.push(line);
  }
  const text = parts.join(' ');
  el.dataStatus.textContent = text;
  el.dataStatus.hidden = !text;
}

function renderSettingsUi() {
  if (el.optAutoStart) el.optAutoStart.checked = appSettings.autoStart;
  if (el.optStartHidden) el.optStartHidden.checked = appSettings.startHidden;
  if (el.optPauseHidden) el.optPauseHidden.checked = appSettings.pauseHidden;
}

function applySettingsPayload(payload) {
  if (!payload) {
    // Without settings the safe path is to ask for the language.
    appSettings.languageChosen = false;
    bootState.settings = true;
    syncLanguageGate();
    evaluateBoot();
    return;
  }
  appSettings.autoStart = Boolean(payload.autoStart);
  appSettings.startHidden = Boolean(payload.startHidden);
  appSettings.pauseHidden = payload.pauseHidden !== false;
  appSettings.languageChosen = payload.languageChosen !== false;
  appSettings.dataWarnings = Array.isArray(payload.dataWarnings) ? payload.dataWarnings.slice(0, 4) : [];
  if (el.appVersion && payload.version) el.appVersion.textContent = String(payload.version);
  if (payload.language === 'fa' || payload.language === 'en') {
    appSettings.language = payload.language;
    applyLanguage(payload.language);
  }
  renderSettingsUi();
  renderDataStatus();
  bootState.settings = true;
  syncLanguageGate();
  evaluateBoot();
}

function pushSettings(patch) {
  if (!api || !api.settingsSet) return;
  api
    .settingsSet(patch)
    .then(applySettingsPayload)
    .catch(() => {});
}

renderSettingsUi();

/* a formatter is built once for each number of digits, not on every call */
const numberFormats = new Map();

function faNumber(value, digits = 0) {
  let format = numberFormats.get(digits);
  if (!format) {
    format = new Intl.NumberFormat(locale(), {
      minimumFractionDigits: 0,
      maximumFractionDigits: digits
    });
    numberFormats.set(digits, format);
  }
  return format.format(Number.isFinite(value) ? value : 0);
}

const UNITS = [
  { limit: 1024, fa: 'بایت', en: 'B', suffix: 'B' },
  { limit: 1024 ** 2, fa: 'کیلوبایت', en: 'KB', suffix: 'KB' },
  { limit: 1024 ** 3, fa: 'مگابایت', en: 'MB', suffix: 'MB' },
  { limit: 1024 ** 4, fa: 'گیگابایت', en: 'GB', suffix: 'GB' },
  { limit: Infinity, fa: 'ترابایت', en: 'TB', suffix: 'TB' }
];

function splitBytes(bytes) {
  const value = Math.max(0, bytes || 0);
  if (value < 1024) return { value, unit: UNITS[0] };
  if (value < 1024 ** 2) return { value: value / 1024, unit: UNITS[1] };
  if (value < 1024 ** 3) return { value: value / 1024 ** 2, unit: UNITS[2] };
  if (value < 1024 ** 4) return { value: value / 1024 ** 3, unit: UNITS[3] };
  return { value: value / 1024 ** 4, unit: UNITS[4] };
}

function formatBytes(bytes) {
  const { value, unit } = splitBytes(bytes);
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${faNumber(value, digits)} ${lang === 'fa' ? unit.fa : unit.en}`;
}

function formatSpeed(bytesPerSecond) {
  const kb = Math.max(0, bytesPerSecond || 0) / 1024;
  if (kb < 0.05) return lang === 'fa' ? '۰ KB/s' : '0 KB/s';
  return `${faNumber(kb, kb >= 100 ? 0 : 1)} KB/s`;
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`
    .split('')
    .map((ch) => (/\d/.test(ch) ? faNumber(Number(ch)) : ch))
    .join('');
}

const dateFormats = {};

function formatDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  try {
    if (!dateFormats.long) {
      dateFormats.long = new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
    }
    return dateFormats.long.format(date);
  } catch (err) {
    return isoDate;
  }
}

function formatShortDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  try {
    if (!dateFormats.short) {
      dateFormats.short = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
    }
    return dateFormats.short.format(date);
  } catch (err) {
    return isoDate;
  }
}

function initials(name) {
  const clean = String(name || '?').replace(/\.(exe|com|bin)$/i, '');
  const letters = clean.replace(/[^A-Za-z0-9]/g, '');
  return (letters.slice(0, 2) || '?').toUpperCase();
}

const PALETTE = [
  ['#5eead4', '#38bdf8'],
  ['#a7f3d0', '#34d399'],
  ['#c4b5fd', '#8b5cf6'],
  ['#fbcfe8', '#f472b6'],
  ['#fde68a', '#fbbf24'],
  ['#bae6fd', '#60a5fa'],
  ['#fecdd3', '#fb7185'],
  ['#a5f3fc', '#22d3ee']
];

function paletteFor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) % 9973;
  }
  return PALETTE[hash % PALETTE.length];
}

function setStatus(live) {
  el.status.classList.toggle('is-live', live);
  el.status.classList.toggle('is-down', !live);
  el.statusText.textContent = t(live ? 'status.live' : 'status.down');
}

/* ---------------- is the internet up? ---------------- */

/* one lost answer is normal, and the app repeats the newest answer on every
   tick. The status only goes down when the answer stays away, so a short
   hiccup does not show «قطع اتصال» while the internet is fine. */
const ONLINE_GRACE_MS = 8000;
const PING_FAIL_LIMIT = 6;
const DOWN_DELAY_MS = 3000;
let lastTickAt = 0;
let collectorOk = true;
let collectorError = '';
let pingSeen = false;
let pingFails = 0;
let lastPingAt = 0;
let onlineState = null;
let downTimer = null;

function applyStatus(live) {
  if (live === onlineState) return;
  onlineState = live;
  setStatus(live);
}

function showConnectingStatus() {
  clearTimeout(downTimer);
  downTimer = null;
  onlineState = null;
  el.status.classList.remove('is-live', 'is-down');
  el.statusText.textContent = t('status.connecting');
}

function refreshStatus() {
  // before the app is ready (or while the collector has not sent any tick yet)
  // the user sees «connecting», never a false live state
  if (!bootState.startupReady || (!firstTickSeen && !collectorError)) {
    showConnectingStatus();
    return;
  }
  const fresh = lastTickAt > 0 && Date.now() - lastTickAt < ONLINE_GRACE_MS;
  const next = Boolean(navigator.onLine && collectorOk && fresh && pingFails < PING_FAIL_LIMIT);
  if (next) {
    clearTimeout(downTimer);
    downTimer = null;
    applyStatus(true);
    return;
  }
  // going down waits a moment: a short gap must not look like a cut
  if (onlineState !== false && !downTimer) {
    downTimer = setTimeout(() => {
      downTimer = null;
      applyStatus(false);
    }, DOWN_DELAY_MS);
  }
}

function notePing(ping) {
  if (!ping) return;
  // the same answer arrives again on the next ticks: count it once
  const at = Number(ping.at) || 0;
  if (at && at === lastPingAt) return;
  lastPingAt = at;
  if (typeof ping.ms === 'number') {
    pingSeen = true;
    pingFails = 0;
  } else if (pingSeen) {
    // the ping worked before and stops now: the internet may be down
    pingFails += 1;
  }
}

setInterval(refreshStatus, 1000);
window.addEventListener('online', refreshStatus);
window.addEventListener('offline', refreshStatus);

/* ---------------- live view ---------------- */

/* the quick card says the total speed in the live view and the usage of the
   day in every other view */
let currentTab = 'live';
let lastSnapshot = null;

function renderQuick() {
  if (!lastSnapshot) return;
  const net = lastSnapshot.net || {};
  const live = currentTab === 'live';
  el.quickLabel.textContent = t(live ? 'quick.speed' : 'live.todayUsage');
  el.totalRate.classList.toggle('is-wide', !live);
  if (live) {
    el.totalRate.textContent = formatSpeed((net.inRate || 0) + (net.outRate || 0));
    el.rateIn.textContent = formatSpeed(net.inRate || 0);
    el.rateOut.textContent = formatSpeed(net.outRate || 0);
  } else {
    el.totalRate.textContent = formatBytes((net.in || 0) + (net.out || 0));
    el.rateIn.textContent = formatBytes(net.in || 0);
    el.rateOut.textContent = formatBytes(net.out || 0);
  }
}

/* --- top three by total usage: volume only grows, so the order stays steady --- */

function renderTop(apps) {
  const top = apps.filter((app) => (app.volume || 0) > 0).slice(0, 3);

  if (!top.length) {
    el.topList.innerHTML = '';
    el.topEmpty.classList.add('is-visible');
    return;
  }

  el.topEmpty.classList.remove('is-visible');
  const labels = [t('top.1'), t('top.2'), t('top.3')];
  el.topList.innerHTML = top
    .map(
      (item, index) => `
      <div class="top-item">
        <span class="rank rank-${index + 1}">${labels[index]}</span>
        <b class="top-name">${escapeHtml(item.name)}</b>
        <span class="top-rate">${formatBytes(item.volume)}</span>
      </div>`
    )
    .join('');
}

/* --- real icons, loaded once per executable --- */

const iconCache = new Map();
const iconPending = new Set();

function avatarHtml(app) {
  const url = app.exe ? iconCache.get(app.exe) : '';
  const palette = paletteFor(app.name);
  const cls = `avatar${url ? ' has-icon' : ''}`;
  const style = `--c1:${palette[0]};--c2:${palette[1]}`;
  const exe = escapeHtml(app.exe || '');
  const inner = url ? `<img src="${url}" alt="" />` : initials(app.name);
  return `<span class="${cls}" data-exe="${exe}" style="${style}">${inner}</span>`;
}

function requestIcons(list) {
  if (!api || !api.appIcon) return;
  for (const app of list) {
    const exe = app.exe;
    if (!exe || iconCache.has(exe) || iconPending.has(exe)) continue;
    iconPending.add(exe);
    api
      .appIcon(exe)
      .then((url) => {
        iconCache.set(exe, url || '');
        iconPending.delete(exe);
        if (url) refreshIcons();
      })
      .catch(() => {
        iconCache.set(exe, '');
        iconPending.delete(exe);
      });
  }
}

function refreshIcons() {
  for (const node of document.querySelectorAll('.avatar[data-exe]')) {
    const url = iconCache.get(node.dataset.exe);
    if (!url || node.querySelector('img')) continue;
    node.classList.add('has-icon');
    node.innerHTML = `<img src="${url}" alt="" />`;
  }
}

/* --- one table row: TCP and UDP rates side by side --- */

function appSpeed(app) {
  return (app.rxRate || 0) + (app.txRate || 0) + (app.urxRate || 0) + (app.utxRate || 0);
}

function rateCell(down, tcpRate, udpRate) {
  const arrow = down ? '↓' : '↑';
  const zeroTcp = !(tcpRate > 0);
  const zeroUdp = !(udpRate > 0);
  return `
    <div class="cell rate ${down ? 'down' : 'up'}${zeroTcp && zeroUdp ? ' zero' : ''}">
      <span class="rt"><i class="pro tcp">TCP</i><span class="rtv">${arrow} ${formatSpeed(tcpRate)}</span></span>
      <span class="rt udp-line${zeroUdp ? ' zero' : ''}"><i class="pro udp">UDP</i><span class="rtv">${arrow} ${formatSpeed(udpRate)}</span></span>
    </div>`;
}

function rowHtml(app, maxTotal) {
  const share = Math.min(100, Math.round(((app.volume || 0) / maxTotal) * 100));
  const busy = appSpeed(app) > 0;
  const detail = app.exe
    ? `PID ${faNumber(app.pid)} · ${app.exe}`
    : t('row.pidConns', { pid: faNumber(app.pid), conns: faNumber(app.conns) });
  return `
    <div class="row app-row${app.active ? '' : ' is-idle'}${busy ? ' is-busy' : ''}" data-exe="${escapeHtml(app.exe || '')}" data-name="${escapeHtml(app.name)}">
      <div class="identity">
        ${avatarHtml(app)}
        <span class="meta">
          <b>${busy ? `<i class="live-dot" title="${escapeHtml(t('row.busy'))}"></i>` : ''}${escapeHtml(app.name)}</b>
          <small>${escapeHtml(detail)}</small>
        </span>
      </div>
      <div class="cell dur">${formatDuration(app.uptime)}</div>
      ${rateCell(true, app.rxRate || 0, app.urxRate || 0)}
      ${rateCell(false, app.txRate || 0, app.utxRate || 0)}
      <div class="cell usage">
        <b>${formatBytes(app.session || 0)}</b>
        <span class="bar"><i style="width:${share}%"></i></span>
      </div>
      <div class="cell usage total">
        <b>${formatBytes(app.volume || 0)}</b>
      </div>
    </div>`;
}

function renderRows(list, target, limit, empty) {
  const shown = list.slice(0, limit);
  const maxTotal = Math.max(1, ...shown.map((app) => app.volume || 0));
  target.innerHTML = shown.map((app) => rowHtml(app, maxTotal)).join('');
  empty.classList.toggle('is-visible', shown.length === 0);
  requestIcons(shown);
}

/* --- the link type --- */

let liveSort = 'volume';
let liveQuery = '';

function renderConnType(link) {
  if (!el.connType) return;
  const kind = link && link.kind;
  const labels = { wifi: 'Wi-Fi', ethernet: t('conn.ethernet'), other: t('conn.other'), none: t('conn.none') };
  const label = labels[kind] || t('conn.other');
  el.connType.textContent = label;
  el.connType.dataset.kind = kind || 'none';
  const speed = link && link.in ? ` · ${faNumber(Math.round(link.in / 1e6), 0)} Mbps` : '';
  el.connType.title = t('conn.title', { label, speed });
}

function renderUdpNote(udp) {
  if (!el.udpNote) return;
  let text = '';
  if (udp && udp.ok === false) {
    text = udp.reason === 'admin' ? t('udp.admin') : t('udp.error');
  }
  el.udpNote.textContent = text;
  el.udpNote.classList.toggle('is-visible', Boolean(text));
}

function sortApps(list) {
  const arr = list.slice();
  if (liveSort === 'speed') {
    arr.sort((a, b) => appSpeed(b) - appSpeed(a) || (b.volume || 0) - (a.volume || 0));
  } else if (liveSort === 'session') {
    arr.sort((a, b) => (b.session || 0) - (a.session || 0) || (b.volume || 0) - (a.volume || 0));
  } else {
    arr.sort((a, b) => (b.volume || 0) - (a.volume || 0) || appSpeed(b) - appSpeed(a));
  }
  return arr;
}

function renderLive(snapshot) {
  lastSnapshot = snapshot;
  renderQuick();

  el.todayTotal.textContent = formatBytes(snapshot.net.in + snapshot.net.out);
  el.todayIn.textContent = formatBytes(snapshot.net.in);
  el.todayOut.textContent = formatBytes(snapshot.net.out);

  const net = snapshot.net || {};
  renderConnType(net.link);
  renderUdpNote(snapshot.udp);

  const query = liveQuery.trim().toLowerCase();
  const matches = (app) => {
    if (!query) return true;
    return (
      String(app.name || '').toLowerCase().includes(query) ||
      String(app.exe || '').toLowerCase().includes(query)
    );
  };
  const visible = (snapshot.apps || []).filter(matches);
  const foreground = sortApps(visible.filter((app) => !app.background));
  const background = sortApps(visible.filter((app) => app.background));

  const active = (snapshot.apps || []).filter((app) => !app.background && app.active);
  el.activeCount.textContent = faNumber(active.length);

  renderTop(snapshot.apps || []);

  el.fgCount.textContent = faNumber(foreground.length);
  el.bgCount.textContent = faNumber(background.length);
  el.emptyState.textContent = t(query ? 'empty.searchApp' : 'live.fgEmpty');
  el.bgEmpty.textContent = t(query ? 'empty.searchProc' : 'live.bgEmpty');
  renderRows(foreground, el.appList, 24, el.emptyState);
  renderRows(background, el.bgList, 16, el.bgEmpty);
}

/* ---------------- connection stats (ping, jitter, packet loss) ---------------- */

const STAT_SAMPLES = 60;
const statsSamples = [];
let statsAt = 0;

function pushStats(snapshot) {
  const ping = snapshot.net && snapshot.net.ping ? snapshot.net.ping : null;
  if (!ping) return;
  if (ping.host) showPingHost(ping.host);
  // one answer is one point: a repeated answer must not fill the chart
  const at = Number(ping.at) || 0;
  if (at && at === statsAt) return;
  statsAt = at;
  statsSamples.push({ ms: typeof ping.ms === 'number' ? ping.ms : null, jitter: ping.jitter || 0 });
  while (statsSamples.length > STAT_SAMPLES) statsSamples.shift();
  renderStats();
}

function lossAt(index, windowSize) {
  const start = Math.max(0, index - windowSize + 1);
  const slice = statsSamples.slice(start, index + 1);
  if (!slice.length) return 0;
  const lost = slice.filter((sample) => sample.ms === null).length;
  return (lost / slice.length) * 100;
}

function renderStats() {
  if (!el.pingChart || !el.pingChart.clientWidth) return;

  const width = Math.max(160, Math.round(el.pingChart.clientWidth));
  const height = 96;
  const padL = 8;
  const padR = 8;
  const padT = 6;
  const padB = 14;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const valid = statsSamples.filter((sample) => typeof sample.ms === 'number').map((sample) => sample.ms);
  const maxPing = valid.length ? Math.max(...valid) : 0;
  const top = Math.max(100, Math.ceil((maxPing * 1.15) / 25) * 25);

  const xAt = (index) => padL + (index / (STAT_SAMPLES - 1)) * innerW;
  const yPing = (value) => padT + innerH - (Math.min(value, top) / top) * innerH;
  const yLoss = (value) => padT + innerH - (Math.min(value, 100) / 100) * innerH;

  const offset = STAT_SAMPLES - statsSamples.length;
  const pingValues = new Array(STAT_SAMPLES).fill(null);
  const jitterValues = new Array(STAT_SAMPLES).fill(null);
  const lossValues = new Array(STAT_SAMPLES).fill(null);
  statsSamples.forEach((sample, index) => {
    const at = offset + index;
    pingValues[at] = typeof sample.ms === 'number' ? sample.ms : null;
    jitterValues[at] = sample.jitter || 0;
    lossValues[at] = lossAt(index, 15);
  });

  const linePath = (values, scale) => {
    let path = '';
    let open = false;
    values.forEach((value, index) => {
      if (value === null) {
        open = false;
        return;
      }
      const point = `${xAt(index).toFixed(1)} ${scale(value).toFixed(1)}`;
      path += open ? ` L ${point}` : ` M ${point}`;
      open = true;
    });
    return path;
  };

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = padT + innerH - ratio * innerH;
      return `<line class="grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" />`;
    })
    .join('');

  const xLabels = [0, 29, 59]
    .map((index) => {
      const label = index === 59 ? t('chart.now') : `${faNumber(60 - index)}s`;
      const anchor = index === 0 ? 'start' : index === 59 ? 'end' : 'middle';
      return `<text class="axis" x="${xAt(index).toFixed(1)}" y="${height - 4}" text-anchor="${anchor}">${label}</text>`;
    })
    .join('');

  el.pingChart.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeHtml(t('chart.aria'))}">
      ${gridLines}
      <path class="line jitter" d="${linePath(jitterValues, yPing)}" />
      <path class="line loss" d="${linePath(lossValues, yLoss)}" />
      <path class="line ping" d="${linePath(pingValues, yPing)}" />
      ${xLabels}
    </svg>`;

  const last = statsSamples[statsSamples.length - 1];
  const ms = last && typeof last.ms === 'number' ? last.ms : null;
  const pingLabel = ms === null ? '—' : `${faNumber(ms, 0)} ms`;
  el.statPing.textContent = pingLabel;
  el.statJitter.textContent = last ? `${faNumber(last.jitter || 0, 1)} ms` : '—';

  const loss = lossAt(statsSamples.length - 1, STAT_SAMPLES);
  el.statLoss.textContent = statsSamples.length ? percentText(loss, 1) : '—';
  const recent = valid.slice(-10);
  const avg = recent.length ? recent.reduce((sum, value) => sum + value, 0) / recent.length : null;
  let level = { label: t('quality.none'), bars: 0, cls: 'none' };
  if (avg !== null) {
    if (loss > 5 || avg > 250) level = { label: t('quality.bad'), bars: 2, cls: 'bad' };
    else if (avg > 150) level = { label: t('quality.mid'), bars: 3, cls: 'mid' };
    else if (avg > 80) level = { label: t('quality.good'), bars: 5, cls: 'good' };
    else level = { label: t('quality.great'), bars: 6, cls: 'good' };
  }
  el.statQuality.textContent = level.label;
  el.statQuality.className = `q-${level.cls}`;
  el.statBars.innerHTML = Array.from({ length: 6 }, (_, index) => `<i${index < level.bars ? ' class="on"' : ''}></i>`).join('');
}

/* ---------------- ping server picker ---------------- */

/* good servers to measure against: global ones first, then local ones */
const PING_HOSTS = [
  { host: '1.1.1.1', fa: 'کلاودفلر', en: 'Cloudflare', tag: 'host.suggested' },
  { host: '8.8.8.8', fa: 'گوگل', en: 'Google', tag: '' },
  { host: '9.9.9.9', fa: 'کواد۹', en: 'Quad9', tag: '' },
  { host: '208.67.222.222', fa: 'اوپن‌دی‌ان‌اس', en: 'OpenDNS', tag: '' },
  { host: '1.0.0.1', fa: 'کلاودفلر ۲', en: 'Cloudflare 2', tag: '' },
  { host: '8.8.4.4', fa: 'گوگل ۲', en: 'Google 2', tag: '' },
  { host: '178.22.122.100', fa: 'شکن', en: 'Shecan', tag: 'host.local' },
  { host: '78.157.42.100', fa: 'الکترو', en: 'Electro', tag: 'host.local' },
  { host: '10.202.10.202', fa: '۴۰۳', en: '403', tag: 'host.local' }
];

let pingHost = '1.1.1.1';

function renderPingMenu() {
  if (!el.pingMenu) return;
  el.pingMenu.innerHTML = PING_HOSTS.map((item) => {
    const on = item.host === pingHost;
    return `
      <button class="host-item${on ? ' is-on' : ''}" data-host="${item.host}" type="button">
        <span class="host-mark">${on ? '✓' : ''}</span>
        <span class="host-ip">${item.host}</span>
        <span class="host-name">${escapeHtml(hostName(item))}</span>
        ${item.tag ? `<span class="host-tag">${escapeHtml(t(item.tag))}</span>` : ''}
      </button>`;
  }).join('');
}

/* the collector says which server it pings: the chip always shows that one */
function showPingHost(host) {
  if (!host || host === pingHost) return;
  pingHost = host;
  if (el.pingHostLabel) el.pingHostLabel.textContent = host;
  renderPingMenu();
}

function pickPingHost(host) {
  if (!host) return;
  closePingMenu();
  if (host === pingHost) return;
  pingHost = host;
  if (el.pingHostLabel) el.pingHostLabel.textContent = host;
  renderPingMenu();
  // the old answers belong to the old server: the chart starts again
  statsSamples.length = 0;
  statsAt = 0;
  pingSeen = false;
  pingFails = 0;
  lastPingAt = 0;
  renderStats();
  if (api && api.pingSet) api.pingSet(host);
}

function openPingMenu() {
  if (!el.pingMenu || !el.pingHostBtn) return;
  const rect = el.pingHostBtn.getBoundingClientRect();
  const width = 216;
  el.pingMenu.hidden = false;
  el.pingMenu.style.top = `${Math.round(rect.bottom + 6)}px`;
  el.pingMenu.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)))}px`;
}

function closePingMenu() {
  if (el.pingMenu) el.pingMenu.hidden = true;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------------- history view ---------------- */

let historyState = { selected: null, days: [], query: '', range: 7 };
let historySummary = null;

function isoDay(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function lastDays(count) {
  const out = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i -= 1) {
    out.push(isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));
  }
  return out;
}

function formatDayNumber(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  try {
    if (!dateFormats.day) dateFormats.day = new Intl.DateTimeFormat(locale(), { day: 'numeric' });
    return dateFormats.day.format(new Date(y, m - 1, d));
  } catch (err) {
    return isoDate;
  }
}

function renderHistorySummary(summary) {
  if (!summary || !el.sumToday) return;
  historySummary = summary;
  const map = new Map((summary.days || []).map((day) => [day.date, day]));
  const now = new Date();
  const todayKey = summary.current || isoDay(now);
  const yesterdayKey = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const today = map.get(todayKey) || { in: 0, out: 0 };
  const todayTotal = (today.in || 0) + (today.out || 0);
  const yesterday = map.get(yesterdayKey) || { in: 0, out: 0 };
  const yTotal = (yesterday.in || 0) + (yesterday.out || 0);

  el.sumToday.textContent = formatBytes(todayTotal);
  el.sumYesterday.textContent = formatBytes(yTotal);
  if (yTotal > 0) {
    const diff = ((todayTotal - yTotal) / yTotal) * 100;
    const pct = Math.abs(diff);
    el.sumCompare.textContent = t(diff >= 0 ? 'history.compareMore' : 'history.compareLess', { p: faNumber(pct, 0) });
    el.sumCompare.className = diff >= 0 ? 'is-up' : 'is-down';
  } else {
    el.sumCompare.textContent = t(todayTotal > 0 ? 'history.noYesterday' : 'history.noUsageYet');
    el.sumCompare.className = '';
  }

  const rows = lastDays(historyState.range).map((date) => {
    const day = map.get(date) || { in: 0, out: 0 };
    return { date, in: day.in || 0, out: day.out || 0, total: (day.in || 0) + (day.out || 0) };
  });
  let peak = null;
  let sum = 0;
  for (const row of rows) {
    sum += row.total;
    if (!peak || row.total > peak.total) peak = row;
  }
  el.sumPeak.textContent = peak && peak.total > 0 ? formatBytes(peak.total) : '—';
  el.sumPeakDate.textContent = peak && peak.total > 0 ? (peak.date === todayKey ? t('history.today') : formatShortDate(peak.date)) : '';
  el.sumAvg.textContent = formatBytes(sum / rows.length);
  el.sumRange.textContent = t(historyState.range === 30 ? 'history.30days' : 'history.7days');

  if (el.dayChart) {
    const max = Math.max(1, ...rows.map((row) => row.total));
    el.dayChart.style.gridTemplateColumns = `repeat(${rows.length}, 1fr)`;
    el.dayChart.innerHTML = rows
      .map((row, index) => {
        const height = (row.total / max) * 100;
        const inH = row.total > 0 ? (row.in / row.total) * height : 0;
        const outH = row.total > 0 ? (row.out / row.total) * height : 0;
        const showLabel = historyState.range === 7 || index % 5 === 4 || row.date === todayKey;
        const label = showLabel ? formatDayNumber(row.date) : '';
        const title = `${row.date === todayKey ? t('history.today') : formatShortDate(row.date)} · ${formatBytes(row.total)}`;
        return `<div class="dcol${row.date === todayKey ? ' is-today' : ''}" title="${escapeHtml(title)}">
          <span class="stack" style="height:${Math.max(row.total > 0 ? 4 : 0, height)}%"><i class="seg in" style="height:${inH}%"></i><i class="seg out" style="height:${outH}%"></i></span>
          <span class="tick">${label}</span>
        </div>`;
      })
      .join('');
  }
}

async function loadHistory(date) {
  const summary = await api.historySummary();
  historyState.days = summary.days;
  const target = date || historyState.selected || summary.current || (summary.days[0] && summary.days[0].date);
  historyState.selected = target;
  renderHistorySummary(summary);
  renderDayList(summary);
  if (target) await showDay(target);
}

function renderDayList(summary) {
  const query = historyState.query.trim().toLowerCase();
  const todayText = t('history.today');
  const days = (historyState.days || []).filter((day) => {
    if (!query) return true;
    const label = day.date === summary.current ? todayText : formatShortDate(day.date);
    return (
      label.toLowerCase().includes(query) ||
      day.date.includes(query) ||
      (day.date === summary.current && todayText.toLowerCase().includes(query))
    );
  });
  if (el.dayCount) el.dayCount.textContent = t('history.daysCount', { n: faNumber(days.length) });
  if (!days.length) {
    el.dayList.innerHTML = `<div class="empty is-visible">${escapeHtml(t(query ? 'history.noDayMatch' : 'history.noData'))}</div>`;
    return;
  }
  el.dayList.innerHTML = days
    .map((day) => {
      const label = day.date === summary.current ? todayText : formatShortDate(day.date);
      return `
        <button class="day-item${day.date === historyState.selected ? ' is-active' : ''}" data-date="${day.date}">
          <span class="d-date"><span>${label}</span><span class="d-total">${formatBytes(day.in + day.out)}</span></span>
          <span class="d-total">↓ ${formatBytes(day.in)} · ↑ ${formatBytes(day.out)}</span>
        </button>`;
    })
    .join('');

  for (const button of el.dayList.querySelectorAll('.day-item')) {
    button.addEventListener('click', () => {
      historyState.selected = button.dataset.date;
      renderDayList(summary);
      showDay(button.dataset.date);
    });
  }
}

async function showDay(date) {
  const detail = await api.historyDay(date);
  if (!detail) {
    el.dayTitle.textContent = formatDate(date);
    el.dayRange.textContent = '';
    el.dayIn.textContent = faNumber(0);
    el.dayOut.textContent = faNumber(0);
    el.daySum.textContent = faNumber(0);
    el.hourChart.innerHTML = '';
    el.dayApps.innerHTML = '';
    el.dayEmpty.classList.add('is-visible');
    return;
  }

  el.dayTitle.textContent = formatDate(detail.date);
  el.dayRange.textContent = formatShortDate(detail.date);
  el.dayIn.textContent = formatBytes(detail.in);
  el.dayOut.textContent = formatBytes(detail.out);
  el.daySum.textContent = formatBytes(detail.in + detail.out);

  // two colors per hour: download (teal) and upload (violet)
  const maxHour = Math.max(1, ...detail.hours.map((hour) => hour.in + hour.out));
  el.hourChart.innerHTML = detail.hours
    .map((hour, index) => {
      const total = hour.in + hour.out;
      const height = Math.round((total / maxHour) * 100);
      const inH = total > 0 ? (hour.in / total) * height : 0;
      const outH = total > 0 ? (hour.out / total) * height : 0;
      const label = index % 3 === 0 ? faNumber(index) : '';
      const title = t('hour.title', { h: faNumber(index), d: formatBytes(hour.in), u: formatBytes(hour.out) });
      return `
        <div class="bar-col" title="${escapeHtml(title)}">
          <span class="stack" style="height:${Math.max(total > 0 ? 6 : 0, height)}%">
            <i class="seg in" style="height:${inH}%"></i>
            <i class="seg out" style="height:${outH}%"></i>
          </span>
          <span class="tick">${label}</span>
        </div>`;
    })
    .join('');

  // every program of the day, with its real icon when the file is known
  const apps = detail.apps || [];
  const totalDay = Math.max(1, detail.in + detail.out);
  el.dayApps.innerHTML = apps
    .map((app) => {
      const share = Math.round(((app.in + app.out) / totalDay) * 100);
      const palette = paletteFor(app.name);
      const url = app.exe ? iconCache.get(app.exe) || '' : '';
      const inner = url ? `<img src="${url}" alt="" />` : initials(app.name);
      return `
        <div class="row app-row hist-row">
          <div class="identity">
            <span class="avatar${url ? ' has-icon' : ''}" data-exe="${escapeHtml(app.exe || '')}" style="--c1:${palette[0]};--c2:${palette[1]}">${inner}</span>
            <span class="meta"><b>${escapeHtml(app.name)}</b><small>${escapeHtml(t('history.shareOfDay', { p: faNumber(share) }))}</small></span>
          </div>
          <div class="cell rate down">↓ ${formatBytes(app.in)}</div>
          <div class="cell rate up">↑ ${formatBytes(app.out)}</div>
          <div class="cell usage">
            <b>${formatBytes(app.in + app.out)}</b>
            <span class="bar"><i style="width:${share}%"></i></span>
          </div>
        </div>`;
    })
    .join('');

  el.dayEmpty.classList.toggle('is-visible', apps.length === 0);
  requestIcons(apps);
}

/* ---------------- settings: block internet ---------------- */

/* ---------------- soft sound ---------------- */

/* a very quiet two-tone blip: it says «انجام شد» without a loud system beep */
let audioCtx = null;

function ensureAudio() {
  try {
    if (!audioCtx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      audioCtx = new Ctor();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch (err) {
    return null;
  }
}

function blip(kind) {
  const ctx = ensureAudio();
  if (!ctx) return;
  const tones = kind === 'tap' ? [660] : kind === 'on' ? [740, 560] : kind === 'off' ? [520, 400] : [320, 270];
  const start = ctx.currentTime + 0.01;
  tones.forEach((freq, index) => {
    const at = start + index * 0.085;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.12, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, at + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.17);
  });
}

const blockUi = {
  selected: [],
  hotkey: '',
  hotkeyOn: false,
  hotkeyOk: false,
  timerOn: false,
  timerSeconds: 300,
  blocked: false,
  state: 'unblocked',
  until: 0,
  elevated: false,
  proxyOff: false,
  proxyUnknown: false,
  unblockClosed: false,
  rules: [],
  recording: false,
  signature: '',
  processApps: []
};

const MOD_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'OS', 'CapsLock']);

/* The firewall list comes from the running-process source in main, not from
   the Live traffic table. This small mirror only marks system items that main
   already protects, so the page never sends a protected item by mistake. */
const PROTECTED_PICK_NAMES = new Set([
  'system', 'registry',
  'smss', 'smss.exe', 'csrss', 'csrss.exe', 'wininit', 'wininit.exe',
  'services', 'services.exe', 'lsass', 'lsass.exe', 'winlogon', 'winlogon.exe',
  'svchost', 'svchost.exe', 'spoolsv', 'spoolsv.exe', 'dwm', 'dwm.exe',
  'fontdrvhost', 'fontdrvhost.exe', 'explorer', 'explorer.exe'
]);

function pickProtection(item) {
  if (!item) return { protected: false, protection: '' };
  const exe = String(item.exe || '').trim().replace(/\//g, '\\');
  const name = String(item.name || '').trim().toLowerCase();
  const base = (exe.split('\\').pop() || '').toLowerCase();
  const known = item.protection === 'system-process' || item.protection === 'system-folder' ? item.protection : '';
  if (item.protected) return { protected: true, protection: known || 'system-process' };
  if (PROTECTED_PICK_NAMES.has(name) || PROTECTED_PICK_NAMES.has(base) || PROTECTED_PICK_NAMES.has(base.replace(/\.exe$/, ''))) {
    return { protected: true, protection: 'system-process' };
  }
  if (/(^|\\)windows\\(system32|syswow64)(\\|$)/.test(exe.toLowerCase())) {
    return { protected: true, protection: 'system-folder' };
  }
  return { protected: false, protection: '' };
}

let pickAppsBusy = false;
let pickAppsRequestedAt = 0;

function refreshPickApps(force = false) {
  if (!api || !api.blockProcesses) return;
  if (pickAppsBusy) return;
  const now = Date.now();
  if (!force && pickAppsRequestedAt && now - pickAppsRequestedAt < 4000) return;
  pickAppsBusy = true;
  pickAppsRequestedAt = now;
  api
    .blockProcesses()
    .then((result) => {
      if (!result || !Array.isArray(result.apps)) return;
      blockUi.processApps = result.apps;
      renderPicks(true);
    })
    .catch(() => {})
    .finally(() => {
      pickAppsBusy = false;
    });
}

function isSelected(exe) {
  const key = String(exe || '').toLowerCase();
  return blockUi.selected.some((item) => item.exe.toLowerCase() === key);
}

function appsForPicks() {
  const map = new Map();
  const sources = Array.isArray(blockUi.processApps) ? blockUi.processApps : [];
  for (const app of sources) {
    if (!app || typeof app.exe !== 'string' || !app.exe.trim()) continue;
    const exe = app.exe.trim();
    const key = exe.toLowerCase();
    const entry = {
      exe,
      name: String(app.name || exe).slice(0, 200),
      running: true,
      windowed: Boolean(app.windowed),
      pids: Math.max(1, Number(app.pids) || 1),
      protected: Boolean(app.protected),
      protection: app.protection === 'system-folder' ? 'system-folder' : app.protection === 'system-process' ? 'system-process' : '',
      background: false
    };
    const prev = map.get(key);
    if (!prev) {
      map.set(key, entry);
      continue;
    }
    entry.pids = Math.max(prev.pids, entry.pids);
    if (entry.windowed && !prev.windowed) map.set(key, entry);
    else prev.pids = Math.max(prev.pids, entry.pids);
  }
  // a selected app stays in the list when it is closed for a moment
  for (const item of blockUi.selected) {
    if (!item || typeof item.exe !== 'string' || !item.exe.trim()) continue;
    const exe = item.exe.trim();
    const key = exe.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        exe,
        name: String(item.name || exe).slice(0, 200),
        running: false,
        windowed: false,
        pids: 0,
        protected: false,
        protection: '',
        background: false
      });
    }
  }
  const list = [...map.values()].map((item) => {
    const guard = pickProtection(item);
    return {
      ...item,
      background: item.running ? !item.windowed : false,
      protected: guard.protected,
      protection: guard.protection
    };
  });
  list.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    if (a.protected !== b.protected) return a.protected ? 1 : -1;
    if (a.windowed !== b.windowed) return a.windowed ? -1 : 1;
    return a.name.localeCompare(b.name) || a.exe.localeCompare(b.exe);
  });
  return list;
}

function renderPicks(force = false) {
  if (!el.pickList) return;
  const list = appsForPicks();
  const signature = list
    .map((item) => `${item.exe}|${item.running}|${item.windowed}|${item.pids}|${item.protected}|${item.protection}|${isSelected(item.exe)}`)
    .join(';');
  if (!force && signature === blockUi.signature) return;
  blockUi.signature = signature;

  el.pickCount.textContent = faNumber(blockUi.selected.length);
  el.pickEmpty.classList.toggle('is-visible', list.length === 0);
  const scrollTop = el.pickList.scrollTop;
  el.pickList.innerHTML = list
    .map((item) => {
      const blockedByGuard = Boolean(item.protected);
      const on = !blockedByGuard && isSelected(item.exe);
      const palette = paletteFor(item.name);
      const url = iconCache.get(item.exe) || '';
      const inner = url ? `<img src="${url}" alt="" />` : initials(item.name);
      const tag = blockedByGuard
        ? t('pick.protected')
        : !item.running
          ? t('pick.notRunning')
          : item.background
            ? t('pick.background')
            : t('pick.running');
      const reason = blockedByGuard
        ? t(item.protection === 'system-folder' ? 'pick.protectedFolder' : 'pick.protectedProcess')
        : '';
      return `
        <button class="pick-item${on ? ' is-on' : ''}${blockedByGuard ? ' is-protected' : ''}" data-exe="${escapeHtml(item.exe)}" data-name="${escapeHtml(item.name)}" data-protected="${blockedByGuard ? '1' : '0'}" type="button"${blockedByGuard ? ' disabled aria-disabled="true"' : ''}${blockedByGuard ? ` title="${escapeHtml(reason)}"` : ''}>
          <span class="pick-box"></span>
          <span class="avatar${url ? ' has-icon' : ''}" data-exe="${escapeHtml(item.exe)}" style="--c1:${palette[0]};--c2:${palette[1]}">${inner}</span>
          <span class="pick-meta"><b>${escapeHtml(item.name)}</b><small>${escapeHtml(item.exe)}</small>${reason ? `<em class="pick-reason">${escapeHtml(reason)}</em>` : ''}</span>
          <span class="pick-tag${blockedByGuard ? ' is-protected' : ''}">${escapeHtml(tag)}</span>
        </button>`;
    })
    .join('');
  el.pickList.scrollTop = scrollTop;

  requestIcons(list);
  syncBlockControls();
}

function prettyAccel(accel) {
  return accel
    .split('+')
    .map((part) => (part === 'Control' ? 'Ctrl' : part === 'Super' ? 'Win' : part))
    .join(' + ');
}

function formatWait(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  const text = h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return text.replace(/\d/g, (ch) => faNumber(Number(ch)));
}

function renderRules() {
  if (!el.ruleList) return;
  const rules = blockUi.rules || [];
  if (el.ruleCount) el.ruleCount.textContent = faNumber(rules.length);
  el.ruleList.innerHTML = rules.length
    ? rules
        .map(
          (rule) =>
            `<li class="rule-item"><span class="rule-dot"></span><b>${escapeHtml(rule.app)}</b><span class="rule-name" dir="ltr">${escapeHtml(rule.name)}</span></li>`
        )
        .join('')
    : `<li class="rule-empty">${escapeHtml(t('block.rulesEmpty'))}</li>`;
}

function syncBlockControls() {
  if (!el.pickList) return;
  el.optHotkey.checked = blockUi.hotkeyOn;
  el.optTimer.checked = blockUi.timerOn;
  if (el.optUnblockClosed) el.optUnblockClosed.checked = blockUi.unblockClosed;
  renderRules();
  el.hotkeyBody.classList.toggle('is-off', !blockUi.hotkeyOn);
  el.timerBody.classList.toggle('is-off', !blockUi.timerOn);

  if (!blockUi.recording) {
    el.hotkeyInput.value = blockUi.hotkey ? prettyAccel(blockUi.hotkey) : '';
    el.hotkeyInput.placeholder = t('block.hotkeyPlaceholder');
  }
  el.hotkeyInput.disabled = !blockUi.hotkeyOn;
  el.hotkeyClear.disabled = !blockUi.hotkeyOn || !blockUi.hotkey;
  el.timerValue.disabled = !blockUi.timerOn;
  el.timerUnit.disabled = !blockUi.timerOn;
  el.timerStart.disabled = !blockUi.timerOn;
  el.timerStart.textContent = t(blockUi.blocked && blockUi.until ? 'timer.restart' : 'block.enable');

  if (el.hotkeyNote) {
    let note = '';
    let isGood = false;
    if (blockUi.hotkeyOn) {
      if (!blockUi.hotkey) {
        note = t('hotkey.needCombo');
      } else if (blockUi.hotkeyOk) {
        note = t('hotkey.ready');
        isGood = true;
      } else {
        note = t('hotkey.taken');
      }
    }
    el.hotkeyNote.textContent = note;
    el.hotkeyNote.classList.toggle('is-good', isGood);
    el.hotkeyNote.classList.toggle('is-visible', Boolean(note));
  }

  if (document.activeElement !== el.timerValue) {
    if (blockUi.timerSeconds % 60 === 0) {
      el.timerUnit.value = '60';
      el.timerValue.value = String(blockUi.timerSeconds / 60);
    } else {
      el.timerUnit.value = '1';
      el.timerValue.value = String(blockUi.timerSeconds);
    }
  }
  renderBlockStatus();
}

function renderBlockStatus() {
  if (!el.blockState) return;
  const count = blockUi.selected.length;
  el.blockToggle.classList.toggle('is-blocked', blockUi.blocked);
  el.blockToggle.textContent = t(blockUi.blocked ? 'block.reconnect' : 'block.cut');
  el.blockToggle.disabled = false;
  el.adminNote.classList.toggle('is-visible', !blockUi.elevated);

  if (blockUi.blocked) {
    const left = blockUi.until ? Math.max(0, Math.round((blockUi.until - Date.now()) / 1000)) : 0;
    el.blockState.textContent = blockUi.until ? t('block.stateTimed', { wait: formatWait(left) }) : t('block.stateBlocked');
    el.blockState.style.color = '#f87171';
  } else if (blockUi.state === 'unknown') {
    el.blockState.textContent = t('block.stateUnknown');
    el.blockState.style.color = '#fbbf24';
  } else {
    el.blockState.textContent = count ? t('block.stateSelected', { n: faNumber(count) }) : t('block.stateNone');
    el.blockState.style.color = '';
  }

  if (el.proxyNote) {
    // the browser reaches the internet through the system proxy, so the cut
    // needs the proxy off: say it, because other programs use it too
    const text = blockUi.proxyUnknown
      ? t('block.proxyUnknown')
      : blockUi.blocked && blockUi.proxyOff
        ? t('block.proxyNote')
        : '';
    el.proxyNote.textContent = text;
    el.proxyNote.classList.toggle('is-visible', Boolean(text));
  }
}

function renderCollectorNote() {
  if (!el.collectorNote) return;
  const detail = collectorError.replace(/\s+/g, ' ').trim();
  const short = detail.length > 180 ? `${detail.slice(0, 177)}…` : detail;
  const text = short ? t('collector.error', { detail: short }) : '';
  el.collectorNote.textContent = text;
  el.collectorNote.classList.toggle('is-visible', Boolean(text));
}

function showBlockError(code, detail) {
  if (!el.blockError) return;
  let text = '';
  if (code === 'admin') text = t('error.admin');
  else if (code === 'empty') text = t('error.empty');
  else if (code === 'busy') text = t('error.busy');
  else if (code === 'protected') text = t('error.protected');
  else if (code === 'invalid') text = t('error.invalid');
  else if (code === 'firewall') text = t('error.firewall', { detail: detail || t('error.unknown') });
  if (text && el.blockError.textContent === text && el.blockError.classList.contains('is-visible')) return;
  el.blockError.textContent = text;
  el.blockError.classList.toggle('is-visible', Boolean(text));
  if (text) setTimeout(() => el.blockError.classList.remove('is-visible'), 6000);
}

function applyBlockState(state) {
  if (!state) return;
  const wasBlocked = blockUi.blocked;
  blockUi.selected = Array.isArray(state.selected) ? state.selected : [];
  blockUi.hotkey = state.hotkey || '';
  blockUi.hotkeyOn = Boolean(state.hotkeyOn);
  blockUi.hotkeyOk = Boolean(state.hotkeyOk);
  blockUi.timerOn = Boolean(state.timerOn);
  blockUi.timerSeconds = Math.max(5, Number(state.timerSeconds) || 300);
  blockUi.state = state.state === 'blocked' || state.state === 'unblocked' || state.state === 'unknown'
    ? state.state
    : state.blocked
      ? 'blocked'
      : 'unblocked';
  blockUi.blocked = blockUi.state === 'blocked';
  blockUi.until = Number(state.until) || 0;
  blockUi.elevated = Boolean(state.elevated);
  blockUi.proxyOff = Boolean(state.proxyOff);
  blockUi.proxyUnknown = Boolean(state.proxyUnknown);
  blockUi.unblockClosed = Boolean(state.unblockClosed);
  blockUi.rules = Array.isArray(state.rules) ? state.rules : [];
  blockUi.signature = '';
  if (typeof state.cleanupDone === 'boolean') bootState.cleanupDone = state.cleanupDone;
  if (typeof state.cleanupTimedOut === 'boolean') bootState.cleanupTimedOut = state.cleanupTimedOut;
  if (typeof state.cleanupError === 'string') {
    bootState.cleanupError = state.cleanupError;
    if (state.cleanupError && state.cleanupError !== lastCleanupErrorShown) {
      lastCleanupErrorShown = state.cleanupError;
      showBlockError('firewall', state.cleanupError);
    } else if (!state.cleanupError) {
      lastCleanupErrorShown = '';
    }
  }
  bootState.block = true;
  syncBlockControls();
  renderPicks(true);
  refreshPickApps();
  if (blockUi.blocked !== wasBlocked) blip(blockUi.blocked ? 'on' : 'off');
  evaluateBoot();
}

async function pushBlockConfig() {
  if (!api || !api.blockSet) return;
  const result = await api.blockSet({
    selected: blockUi.selected,
    hotkey: blockUi.hotkey,
    hotkeyOn: blockUi.hotkeyOn,
    timerOn: blockUi.timerOn,
    timerSeconds: blockUi.timerSeconds,
    unblockClosed: blockUi.unblockClosed
  });
  if (result && result.state) applyBlockState(result.state);
  if (result && result.hotkeyError) {
    el.hotkeyInput.value = '';
    el.hotkeyInput.placeholder = t('hotkey.takenShort');
  }
  if (result && !result.ok) showBlockError(result.code, result.detail);
}

function readTimerSeconds() {
  const unit = Number(el.timerUnit.value) || 60;
  const value = Number(el.timerValue.value) || 0;
  return Math.min(86400, Math.max(5, Math.round(value * unit)));
}

function accelFromEvent(event) {
  const parts = [];
  if (event.ctrlKey) parts.push('Control');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Super');
  if (!parts.length) return null;

  const named = {
    ' ': 'Space',
    Escape: 'Escape',
    Enter: 'Return',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right'
  };
  let key = named[event.key] || '';
  if (!key && /^F\d{1,2}$/.test(event.key)) key = event.key;
  if (!key && event.code && /^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  if (!key && event.code && /^Digit\d$/.test(event.code)) key = event.code.slice(5);
  if (!key && /^[a-zA-Z0-9]$/.test(event.key)) key = event.key.toUpperCase();
  if (!key) return null;

  parts.push(key);
  return parts.join('+');
}

if (el.pickList) {
  el.pickList.addEventListener('click', (event) => {
    const item = event.target.closest('.pick-item');
    if (!item) return;
    if (item.dataset.protected === '1' || item.disabled) return;
    const exe = item.dataset.exe;
    const name = item.dataset.name;
    if (isSelected(exe)) {
      blockUi.selected = blockUi.selected.filter((entry) => entry.exe.toLowerCase() !== exe.toLowerCase());
    } else {
      blockUi.selected.push({ exe, name });
    }
    renderPicks(true);
    pushBlockConfig();
  });

  el.optHotkey.addEventListener('change', () => {
    blockUi.hotkeyOn = el.optHotkey.checked;
    syncBlockControls();
    pushBlockConfig();
  });

  el.optTimer.addEventListener('change', () => {
    blockUi.timerOn = el.optTimer.checked;
    syncBlockControls();
    pushBlockConfig();
  });

  if (el.optUnblockClosed) {
    el.optUnblockClosed.addEventListener('change', () => {
      blockUi.unblockClosed = el.optUnblockClosed.checked;
      pushBlockConfig();
    });
  }

  el.hotkeyInput.addEventListener('click', () => {
    if (!blockUi.hotkeyOn) return;
    blockUi.recording = true;
    el.hotkeyInput.classList.add('is-recording');
    el.hotkeyInput.value = '';
    el.hotkeyInput.placeholder = t('hotkey.recording');
  });

  el.hotkeyClear.addEventListener('click', () => {
    blockUi.hotkey = '';
    blockUi.recording = false;
    el.hotkeyInput.classList.remove('is-recording');
    syncBlockControls();
    pushBlockConfig();
  });

  el.timerValue.addEventListener('change', () => {
    blockUi.timerSeconds = readTimerSeconds();
    syncBlockControls();
    pushBlockConfig();
  });

  el.timerUnit.addEventListener('change', () => {
    blockUi.timerSeconds = readTimerSeconds();
    syncBlockControls();
    pushBlockConfig();
  });

  el.timerStart.addEventListener('click', async () => {
    if (!api || !api.blockTimed) return;
    const wasBlocked = blockUi.blocked;
    blockUi.timerSeconds = readTimerSeconds();
    syncBlockControls();
    await pushBlockConfig();
    const result = await api.blockTimed();
    if (result && result.state) applyBlockState(result.state);
    // the timer restarted while the cut was already on: still say that it started
    if (result && result.ok && wasBlocked) blip('on');
    if (result && !result.ok) showBlockError(result.code, result.detail);
  });

  if (el.elevateBtn) {
    el.elevateBtn.addEventListener('click', () => {
      if (api && api.blockElevate) api.blockElevate();
    });
  }

  el.blockToggle.addEventListener('click', async () => {
    if (!api || !api.blockToggle) return;
    const result = await api.blockToggle();
    if (result && result.state) applyBlockState(result.state);
    if (result && !result.ok) showBlockError(result.code, result.detail);
  });

  window.addEventListener(
    'keydown',
    (event) => {
      if (!blockUi.recording) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        blockUi.recording = false;
        el.hotkeyInput.classList.remove('is-recording');
        syncBlockControls();
        return;
      }
      if (MOD_KEYS.has(event.key)) return;
      if (!event.ctrlKey && !event.altKey && !event.metaKey) {
        el.hotkeyInput.value = '';
        el.hotkeyInput.placeholder = t('hotkey.needModifier');
        return;
      }
      const accel = accelFromEvent(event);
      if (!accel) return;
      blockUi.recording = false;
      el.hotkeyInput.classList.remove('is-recording');
      blockUi.hotkey = accel;
      syncBlockControls();
      pushBlockConfig();
    },
    true
  );

  setInterval(() => {
    if (blockUi.blocked) renderBlockStatus();
  }, 1000);

  setInterval(() => {
    if (currentTab === 'stats' && !document.hidden) refreshPickApps(true);
  }, 8000);

  if (api && api.blockGet) {
    api
      .blockGet()
      .then(applyBlockState)
      .catch(() => {
        bootState.block = true;
        // no answer from main: the firewall state is not confirmed
        blockUi.state = 'unknown';
        blockUi.blocked = false;
        bootState.cleanupTimedOut = true;
        syncBlockControls();
        evaluateBoot();
      });
  } else {
    bootState.block = true;
  }
  if (api && api.onBlock) api.onBlock(applyBlockState);
  if (api && api.onBlockError) {
    api.onBlockError((payload) => {
      if (!payload) return;
      showBlockError(payload.code, payload.detail);
      blip('error');
    });
  }
  if (api && api.onHotkey) api.onHotkey(() => blip('tap'));

  // the browser may hold the audio until the first click: unlock it early
  document.addEventListener('pointerdown', () => ensureAudio(), { once: true });
}

/* ---------------- live tools: search and sort ---------------- */

if (el.appSearch) {
  el.appSearch.addEventListener('input', () => {
    liveQuery = el.appSearch.value;
    if (lastSnapshot) renderLive(lastSnapshot);
  });
}

if (el.sortSelect) {
  el.sortSelect.addEventListener('change', () => {
    liveSort = el.sortSelect.value;
    if (lastSnapshot) renderLive(lastSnapshot);
  });
}

/* ---------------- history tools: range, search, export, backup ---------------- */

for (const button of document.querySelectorAll('.range-btn')) {
  button.addEventListener('click', () => {
    historyState.range = button.dataset.range === '30' ? 30 : 7;
    for (const other of document.querySelectorAll('.range-btn')) other.classList.toggle('is-on', other === button);
    renderHistorySummary(historySummary);
  });
}

if (el.daySearch) {
  el.daySearch.addEventListener('input', () => {
    historyState.query = el.daySearch.value;
    if (historySummary) renderDayList(historySummary);
  });
}

async function runHistoryExport(kind) {
  if (!api || !el.exportNote) return;
  el.exportNote.textContent = t('export.preparing');
  let result = null;
  try {
    if (kind === 'csv') result = await api.historyExport('csv');
    else if (kind === 'json') result = await api.historyExport('json');
    else result = await api.historyBackup();
  } catch (err) {
    result = { ok: false, error: err.message };
  }
  if (!result || result.canceled) {
    el.exportNote.textContent = '';
    return;
  }
  el.exportNote.textContent = result.ok ? t('export.saved', { path: result.path }) : t('export.error', { err: result.error || t('export.unknown') });
}

if (el.exportCsvBtn) el.exportCsvBtn.addEventListener('click', () => runHistoryExport('csv'));
if (el.exportJsonBtn) el.exportJsonBtn.addEventListener('click', () => runHistoryExport('json'));
if (el.backupBtn) el.backupBtn.addEventListener('click', () => runHistoryExport('backup'));

/* ---------------- settings: general, appearance, update ---------------- */

if (el.optAutoStart) {
  el.optAutoStart.addEventListener('change', () => {
    appSettings.autoStart = el.optAutoStart.checked;
    pushSettings({ autoStart: appSettings.autoStart });
  });
}
if (el.optStartHidden) {
  el.optStartHidden.addEventListener('change', () => {
    appSettings.startHidden = el.optStartHidden.checked;
    pushSettings({ startHidden: appSettings.startHidden });
  });
}
if (el.optPauseHidden) {
  el.optPauseHidden.addEventListener('change', () => {
    appSettings.pauseHidden = el.optPauseHidden.checked;
    pushSettings({ pauseHidden: appSettings.pauseHidden });
  });
}

if (el.resetTodayBtn) {
  el.resetTodayBtn.addEventListener('click', () => {
    if (el.resetConfirm) el.resetConfirm.hidden = false;
    if (el.resetNote) el.resetNote.textContent = '';
  });
  if (el.resetNo) {
    el.resetNo.addEventListener('click', () => {
      if (el.resetConfirm) el.resetConfirm.hidden = true;
    });
  }
  if (el.resetYes) {
    el.resetYes.addEventListener('click', async () => {
      if (el.resetConfirm) el.resetConfirm.hidden = true;
      let result = null;
      try {
        result = api && api.resetToday ? await api.resetToday() : null;
      } catch (err) {
        result = null;
      }
      if (el.resetNote) {
        el.resetNote.textContent = result && result.ok ? t('reset.done') : t('reset.failed');
        el.resetNote.classList.add('is-visible');
      }
      if (currentTab === 'history') loadHistory();
    });
  }
}

/* ---------------- update dialog ---------------- */

function updateErrorKey(code) {
  const value = String(code || '');
  if (value === 'timeout') return 'update.timeout';
  if (value === 'network') return 'update.network';
  if (value === 'notfound') return 'update.notfound';
  if (value.startsWith('manifest-')) return 'update.invalidManifest';
  if (value === 'file-sha512' || value === 'file-missing' || value === 'file-read') return 'update.hashFailed';
  if (value === 'cancelled') return 'update.cancelled';
  if (value === 'busy') return 'update.busy';
  if (value === 'unsupported') return 'update.unsupported';
  return 'update.failed';
}

function updateDismissKey(state) {
  return `${state.phase}:${state.latest || ''}`;
}

function updateModalClosable(state) {
  if (!state) return true;
  return state.phase !== 'downloading' && state.phase !== 'installing' && state.phase !== 'checking';
}

function openUpdateModal(force) {
  if (!el.updateModal) return;
  if (force) updateDismissedKey = '';
  updateModalOpen = true;
  renderUpdateDialog();
  el.updateModal.hidden = false;
}

function closeUpdateModal(dismiss) {
  if (!el.updateModal) return;
  if (!updateModalClosable(updateViewState)) return;
  if (dismiss && updateViewState) updateDismissedKey = updateDismissKey(updateViewState);
  updateModalOpen = false;
  el.updateModal.hidden = true;
}

function maybeOpenUpdateModal() {
  const state = updateViewState;
  if (!state || updateModalOpen) return;
  if (state.phase !== 'available' && state.phase !== 'ready') return;
  if (updateDismissedKey === updateDismissKey(state)) return;
  openUpdateModal(false);
}

function renderUpdateDialog() {
  const state = updateViewState;
  if (!el.updateModal || !state) return;
  const mode = state.mode === 'nsis' ? 'nsis' : 'portable';
  const phase = state.phase || 'idle';
  const current = state.current || (el.appVersion ? el.appVersion.textContent : '') || '';
  const latest = state.latest || '';

  let titleKey = 'update.titleAvailable';
  if (phase === 'downloading') titleKey = 'update.titleDownloading';
  else if (phase === 'ready') titleKey = 'update.titleReady';
  else if (phase === 'error' || phase === 'cancelled') titleKey = 'update.titleError';
  else if (phase === 'installing') titleKey = 'update.titleInstalling';
  if (el.updateTitle) el.updateTitle.textContent = t(titleKey);
  if (el.updateCurrent) el.updateCurrent.textContent = current || '—';
  if (el.updateLatest) el.updateLatest.textContent = latest || '—';
  if (el.updateNotes) {
    el.updateNotes.textContent = state.notes && String(state.notes).trim() ? String(state.notes).trim() : t('update.notesEmpty');
    el.updateNotes.scrollTop = 0;
  }

  let status = '';
  if (phase === 'available') {
    status = mode === 'portable' ? t('update.portableHint') : t('update.downloadStatus');
  } else if (phase === 'downloading') {
    const percent = Math.max(0, Math.min(100, Number(state.percent) || 0));
    status = t('update.downloading', { percent: faNumber(percent, 0) });
    if (Number(state.total) > 0) {
      status += ` · ${t('update.ofTotal', { done: formatBytes(state.transferred || 0), total: formatBytes(state.total) })}`;
    }
  } else if (phase === 'cancelled') {
    status = t('update.cancelledStatus');
  } else if (phase === 'error') {
    const reasonKey = updateErrorKey(state.error);
    status = reasonKey === 'update.failed' ? t('update.errorStatus') : t(reasonKey);
  } else if (phase === 'ready') {
    status = `${t('update.readyStatus')}\n${t('update.readyHint')}`;
  } else if (phase === 'installing') {
    status = t('update.installingStatus');
  } else if (phase === 'checking') {
    status = t('update.checking');
  } else if (phase === 'uptodate') {
    status = t('update.latest', { current });
  }
  if (el.updateStatus) el.updateStatus.textContent = status;

  const showProgress = phase === 'downloading' || phase === 'ready';
  if (el.updateProgressWrap) el.updateProgressWrap.hidden = !showProgress;
  if (el.updateProgressBar) {
    const percent = phase === 'ready' ? 100 : Math.max(0, Math.min(100, Number(state.percent) || 0));
    el.updateProgressBar.style.width = `${percent}%`;
  }

  const isNsis = mode === 'nsis';
  const showDownload = isNsis && phase === 'available';
  const showInstall = isNsis && phase === 'ready';
  const showCancel = isNsis && phase === 'downloading' && state.canCancel !== false;
  const showRetry = isNsis && (phase === 'cancelled' || (phase === 'error' && state.scope !== 'check'));
  const showView = !isNsis && phase === 'available';
  const showLater = phase === 'available' || phase === 'ready' || phase === 'cancelled' || phase === 'error';
  const closable = updateModalClosable(state);

  if (el.updateDownloadBtn) el.updateDownloadBtn.hidden = !showDownload;
  if (el.updateInstallBtn) el.updateInstallBtn.hidden = !showInstall;
  if (el.updateCancelBtn) el.updateCancelBtn.hidden = !showCancel;
  if (el.updateRetryBtn) el.updateRetryBtn.hidden = !showRetry;
  if (el.updateViewBtn) el.updateViewBtn.hidden = !showView;
  if (el.updateLaterBtn) el.updateLaterBtn.hidden = !showLater;
  if (el.updateCloseBtn) el.updateCloseBtn.hidden = !closable;
  if (el.updateActions) el.updateActions.hidden = phase === 'installing' || phase === 'checking';
  if (el.updateModal) el.updateModal.hidden = !updateModalOpen;
}

function handleUpdateState(state) {
  if (!state) return;
  updateViewState = state;
  renderUpdateDialog();
  if (state.mode === 'nsis' && state.phase === 'ready') {
    if (el.updateNote) {
      el.updateNote.textContent = t('update.readyNote', { latest: state.latest || '' });
      el.updateNote.classList.add('is-visible');
    }
    const link = document.getElementById('updateLink');
    if (link) link.hidden = true;
  }
  maybeOpenUpdateModal();
}

function showUpdateResult(result, options = {}) {
  lastUpdateResult = result;
  if (!el.updateNote) return;
  let text = '';
  if (!result) text = t('update.failed');
  else if (result.ok && result.hasUpdate) text = t('update.available', { latest: result.latest, current: result.current });
  else if (result.ok) text = t('update.latest', { current: result.current });
  else text = t(updateErrorKey(result.error));
  el.updateNote.textContent = text;
  el.updateNote.classList.add('is-visible');
  let link = document.getElementById('updateLink');
  if (result && result.ok && result.hasUpdate && result.mode === 'portable') {
    if (!link) {
      link = document.createElement('button');
      link.id = 'updateLink';
      link.type = 'button';
      link.className = 'go-btn update-link';
      el.updateNote.insertAdjacentElement('afterend', link);
    }
    link.textContent = t('update.viewRelease');
    link.hidden = false;
    link.onclick = () => {
      if (api && api.openExternal) api.openExternal(result.releasesUrl || 'https://github.com/Abolfazl450/NetPulse/releases');
    };
  } else if (result && result.ok && result.hasUpdate && result.mode === 'nsis') {
    if (link) link.hidden = true;
    if (options.openModal !== false) openUpdateModal(true);
  } else if (link) {
    link.hidden = true;
  }
}

if (el.updateCloseBtn) el.updateCloseBtn.addEventListener('click', () => closeUpdateModal(true));
if (el.updateLaterBtn) el.updateLaterBtn.addEventListener('click', () => closeUpdateModal(true));
if (el.updateDownloadBtn) {
  el.updateDownloadBtn.addEventListener('click', async () => {
    if (!api || !api.updateDownload) return;
    el.updateDownloadBtn.disabled = true;
    try {
      await api.updateDownload();
    } catch (err) {
      /* the state event reports the error */
    }
    el.updateDownloadBtn.disabled = false;
  });
}
if (el.updateRetryBtn) {
  el.updateRetryBtn.addEventListener('click', async () => {
    if (!api || !api.updateDownload) return;
    el.updateRetryBtn.disabled = true;
    try {
      await api.updateDownload();
    } catch (err) {
      /* the state event reports the error */
    }
    el.updateRetryBtn.disabled = false;
  });
}
if (el.updateCancelBtn) {
  el.updateCancelBtn.addEventListener('click', () => {
    if (!api || !api.updateCancel) return;
    el.updateCancelBtn.disabled = true;
    api.updateCancel().catch(() => {});
    setTimeout(() => {
      if (el.updateCancelBtn) el.updateCancelBtn.disabled = false;
    }, 1200);
  });
}
if (el.updateInstallBtn) {
  el.updateInstallBtn.addEventListener('click', async () => {
    if (!api || !api.updateInstall) return;
    el.updateInstallBtn.disabled = true;
    try {
      const result = await api.updateInstall();
      if (result && result.ok === false) el.updateInstallBtn.disabled = false;
    } catch (err) {
      el.updateInstallBtn.disabled = false;
    }
  });
}
if (el.updateViewBtn) {
  el.updateViewBtn.addEventListener('click', () => {
    if (!api || !api.openExternal) return;
    const url = (updateViewState && updateViewState.releasesUrl) || 'https://github.com/Abolfazl450/NetPulse/releases';
    api.openExternal(url).catch(() => {});
  });
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && updateModalOpen) closeUpdateModal(true);
});

if (el.checkUpdateBtn) {
  el.checkUpdateBtn.addEventListener('click', async () => {
    if (!api || !api.checkUpdate) return;
    if (
      updateViewState &&
      updateViewState.mode === 'nsis' &&
      ['ready', 'downloading', 'error', 'cancelled'].includes(updateViewState.phase)
    ) {
      openUpdateModal(true);
      return;
    }
    el.checkUpdateBtn.disabled = true;
    if (el.updateNote) {
      el.updateNote.textContent = t('update.checking');
      el.updateNote.classList.add('is-visible');
    }
    lastUpdateResult = null;
    let result = null;
    try {
      result = await api.checkUpdate();
    } catch (err) {
      result = null;
    }
    el.checkUpdateBtn.disabled = false;
    showUpdateResult(result);
  });
}

if (api && api.onUpdateState) {
  api.onUpdateState(handleUpdateState);
}
if (api && api.updateGetState) {
  api
    .updateGetState()
    .then((state) => {
      if (state) handleUpdateState(state);
    })
    .catch(() => {});
}

if (api && api.settingsGet) {
  api
    .settingsGet()
    .then(applySettingsPayload)
    .catch(() => {
      appSettings.languageChosen = false;
      bootState.settings = true;
      syncLanguageGate();
      evaluateBoot();
    });
} else {
  bootState.settings = true;
}

/* ---------------- language switch ---------------- */

for (const button of document.querySelectorAll('.lang-btn')) {
  button.addEventListener('click', () => {
    const next = button.dataset.lang === 'en' ? 'en' : 'fa';
    if (appSettings.language === next) return;
    appSettings.language = next;
    applyLanguage(next);
    pushSettings({ language: next });
  });
}

applyLanguage('fa');

/* First-run language choice. The selection is saved before the gate closes;
   the next start reads languageChosen=true and never shows it again. */
async function chooseFirstLanguage(next) {
  const code = next === 'en' ? 'en' : 'fa';
  appSettings.language = code;
  applyLanguage(code);
  if (el.langGateFa) el.langGateFa.disabled = true;
  if (el.langGateEn) el.langGateEn.disabled = true;
  if (el.langGateError) el.langGateError.hidden = true;
  try {
    const payload = api && api.settingsSet ? await api.settingsSet({ language: code, languageChosen: true }) : null;
    if (payload) applySettingsPayload(payload);
    else {
      appSettings.languageChosen = true;
      syncLanguageGate();
    }
  } catch (err) {
    if (el.langGateError) {
      el.langGateError.textContent = code === 'fa'
        ? 'ذخیرهٔ زبان انجام نشد. دوباره تلاش کنید.'
        : 'Could not save the language. Try again.';
      el.langGateError.hidden = false;
    }
  } finally {
    if (el.langGateFa) el.langGateFa.disabled = false;
    if (el.langGateEn) el.langGateEn.disabled = false;
  }
}

if (el.langGateFa) el.langGateFa.addEventListener('click', () => chooseFirstLanguage('fa'));
if (el.langGateEn) el.langGateEn.addEventListener('click', () => chooseFirstLanguage('en'));

/* ---------------- wiring ---------------- */

for (const container of [el.appList, el.bgList]) {
  if (!container) continue;
  container.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.app-row');
    if (!row || !api || !api.appMenu) return;
    event.preventDefault();
    api.appMenu({ exe: row.dataset.exe || '', name: row.dataset.name || '' });
  });
}

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    for (const other of document.querySelectorAll('.tab')) other.classList.remove('is-active');
    tab.classList.add('is-active');
    for (const view of document.querySelectorAll('.view')) view.classList.remove('is-active');
    document.getElementById(`view-${tab.dataset.tab}`).classList.add('is-active');
    currentTab = tab.dataset.tab;
    renderQuick();
    if (tab.dataset.tab === 'history') loadHistory();
    if (tab.dataset.tab === 'stats') refreshPickApps(true);
    renderStats();
  });
}

window.addEventListener('resize', () => renderStats());

for (const button of document.querySelectorAll('.theme-item')) {
  button.addEventListener('click', () => {
    pickTheme(button.dataset.theme);
    if (api && api.themeSet) api.themeSet(theme);
  });
}

if (api && api.themeGet) {
  api
    .themeGet()
    .then((name) => {
      pickTheme(name);
      bootState.theme = true;
      evaluateBoot();
    })
    .catch(() => {
      bootState.theme = true;
      evaluateBoot();
    });
} else {
  bootState.theme = true;
}

if (el.pingHostBtn) {
  renderPingMenu();
  if (api && api.pingGet) {
    api
      .pingGet()
      .then((host) => showPingHost(host))
      .catch(() => {});
  }
  el.pingHostBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (el.pingMenu.hidden) openPingMenu();
    else closePingMenu();
  });
  el.pingMenu.addEventListener('click', (event) => {
    event.stopPropagation();
    const item = event.target.closest('.host-item');
    if (item) pickPingHost(item.dataset.host);
  });
  document.addEventListener('click', () => closePingMenu());
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePingMenu();
  });
  window.addEventListener('resize', () => closePingMenu());
}

/* ---------------- startup loading screen ---------------- */

let firstTickSeen = false;
let firstTickAt = 0;

function handleTick(snapshot) {
  if (!snapshot) return;
  lastTickAt = Date.now();
  collectorOk = true;
  firstTickSeen = true;
  if (!firstTickAt) firstTickAt = performance.now();
  notePing(snapshot.net && snapshot.net.ping);
  renderLive(snapshot);
  pushStats(snapshot);
  refreshStatus();
  evaluateBoot();
}

function applyCollectorStatus(payload) {
  if (!payload) return;
  collectorRunning = Boolean(payload.running);
  collectorStarting = Boolean(payload.starting);
  collectorOk = collectorRunning || collectorStarting;
  collectorError = typeof payload.error === 'string' ? payload.error : '';
  const firstAt = Number(payload.firstTickAt) || 0;
  if (firstAt > 0) collectorFirstTickAt = firstAt;
  renderCollectorNote();
  bootState.collector = true;
  refreshStatus();
  evaluateBoot();
  // a tick may arrive before the page has its listener: take the saved snapshot
  if (firstAt > 0 && !firstTickSeen && api && api.snapshotGet) {
    api
      .snapshotGet()
      .then((snapshot) => {
        if (snapshot) handleTick(snapshot);
      })
      .catch(() => {});
  }
}

function scheduleCollectorSlow() {
  if (bootState.slowTimer || bootState.slow || firstTickSeen || collectorError) return;
  bootState.slowTimer = setTimeout(() => {
    bootState.slowTimer = null;
    // this is not a blind timeout: it only reveals the UI in «connecting» state
    // when there is still no tick and no real collector error
    if (!firstTickSeen && !collectorError) {
      bootState.slow = true;
      evaluateBoot();
    }
  }, COLLECTOR_START_GRACE_MS);
}

function markWindowShown() {
  if (bootState.shown) return;
  bootState.shown = true;
  bootState.shownAt = Date.now();
  const painted = () => {
    bootState.frame = true;
    evaluateBoot();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(painted));
  else setTimeout(painted, 32);
  evaluateBoot();
}

function evaluateBoot() {
  if (bootState.hidden) return;
  if (bootState.collector && !firstTickSeen && !collectorError) scheduleCollectorSlow();
  if (!bootState.settings || !bootState.theme || !bootState.block || !bootState.collector) return;
  if (!bootState.cleanupDone && !bootState.cleanupTimedOut) return;
  if (!bootState.shown || !bootState.frame) return;
  const collectorSettled = firstTickSeen || Boolean(collectorError) || bootState.slow;
  if (!collectorSettled) return;
  const wait = Math.max(0, BOOT_MIN_VISIBLE_MS - (Date.now() - bootState.shownAt));
  if (wait > 0) {
    if (!bootState.minTimer) {
      bootState.minTimer = setTimeout(() => {
        bootState.minTimer = null;
        evaluateBoot();
      }, wait);
    }
    return;
  }
  hideBoot();
}

function armCleanupDeadline() {
  if (bootState.cleanupDeadlineTimer) return;
  bootState.cleanupDeadlineTimer = setTimeout(() => {
    bootState.cleanupDeadlineTimer = null;
    if (bootState.cleanupDone || bootState.hidden) return;
    // startup cleanup took too long: leave the loading screen in an unknown
    // state; the real result arrives later and updates the UI
    bootState.cleanupTimedOut = true;
    if (!bootState.block) bootState.block = true;
    blockUi.state = 'unknown';
    blockUi.blocked = false;
    syncBlockControls();
    evaluateBoot();
  }, BOOT_CLEANUP_DEADLINE_MS);
}

function hideBoot() {
  if (bootState.hidden) return;
  bootState.hidden = true;
  bootState.startupReady = true;
  clearTimeout(bootState.cleanupDeadlineTimer);
  bootState.cleanupDeadlineTimer = null;
  clearTimeout(bootState.slowTimer);
  bootState.slowTimer = null;
  clearTimeout(bootState.minTimer);
  bootState.minTimer = null;
  const node = document.getElementById('boot');
  if (!node) return;
  node.classList.add('is-done');
  setTimeout(() => node.remove(), 450);
  refreshStatus();
}

if (api) {
  armCleanupDeadline();
  api.onTick(handleTick);
  api.onStatus(applyCollectorStatus);

  if (api.onShown) api.onShown(markWindowShown);
  if (api.appIsShown) {
    api
      .appIsShown()
      .then((shown) => {
        if (shown) markWindowShown();
      })
      .catch(() => {});
  }
  if (api.collectorStatus) {
    api
      .collectorStatus()
      .then(applyCollectorStatus)
      .catch(() => {
        bootState.collector = true;
        evaluateBoot();
      });
  } else {
    bootState.collector = true;
    evaluateBoot();
  }
} else {
  bootState.settings = true;
  bootState.theme = true;
  bootState.block = true;
  bootState.collector = true;
  bootState.cleanupDone = true;
  evaluateBoot();
}
