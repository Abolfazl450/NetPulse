const { app, BrowserWindow, ipcMain, Menu, shell, clipboard, globalShortcut, Tray, nativeImage, dialog, net, session } = require('electron');
const { spawn, execFile, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const updateCore = require('./update-core');
const blockGuard = require('./block-guard');

const SAMPLE_INTERVAL_MS = 1000;
const APP_GRACE_MS = 12000;
const SAVE_EVERY_MS = 15000;
const HISTORY_LARGE_SAVE_MS = 60000;
const HISTORY_LARGE_BYTES = 2 * 1024 * 1024;
const STARTUP_CLEANUP_DEADLINE_MS = 15000;
const DATA_LOG_MAX = 256 * 1024;
const DEFAULT_HISTORY_DAYS = 366;
const MAX_HISTORY_DAYS_SETTING = 3650;
const MAX_HISTORY_FILE_BYTES = 10 * 1024 * 1024;
const MAX_HISTORY_READ_BYTES = 32 * 1024 * 1024;
const MAX_TOTALS_READ_BYTES = 8 * 1024 * 1024;
const MAX_SESSION_READ_BYTES = 2 * 1024 * 1024;
const MAX_SESSION_RUNS = 500;
const BOOT_TIME_TOLERANCE_MS = 10000;
const MAX_ICONS_READ_BYTES = 8 * 1024 * 1024;
const MAX_SETTINGS_READ_BYTES = 64 * 1024;
const MAX_BLOCK_READ_BYTES = 256 * 1024;
const MAX_JOURNAL_READ_BYTES = 16 * 1024;
const MAX_ICON_ENTRIES = 300;
const MAX_ICON_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_ICON_URL_BYTES = 256 * 1024;
const CURRENT_SCHEMAS = { settings: 1, block: 1, history: 2, totals: 2, icons: 1, journal: 1, session: 1 };
/* update check endpoints; the portable build only reads the GitHub release
   page, the NSIS build also verifies the Ed25519-signed latest.yml */
const UPDATE_API_URL = updateCore.UPDATE_API_URL;
const UPDATE_RELEASES_PAGE = updateCore.UPDATE_RELEASES_PAGE;
const UPDATE_CHECK_TIMEOUT_MS = 9000;
const UPDATE_STARTUP_DELAY_MS = 5000;
const launchedHidden = process.argv.includes('--hidden');
const APP_PAGE_PATH = normalizePagePath(pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).toString());

let win = null;
let tray = null;
let isQuitting = false;
let trayTip = '';
let child = null;
let restartTimer = null;
let collectorStopping = false;
let collectorLastError = '';
let collectorLoggedError = '';
let collectorRunning = false;
let collectorStarting = false;
let collectorState = 'stopped';
let collectorRestartCount = 0;
let collectorStartedAt = 0;
let collectorFirstTickAt = 0;
const COLLECTOR_LOG_MAX = 256 * 1024;
let lastTickAt = 0;
let lastCollectorAt = 0;
let latestSnapshot = null;
let startupCleanupDone = false;
let startupCleanupError = '';
let startupCleanupStarted = false;
let startupCleanupTimedOut = false;
let startupCleanupTimer = null;
let startupCleanupReserved = false;
let saveTimer = null;
let historyDirty = false;
let historyBytesEstimate = 0;
let historyExporting = false;
let historyMaintenanceBusy = false;
let historyMaintenancePending = false;
let historyMaintenanceTimer = null;
let historyLastMaintenanceDay = '';
const dataIssues = [];

/* ---------------- update state ---------------- */
const updateState = {
  mode: 'portable',
  phase: 'idle', // idle | checking | available | downloading | cancelled | error | ready | installing | uptodate
  scope: '', // check | download | verify
  current: '',
  latest: '',
  notes: '',
  percent: 0,
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  error: '',
  verified: false,
  canCancel: false,
  canRetry: false
};
let updateManifest = null;
let updateSignedInfo = null;
let updateDownloadedPath = '';
let updateDownloadToken = null;
let updateCheckPromise = null;
let updateDownloadPromise = null;
let updateInstalling = false;
let updateUpdater = null;
let updateStartupScheduled = false;
const activeUpdateRequests = new Set();

const apps = new Map();
/* the usage of one process that is not on the list right now: pid and start
   time stay the same, so only that same process gets the number back */
const sessions = new Map();
let netRate = { in: 0, out: 0 };
let linkInfo = { kind: 'none', in: 0, out: 0 };
let udpState = { ok: false, reason: '' };
let lastPing = null;
let history = { schema: CURRENT_SCHEMAS.history, days: {} };

/* ---------------- internet blocking ---------------- */

const DEFAULT_BLOCK = {
  selected: [],
  hotkey: '',
  hotkeyOn: false,
  timerOn: false,
  timerSeconds: 300,
  rules: [],
  proxyOff: false,
  unblockClosed: false
};

let block = { ...DEFAULT_BLOCK, blocked: false, until: 0, state: 'unblocked' };
let blockTimer = null;
let blockBusy = false;
let isAdmin = false;
let proxyUnknown = false;
let blockOpChain = Promise.resolve();
let blockActiveOps = 0;
let quitFinalizing = false;
let quitAllowed = false;

function blockPath() {
  return path.join(app.getPath('userData'), 'block.json');
}

function normalizeBlockState(value, rules) {
  if (value === 'blocked' || value === 'unblocked' || value === 'unknown') return value;
  return rules.length ? 'unknown' : 'unblocked';
}

function setBlockState(state, options = {}) {
  const next = state === 'blocked' || state === 'unblocked' ? state : 'unknown';
  block.state = next;
  block.blocked = next === 'blocked';
  if (options.until !== undefined) block.until = options.until;
}

/* Every firewall/proxy operation runs one at a time in this queue. A user
   request that comes during startup cleanup waits and runs after it. */
function enqueueBlockOp(fn) {
  const task = blockOpChain.then(async () => {
    blockActiveOps += 1;
    blockBusy = true;
    try {
      return await fn();
    } finally {
      blockActiveOps -= 1;
      blockBusy = blockActiveOps > 0;
    }
  });
  blockOpChain = task.catch(() => null);
  return task;
}

function loadBlock() {
  const res = loadValidatedData(blockPath(), {
    label: 'block.json',
    maxBytes: MAX_BLOCK_READ_BYTES,
    validator: validateBlockData
  });
  if (res.source === 'invalid') {
    // do not enter firewall logic with guessed values: confirm everything first
    block = { ...DEFAULT_BLOCK, blocked: false, until: 0, state: 'unknown' };
    proxyUnknown = false;
    return;
  }
  if (!res.value) return;
  const data = res.value;
  block = {
    ...DEFAULT_BLOCK,
    ...data,
    blocked: data.state === 'blocked',
    until: 0,
    state: data.state
  };
  proxyUnknown = false;
  if (res.changed) saveBlock();
}

function saveBlock() {
  try {
    writeJsonSafe(blockPath(), {
      schema: CURRENT_SCHEMAS.block,
      selected: block.selected,
      hotkey: block.hotkey,
      hotkeyOn: block.hotkeyOn,
      timerOn: block.timerOn,
      timerSeconds: block.timerSeconds,
      rules: block.rules,
      proxyOff: block.proxyOff,
      unblockClosed: block.unblockClosed,
      state: block.state
    });
    try {
      if (iconDisk && pruneIconDisk()) noteIconDisk();
    } catch (err) {
      /* icon cache is decoration */
    }
  } catch (err) {
    console.error('block save failed:', err.message);
  }
}

/* the server the live ping measures, and the theme, kept between runs */
const DEFAULT_SETTINGS = {
  pingHost: '1.1.1.1',
  theme: 'teal',
  language: 'fa',
  languageChosen: false,
  autoStart: false,
  startHidden: false,
  pauseHidden: true,
  historyDays: DEFAULT_HISTORY_DAYS
};
let settings = { ...DEFAULT_SETTINGS };

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  const res = loadValidatedData(settingsPath(), {
    label: 'settings.json',
    maxBytes: MAX_SETTINGS_READ_BYTES,
    validator: validateSettingsData
  });
  if (res.source === 'invalid') {
    // safe defaults only; nothing that changes system settings is applied from this
    settings = { ...DEFAULT_SETTINGS };
    return;
  }
  if (res.value) settings = { ...DEFAULT_SETTINGS, ...res.value };
  if (res.changed) saveSettings();
}

function saveSettings() {
  try {
    writeJsonSafe(settingsPath(), {
      schema: CURRENT_SCHEMAS.settings,
      pingHost: settings.pingHost,
      theme: settings.theme,
      language: settings.language,
      languageChosen: Boolean(settings.languageChosen),
      autoStart: settings.autoStart,
      startHidden: settings.startHidden,
      pauseHidden: settings.pauseHidden,
      historyDays: settings.historyDays
    });
  } catch (err) {
    console.error('settings save failed:', err.message);
  }
}

/* an address or a name: ping resolves either one */
const PING_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,63}$/;

function dataWarningsPayload() {
  return dataIssues
    .filter((item) => item.level === 'recovered' || item.level === 'invalid' || item.level === 'migration')
    .slice(-4)
    .map((item) => ({ level: item.level, file: item.file }));
}

function settingsPayload() {
  return {
    version: app.getVersion(),
    autoStart: settings.autoStart,
    startHidden: settings.startHidden,
    pauseHidden: settings.pauseHidden,
    language: settings.language,
    languageChosen: Boolean(settings.languageChosen),
    historyDays: settings.historyDays,
    dataWarnings: dataWarningsPayload()
  };
}

/* the portable exe unpacks itself into a new temp folder on every run, so the
   startup entry must point to the outer exe, not to process.execPath */
function applyLoginItem() {
  try {
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const baseArgs = app.isPackaged ? [] : [path.resolve(__dirname)];
    const hiddenArgs = settings.autoStart && settings.startHidden ? ['--hidden'] : [];
    app.setLoginItemSettings({
      openAtLogin: Boolean(settings.autoStart),
      path: exe,
      args: [...baseArgs, ...hiddenArgs]
    });
  } catch (err) {
    console.error('startup setting failed:', err.message);
  }
}

function compareVersions(a, b) {
  const left = String(a).replace(/^v/i, '').split(/[.-]/).map((part) => parseInt(part, 10) || 0);
  const right = String(b).replace(/^v/i, '').split(/[.-]/).map((part) => parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/* PowerShell takes the path as a plain argument and it can be read back to
   prove the rule is right. */
function powershell(script, timeout = 20000) {
  return new Promise((resolve) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout },
      (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout || ''}${stderr || ''}`.trim() })
    );
  });
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function normalizePagePath(raw) {
  try {
    const parsed = new URL(String(raw || ''));
    if (parsed.protocol !== 'file:') return '';
    return decodeURIComponent(parsed.pathname).replace(/\\/g, '/').toLowerCase();
  } catch (err) {
    return '';
  }
}

/* Only the main frame of our own window may call IPC. */
function isTrustedSender(event) {
  try {
    if (!event || !event.sender || !win || win.isDestroyed()) return false;
    if (event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    const main = event.sender.mainFrame;
    if (!frame || !main) return false;
    const isMainFrame = frame === main || (frame.processId === main.processId && frame.routingId === main.routingId);
    if (!isMainFrame) return false;
    const page = normalizePagePath(frame.url);
    return Boolean(page) && page === APP_PAGE_PATH;
  } catch (err) {
    return false;
  }
}

function handleIpc(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) return null;
    return handler(event, ...args);
  });
}

/* Only the release page of our own GitHub project is opened outside. */
function isAllowedExternalUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2048) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    const pathname = parsed.pathname.replace(/\/+/g, '/');
    return /^\/Abolfazl450\/NetPulse(\/|$)/i.test(pathname);
  } catch (err) {
    return false;
  }
}

/* Icons and file menus only touch real executable files, never a path that
   the page sends to read something else. */
function resolveAllowedExe(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || value.includes('\0')) return '';
  if (!path.isAbsolute(value)) return '';
  if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) return '';
  const resolved = path.resolve(value);
  if (!/\.(exe|com)$/i.test(resolved)) return '';
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return '';
    const real = fs.realpathSync.native(resolved);
    if (!/\.(exe|com)$/i.test(real)) return '';
    return real;
  } catch (err) {
    return '';
  }
}

function ruleNameFor(exe) {
  const base = path.basename(exe).replace(/[^A-Za-z0-9._-]/g, '') || 'app';
  const hash = crypto.createHash('md5').update(exe.toLowerCase()).digest('hex').slice(0, 8);
  return `NetPulse-${base}-${hash}`;
}

/* Ask Windows which of these rules exist now. Returns a Set of names, or null
   when the query itself failed, so a failed command never counts as proof. */
async function existingRules(names, timeout = 15000) {
  if (!names.length) return new Set();
  const script = [
    `function Get-Rules($n) { try { return @(Get-NetFirewallRule -DisplayName $n -ErrorAction Stop) } catch { if ($_.Exception.Message -like 'No MSFT_NetFirewallRule objects found*') { return @() }; throw } }`,
    `try {`,
    `  $ErrorActionPreference = 'Stop'`,
    `  foreach ($n in @(${names.map(psQuote).join(', ')})) { if (@(Get-Rules $n).Count -gt 0) { Write-Output ('RULE ' + $n) } }`,
    `  Write-Output 'DONE'`,
    `} catch { Write-Output ('ERR ' + $_.Exception.Message); exit 1 }`
  ].join('\n');
  const result = await powershell(script, timeout);
  if (!result.ok) return null;
  const lines = result.out.split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes('DONE') || lines.some((line) => line.startsWith('ERR '))) return null;
  const found = new Set();
  for (const line of lines) if (line.startsWith('RULE ')) found.add(line.slice(5));
  return found;
}

async function addRulePs(exe) {
  const name = ruleNameFor(exe);
  const script = [
    `function Get-Rules($n) { try { return @(Get-NetFirewallRule -DisplayName $n -ErrorAction Stop) } catch { if ($_.Exception.Message -like 'No MSFT_NetFirewallRule objects found*') { return @() }; throw } }`,
    `$ErrorActionPreference = 'Stop'`,
    `$name = ${psQuote(name)}`,
    `$exe = ${psQuote(exe)}`,
    `try {`,
    `  $old = @(Get-Rules $name)`,
    `  if ($old.Count -gt 0) { $old | Remove-NetFirewallRule -ErrorAction Stop | Out-Null }`,
    `  if (@(Get-Rules $name).Count -gt 0) { throw 'old rule stays' }`,
    `  New-NetFirewallRule -DisplayName $name -Direction Outbound -Program $exe -Action Block -Profile Any -Enabled True -ErrorAction Stop | Out-Null`,
    `  New-NetFirewallRule -DisplayName $name -Direction Inbound -Program $exe -Action Block -Profile Any -Enabled True -ErrorAction Stop | Out-Null`,
    `  $rules = @(Get-Rules $name)`,
    `  if ($rules.Count -ne 2) { throw ('count=' + $rules.Count) }`,
    `  foreach ($r in $rules) {`,
    `    if ([string]$r.Action -ne 'Block' -or [string]$r.Enabled -ne 'True') { throw 'rule is not blocking' }`,
    `    if ([string]$r.Direction -ne 'Inbound' -and [string]$r.Direction -ne 'Outbound') { throw 'bad direction' }`,
    `    $paths = @($r | Get-NetFirewallApplicationFilter | ForEach-Object { ([string]$_.Program).Trim('"') })`,
    `    if ($paths.Count -ne 1 -or $paths[0].ToLower() -ne $exe.ToLower()) { throw ('path=' + ($paths -join ',')) }`,
    `  }`,
    `  Write-Output 'OK'`,
    `} catch {`,
    `  $msg = $_.Exception.Message`,
    `  try { $left = @(Get-Rules $name); if ($left.Count -gt 0) { $left | Remove-NetFirewallRule -ErrorAction SilentlyContinue | Out-Null } } catch { }`,
    `  try { $after = @(Get-Rules $name).Count } catch { $after = -1 }`,
    `  Write-Output ('ERR ' + $msg + ' left=' + $after)`,
    `  exit 1`,
    `}`
  ].join('\n');
  const result = await powershell(script, 25000);
  const ok = result.ok && result.out.split(/\r?\n/).some((line) => line.trim() === 'OK');
  if (ok) return { ok: true, name, detail: '' };
  // The call may have failed or timed out before its own cleanup: ask Windows
  // what is really there, then clean again and check once more.
  let left = await existingRules([name]);
  if (left === null || left.size) {
    await powershell(removeRulesScript([name]), 15000).catch(() => null);
    left = await existingRules([name]);
  }
  const leftover = left === null || left.size > 0;
  return { ok: false, name, detail: result.out || 'timeout', leftover };
}

/* a short 8.3 path (ADMINI~1) is refused by the firewall cmdlets */
function longPath(exe) {
  try {
    return fs.realpathSync.native(exe);
  } catch (err) {
    return exe;
  }
}

/* A browser that uses a local proxy (127.0.0.1:port) hands its traffic to that
   proxy program, and Windows Firewall never looks at connections to the local
   machine: a rule on the browser alone stops nothing. Turning the system proxy
   off while the cut is on sends the browser direct, where the rule stops it. */
function isLoopbackProxy(server) {
  return /(^|;|=)(127\.0\.0\.1|localhost|\[::1\]|::1):\d+/i.test(String(server || ''));
}

function proxyScript(body) {
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'`,
    body,
    `Add-Type -Namespace NW -Name WinInet -MemberDefinition '[DllImport("wininet.dll", SetLastError = true)] public static extern bool InternetSetOption(IntPtr h, int opt, IntPtr buf, int len);'`,
    `[NW.WinInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null`,
    `[NW.WinInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null`,
    `[NW.WinInet]::InternetSetOption([IntPtr]::Zero, 95, [IntPtr]::Zero, 0) | Out-Null`,
    `Write-Output 'OK'`
  ].join('; ');
}

async function readSystemProxy() {
  const script = [
    `$ErrorActionPreference = 'Stop'`,
    `try {`,
    `  $ie = Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction Stop`,
    `  Write-Output ('enabled=' + $ie.ProxyEnable)`,
    `  Write-Output ('server=' + $ie.ProxyServer)`,
    `  Write-Output 'OK'`,
    `} catch { Write-Output ('ERR ' + $_.Exception.Message); exit 1 }`
  ].join('\n');
  const result = await powershell(script, 10000);
  const lines = result.out.split(/\r?\n/).map((item) => item.trim());
  const pick = (name) => {
    const line = lines.find((item) => item.startsWith(`${name}=`));
    return line ? line.slice(name.length + 1).trim() : '';
  };
  const value = pick('enabled');
  const ok = result.ok && lines.includes('OK') && /^-?\d+$/.test(value);
  return { enabled: value === '1', server: pick('server'), ok };
}

function proxyJournalPath() {
  return path.join(app.getPath('userData'), 'proxy-journal.json');
}

function writeProxyJournal(info) {
  try {
    const data = { schema: CURRENT_SCHEMAS.journal, off: info.off === true };
    if (Number.isFinite(info.at)) data.at = info.at;
    if (Number.isFinite(info.clearedAt)) data.clearedAt = info.clearedAt;
    writeJsonSafe(proxyJournalPath(), data);
  } catch (err) {
    /* the marker is extra; block.json still keeps proxyOff */
  }
}

function readProxyJournal() {
  const res = loadValidatedData(proxyJournalPath(), {
    label: 'proxy-journal.json',
    maxBytes: MAX_JOURNAL_READ_BYTES,
    validator: validateProxyJournalData
  });
  return res.value && res.value.off === true ? res.value : null;
}

function clearProxyJournal() {
  writeProxyJournal({ off: false, clearedAt: Date.now() });
}

async function setSystemProxy(enabled) {
  const target = Boolean(enabled);
  const before = await readSystemProxy();
  if (!before.ok) return { ok: false, unknown: true, wrote: false };
  if (before.enabled === target) return { ok: true, unknown: false, wrote: false };
  const result = await powershell(
    proxyScript(`Set-ItemProperty -Path $key -Name ProxyEnable -Value ${target ? 1 : 0} -Type DWord`),
    20000
  ).catch(() => ({ ok: false, out: '' }));
  const wrote = result.ok && result.out.split(/\r?\n/).some((line) => line.trim() === 'OK');
  // the command can say it finished and still not change the setting: read it back
  const actual = await readSystemProxy();
  if (!actual.ok) return { ok: false, unknown: true, wrote };
  return { ok: actual.enabled === target, unknown: false, wrote };
}

async function restoreProxy() {
  const pending = block.proxyOff || Boolean(readProxyJournal());
  if (!pending) {
    proxyUnknown = false;
    return true;
  }
  // Read first: when the current value cannot be read, do not guess or write.
  const before = await readSystemProxy();
  if (!before.ok) {
    proxyUnknown = true;
    return false;
  }
  if (before.enabled) {
    block.proxyOff = false;
    proxyUnknown = false;
    clearProxyJournal();
    return true;
  }
  const result = await setSystemProxy(true).catch(() => ({ ok: false, unknown: true }));
  if (result.ok) {
    block.proxyOff = false;
    proxyUnknown = false;
    clearProxyJournal();
    return true;
  }
  proxyUnknown = Boolean(result.unknown);
  return false;
}

/* the setting must never stay off, even when the app is closed mid-cut. The
   registry is read back: an unknown answer keeps proxyOff so the next start
   tries again, and only ProxyEnable is written (never the server or other
   proxy settings). When the user already turned the proxy back on, nothing is
   written. */
function resetProxySync() {
  const pending = block.proxyOff || Boolean(readProxyJournal());
  if (!pending) return true;
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  const readEnable = () => {
    try {
      const out = execFileSync('reg', ['query', key, '/v', 'ProxyEnable'], {
        windowsHide: true,
        timeout: 6000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      const match = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/.exec(String(out || ''));
      return match ? parseInt(match[1], 16) : null;
    } catch (err) {
      return null;
    }
  };
  const before = readEnable();
  if (before === null) {
    // the value is unknown: do not write anything, keep the marker for next start
    proxyUnknown = true;
    return false;
  }
  if (before === 1) {
    block.proxyOff = false;
    proxyUnknown = false;
    clearProxyJournal();
    return true;
  }
  try {
    execFileSync(
      'reg',
      ['add', key, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f'],
      { windowsHide: true, timeout: 6000, stdio: 'ignore' }
    );
  } catch (err) {
    /* read again below: the command answer is not trusted */
  }
  const after = readEnable();
  if (after === 1) {
    block.proxyOff = false;
    proxyUnknown = false;
    clearProxyJournal();
    return true;
  }
  proxyUnknown = true;
  return false;
}

async function addRule(exe) {
  return addRulePs(longPath(exe));
}

function removeRulesScript(names) {
  const list = names.map(psQuote).join(', ');
  return [
    `function Get-Rules($n) { try { return @(Get-NetFirewallRule -DisplayName $n -ErrorAction Stop) } catch { if ($_.Exception.Message -like 'No MSFT_NetFirewallRule objects found*') { return @() }; throw } }`,
    `$names = @(${list})`,
    `foreach ($n in $names) {`,
    `  try { $r = @(Get-Rules $n); if ($r.Count -gt 0) { $r | Remove-NetFirewallRule -ErrorAction Stop | Out-Null } } catch { }`,
    `  try { $r = @(Get-Rules $n); if ($r.Count -gt 0) { $r | Remove-NetFirewallRule -ErrorAction SilentlyContinue | Out-Null } } catch { }`,
    `}`,
    `Write-Output 'OK'`
  ].join('\n');
}

/* one PowerShell call removes all the rules of the cut together; the answer
   of the command is not trusted, Windows is asked again what is left */
async function removeRules(names) {
  if (!names.length) return { ok: true, left: [] };
  await powershell(removeRulesScript(names), 15000).catch(() => null);
  let left = await existingRules(names);
  if (left === null || left.size) {
    await powershell(removeRulesScript(names), 15000).catch(() => null);
    left = await existingRules(names);
  }
  if (left === null) return { ok: false, unknown: true, left: [] };
  if (left.size) return { ok: false, unknown: false, left: Array.from(left) };
  return { ok: true, left: [] };
}

/* The answer of a rule check is trusted only when the script printed DONE
   without ERR. Returns a Set of names still present, or null for unknown. */
function parseRuleCheck(out) {
  const lines = String(out || '').split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes('DONE') || lines.some((line) => line.startsWith('ERR '))) return null;
  const left = new Set();
  for (const line of lines) if (line.startsWith('RULE ')) left.add(line.slice(5));
  return left;
}

/* Remove these exact rules and read back what Windows still has, all in one
   call. Only the names given here are touched. */
function removeRulesCheckScript(names) {
  const list = names.map(psQuote).join(', ');
  return [
    `$ErrorActionPreference = 'Stop'`,
    `function Get-Rules($n) { try { return @(Get-NetFirewallRule -DisplayName $n -ErrorAction Stop) } catch { if ($_.Exception.Message -like 'No MSFT_NetFirewallRule objects found*') { return @() }; throw } }`,
    `try {`,
    `  foreach ($n in @(${list})) {`,
    `    try { $r = @(Get-Rules $n); if ($r.Count -gt 0) { $r | Remove-NetFirewallRule -ErrorAction Stop | Out-Null } } catch { }`,
    `    try { $r = @(Get-Rules $n); if ($r.Count -gt 0) { $r | Remove-NetFirewallRule -ErrorAction SilentlyContinue | Out-Null } } catch { }`,
    `  }`,
    `  foreach ($n in @(${list})) { if (@(Get-Rules $n).Count -gt 0) { Write-Output ('RULE ' + $n) } }`,
    `  Write-Output 'DONE'`,
    `} catch { Write-Output ('ERR ' + $_.Exception.Message); exit 1 }`
  ].join('\n');
}

/* rules left behind by an older version or a crash must never stay active.
   Only rules whose display name starts with our own prefix are touched; rules
   of other programs are never listed and never removed. The answer is checked
   again, and an unknown answer is not counted as removed. */
function purgeRulesScript() {
  const pick = `Get-NetFirewallRule -ErrorAction Stop | Where-Object { $_.DisplayName -like 'NetPulse-*' -or $_.DisplayName -like 'NetWatch-*' }`;
  return [
    `$ErrorActionPreference = 'Stop'`,
    `try {`,
    `  $ours = @(${pick})`,
    `  foreach ($r in $ours) { try { $r | Remove-NetFirewallRule -ErrorAction Stop | Out-Null } catch { } }`,
    `  $ours = @(${pick})`,
    `  foreach ($r in $ours) { try { $r | Remove-NetFirewallRule -ErrorAction SilentlyContinue | Out-Null } catch { } }`,
    `  $ours = @(${pick})`,
    `  foreach ($r in $ours) { Write-Output ('RULE ' + $r.DisplayName) }`,
    `  Write-Output 'DONE'`,
    `} catch { Write-Output ('ERR ' + $_.Exception.Message); exit 1 }`
  ].join('\n');
}

async function purgeRules() {
  const run = async () => {
    const result = await powershell(purgeRulesScript(), 25000).catch(() => ({ ok: false, out: '' }));
    if (!result.ok) return null;
    return parseRuleCheck(result.out);
  };
  let left = await run();
  if (left === null || left.size) left = await run();
  if (left === null) return { ok: false, unknown: true, left: [] };
  if (left.size) return { ok: false, unknown: false, left: Array.from(left) };
  return { ok: true, unknown: false, left: [] };
}

/* Same job without async, for quit. Returns { ok, unknown, left } and never
   treats an unknown answer as removed. */
function removeRulesSync(names, timeout = 15000) {
  const list = (names || []).filter(Boolean);
  if (!list.length) return { ok: true, unknown: false, left: [] };
  let left = null;
  try {
    const encoded = Buffer.from(removeRulesCheckScript(list), 'utf16le').toString('base64');
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    left = parseRuleCheck(out);
  } catch (err) {
    left = null;
  }
  if (left === null) return { ok: false, unknown: true, left: [] };
  if (left.size) return { ok: false, unknown: false, left: Array.from(left) };
  return { ok: true, unknown: false, left: [] };
}

function checkAdmin() {
  return new Promise((resolve) => {
    execFile('net', ['session'], { windowsHide: true, timeout: 5000 }, (err) => resolve(!err));
  });
}

/* restart the app through UAC so the firewall rules are allowed */
function relaunchAsAdmin() {
  const exe = process.execPath;
  const appArgs = app.isPackaged ? [] : [__dirname];
  const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const argsPart = appArgs.length ? ` -ArgumentList ${quote(appArgs[0])}` : '';
  const script = `Start-Sleep -Milliseconds 900; Start-Process -FilePath ${quote(exe)}${argsPart} -Verb RunAs`;
  try {
    spawn('powershell.exe', ['-NoProfile', '-Command', script], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    }).unref();
  } catch (err) {
    return { ok: false };
  }
  // this window must let go of the single-instance lock before the new one starts
  setTimeout(() => app.quit(), 350);
  return { ok: true };
}

function blockPayload() {
  let hotkeyOk = false;
  try {
    hotkeyOk = Boolean(block.hotkeyOn && block.hotkey && globalShortcut.isRegistered(block.hotkey));
  } catch (err) {
    hotkeyOk = false;
  }
  return {
    selected: block.selected,
    hotkey: block.hotkey,
    hotkeyOn: block.hotkeyOn,
    hotkeyOk,
    timerOn: block.timerOn,
    timerSeconds: block.timerSeconds,
    blocked: block.state === 'blocked',
    state: block.state,
    until: block.until,
    elevated: isAdmin,
    proxyOff: block.proxyOff,
    proxyUnknown,
    unblockClosed: block.unblockClosed,
    rules: rulePayload(),
    cleanupDone: startupCleanupDone,
    cleanupTimedOut: startupCleanupTimedOut,
    cleanupError: startupCleanupError
  };
}

/* the firewall rules that are active now, each with the program it belongs to */
function rulePayload() {
  return block.rules.map((name) => {
    const target = block.selected.find((item) => ruleNameFor(longPath(item.exe)) === name);
    return { name, app: target ? target.name || path.basename(target.exe) : name };
  });
}

/* «قطع خودکار وقتی برنامه بسته شد»: the rule of a chosen program is removed as
   soon as that program is no longer running, so it can use the internet the
   next time it opens. NetPulse closing removes every rule in before-quit. */
let closeCheckBusy = false;
let closeCheckTimer = null;

function normalizeExePath(value) {
  const raw = String(value || '').trim().replace(/^"|"$/g, '');
  if (!raw) return '';
  const full = path.resolve(raw);
  let real = full;
  try {
    real = fs.realpathSync.native(full);
  } catch (err) {
    real = full;
  }
  return real.replace(/\//g, '\\').toLowerCase();
}

/* Full paths of the running programs. A process whose path cannot be read is
   reported by its image name, so its rule is never removed by mistake.
   null means the query failed and nothing must change. */
function runningProcesses() {
  return new Promise((resolve) => {
    const script = [
      `try {`,
      `  $ErrorActionPreference = 'Stop'`,
      `  $procs = @(Get-Process)`,
      `  $map = @{}`,
      `  try { $ErrorActionPreference = 'SilentlyContinue'; $cim = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue); $ErrorActionPreference = 'Stop'; foreach ($c in $cim) { if ($c.ExecutablePath) { $map[[int]$c.ProcessId] = [string]$c.ExecutablePath } } } catch { }`,
      `  foreach ($proc in $procs) {`,
      `    $p = $null`,
      `    try { $p = $proc.Path } catch { $p = $null }`,
      `    if (-not $p) { $p = $map[[int]$proc.Id] }`,
      `    if ($p) { Write-Output ('EXE ' + [string]$p) } else { Write-Output ('UNK ' + [string]$proc.ProcessName) }`,
      `  }`,
      `  Write-Output 'DONE'`,
      `} catch { Write-Output ('ERR ' + $_.Exception.Message) }`
    ].join('\n');
    powershell(script, 15000).then((result) => {
      const lines = result.out.split(/\r?\n/).map((line) => line.trim());
      if (!result.ok || !lines.includes('DONE') || lines.some((line) => line.startsWith('ERR '))) {
        resolve(null);
        return;
      }
      const paths = new Set();
      const unknownNames = new Set();
      for (const line of lines) {
        if (line.startsWith('EXE ')) {
          const normal = normalizeExePath(line.slice(4));
          if (normal) paths.add(normal);
        } else if (line.startsWith('UNK ')) {
          unknownNames.add(line.slice(4).toLowerCase());
        }
      }
      resolve({ paths, unknownNames });
    });
  });
}

/* ---------------- firewall app picker: running programs ---------------- */

/* The firewall list does not depend on the Live traffic table: a program is
   listed while it runs, even when a local proxy carries its traffic and the
   collector cannot attribute bytes to it (Chrome and Firefox with a system
   proxy are the common case). Paths come from the process itself or from
   Win32_Process; MainWindowHandle marks the process with a main window. */
let processAppsCache = { at: 0, apps: [] };
let processAppsPending = null;
const PROCESS_APPS_CACHE_MS = 2500;

function processListScript() {
  return [
    `$ErrorActionPreference = 'Stop'`,
    `try {`,
    `  $paths = @{}`,
    `  try { $ErrorActionPreference = 'SilentlyContinue'; $cim = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue); $ErrorActionPreference = 'Stop'; foreach ($c in $cim) { if ($c.ExecutablePath) { $paths[[int]$c.ProcessId] = [string]$c.ExecutablePath } } } catch { }`,
    `  foreach ($proc in @(Get-Process)) {`,
    `    $p = $null`,
    `    try { $p = $proc.Path } catch { $p = $null }`,
    `    if (-not $p) { $p = $paths[[int]$proc.Id] }`,
    `    if (-not $p) { continue }`,
    `    $win = 0`,
    `    try { if ($proc.MainWindowHandle -ne 0) { $win = 1 } } catch { $win = 0 }`,
    `    Write-Output ('PROC ' + [int]$proc.Id + '|' + $win + '|' + [string]$proc.ProcessName + '|' + [string]$p)`,
    `  }`,
    `  Write-Output 'DONE'`,
    `} catch { Write-Output ('ERR ' + $_.Exception.Message); exit 1 }`
  ].join('\n');
}

function parseProcessList(out) {
  const lines = String(out || '').split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes('DONE') || lines.some((line) => line.startsWith('ERR '))) return null;
  const rows = [];
  for (const line of lines) {
    if (!line.startsWith('PROC ')) continue;
    const parts = line.slice(5).split('|');
    if (parts.length < 4) continue;
    const pid = Number(parts[0]);
    const name = parts[2];
    const exe = parts.slice(3).join('|');
    rows.push({ pid: Number.isFinite(pid) ? pid : 0, name, exe, windowed: parts[1] === '1' });
  }
  return rows;
}

async function runningProcessApps() {
  const now = Date.now();
  if (processAppsCache.at && now - processAppsCache.at < PROCESS_APPS_CACHE_MS) {
    return { ok: true, apps: processAppsCache.apps };
  }
  if (processAppsPending) return processAppsPending;
  processAppsPending = (async () => {
    const result = await powershell(processListScript(), 15000).catch(() => ({ ok: false, out: '' }));
    const rows = result.ok ? parseProcessList(result.out) : null;
    if (!rows) return { ok: false, apps: processAppsCache.apps };
    const apps = blockGuard.mergeProcessRows(rows);
    processAppsCache = { at: Date.now(), apps };
    return { ok: true, apps };
  })();
  try {
    return await processAppsPending;
  } finally {
    processAppsPending = null;
  }
}

async function checkClosedTargets() {
  if (block.state !== 'blocked' || !block.unblockClosed || closeCheckBusy || isQuitting) return;
  closeCheckBusy = true;
  try {
    const running = await runningProcesses();
    // the query itself failed: change nothing this time
    if (!running || isQuitting) return;
    await enqueueBlockOp(async () => {
      if (block.state !== 'blocked' || !block.unblockClosed || isQuitting) return;
      const closedExes = new Set();
      for (const item of block.selected) {
        const target = normalizeExePath(longPath(item.exe));
        const imageName = path.parse(item.exe).name.toLowerCase();
        // a process with a path we cannot read may be this program: keep the rule
        if (running.paths.has(target) || running.unknownNames.has(imageName)) continue;
        closedExes.add(item.exe.toLowerCase());
      }
      if (!closedExes.size) return;
      const keep = [];
      const drop = [];
      for (const name of block.rules) {
        const target = block.selected.find((item) => ruleNameFor(longPath(item.exe)) === name);
        if (target && closedExes.has(target.exe.toLowerCase())) drop.push(name);
        else keep.push(name);
      }
      if (!drop.length) return;
      const removed = await removeRules(drop);
      if (!removed.ok) {
        // only rules confirmed gone leave the list; the state is unconfirmed now
        if (!removed.unknown) {
          block.rules = block.rules.filter((name) => removed.left.includes(name));
        }
        setBlockState('unknown', { until: 0 });
        saveBlock();
        broadcastBlock();
        return;
      }
      block.rules = keep;
      if (!block.rules.length) {
        await clearBlockNow();
        return;
      }
      saveBlock();
      broadcastBlock();
    });
  } finally {
    closeCheckBusy = false;
  }
}

function broadcastBlock() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('block', blockPayload());
}

function notifyBlockError(code, detail) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('block:error', { code: code || '', detail: detail || '' });
}

/* the shortcut tells the window at once, so the user hears it was received */
function onHotkeyPressed() {
  if (win && !win.isDestroyed()) win.webContents.send('block:hotkey');
  toggleBlock().then((result) => {
    if (!result.ok) notifyBlockError(result.code, result.detail);
  });
}

function applyHotkey() {
  globalShortcut.unregisterAll();
  if (!block.hotkeyOn || !block.hotkey) return true;
  let ok = false;
  try {
    ok = globalShortcut.register(block.hotkey, onHotkeyPressed) && globalShortcut.isRegistered(block.hotkey);
  } catch (err) {
    ok = false;
  }
  // Windows refused this combination: do not keep it in the settings
  if (!ok) block.hotkey = '';
  return ok;
}

/* Windows can drop a shortcut, for example when another program takes it
   first: put our own shortcut back as soon as it is free again */
let hotkeyCheckTimer = null;

function ensureHotkey() {
  if (!block.hotkeyOn || !block.hotkey) return;
  let registered = false;
  try {
    registered = globalShortcut.isRegistered(block.hotkey);
  } catch (err) {
    registered = false;
  }
  if (registered) return;
  try {
    globalShortcut.register(block.hotkey, onHotkeyPressed);
  } catch (err) {
    /* still taken: the next check tries again */
  }
  broadcastBlock();
}

let blockRetryTimer = null;
let blockRetryCount = 0;
let proxyRetryTimer = null;
let proxyRetryCount = 0;

function scheduleBlockTimer() {
  clearTimeout(blockTimer);
  blockTimer = null;
  if (block.state !== 'blocked' || !block.until) return;
  const wait = Math.max(0, block.until - Date.now());
  blockTimer = setTimeout(runBlockTimer, Math.min(wait, 2147483647));
}

/* one retry timer only: a busy or failed reconnect waits a moment and asks
   Windows again; two reconnect operations never run at the same time */
function scheduleBlockRetry() {
  if (blockRetryTimer || block.state !== 'blocked' || !block.until || isQuitting) return;
  const delay = Math.min(5000, 1000 * 2 ** Math.min(blockRetryCount, 3));
  blockRetryCount += 1;
  blockRetryTimer = setTimeout(async () => {
    blockRetryTimer = null;
    if (block.state !== 'blocked' || !block.until || isQuitting) return;
    if (Date.now() < block.until) {
      scheduleBlockTimer();
      return;
    }
    await runBlockTimer();
  }, delay);
}

async function runBlockTimer() {
  blockTimer = null;
  if (block.state !== 'blocked' || !block.until || isQuitting) return;
  if (Date.now() < block.until) {
    scheduleBlockTimer();
    return;
  }
  let result;
  try {
    result = await enqueueBlockOp(async () => {
      if (isQuitting) return { ok: false, code: 'busy', state: blockPayload() };
      if (block.state !== 'blocked' || !block.until) return { ok: true, state: blockPayload() };
      if (Date.now() < block.until) {
        scheduleBlockTimer();
        return { ok: true, state: blockPayload() };
      }
      return clearBlockNow({ fromTimer: true });
    });
  } catch (err) {
    result = { ok: false, code: 'firewall', detail: err && err.message ? err.message : '' };
  }
  if (result && result.ok) {
    blockRetryCount = 0;
    return;
  }
  if (isQuitting) return;
  // the cut stays on until Windows confirms the rules are gone
  notifyBlockError(result && result.code ? result.code : 'firewall', result && result.detail);
  scheduleBlockRetry();
}

/* a proxy that could not be put back waits for another turn, one at a time */
function scheduleProxyRetry() {
  const pending = block.proxyOff || Boolean(readProxyJournal());
  if (proxyRetryTimer || !pending || block.state === 'blocked' || isQuitting) return;
  const delay = Math.min(5000, 1000 * 2 ** Math.min(proxyRetryCount, 3));
  proxyRetryCount += 1;
  proxyRetryTimer = setTimeout(async () => {
    proxyRetryTimer = null;
    if (isQuitting || block.state === 'blocked') return;
    if (!block.proxyOff && !readProxyJournal()) return;
    let ok = false;
    try {
      ok = await enqueueBlockOp(async () => {
        if (isQuitting || block.state === 'blocked') return false;
        return restoreProxy();
      });
    } catch (err) {
      ok = false;
    }
    if (ok) {
      proxyRetryCount = 0;
      saveBlock();
      broadcastBlock();
    } else {
      scheduleProxyRetry();
    }
  }, delay);
}

function applyBlock(options = {}) {
  return enqueueBlockOp(async () => {
    if (isQuitting) return { ok: false, code: 'busy', state: blockPayload() };
    if (block.state === 'blocked') return { ok: true, state: blockPayload() };
    const targets = block.selected.filter((item) => item && item.exe);
    if (!targets.length) return { ok: false, code: 'empty', state: blockPayload() };
    return addRulesAndBlock(targets, options);
  });
}

async function addRulesAndBlock(targets, options) {
  if (isQuitting) return { ok: false, code: 'busy', state: blockPayload() };
  // a saved file or a forged request can never send a protected program to Windows
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || '';
  for (const item of targets) {
    const check = blockGuard.validateExecutable(longPath(item.exe), { systemRoot, requireFile: false });
    if (!check.ok) {
      return {
        ok: false,
        code: check.protected ? 'protected' : 'invalid',
        detail: item.name || path.basename(String(item.exe || '')),
        state: blockPayload()
      };
    }
  }
  isAdmin = await checkAdmin();
  if (!isAdmin) {
    broadcastBlock();
    return { ok: false, code: 'admin', state: blockPayload() };
  }

  clearTimeout(proxyRetryTimer);
  proxyRetryTimer = null;

  const wasUnknown = block.state === 'unknown';
  const old = await removeRules(block.rules);
  if (!old.ok) {
    // old rules are still active or Windows could not confirm: keep the names
    // so a later check tries again, and never claim the cut is confirmed
    block.rules = old.left && old.left.length ? old.left : block.rules;
    setBlockState('unknown', { until: 0 });
    saveBlock();
    broadcastBlock();
    return {
      ok: false,
      code: 'firewall',
      detail: old.left && old.left.length ? old.left.join(', ') : 'verify failed',
      state: blockPayload()
    };
  }
  block.rules = [];
  if (wasUnknown) {
    // the unknown state can come from a failed purge with an empty name list:
    // check all our rules once before adding new ones
    const purged = await purgeRules();
    if (!purged.ok) {
      const left = purged.left || [];
      if (left.length) block.rules = left;
      setBlockState('unknown', { until: 0 });
      saveBlock();
      broadcastBlock();
      return {
        ok: false,
        code: 'firewall',
        detail: left.length ? left.join(', ') : 'verify failed',
        state: blockPayload()
      };
    }
  }
  const failed = [];
  const attempted = [];
  for (const item of targets) {
    if (isQuitting) {
      failed.push({ label: item.name || path.basename(item.exe), name: '' });
      break;
    }
    const result = await addRule(item.exe);
    attempted.push(result.name);
    if (result.ok) block.rules.push(result.name);
    else failed.push({ label: item.name || path.basename(item.exe), name: result.name });
  }

  // a local proxy carries the traffic of the chosen programs, so it goes off
  // while the cut is on: the programs then go direct and the rule stops them
  if (!failed.length) {
    const proxy = await readSystemProxy();
    if (proxy.ok && proxy.enabled && isLoopbackProxy(proxy.server)) {
      // journal before the registry change, so a crash keeps a recoverable mark
      writeProxyJournal({ off: true, at: Date.now() });
      const off = await setSystemProxy(false).catch(() => ({ ok: false, unknown: true }));
      if (off.ok) {
        block.proxyOff = true;
        proxyUnknown = false;
      } else if (off.unknown) {
        // the command may have changed it: keep the marker and try again later
        block.proxyOff = true;
        proxyUnknown = true;
      } else {
        // the read-back showed the proxy still on: nothing is pending
        block.proxyOff = false;
        proxyUnknown = false;
        clearProxyJournal();
      }
    }
  }

  if (failed.length) {
    // a failed or timed-out rule can still leave something behind: clean every
    // name that was tried, then ask Windows what is left
    const allNames = Array.from(new Set([...attempted, ...block.rules]));
    const cleanup = await removeRules(allNames);
    if (cleanup.ok) {
      block.rules = [];
      setBlockState('unblocked', { until: 0 });
    } else {
      // rules are still there or cannot be checked: never report Connected
      block.rules = cleanup.unknown ? allNames : cleanup.left;
      setBlockState('unknown', { until: 0 });
      clearTimeout(blockTimer);
      blockTimer = null;
    }
    saveBlock();
    broadcastBlock();
    return { ok: false, code: 'firewall', detail: failed.map((item) => item.label).join('، '), state: blockPayload() };
  }
  clearTimeout(blockRetryTimer);
  blockRetryTimer = null;
  blockRetryCount = 0;

  // the timer button passes its own duration, so the cut ends on time even
  // when the timer checkbox was off
  const seconds = Number(options.seconds) > 0 ? Math.round(Number(options.seconds)) : block.timerOn ? block.timerSeconds : 0;
  setBlockState('blocked', { until: seconds > 0 ? Date.now() + seconds * 1000 : 0 });
  scheduleBlockTimer();
  saveBlock();
  broadcastBlock();
  return { ok: true, state: blockPayload() };
}

async function clearBlockNow(options = {}) {
  clearTimeout(blockTimer);
  blockTimer = null;
  const removed = await removeRules(block.rules);
  if (!removed.ok) {
    // some rules are still active or Windows could not confirm: keep the
    // cut and proxy state until a later check succeeds
    if (!removed.unknown) block.rules = removed.left;
    setBlockState('unknown', { until: options.fromTimer ? 0 : block.until });
    if (!options.fromTimer && block.until) scheduleBlockTimer();
    saveBlock();
    broadcastBlock();
    return {
      ok: false,
      code: 'firewall',
      detail: removed.unknown ? 'verify failed' : removed.left.join(', '),
      state: blockPayload()
    };
  }
  block.rules = [];
  let proxyOk = true;
  try {
    proxyOk = await restoreProxy();
  } catch (err) {
    proxyOk = false;
    proxyUnknown = true;
  }
  setBlockState('unblocked', { until: 0 });
  clearTimeout(blockRetryTimer);
  blockRetryTimer = null;
  blockRetryCount = 0;
  saveBlock();
  broadcastBlock();
  if (!proxyOk) scheduleProxyRetry();
  return { ok: true, state: blockPayload() };
}

function clearBlock(options = {}) {
  return enqueueBlockOp(async () => {
    if (isQuitting) return { ok: false, code: 'busy', state: blockPayload() };
    return clearBlockNow(options);
  });
}

async function toggleBlock() {
  return enqueueBlockOp(async () => {
    if (isQuitting) return { ok: false, code: 'busy', state: blockPayload() };
    if (block.state === 'blocked') return clearBlockNow();
    if (block.state === 'unknown') {
      // find the real firewall state first, and never guess
      if (block.rules.length) {
        const check = await existingRules(block.rules);
        if (check === null) {
          setBlockState('unknown', { until: 0 });
          saveBlock();
          broadcastBlock();
          return { ok: false, code: 'firewall', detail: 'verify failed', state: blockPayload() };
        }
        if (check.size) {
          block.rules = Array.from(check);
          const cleared = await clearBlockNow();
          if (!cleared.ok) return cleared;
        } else {
          block.rules = [];
          setBlockState('unblocked', { until: 0 });
          saveBlock();
          broadcastBlock();
        }
      } else {
        // no saved name: verify and remove every rule with our prefix
        const purged = await purgeRules();
        if (!purged.ok) {
          const left = purged.left || [];
          if (left.length) block.rules = left;
          setBlockState('unknown', { until: 0 });
          saveBlock();
          broadcastBlock();
          return {
            ok: false,
            code: 'firewall',
            detail: left.length ? left.join(', ') : 'verify failed',
            state: blockPayload()
          };
        }
        block.rules = [];
        setBlockState('unblocked', { until: 0 });
        saveBlock();
        broadcastBlock();
      }
    }
    const targets = block.selected.filter((item) => item && item.exe);
    if (!targets.length) return { ok: false, code: 'empty', state: blockPayload() };
    return addRulesAndBlock(targets, {});
  });
}

/* the timer button: cut the internet now and reconnect when the time is over */
function startTimedBlock() {
  return enqueueBlockOp(async () => {
    if (isQuitting) return { ok: false, code: 'busy', state: blockPayload() };
    const seconds = Math.min(86400, Math.max(5, Math.round(Number(block.timerSeconds) || 0)));
    block.timerSeconds = seconds;
    if (block.state === 'blocked') {
      block.until = Date.now() + seconds * 1000;
      scheduleBlockTimer();
      saveBlock();
      broadcastBlock();
      return { ok: true, state: blockPayload() };
    }
    const targets = block.selected.filter((item) => item && item.exe);
    if (!targets.length) return { ok: false, code: 'empty', state: blockPayload() };
    return addRulesAndBlock(targets, { seconds });
  });
}

/* ---------------- data validation and safe files ---------------- */

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeNonNegative(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(value, Number.MAX_SAFE_INTEGER);
}

function normalizeExeIdentity(exePath) {
  const raw = typeof exePath === 'string' ? exePath.trim().replace(/^"|"$/g, '') : '';
  if (!raw || raw.length > 1024 || raw.includes('\0')) return '';
  let normalized;
  try {
    normalized = path.win32.normalize(raw);
  } catch (err) {
    return '';
  }
  if (!path.win32.isAbsolute(normalized)) return '';
  return normalized.replace(/\//g, '\\');
}

function exeIdentityKey(exePath) {
  const norm = normalizeExeIdentity(exePath);
  return norm ? `exe:${norm.toLowerCase()}` : '';
}

function appIdentityKey(entry) {
  const exeKey = entry ? exeIdentityKey(entry.exe) : '';
  if (exeKey) return exeKey;
  const name = String((entry && entry.name) || '').trim().toLowerCase().slice(0, 260);
  return `name:${name || 'unknown'}`;
}

function isValidDayKey(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [year, month, day] = key.split('-').map(Number);
  if (year < 2000 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function shiftDayKey(offsetDays) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + offsetDays);
  return dayKey(date);
}

function validateSettingsData(parsed) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'settings is not an object' };
  if (parsed.schema !== undefined && (!Number.isInteger(parsed.schema) || parsed.schema > CURRENT_SCHEMAS.settings)) {
    return { ok: false, reason: 'unsupported settings schema' };
  }
  let changed = parsed.schema !== CURRENT_SCHEMAS.settings;
  const value = { ...DEFAULT_SETTINGS };
  if (typeof parsed.pingHost === 'string' && PING_HOST_RE.test(parsed.pingHost)) value.pingHost = parsed.pingHost;
  else if (parsed.pingHost !== undefined) changed = true;
  if (parsed.theme === 'teal' || parsed.theme === 'rose') value.theme = parsed.theme;
  else if (parsed.theme !== undefined) changed = true;
  if (parsed.language === 'fa' || parsed.language === 'en') {
    value.language = parsed.language;
    // Existing settings from older versions already have a valid language.
    // They are treated as chosen; a missing/invalid language needs the first-run prompt.
    value.languageChosen = parsed.languageChosen !== false;
    if (parsed.languageChosen !== value.languageChosen) changed = true;
  } else {
    value.languageChosen = false;
    if (parsed.language !== undefined) changed = true;
    if (parsed.languageChosen !== undefined) changed = true;
  }
  for (const key of ['autoStart', 'startHidden', 'pauseHidden']) {
    if (typeof parsed[key] === 'boolean') value[key] = parsed[key];
    else if (parsed[key] !== undefined) changed = true;
  }
  if (parsed.historyDays === undefined) {
    /* use the safe default */
  } else if (Number.isInteger(parsed.historyDays) && parsed.historyDays >= 0 && parsed.historyDays <= MAX_HISTORY_DAYS_SETTING) {
    value.historyDays = parsed.historyDays;
  } else {
    changed = true;
  }
  return { ok: true, value: { schema: CURRENT_SCHEMAS.settings, ...value }, changed };
}

function validateBlockData(parsed) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'block is not an object' };
  if (parsed.schema !== undefined && (!Number.isInteger(parsed.schema) || parsed.schema > CURRENT_SCHEMAS.block)) {
    return { ok: false, reason: 'unsupported block schema' };
  }
  let changed = parsed.schema !== CURRENT_SCHEMAS.block;
  const selected = [];
  const seen = new Set();
  if (Array.isArray(parsed.selected)) {
    for (const item of parsed.selected) {
      if (!isPlainObject(item)) {
        changed = true;
        continue;
      }
      const rawExe = typeof item.exe === 'string' ? item.exe.trim().replace(/^"|"$/g, '') : '';
      // protected system processes and bad paths never enter the saved list
      const check = blockGuard.validateExecutable(rawExe, { systemRoot: process.env.SystemRoot || process.env.WINDIR || '', requireFile: false });
      if (!check.ok) {
        changed = true;
        continue;
      }
      const key = check.exe.toLowerCase();
      if (seen.has(key)) {
        changed = true;
        continue;
      }
      seen.add(key);
      if (check.exe !== item.exe) changed = true;
      let name = typeof item.name === 'string' ? item.name.trim().slice(0, 200) : '';
      if (!name) {
        name = path.win32.basename(check.exe) || 'app';
        if (item.name !== undefined && item.name !== '') changed = true;
      }
      selected.push({ exe: check.exe, name });
    }
    if (selected.length !== parsed.selected.length) changed = true;
  } else if (parsed.selected !== undefined) {
    changed = true;
  }
  let hotkey = '';
  if (typeof parsed.hotkey === 'string') hotkey = parsed.hotkey.slice(0, 64);
  else if (parsed.hotkey !== undefined) changed = true;
  const readBool = (key) => {
    if (typeof parsed[key] === 'boolean') return parsed[key];
    if (parsed[key] !== undefined) changed = true;
    return false;
  };
  const hotkeyOn = readBool('hotkeyOn');
  const timerOn = readBool('timerOn');
  const proxyOff = readBool('proxyOff');
  const unblockClosed = readBool('unblockClosed');
  let timerSeconds = 300;
  if (parsed.timerSeconds !== undefined) {
    const seconds = Number(parsed.timerSeconds);
    if (Number.isFinite(seconds)) {
      timerSeconds = Math.min(86400, Math.max(5, Math.round(seconds)));
      if (timerSeconds !== parsed.timerSeconds) changed = true;
    } else {
      changed = true;
    }
  }
  const rules = [];
  if (Array.isArray(parsed.rules)) {
    for (const name of parsed.rules) {
      if (typeof name === 'string' && /^(NetPulse|NetWatch)-[A-Za-z0-9._-]{1,160}$/.test(name)) rules.push(name);
      else changed = true;
    }
    if (rules.length !== parsed.rules.length) changed = true;
  } else if (parsed.rules !== undefined) {
    changed = true;
  }
  const state = normalizeBlockState(parsed.state, rules);
  if (state !== parsed.state) changed = true;
  return {
    ok: true,
    value: { schema: CURRENT_SCHEMAS.block, selected, hotkey, hotkeyOn, timerOn, timerSeconds, rules, proxyOff, unblockClosed, state },
    changed
  };
}

function validateProxyJournalData(parsed) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'journal is not an object' };
  if (parsed.schema !== undefined && (!Number.isInteger(parsed.schema) || parsed.schema > CURRENT_SCHEMAS.journal)) {
    return { ok: false, reason: 'unsupported journal schema' };
  }
  if (typeof parsed.off !== 'boolean') return { ok: false, reason: 'journal off is not boolean' };
  const value = { schema: CURRENT_SCHEMAS.journal, off: parsed.off };
  if (typeof parsed.at === 'number' && Number.isFinite(parsed.at) && parsed.at >= 0) value.at = parsed.at;
  if (typeof parsed.clearedAt === 'number' && Number.isFinite(parsed.clearedAt) && parsed.clearedAt >= 0) value.clearedAt = parsed.clearedAt;
  return { ok: true, value, changed: parsed.schema !== CURRENT_SCHEMAS.journal };
}

function readAppUsageEntry(key, raw, markChanged) {
  if (!isPlainObject(raw)) {
    markChanged();
    return null;
  }
  let exe = '';
  if (typeof raw.exe === 'string' && raw.exe.trim()) {
    const rawExe = raw.exe.trim().replace(/^"|"$/g, '').slice(0, 1024);
    if (normalizeExeIdentity(rawExe)) exe = rawExe;
    else markChanged();
  } else if (raw.exe !== undefined && raw.exe !== '') {
    markChanged();
  }
  if (!exe && typeof key === 'string' && key.startsWith('exe:')) {
    const fromKey = key.slice(4);
    if (normalizeExeIdentity(fromKey)) {
      exe = fromKey;
      markChanged();
    }
  }
  let name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 260) : '';
  if (!name) {
    markChanged();
    if (typeof key === 'string' && key.startsWith('name:')) name = key.slice(5).slice(0, 260) || 'unknown';
    else if (exe) name = path.win32.basename(exe) || 'unknown';
    else if (typeof key === 'string' && key.startsWith('exe:')) name = path.win32.basename(key.slice(4)) || 'unknown';
    else if (typeof key === 'string' && key) name = key.slice(0, 260);
    else name = 'unknown';
  }
  const inBytes = safeNonNegative(raw.in);
  const outBytes = safeNonNegative(raw.out);
  if (inBytes !== raw.in || outBytes !== raw.out) markChanged();
  const identity = exe ? exeIdentityKey(exe) : `name:${name.toLowerCase()}`;
  const hasNewKey = typeof key === 'string' && (key.startsWith('exe:') || key.startsWith('name:'));
  if (hasNewKey && key.toLowerCase() !== identity) markChanged();
  if (!hasNewKey) markChanged();
  return { identity, entry: { name, exe, in: inBytes, out: outBytes } };
}

function mergeAppUsage(target, id, entry) {
  const existing = target[id];
  if (!existing) {
    target[id] = { ...entry };
    return;
  }
  existing.in += entry.in;
  existing.out += entry.out;
  if (!existing.exe && entry.exe) existing.exe = entry.exe;
  if (!existing.name && entry.name) existing.name = entry.name;
}

function validateHistoryData(parsed) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'history is not an object' };
  if (parsed.schema !== undefined && (!Number.isInteger(parsed.schema) || parsed.schema > CURRENT_SCHEMAS.history)) {
    return { ok: false, reason: 'unsupported history schema' };
  }
  if (!isPlainObject(parsed.days)) return { ok: false, reason: 'history days is not an object' };
  let changed = parsed.schema !== CURRENT_SCHEMAS.history;
  const mark = () => {
    changed = true;
  };
  const days = {};
  for (const date of Object.keys(parsed.days)) {
    const rawDay = parsed.days[date];
    if (!isValidDayKey(date) || !isPlainObject(rawDay)) {
      changed = true;
      continue;
    }
    const day = {
      in: safeNonNegative(rawDay.in),
      out: safeNonNegative(rawDay.out),
      hours: [],
      apps: {}
    };
    if (day.in !== rawDay.in || day.out !== rawDay.out) changed = true;
    if (Array.isArray(rawDay.hours) && rawDay.hours.length === 24) {
      for (let i = 0; i < 24; i += 1) {
        const hour = rawDay.hours[i];
        if (isPlainObject(hour)) {
          const hourIn = safeNonNegative(hour.in);
          const hourOut = safeNonNegative(hour.out);
          if (hourIn !== hour.in || hourOut !== hour.out) changed = true;
          day.hours.push({ in: hourIn, out: hourOut });
        } else {
          changed = true;
          day.hours.push({ in: 0, out: 0 });
        }
      }
    } else {
      changed = true;
      day.hours = Array.from({ length: 24 }, () => ({ in: 0, out: 0 }));
    }
    if (isPlainObject(rawDay.apps)) {
      for (const key of Object.keys(rawDay.apps)) {
        const parsedEntry = readAppUsageEntry(key, rawDay.apps[key], mark);
        if (parsedEntry) mergeAppUsage(day.apps, parsedEntry.identity, parsedEntry.entry);
      }
    } else if (rawDay.apps !== undefined) {
      changed = true;
    }
    days[date] = day;
  }
  return { ok: true, value: { schema: CURRENT_SCHEMAS.history, days }, changed };
}

function validateTotalsData(parsed) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'totals is not an object' };
  if (parsed.schema !== undefined && (!Number.isInteger(parsed.schema) || parsed.schema > CURRENT_SCHEMAS.totals)) {
    return { ok: false, reason: 'unsupported totals schema' };
  }
  if (!isPlainObject(parsed.apps)) return { ok: false, reason: 'totals apps is not an object' };
  let changed = parsed.schema !== CURRENT_SCHEMAS.totals;
  const mark = () => {
    changed = true;
  };
  const apps = {};
  for (const key of Object.keys(parsed.apps)) {
    const parsedEntry = readAppUsageEntry(key, parsed.apps[key], mark);
    if (parsedEntry) mergeAppUsage(apps, parsedEntry.identity, parsedEntry.entry);
  }
  return { ok: true, value: { schema: CURRENT_SCHEMAS.totals, apps }, changed };
}

function validateSessionData(parsed) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'session is not an object' };
  if (parsed.schema !== undefined && (!Number.isInteger(parsed.schema) || parsed.schema > CURRENT_SCHEMAS.session)) {
    return { ok: false, reason: 'unsupported session schema' };
  }
  if (typeof parsed.bootTimeMs !== 'number' || !Number.isFinite(parsed.bootTimeMs) || parsed.bootTimeMs <= 0) {
    return { ok: false, reason: 'session boot time is not valid' };
  }
  if (!isPlainObject(parsed.apps)) return { ok: false, reason: 'session apps is not an object' };
  let changed = parsed.schema !== CURRENT_SCHEMAS.session;
  const mark = () => {
    changed = true;
  };
  const sessionIn = safeNonNegative(parsed.in);
  const sessionOut = safeNonNegative(parsed.out);
  if (sessionIn !== parsed.in || sessionOut !== parsed.out) changed = true;
  const apps = {};
  for (const key of Object.keys(parsed.apps)) {
    const parsedEntry = readAppUsageEntry(key, parsed.apps[key], mark);
    if (parsedEntry) mergeAppUsage(apps, parsedEntry.identity, parsedEntry.entry);
  }
  const runs = {};
  if (isPlainObject(parsed.runs)) {
    let count = 0;
    for (const key of Object.keys(parsed.runs)) {
      if (count >= MAX_SESSION_RUNS || typeof key !== 'string' || key.length > 100 || !/^\d+:[0-9.eE+-]+$/.test(key)) {
        changed = true;
        continue;
      }
      const raw = parsed.runs[key];
      if (!isPlainObject(raw)) {
        changed = true;
        continue;
      }
      const rx = safeNonNegative(raw.rx);
      const tx = safeNonNegative(raw.tx);
      if (rx !== raw.rx || tx !== raw.tx) changed = true;
      runs[key] = { rx, tx };
      count += 1;
    }
  } else if (parsed.runs !== undefined) {
    changed = true;
  }
  return {
    ok: true,
    value: {
      schema: CURRENT_SCHEMAS.session,
      bootTimeMs: parsed.bootTimeMs,
      in: sessionIn,
      out: sessionOut,
      apps,
      runs
    },
    changed
  };
}

function validateIconsData(parsed) {
  if (!isPlainObject(parsed)) return { ok: false, reason: 'icons file is not an object' };
  if (parsed.schema !== undefined && (!Number.isInteger(parsed.schema) || parsed.schema > CURRENT_SCHEMAS.icons)) {
    return { ok: false, reason: 'unsupported icons schema' };
  }
  if (!isPlainObject(parsed.icons)) return { ok: false, reason: 'icons map is not an object' };
  let changed = parsed.schema !== CURRENT_SCHEMAS.icons;
  const icons = {};
  for (const rawKey of Object.keys(parsed.icons)) {
    const raw = parsed.icons[rawKey];
    const norm = normalizeExeIdentity(rawKey);
    if (!norm || !/\.(exe|com)$/i.test(norm)) {
      changed = true;
      continue;
    }
    const key = norm.toLowerCase();
    if (key !== rawKey) changed = true;
    if (!isPlainObject(raw)) {
      changed = true;
      continue;
    }
    const stamp = typeof raw.stamp === 'string' ? raw.stamp.slice(0, 120) : '';
    if (!stamp) {
      changed = true;
      continue;
    }
    const url = typeof raw.url === 'string' ? raw.url : '';
    if (url && (!url.startsWith('data:image/') || Buffer.byteLength(url, 'utf8') > MAX_ICON_URL_BYTES)) {
      changed = true;
      continue;
    }
    if (url !== raw.url) changed = true;
    if (icons[key]) changed = true;
    icons[key] = { stamp, url };
  }
  return { ok: true, value: { schema: CURRENT_SCHEMAS.icons, icons }, changed };
}

function dataLogPath() {
  return path.join(app.getPath('userData'), 'logs', 'data.log');
}

function logDataEvent(message) {
  try {
    const clean = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (!clean) return;
    const file = dataLogPath();
    const line = `${new Date().toISOString()} ${clean}\n`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch (err) {
      size = 0;
    }
    if (size + Buffer.byteLength(line, 'utf8') > DATA_LOG_MAX) {
      const old = `${file}.1`;
      try {
        if (fs.existsSync(old)) fs.unlinkSync(old);
      } catch (err) {
        /* old log is extra */
      }
      try {
        fs.renameSync(file, old);
      } catch (err) {
        try {
          fs.writeFileSync(file, '');
        } catch (err2) {
          /* logging must never stop the app */
        }
      }
    }
    fs.appendFileSync(file, line, 'utf8');
  } catch (err) {
    /* logging must never stop the app */
  }
}

function noteDataIssue(level, file, detail) {
  const cleanFile = String(file || 'data.json').slice(0, 120);
  const cleanDetail = String(detail || '').slice(0, 200);
  const duplicate = dataIssues.some((item) => item.level === level && item.file === cleanFile && item.detail === cleanDetail);
  if (duplicate) return;
  dataIssues.push({ level, file: cleanFile, detail: cleanDetail, at: Date.now() });
  if (dataIssues.length > 20) dataIssues.shift();
  logDataEvent(`${level} ${cleanFile} ${cleanDetail}`);
  console.error('[data]', level, cleanFile, cleanDetail);
}

function backupDirPath() {
  return path.join(app.getPath('userData'), 'backups');
}

function safeFileLabel(label) {
  return String(label || 'data.json').replace(/[^A-Za-z0-9._-]/g, '_');
}

/* Keep a broken file inside backups/ before it is replaced or removed from the
   active path. The active corrupt file is never silently rewritten. */
function preserveCorruptFile(file, label, role, move) {
  try {
    if (!fs.existsSync(file)) return null;
    const dir = backupDirPath();
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `corrupt-${stamp}-${safeFileLabel(label)}-${role}.json`;
    const dest = path.join(dir, name);
    if (move) {
      try {
        fs.renameSync(file, dest);
      } catch (err) {
        fs.copyFileSync(file, dest);
        try {
          fs.unlinkSync(file);
        } catch (err2) {
          /* the copy is safe */
        }
      }
    } else {
      fs.copyFileSync(file, dest);
    }
    return dest;
  } catch (err) {
    return null;
  }
}

function atomicWriteJsonDirect(file, data) {
  const text = JSON.stringify(data);
  if (typeof text !== 'string') throw new Error('cannot serialize data');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return Buffer.byteLength(text, 'utf8');
}

/* Write to a temp file and swap it in. A crash or a power cut leaves the
   previous file whole. The last good copy stays next to it as .bak. */
function writeJsonSafe(file, data) {
  const text = JSON.stringify(data);
  if (typeof text !== 'string') throw new Error('cannot serialize data');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, `${file}.bak`);
    } catch (err) {
      /* the backup is extra: the new file still goes in */
    }
  }
  fs.renameSync(tmp, file);
  return Buffer.byteLength(text, 'utf8');
}

function readFileJsonCandidate(file, maxBytes) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { ok: false, reason: 'not a file' };
    if (stat.size > maxBytes) return { ok: false, reason: `too large (${stat.size} bytes)` };
    const text = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(text);
    return { ok: true, value: parsed, size: stat.size };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, missing: true, reason: 'missing' };
    return { ok: false, reason: err && err.message ? err.message : 'unreadable' };
  }
}

function runValidator(validator, raw) {
  try {
    return validator(raw);
  } catch (err) {
    return { ok: false, reason: err && err.message ? err.message : 'validator error' };
  }
}

function readValidatedJsonFile(file, spec) {
  const candidate = readFileJsonCandidate(file, spec.maxBytes);
  if (!candidate.ok) return null;
  const checked = runValidator(spec.validator, candidate.value);
  if (!checked || !checked.ok) return null;
  return { value: checked.value, changed: Boolean(checked.changed) };
}

function loadValidatedData(file, options) {
  const label = options.label || path.basename(file);
  const maxBytes = Number(options.maxBytes) || MAX_HISTORY_READ_BYTES;
  const validator = options.validator;
  const main = readFileJsonCandidate(file, maxBytes);
  let mainReason = '';
  let mainValue = null;
  let mainChanged = false;
  if (main.ok) {
    const checked = runValidator(validator, main.value);
    if (checked && checked.ok) {
      mainValue = checked.value;
      mainChanged = Boolean(checked.changed);
    } else {
      mainReason = (checked && checked.reason) || 'invalid structure';
    }
  } else {
    mainReason = main.reason || 'unreadable';
  }
  if (main.ok && mainValue) {
    return { ok: true, value: mainValue, source: 'main', changed: mainChanged, existed: true };
  }
  const backup = readFileJsonCandidate(`${file}.bak`, maxBytes);
  let backupReason = '';
  let backupValue = null;
  let backupChanged = false;
  if (backup.ok) {
    const checked = runValidator(validator, backup.value);
    if (checked && checked.ok) {
      backupValue = checked.value;
      backupChanged = Boolean(checked.changed);
    } else {
      backupReason = (checked && checked.reason) || 'invalid structure';
    }
  } else {
    backupReason = backup.reason || 'unreadable';
  }
  const existed = !main.missing || !backup.missing;
  if (backup.ok && backupValue) {
    preserveCorruptFile(file, label, 'main', false);
    let restored = true;
    try {
      atomicWriteJsonDirect(file, backupValue);
    } catch (err) {
      restored = false;
      noteDataIssue('invalid', label, `restore failed: ${err.message}`);
    }
    noteDataIssue('recovered', label, `main invalid (${mainReason}); backup used${restored ? '' : ' (restore pending)'}`);
    return { ok: true, value: backupValue, source: 'backup', changed: backupChanged, existed: true, recovered: true };
  }
  if (existed) {
    const mainSaved = preserveCorruptFile(file, label, 'main', true);
    const backupSaved = preserveCorruptFile(`${file}.bak`, label, 'backup', true);
    const where = [mainSaved, backupSaved].filter(Boolean).map((item) => path.basename(item)).join(', ');
    noteDataIssue('invalid', label, `main invalid (${mainReason}); backup invalid (${backupReason})${where ? `; saved to backups/${where}` : ''}`);
    return { ok: false, value: null, source: 'invalid', existed: true };
  }
  return { ok: true, value: null, source: 'missing', existed: false };
}

/* ---------------- NetWatch -> NetPulse migration ---------------- */

const MIGRATION_SPECS = [
  { name: 'settings.json', maxBytes: MAX_SETTINGS_READ_BYTES, validator: validateSettingsData, merge: 'keep' },
  { name: 'block.json', maxBytes: MAX_BLOCK_READ_BYTES, validator: validateBlockData, merge: 'keep' },
  { name: 'history.json', maxBytes: MAX_HISTORY_READ_BYTES, validator: validateHistoryData, merge: 'history' },
  { name: 'totals.json', maxBytes: MAX_TOTALS_READ_BYTES, validator: validateTotalsData, merge: 'totals' },
  { name: 'icons.json', maxBytes: MAX_ICONS_READ_BYTES, validator: validateIconsData, merge: 'icons' },
  { name: 'proxy-journal.json', maxBytes: MAX_JOURNAL_READ_BYTES, validator: validateProxyJournalData, merge: 'keep' }
];

/* NetWatch files stay untouched. Only validated data is copied into the new
   folder; existing valid destination data is kept and missing pieces merge in. */
function migrateUserData() {
  const target = app.getPath('userData');
  const old = path.join(path.dirname(target), 'NetWatch');
  if (old.toLowerCase() === target.toLowerCase()) return;
  if (!fs.existsSync(old)) return;
  let changedFiles = 0;
  let failed = false;
  for (const spec of MIGRATION_SPECS) {
    try {
      const from = path.join(old, spec.name);
      const to = path.join(target, spec.name);
      const fromMain = readValidatedJsonFile(from, spec);
      const fromBackup = fromMain ? null : readValidatedJsonFile(`${from}.bak`, spec);
      const oldData = fromMain || fromBackup;
      if (!oldData || !oldData.value) continue;
      const toMainExists = fs.existsSync(to);
      const toBackupExists = fs.existsSync(`${to}.bak`);
      if (!toMainExists && !toBackupExists) {
        fs.mkdirSync(target, { recursive: true });
        atomicWriteJsonDirect(to, oldData.value);
        const check = readValidatedJsonFile(to, spec);
        if (!check || !check.value) throw new Error('verification after copy failed');
        changedFiles += 1;
        logDataEvent(`migrated ${spec.name} from NetWatch`);
        continue;
      }
      const destMain = toMainExists ? readValidatedJsonFile(to, spec) : null;
      const destBackup = toBackupExists ? readValidatedJsonFile(`${to}.bak`, spec) : null;
      if (!destMain && !destBackup) {
        preserveCorruptFile(to, spec.name, 'dest-main', true);
        preserveCorruptFile(`${to}.bak`, spec.name, 'dest-backup', true);
        atomicWriteJsonDirect(to, oldData.value);
        const check = readValidatedJsonFile(to, spec);
        if (!check || !check.value) throw new Error('verification after replace failed');
        changedFiles += 1;
        logDataEvent(`replaced corrupt ${spec.name} with valid NetWatch data`);
        continue;
      }
      if (spec.merge === 'keep') continue;
      if (!destMain) continue;
      const merged = JSON.parse(JSON.stringify(destMain.value));
      let mergedChanged = false;
      if (spec.merge === 'history') {
        if (!isPlainObject(merged.days)) merged.days = {};
        for (const date of Object.keys(oldData.value.days)) {
          if (!Object.prototype.hasOwnProperty.call(merged.days, date)) {
            merged.days[date] = oldData.value.days[date];
            mergedChanged = true;
          } else {
            const destDay = merged.days[date];
            const oldDay = oldData.value.days[date];
            if (isPlainObject(oldDay.apps)) {
              if (!isPlainObject(destDay.apps)) destDay.apps = {};
              for (const id of Object.keys(oldDay.apps)) {
                if (!Object.prototype.hasOwnProperty.call(destDay.apps, id)) {
                  destDay.apps[id] = oldDay.apps[id];
                  mergedChanged = true;
                }
              }
            }
          }
        }
      } else if (spec.merge === 'totals') {
        if (!isPlainObject(merged.apps)) merged.apps = {};
        for (const id of Object.keys(oldData.value.apps)) {
          if (!Object.prototype.hasOwnProperty.call(merged.apps, id)) {
            merged.apps[id] = oldData.value.apps[id];
            mergedChanged = true;
          }
        }
      } else if (spec.merge === 'icons') {
        if (!isPlainObject(merged.icons)) merged.icons = {};
        for (const id of Object.keys(oldData.value.icons)) {
          if (!Object.prototype.hasOwnProperty.call(merged.icons, id)) {
            merged.icons[id] = oldData.value.icons[id];
            mergedChanged = true;
          }
        }
      }
      if (mergedChanged) {
        const checked = runValidator(spec.validator, merged);
        if (!checked || !checked.ok) throw new Error('merged data invalid');
        writeJsonSafe(to, checked.value);
        changedFiles += 1;
        logDataEvent(`merged ${spec.name} from NetWatch`);
      }
    } catch (err) {
      failed = true;
      noteDataIssue('migration', spec.name, err.message);
    }
  }
  if (changedFiles > 0) logDataEvent(`NetWatch migration finished; changed files: ${changedFiles}`);
  if (failed) logDataEvent('NetWatch migration had errors; the next start retries');
}

function historyPath() {
  return path.join(app.getPath('userData'), 'history.json');
}

function loadHistory() {
  const res = loadValidatedData(historyPath(), {
    label: 'history.json',
    maxBytes: MAX_HISTORY_READ_BYTES,
    validator: validateHistoryData
  });
  if (res.source === 'invalid' || !res.value) {
    historyBytesEstimate = 0;
    return { schema: CURRENT_SCHEMAS.history, days: {} };
  }
  const value = res.value;
  if (res.changed) {
    try {
      writeJsonSafe(historyPath(), value);
      noteDataIssue('migrated', 'history.json', 'schema upgraded to 2');
    } catch (err) {
      noteDataIssue('invalid', 'history.json', `migration save failed: ${err.message}`);
    }
  }
  historyBytesEstimate = Buffer.byteLength(JSON.stringify(value), 'utf8');
  return value;
}

function saveHistory() {
  if (!historyDirty) return;
  try {
    const bytes = writeJsonSafe(historyPath(), history);
    historyBytesEstimate = typeof bytes === 'number' ? bytes : Buffer.byteLength(JSON.stringify(history), 'utf8');
    historyDirty = false;
  } catch (err) {
    console.error('history save failed:', err.message);
  }
}

function loadTotals() {
  const res = loadValidatedData(totalsPath(), {
    label: 'totals.json',
    maxBytes: MAX_TOTALS_READ_BYTES,
    validator: validateTotalsData
  });
  if (res.source === 'invalid' || !res.value) return { schema: CURRENT_SCHEMAS.totals, apps: {} };
  const value = res.value;
  if (res.changed) {
    try {
      writeJsonSafe(totalsPath(), value);
      noteDataIssue('migrated', 'totals.json', 'schema upgraded to 2');
    } catch (err) {
      noteDataIssue('invalid', 'totals.json', `migration save failed: ${err.message}`);
    }
  }
  return value;
}

function saveTotals() {
  if (!totalsDirty) return;
  try {
    writeJsonSafe(totalsPath(), totals);
    totalsDirty = false;
  } catch (err) {
    console.error('totals save failed:', err.message);
  }
}

/* ---------------- Windows boot session usage ---------------- */

/* The live totals belong to the current Windows boot session. Closing and
   opening NetPulse in the same boot keeps them; a real Windows restart changes
   the boot time and starts a new session from zero. Daily history stays in
   history.json and is not deleted. */
function currentBootTimeMs() {
  const uptime = Number(os.uptime());
  if (!Number.isFinite(uptime) || uptime < 0) return 0;
  return Math.round(Date.now() - uptime * 1000);
}

let bootSession = { schema: CURRENT_SCHEMAS.session, bootTimeMs: 0, in: 0, out: 0, apps: {}, runs: {} };
let sessionDirty = false;

function sessionPath() {
  return path.join(app.getPath('userData'), 'session.json');
}

function emptySession(bootTimeMs) {
  return { schema: CURRENT_SCHEMAS.session, bootTimeMs, in: 0, out: 0, apps: {}, runs: {} };
}

function loadSession() {
  const currentBoot = currentBootTimeMs();
  const res = loadValidatedData(sessionPath(), {
    label: 'session.json',
    maxBytes: MAX_SESSION_READ_BYTES,
    validator: validateSessionData
  });
  if (res.source === 'invalid' || !res.value) {
    bootSession = emptySession(currentBoot);
    sessionDirty = true;
    return;
  }
  const value = res.value;
  if (currentBoot > 0 && Math.abs(value.bootTimeMs - currentBoot) > BOOT_TIME_TOLERANCE_MS) {
    logDataEvent('Windows boot changed; session counters start from zero');
    bootSession = emptySession(currentBoot);
    sessionDirty = true;
    return;
  }
  bootSession = value;
  if (!bootSession.bootTimeMs && currentBoot > 0) bootSession.bootTimeMs = currentBoot;
  if (res.changed) sessionDirty = true;
}

function saveSession() {
  if (!sessionDirty) return;
  try {
    writeJsonSafe(sessionPath(), bootSession);
    sessionDirty = false;
  } catch (err) {
    console.error('session save failed:', err.message);
  }
}

function addByteCounts(a, b) {
  return Math.min(Number.MAX_SAFE_INTEGER, safeNonNegative(a) + safeNonNegative(b));
}

function noteSessionUsage(bytesIn, bytesOut, perApp) {
  const cleanIn = safeNonNegative(bytesIn);
  const cleanOut = safeNonNegative(bytesOut);
  bootSession.in = addByteCounts(bootSession.in, cleanIn);
  bootSession.out = addByteCounts(bootSession.out, cleanOut);
  for (const item of perApp) {
    if (!item) continue;
    const identity = appIdentityKey(item);
    let entry = bootSession.apps[identity];
    if (!entry) {
      entry = bootSession.apps[identity] = {
        name: item.name || path.win32.basename(item.exe || '') || 'app',
        exe: item.exe || '',
        in: 0,
        out: 0
      };
    }
    if (item.exe && !entry.exe) entry.exe = item.exe;
    if (item.name) entry.name = item.name;
    entry.in = addByteCounts(entry.in, item.rx || 0);
    entry.out = addByteCounts(entry.out, item.tx || 0);
  }
  sessionDirty = true;
}

function pruneSessionRuns() {
  const keep = new Set();
  for (const key of apps.keys()) keep.add(key);
  for (const key of sessions.keys()) keep.add(key);
  for (const key of Object.keys(bootSession.runs)) {
    if (!keep.has(key)) delete bootSession.runs[key];
  }
  const keys = Object.keys(bootSession.runs);
  if (keys.length > MAX_SESSION_RUNS) {
    for (const key of keys.slice(0, keys.length - MAX_SESSION_RUNS)) delete bootSession.runs[key];
  }
}

/* ---------------- safe history retention and size cap ---------------- */

function scheduleHistoryMaintenance(delayMs = 1000) {
  if (historyMaintenanceTimer) return;
  historyMaintenanceTimer = setTimeout(() => {
    historyMaintenanceTimer = null;
    applyHistoryMaintenance();
  }, delayMs);
}

/* Remove old days only after a verified backup, and write the result through
   an atomic swap. Today's data is always kept; an export never runs beside it. */
function applyHistoryMaintenance() {
  if (historyMaintenanceBusy) return { ok: false, busy: true };
  if (historyExporting) {
    historyMaintenancePending = true;
    return { ok: false, busy: true, exporting: true };
  }
  historyMaintenanceBusy = true;
  try {
    const today = dayKey(new Date());
    historyLastMaintenanceDay = today;
    const beforeDates = Object.keys(history.days || {});
    const pruned = { schema: CURRENT_SCHEMAS.history, days: {} };
    const retentionDays = Number.isInteger(settings.historyDays) ? settings.historyDays : DEFAULT_HISTORY_DAYS;
    const cutoff = retentionDays > 0 ? shiftDayKey(-(retentionDays - 1)) : '';
    for (const date of Object.keys(history.days || {})) {
      if (retentionDays > 0 && date < cutoff && date !== today) continue;
      pruned.days[date] = history.days[date];
    }
    let totalBytes = Buffer.byteLength(JSON.stringify(pruned), 'utf8');
    if (totalBytes > MAX_HISTORY_FILE_BYTES) {
      const dates = Object.keys(pruned.days).sort();
      for (const date of dates) {
        if (totalBytes <= MAX_HISTORY_FILE_BYTES) break;
        if (date === today) continue;
        const dayText = JSON.stringify(pruned.days[date]) || '';
        const approx = Buffer.byteLength(date, 'utf8') + Buffer.byteLength(dayText, 'utf8') + 4;
        delete pruned.days[date];
        totalBytes -= approx;
      }
      let actual = JSON.stringify(pruned);
      totalBytes = Buffer.byteLength(actual, 'utf8');
      while (totalBytes > MAX_HISTORY_FILE_BYTES) {
        const oldest = Object.keys(pruned.days).sort().find((date) => date !== today);
        if (!oldest) break;
        delete pruned.days[oldest];
        actual = JSON.stringify(pruned);
        totalBytes = Buffer.byteLength(actual, 'utf8');
      }
    }
    const keptDates = Object.keys(pruned.days);
    const removedCount = beforeDates.length - keptDates.length;
    let prunedHistory = false;
    if (removedCount > 0) {
      const checked = validateHistoryData(pruned);
      if (!checked || !checked.ok) {
        noteDataIssue('invalid', 'history.json', 'retention validation failed');
        return { ok: false, error: 'validation' };
      }
      const nextHistory = checked.value;
      const backupFile = path.join(backupDirPath(), 'history-before-prune.json');
      try {
        const backupBytes = writeJsonSafe(backupFile, history);
        if (!backupBytes) throw new Error('backup is empty');
        const backupRaw = readFileJsonCandidate(backupFile, MAX_HISTORY_READ_BYTES);
        const backupChecked = backupRaw.ok ? runValidator(validateHistoryData, backupRaw.value) : null;
        if (!backupChecked || !backupChecked.ok) throw new Error('backup validation failed');
        for (const date of beforeDates) {
          if (!Object.prototype.hasOwnProperty.call(pruned.days, date) && !Object.prototype.hasOwnProperty.call(backupChecked.value.days, date)) {
            throw new Error('backup is missing an old day');
          }
        }
      } catch (err) {
        noteDataIssue('invalid', 'history.json', `retention backup failed: ${err.message}`);
        return { ok: false, error: 'backup' };
      }
      try {
        writeJsonSafe(historyPath(), nextHistory);
        const readBack = readFileJsonCandidate(historyPath(), MAX_HISTORY_READ_BYTES);
        const readChecked = readBack.ok ? runValidator(validateHistoryData, readBack.value) : null;
        if (!readChecked || !readChecked.ok) {
          atomicWriteJsonDirect(historyPath(), history);
          throw new Error('new history file validation failed');
        }
        history = nextHistory;
        historyDirty = false;
        historyBytesEstimate = Buffer.byteLength(JSON.stringify(history), 'utf8');
        prunedHistory = true;
        logDataEvent(`history retention removed ${removedCount} old day(s); kept ${keptDates.length}`);
      } catch (err) {
        noteDataIssue('invalid', 'history.json', `retention write failed: ${err.message}`);
        return { ok: false, error: 'write' };
      }
    }
    let iconsPruned = false;
    try {
      iconsPruned = pruneIconDisk();
      if (iconsPruned) noteIconDisk();
    } catch (err) {
      /* icon cache is decoration */
    }
    return { ok: true, removed: removedCount, pruned: prunedHistory, kept: keptDates.length, iconsPruned };
  } finally {
    historyMaintenanceBusy = false;
  }
}

/* ---------------- all-time usage per program ---------------- */

/* «مصرف امروز» is the usage of the running session, so it starts again when a
   program closes and opens. «مصرف کل» must never start again, so it is kept in
   its own file and grows with every session. */
let totals = { schema: CURRENT_SCHEMAS.totals, apps: {} };
let totalsDirty = false;

function totalsPath() {
  return path.join(app.getPath('userData'), 'totals.json');
}

function totalKey(entry) {
  return appIdentityKey(entry);
}

function addTotal(entry, rx, tx) {
  if (!rx && !tx) return;
  const key = totalKey(entry);
  let item = totals.apps[key];
  if (!item) item = totals.apps[key] = { name: entry.name || 'app', exe: entry.exe || '', in: 0, out: 0 };
  if (entry.name) item.name = entry.name;
  if (entry.exe && !item.exe) item.exe = entry.exe;
  item.in = (item.in || 0) + rx;
  item.out = (item.out || 0) + tx;
  totalsDirty = true;
}

function dayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function emptyDay() {
  return {
    in: 0,
    out: 0,
    hours: Array.from({ length: 24 }, () => ({ in: 0, out: 0 })),
    apps: {}
  };
}

function ensureDay(key) {
  if (!history.days[key]) history.days[key] = emptyDay();
  const day = history.days[key];
  if (!Array.isArray(day.hours) || day.hours.length !== 24) {
    day.hours = Array.from({ length: 24 }, () => ({ in: 0, out: 0 }));
  }
  if (!day.apps) day.apps = {};
  return day;
}

function noteUsage(bytesIn, bytesOut, perApp) {
  const now = new Date();
  const key = dayKey(now);
  const day = ensureDay(key);
  const hour = day.hours[now.getHours()];
  day.in += bytesIn;
  day.out += bytesOut;
  hour.in += bytesIn;
  hour.out += bytesOut;
  for (const item of perApp) {
    if (!item) continue;
    const identity = appIdentityKey(item);
    let entry = day.apps[identity];
    if (!entry) {
      entry = day.apps[identity] = {
        name: item.name || path.win32.basename(item.exe || '') || 'app',
        exe: item.exe || '',
        in: 0,
        out: 0
      };
    }
    if (item.exe && !entry.exe) entry.exe = item.exe;
    if (item.name) entry.name = item.name;
    entry.in += item.rx || 0;
    entry.out += item.tx || 0;
  }
  historyDirty = true;
  if (historyLastMaintenanceDay && historyLastMaintenanceDay !== key) scheduleHistoryMaintenance();
}

function handleCollectorLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (err) {
    return;
  }
  const now = Date.now();
  if (msg.type === 'error') {
    noteCollectorError(msg.message ? String(msg.message) : 'collector error');
    sendStatus({ running: collectorRunning, starting: false, error: collectorLastError });
    return;
  }
  if (msg.type !== 'tick' || !msg.net) return;
  const becameRunning = !collectorRunning || collectorStarting;
  collectorRunning = true;
  collectorStarting = false;
  collectorState = 'running';
  if (collectorStartedAt && now - collectorStartedAt > 15000) collectorRestartCount = 0;
  if (collectorLastError) {
    collectorLastError = '';
    collectorLoggedError = '';
    sendStatus({ running: true, starting: false, error: '' });
  } else if (becameRunning) {
    sendStatus({ running: true, starting: false, error: '' });
  }

  const dtSeconds = lastTickAt ? Math.max(0.2, (now - lastTickAt) / 1000) : SAMPLE_INTERVAL_MS / 1000;
  lastTickAt = now;
  lastCollectorAt = now;
  if (!collectorFirstTickAt) collectorFirstTickAt = now;

  const netIn = safeNonNegative(msg.net.in);
  const netOut = safeNonNegative(msg.net.out);
  const seen = new Set();
  const traffic = [];

  for (const row of msg.apps || []) {
    const pid = Number(row.pid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const started = typeof row.started === 'number' && Number.isFinite(row.started) && row.started >= 0
      ? row.started
      : 0;
    // PID and exact process start time identify one process run. A new process
    // that reuses an old PID gets a different key and starts from zero.
    const key = `${pid}:${started}`;
    seen.add(key);
    let entry = apps.get(key);
    if (!entry) {
      // a program that stays open without a connection leaves the list for a
      // moment: its own usage must not start again when it comes back.
      // session.runs also restores it after NetPulse restarts in the same boot.
      const kept = sessions.get(key) || bootSession.runs[key];
      entry = {
        pid,
        name: typeof row.name === 'string' && row.name ? row.name : `PID ${pid}`,
        exe: typeof row.exe === 'string' ? row.exe : '',
        started,
        rxTotal: kept ? safeNonNegative(kept.rx) : 0,
        txTotal: kept ? safeNonNegative(kept.tx) : 0,
        rxRate: 0,
        txRate: 0,
        urxRate: 0,
        utxRate: 0,
        conns: 0,
        background: Boolean(row.background),
        lastSeen: now
      };
      apps.set(key, entry);
    }
    const rx = safeNonNegative(row.rx);
    const tx = safeNonNegative(row.tx);
    const urx = safeNonNegative(row.urx);
    const utx = safeNonNegative(row.utx);
    entry.background = Boolean(row.background);
    entry.rxRate = rx / dtSeconds;
    entry.txRate = tx / dtSeconds;
    entry.urxRate = urx / dtSeconds;
    entry.utxRate = utx / dtSeconds;
    const rxBytes = rx + urx;
    const txBytes = tx + utx;
    entry.rxTotal = addByteCounts(entry.rxTotal, rxBytes);
    entry.txTotal = addByteCounts(entry.txTotal, txBytes);
    entry.conns = Number.isFinite(Number(row.conns)) ? Math.max(0, Number(row.conns)) : 0;
    entry.lastSeen = now;
    addTotal(entry, rxBytes, txBytes);
    bootSession.runs[key] = { rx: entry.rxTotal, tx: entry.txTotal };
    sessionDirty = true;
    if (rxBytes || txBytes) traffic.push({ name: entry.name, exe: entry.exe, rx: rxBytes, tx: txBytes });
  }

  for (const [key, entry] of apps) {
    if (seen.has(key)) continue;
    entry.rxRate = 0;
    entry.txRate = 0;
    entry.urxRate = 0;
    entry.utxRate = 0;
    entry.conns = 0;
    if (now - entry.lastSeen > APP_GRACE_MS) {
      sessions.set(key, { rx: entry.rxTotal, tx: entry.txTotal });
      if (sessions.size > 300) sessions.delete(sessions.keys().next().value);
      apps.delete(key);
    }
  }

  // TCP and UDP speed of all programs together, next to the link total
  let tcpIn = 0;
  let tcpOut = 0;
  let udpIn = 0;
  let udpOut = 0;
  for (const entry of apps.values()) {
    tcpIn += entry.rxRate || 0;
    tcpOut += entry.txRate || 0;
    udpIn += entry.urxRate || 0;
    udpOut += entry.utxRate || 0;
  }

  netRate = {
    in: netIn / dtSeconds,
    out: netOut / dtSeconds,
    tcpIn,
    tcpOut,
    udpIn,
    udpOut
  };
  if (msg.net.link && typeof msg.net.link.kind === 'string') {
    linkInfo = {
      kind: msg.net.link.kind,
      in: Number(msg.net.link.in) || 0,
      out: Number(msg.net.link.out) || 0
    };
  }
  if (msg.udp && typeof msg.udp === 'object') {
    udpState = { ok: Boolean(msg.udp.ok), reason: String(msg.udp.reason || '') };
  }
  if (msg.ping) lastPing = msg.ping;

  noteUsage(netIn, netOut, traffic);
  noteSessionUsage(netIn, netOut, traffic);
  pruneSessionRuns();
  broadcast(now);
  updateTrayTip();
  scheduleSave();
}

/* ---------------- tray ---------------- */

/* the tray, the program menu and the export dialogs follow the app language */
const TRAY_TEXT = {
  fa: {
    app: 'نت پلاس',
    today: 'امروز',
    speed: 'سرعت کل',
    open: 'باز کردن نت پلاس',
    quit: 'خروج',
    program: 'برنامه',
    openLocation: 'باز کردن محل فایل',
    copyPath: 'کپی مسیر فایل',
    exportCsv: 'خروجی CSV تاریخچه',
    exportJson: 'خروجی JSON تاریخچه',
    csvHeader: 'تاریخ,برنامه,دریافت (بایت),ارسال (بایت),مجموع (بایت)',
    csvDay: 'مجموع روز'
  },
  en: {
    app: 'NetPulse',
    today: 'Today',
    speed: 'Total speed',
    open: 'Open NetPulse',
    quit: 'Quit',
    program: 'App',
    openLocation: 'Open file location',
    copyPath: 'Copy file path',
    exportCsv: 'Export history CSV',
    exportJson: 'Export history JSON',
    csvHeader: 'Date,App,Download (bytes),Upload (bytes),Total (bytes)',
    csvDay: 'Day total'
  }
};

function trayText() {
  return TRAY_TEXT[settings.language === 'en' ? 'en' : 'fa'];
}

function formatBytesTray(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  const faUnits = ['بایت', 'کیلوبایت', 'مگابایت', 'گیگابایت', 'ترابایت'];
  const enUnits = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < 4) {
    size /= 1024;
    unit++;
  }
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2;
  const text = new Intl.NumberFormat(settings.language === 'en' ? 'en-US' : 'fa-IR', {
    maximumFractionDigits: digits
  }).format(size);
  return `${text} ${(settings.language === 'en' ? enUnits : faUnits)[unit]}`;
}

function formatSpeedTray(bytesPerSecond) {
  const kb = Math.max(0, Number(bytesPerSecond) || 0) / 1024;
  if (kb < 0.05) return settings.language === 'en' ? '0 KB/s' : '۰ KB/s';
  const text = new Intl.NumberFormat(settings.language === 'en' ? 'en-US' : 'fa-IR', {
    maximumFractionDigits: kb >= 100 ? 0 : 1
  }).format(kb);
  return `${text} KB/s`;
}

function speedPairTray(down, up) {
  return `↓ ${formatSpeedTray(down)} · ↑ ${formatSpeedTray(up)}`;
}

function updateTrayTip() {
  if (!tray || tray.isDestroyed()) return;
  const text = trayText();
  const today = history.days[dayKey(new Date())] || emptyDay();
  const totalIn = netRate.in || 0;
  const totalOut = netRate.out || 0;
  const total = totalIn + totalOut;
  // Windows keeps a tray tooltip under 127 characters
  const tip = [
    `${text.app} · ${text.today}: ${formatBytesTray((today.in || 0) + (today.out || 0))}`,
    `${text.speed}: ${formatSpeedTray(total)}  ↓ ${formatSpeedTray(totalIn)} · ↑ ${formatSpeedTray(totalOut)}`,
    `TCP: ${speedPairTray(netRate.tcpIn || 0, netRate.tcpOut || 0)}`,
    `UDP: ${speedPairTray(netRate.udpIn || 0, netRate.udpOut || 0)}`
  ]
    .join('\n')
    .slice(0, 126);
  if (tip === trayTip) return;
  trayTip = tip;
  tray.setToolTip(tip);
}

function applyTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const text = trayText();
  tray.setToolTip(text.app);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: text.open, click: showMainWindow },
      { type: 'separator' },
      { label: text.quit, click: () => app.quit() }
    ])
  );
  trayTip = '';
  updateTrayTip();
}

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  if (tray && !tray.isDestroyed()) return;
  let icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.ico'));
  if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  tray = new Tray(icon);
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
  applyTrayMenu();
}

function scheduleSave() {
  if (saveTimer) return;
  // large history files are written less often; small files keep the old pace
  const delay = historyBytesEstimate > HISTORY_LARGE_BYTES ? HISTORY_LARGE_SAVE_MS : SAVE_EVERY_MS;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveHistory();
    saveTotals();
    saveSession();
  }, delay);
}

function buildSnapshot(now) {
  const list = [];
  for (const entry of apps.values()) {
    const uptime = entry.started ? Math.max(0, now / 1000 - entry.started) : 0;
    // «مصرف امروز» is this run of the program. «مصرف کل» is the total of this
    // program in the current Windows boot session (kept across NetPulse restarts).
    const store = bootSession.apps[totalKey(entry)] || {};
    const volume = safeNonNegative(store.in) + safeNonNegative(store.out);
    list.push({
      pid: entry.pid,
      name: entry.name,
      exe: entry.exe,
      uptime,
      rxRate: entry.rxRate,
      txRate: entry.txRate,
      urxRate: entry.urxRate || 0,
      utxRate: entry.utxRate || 0,
      rxTotal: entry.rxTotal,
      txTotal: entry.txTotal,
      session: entry.rxTotal + entry.txTotal,
      volume,
      conns: entry.conns,
      background: entry.background,
      active: now - entry.lastSeen < 2500
    });
  }
  // the program that has moved the most data since it was first seen comes first
  list.sort((a, b) => b.volume - a.volume || (b.rxRate + b.txRate) - (a.rxRate + a.txRate));

  return {
    t: now,
    net: {
      inRate: netRate.in,
      outRate: netRate.out,
      tcpInRate: netRate.tcpIn || 0,
      tcpOutRate: netRate.tcpOut || 0,
      udpInRate: netRate.udpIn || 0,
      udpOutRate: netRate.udpOut || 0,
      in: safeNonNegative(bootSession.in),
      out: safeNonNegative(bootSession.out),
      ping: lastPing,
      link: linkInfo
    },
    udp: udpState,
    apps: list
  };
}

/* while the window is hidden in the tray there is nothing to draw: the page
   gets no tick, so the renderer uses no CPU. Usage, history and the tray tip
   are kept in this process and carry on as before; the window gets a fresh
   snapshot the moment it comes back. */
function broadcast(now) {
  if (!win || win.isDestroyed()) return;
  const snapshot = buildSnapshot(now);
  latestSnapshot = snapshot;
  if (settings.pauseHidden && (!win.isVisible() || win.isMinimized())) return;
  win.webContents.send('tick', snapshot);
}

function collectorStatusPayload() {
  return {
    running: collectorRunning,
    starting: collectorStarting,
    state: collectorState,
    error: collectorLastError,
    firstTickAt: collectorFirstTickAt,
    lastTick: lastCollectorAt,
    startedAt: collectorStartedAt
  };
}

function sendStatus(payload) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('status', {
    ...payload,
    starting: typeof payload.starting === 'boolean' ? payload.starting : collectorStarting,
    state: collectorState,
    firstTickAt: collectorFirstTickAt,
    startedAt: collectorStartedAt,
    lastTick: lastCollectorAt
  });
}

/* the single-file build keeps Python and the collector outside app.asar */
function pythonCommand() {
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'python', 'python.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  const venvPython = path.join(__dirname, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(venvPython)) return venvPython;
  return process.env.NETPULSE_PYTHON || process.env.NETWATCH_PYTHON || 'python';
}

function collectorScript() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'collector', 'collector.py');
  return path.join(__dirname, 'collector', 'collector.py');
}

function collectorLogPath() {
  return path.join(app.getPath('userData'), 'logs', 'collector.log');
}

/* Only the error text goes in the log, with a time. The file has a size cap
   and one old copy, so it never grows without a limit. */
function logCollectorError(message) {
  try {
    const clean = String(message || '')
      .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '%USERPROFILE%')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1000);
    if (!clean) return;
    const file = collectorLogPath();
    const line = `${new Date().toISOString()} ${clean}\n`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch (err) {
      size = 0;
    }
    if (size + Buffer.byteLength(line) > COLLECTOR_LOG_MAX) {
      const old = `${file}.1`;
      try {
        if (fs.existsSync(old)) fs.unlinkSync(old);
      } catch (err) {
        /* the old copy is extra */
      }
      try {
        fs.renameSync(file, old);
      } catch (err) {
        try {
          fs.writeFileSync(file, '');
        } catch (e) {
          /* the log is extra: skip it */
        }
      }
    }
    fs.appendFileSync(file, line);
  } catch (err) {
    /* logging must never stop the app */
  }
}

function noteCollectorError(message) {
  const text = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!text) return;
  collectorLastError = text;
  if (text === collectorLoggedError) return;
  collectorLoggedError = text;
  logCollectorError(text);
}

function startCollector() {
  if (child || isQuitting || collectorStopping) return;
  clearTimeout(restartTimer);
  restartTimer = null;
  const script = collectorScript();
  let proc;
  try {
    proc = spawn(pythonCommand(), ['-u', script, '--interval', String(SAMPLE_INTERVAL_MS / 1000), '--watch-stdin'], {
      cwd: app.isPackaged ? path.dirname(script) : __dirname,
      windowsHide: true,
      env: { ...process.env, NETWATCH_PING_HOST: settings.pingHost }
    });
  } catch (err) {
    noteCollectorError(`start failed: ${err.message}`);
    collectorRunning = false;
    collectorStarting = false;
    collectorState = 'error';
    sendStatus({ running: false, starting: false, error: collectorLastError });
    scheduleCollectorRestart();
    return;
  }
  child = proc;
  collectorStarting = true;
  collectorRunning = false;
  collectorState = 'starting';
  collectorStartedAt = Date.now();
  collectorFirstTickAt = 0;

  let buffer = '';
  let finished = false;

  /* error, close and exit share one finish path, so a failed start that has
     no exit event still clears the process and starts the retry timer */
  const finish = (code, reason) => {
    if (finished) return;
    finished = true;
    if (child === proc) child = null;
    collectorRunning = false;
    collectorStarting = false;
    if (collectorStopping || isQuitting) {
      collectorStopping = false;
      collectorState = 'stopped';
      sendStatus({ running: false, starting: false, code: code === undefined ? null : code, error: collectorLastError });
      return;
    }
    if (reason !== 'error' && !collectorLastError) {
      noteCollectorError(
        code === 0 || code === null || code === undefined
          ? 'collector stopped unexpectedly'
          : `collector exited with code ${code}`
      );
    }
    collectorState = 'error';
    sendStatus({ running: false, starting: false, code: code === undefined ? null : code, error: collectorLastError });
    scheduleCollectorRestart();
  };

  if (proc.stdout) {
    proc.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) handleCollectorLine(line);
      }
    });
  }

  if (proc.stderr) {
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (!text) return;
      console.error('[collector]', text);
      noteCollectorError(text);
      sendStatus({ running: collectorRunning, starting: collectorStarting, error: collectorLastError });
    });
  }

  proc.on('error', (err) => {
    console.error('[collector] failed to start:', err.message);
    noteCollectorError(`start failed: ${err.message}`);
    collectorRunning = false;
    collectorStarting = false;
    sendStatus({ running: false, starting: false, error: collectorLastError });
    finish(null, 'error');
  });
  proc.on('close', (code) => finish(code, 'close'));
  proc.on('exit', (code) => finish(code, 'exit'));

  sendStatus({ running: false, starting: true, error: collectorLastError });
}

function scheduleCollectorRestart() {
  if (isQuitting) return;
  clearTimeout(restartTimer);
  const delay = Math.min(30000, 1000 * 2 ** Math.min(collectorRestartCount, 5));
  collectorRestartCount += 1;
  collectorState = 'restarting';
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startCollector();
  }, delay);
}

function stopCollector() {
  clearTimeout(restartTimer);
  restartTimer = null;
  if (!child) {
    collectorStopping = false;
    return;
  }
  const proc = child;
  collectorStopping = true;
  // ask the collector to stop its ETW session and exit clean, then force it
  try {
    if (proc.stdin && proc.stdin.writable) proc.stdin.write('{"cmd":"quit"}\n');
  } catch (err) {
    /* the pipe is already closed */
  }
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch (err) {
      /* already gone */
    }
  }, 1200);
  if (typeof timer.unref === 'function') timer.unref();
}

/* the slow work (firewall cleanup, admin check) waits until the window is on
   screen and never blocks the main process: every firewall call is async */
async function runStartupCleanup() {
  let error = null;
  try {
    // a rule left behind by a crash must never keep a program offline
    const savedNames = block.rules.filter(Boolean);
    if (savedNames.length) {
      const removed = await removeRules(savedNames);
      if (removed.ok) {
        block.rules = [];
        setBlockState('unblocked', { until: 0 });
      } else {
        // only rules Windows confirmed gone leave the list; an unknown answer
        // keeps every name so the next start tries again
        block.rules = removed.unknown ? savedNames : removed.left;
        setBlockState('unknown', { until: 0 });
        error = removed.unknown ? 'verify failed' : removed.left.join(', ');
      }
      saveBlock();
      broadcastBlock();
    }
    // a proxy turned off by a crash must come back on; the journal is checked too
    if (block.proxyOff || readProxyJournal()) {
      let proxyOk = false;
      try {
        proxyOk = await restoreProxy();
      } catch (err) {
        proxyOk = false;
        proxyUnknown = true;
      }
      saveBlock();
      broadcastBlock();
      if (!proxyOk) scheduleProxyRetry();
    }
    checkAdmin().then((admin) => {
      isAdmin = admin;
      broadcastBlock();
    });
    // rules of an older version or a crash are cleared for good
    const purged = await purgeRules();
    if (purged.ok) {
      if (block.state === 'blocked' || block.rules.length) {
        block.rules = [];
        setBlockState('unblocked', { until: 0 });
        error = null;
        saveBlock();
        broadcastBlock();
      } else {
        setBlockState('unblocked', { until: 0 });
      }
    } else {
      const left = purged.left || [];
      if (left.length) block.rules = Array.from(new Set([...block.rules, ...left]));
      // Windows did not confirm the cleanup: never report a confirmed state
      setBlockState('unknown', { until: 0 });
      saveBlock();
      broadcastBlock();
      error = purged.unknown ? 'verify failed' : left.join(', ');
    }
  } catch (err) {
    setBlockState('unknown', { until: 0 });
    saveBlock();
    broadcastBlock();
    error = error || (err && err.message ? err.message : 'verify failed');
  } finally {
    startupCleanupError = error || '';
    startupCleanupDone = true;
    startupCleanupTimedOut = false;
    clearTimeout(startupCleanupTimer);
    startupCleanupTimer = null;
    broadcastBlock();
    if (error) notifyBlockError('firewall', error);
  }
}

function startStartupCleanup() {
  if (startupCleanupReserved) return;
  startupCleanupReserved = true;
  const beginAt = Date.now() + 800;
  // reserve the lock at once, so a cut request in the first second waits for
  // the cleanup; rules made by that request are never removed by the cleanup
  enqueueBlockOp(async () => {
    const wait = beginAt - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (isQuitting) return;
    startupCleanupStarted = true;
    await runStartupCleanup();
  }).catch(() => {});
  startupCleanupTimer = setTimeout(() => {
    startupCleanupTimer = null;
    if (startupCleanupDone) return;
    startupCleanupTimedOut = true;
    // timeout is not success: the firewall state is not confirmed any more
    setBlockState('unknown', { until: 0 });
    if (!startupCleanupError) startupCleanupError = 'timeout';
    saveBlock();
    broadcastBlock();
  }, STARTUP_CLEANUP_DEADLINE_MS);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 880,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: '#070b14',
    title: 'NetPulse',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // the cut/unblock sound must play even when the window is in the background
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false
    }
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (normalizePagePath(url) !== APP_PAGE_PATH) {
      event.preventDefault();
      if (isAllowedExternalUrl(url)) shell.openExternal(url).catch(() => {});
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // started by Windows at login with «شروع پنهان در سینی»: stay in the tray
  win.once('ready-to-show', () => {
    if (!launchedHidden) win.show();
  });
  win.webContents.on('did-finish-load', () => {
    if (win && win.isVisible()) win.webContents.send('shown');
  });
  // the app kept measuring while hidden: draw the newest numbers at once
  win.on('show', () => {
    if (win && !win.isDestroyed()) win.webContents.send('shown');
    ensureHotkey();
    // only draw real measurements: at first show the collector may not have
    // sent a tick yet, and a made-up snapshot must not hide the loading screen
    if (lastCollectorAt) broadcast(Date.now());
    broadcastBlock();
  });
  win.on('restore', () => broadcast(Date.now()));
  // the close button hides the window: the app keeps measuring in the tray
  win.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('closed', () => {
    win = null;
  });
}

/* the icon of a file is read once per run; a missing icon is only decoration */
const iconCache = new Map();
let iconQueue = Promise.resolve();

function rawIcon(exePath) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => done(null), 3000);
    app
      .getFileIcon(exePath, { size: 'normal' })
      .then((image) => done(image && !image.isEmpty() ? image.toDataURL() : null))
      .catch(() => done(null));
  });
}

/* Windows gives the same plain icon to a program that has no icon of its own.
   That plain icon is read once, so those programs can show a colored letter
   tile instead and every row in the list has a picture. */
let plainIconUrl;
let plainIconReady = false;

async function plainIcon() {
  if (plainIconReady) return plainIconUrl;
  plainIconReady = true;
  const probe = path.join(app.getPath('temp'), 'netpulse-plain-icon.exe');
  try {
    fs.writeFileSync(probe, Buffer.alloc(0));
    plainIconUrl = await rawIcon(probe);
  } catch (err) {
    plainIconUrl = null;
  } finally {
    try {
      fs.unlinkSync(probe);
    } catch (err) {
      /* the temp file is already gone */
    }
  }
  return plainIconUrl;
}

async function readIcon(exePath) {
  const url = await rawIcon(exePath);
  if (!url) return null;
  const plain = await plainIcon();
  return plain && plain === url ? null : url;
}

/* icons are kept on disk too, so the next run shows them at once */
let iconDisk = null;
let iconDiskTimer = null;

function iconDiskPath() {
  return path.join(app.getPath('userData'), 'icons.json');
}

function iconKeyForExe(exePath) {
  const norm = normalizeExeIdentity(exePath);
  return norm ? norm.toLowerCase() : '';
}

function loadIconDisk() {
  if (iconDisk) return iconDisk;
  const res = loadValidatedData(iconDiskPath(), {
    label: 'icons.json',
    maxBytes: MAX_ICONS_READ_BYTES,
    validator: validateIconsData
  });
  if (res.source === 'invalid' || !res.value) {
    iconDisk = {};
    return iconDisk;
  }
  iconDisk = res.value.icons;
  if (res.changed) {
    try {
      writeJsonSafe(iconDiskPath(), { schema: CURRENT_SCHEMAS.icons, icons: iconDisk });
    } catch (err) {
      /* icons are decoration: the old file stays as backup */
    }
  }
  return iconDisk;
}

function requiredIconKeys() {
  const required = new Map();
  let rank = 0;
  const addKey = (key, priority) => {
    if (!key) return;
    const previous = required.get(key);
    if (!previous || priority < previous.priority || (priority === previous.priority && rank < previous.rank)) {
      required.set(key, { priority, rank: rank++ });
    }
  };
  const add = (exe, priority) => {
    const norm = normalizeExeIdentity(exe);
    if (!norm) return;
    addKey(norm.toLowerCase(), priority);
    // selected/history paths may use a short or differently cased form of the
    // same file; the icon IPC stores the real path, so keep that key too
    try {
      const real = fs.realpathSync.native(norm);
      if (real) addKey(real.replace(/\//g, '\\').toLowerCase(), priority);
    } catch (err) {
      /* file may no longer exist; the normalized key is enough */
    }
  };
  if (Array.isArray(block.selected)) {
    for (const item of block.selected) if (item) add(item.exe, 0);
  }
  for (const entry of apps.values()) add(entry.exe, 1);
  const totalsExeByName = new Map();
  for (const item of Object.values(totals.apps || {})) {
    if (item && item.name && item.exe) totalsExeByName.set(String(item.name).toLowerCase(), item.exe);
  }
  const dates = Object.keys(history.days || {}).sort().reverse();
  for (const date of dates) {
    const day = history.days[date];
    if (!day || !isPlainObject(day.apps)) continue;
    for (const entry of Object.values(day.apps)) {
      if (!isPlainObject(entry)) continue;
      if (entry.exe) add(entry.exe, 2);
      else if (entry.name) add(totalsExeByName.get(String(entry.name).toLowerCase()), 2);
    }
  }
  return required;
}

/* Keep icons that are still used by selected, running or recorded programs.
   Unused icons go first; the newest history icons win when the cap is reached. */
function pruneIconDisk() {
  const disk = loadIconDisk();
  const required = requiredIconKeys();
  let changed = false;
  const entries = [];
  for (const key of Object.keys(disk)) {
    const entry = disk[key];
    if (!required.has(key)) {
      changed = true;
      continue;
    }
    if (!isPlainObject(entry) || !entry.stamp || (entry.url && !entry.url.startsWith('data:image/'))) {
      changed = true;
      continue;
    }
    entries.push({
      key,
      entry,
      priority: required.get(key).priority,
      rank: required.get(key).rank
    });
  }
  entries.sort((a, b) =>
    a.priority - b.priority ||
    a.rank - b.rank ||
    String(b.entry.stamp || '').localeCompare(String(a.entry.stamp || ''))
  );
  const next = {};
  let count = 0;
  let bytes = 0;
  for (const item of entries) {
    const size = item.entry.url ? Buffer.byteLength(item.entry.url, 'utf8') : 0;
    if (count >= MAX_ICON_ENTRIES || (bytes + size > MAX_ICON_TOTAL_BYTES && count > 0)) {
      changed = true;
      continue;
    }
    next[item.key] = item.entry;
    count += 1;
    bytes += size;
  }
  if (Object.keys(next).length !== Object.keys(disk).length) changed = true;
  if (changed) iconDisk = next;
  return changed;
}

function saveIconDisk() {
  clearTimeout(iconDiskTimer);
  iconDiskTimer = null;
  try {
    loadIconDisk();
    pruneIconDisk();
    writeJsonSafe(iconDiskPath(), { schema: CURRENT_SCHEMAS.icons, icons: iconDisk });
  } catch (err) {
    /* icons are decoration: a failed cache write changes nothing */
  }
}

function noteIconDisk() {
  if (iconDiskTimer) return;
  iconDiskTimer = setTimeout(saveIconDisk, 5000);
}

function iconFileStamp(exePath) {
  try {
    const stat = fs.statSync(exePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (err) {
    return '';
  }
}

handleIpc('app:icon', async (event, exePath) => {
  const resolved = resolveAllowedExe(exePath);
  if (!resolved) return null;
  const cacheKey = iconKeyForExe(resolved);
  if (!cacheKey) return null;
  if (iconCache.has(cacheKey)) return iconCache.get(cacheKey);

  const disk = loadIconDisk();
  const key = cacheKey;
  const stamp = iconFileStamp(resolved);
  const saved = disk[key];
  if (stamp && saved && saved.stamp === stamp) {
    const cached = typeof saved.url === 'string' && saved.url ? saved.url : null;
    iconCache.set(cacheKey, cached);
    return cached;
  }

  const job = iconQueue.then(() => readIcon(resolved));
  iconQueue = job.catch(() => null);
  const dataUrl = await job;
  iconCache.set(cacheKey, dataUrl);
  if (stamp) {
    if (dataUrl && Buffer.byteLength(dataUrl, 'utf8') > MAX_ICON_URL_BYTES) {
      // too large to cache: still returned once for display
    } else {
      disk[key] = { stamp, url: dataUrl || '' };
      noteIconDisk();
    }
  }
  return dataUrl;
});

handleIpc('app:menu', (event, payload = {}) => {
  const exe = resolveAllowedExe(typeof payload.exe === 'string' ? payload.exe : '');
  const name = typeof payload.name === 'string' ? payload.name.slice(0, 200) : '';
  const hasFile = Boolean(exe) && fs.existsSync(exe);
  const text = trayText();

  const menu = Menu.buildFromTemplate([
    { label: name || text.program, enabled: false },
    { type: 'separator' },
    {
      label: text.openLocation,
      enabled: hasFile,
      click: () => shell.showItemInFolder(exe)
    },
    {
      label: text.copyPath,
      enabled: hasFile,
      click: () => clipboard.writeText(exe)
    }
  ]);

  menu.popup({ window: BrowserWindow.fromWebContents(event.sender) });
});

handleIpc('theme:get', () => settings.theme);

handleIpc('theme:set', (event, name) => {
  if (name !== 'teal' && name !== 'rose') return settings.theme;
  settings.theme = name;
  saveSettings();
  return settings.theme;
});

handleIpc('ping:get', () => settings.pingHost);

handleIpc('ping:set', (event, host) => {
  const value = typeof host === 'string' ? host.trim() : '';
  if (!PING_HOST_RE.test(value)) return { ok: false, host: settings.pingHost };
  settings.pingHost = value;
  saveSettings();
  if (child && child.stdin && child.stdin.writable) {
    child.stdin.write(`${JSON.stringify({ cmd: 'ping', host: value })}\n`);
  }
  // the old answers belong to the old server: the chart starts again
  lastPing = { host: value, ms: null, jitter: 0, at: Date.now() };
  broadcast(Date.now());
  return { ok: true, host: value };
});

handleIpc('collector:status', () => collectorStatusPayload());

handleIpc('snapshot:get', () => latestSnapshot);

handleIpc('app:is-shown', () => Boolean(win && !win.isDestroyed() && win.isVisible()));

handleIpc('block:get', () => blockPayload());

handleIpc('block:processes', async () => {
  const result = await runningProcessApps();
  return { ok: result.ok, apps: result.apps };
});

handleIpc('block:set', async (event, payload = {}) => {
  const before = block.selected.map((item) => item.exe.toLowerCase()).sort().join('|');
  const hotkeyBefore = `${block.hotkey}|${block.hotkeyOn}`;

  if (payload.selected !== undefined) {
    if (!Array.isArray(payload.selected)) {
      return { ok: false, code: 'invalid', detail: 'selected', state: blockPayload() };
    }
    // main.js checks every item again: the page is not the guard
    const checked = blockGuard.sanitizeSelection(payload.selected, { systemRoot: process.env.SystemRoot || process.env.WINDIR || '', requireFile: false });
    if (checked.rejected.length) {
      const first = checked.rejected[0];
      return {
        ok: false,
        code: first.protected ? 'protected' : 'invalid',
        detail: first.exe || first.reason || '',
        state: blockPayload()
      };
    }
    block.selected = checked.selected;
  }

  if (typeof payload.hotkey === 'string') block.hotkey = payload.hotkey.slice(0, 64);
  if (typeof payload.hotkeyOn === 'boolean') block.hotkeyOn = payload.hotkeyOn;
  if (typeof payload.timerOn === 'boolean') block.timerOn = payload.timerOn;
  if (typeof payload.unblockClosed === 'boolean') block.unblockClosed = payload.unblockClosed;
  if (payload.timerSeconds !== undefined) {
    const seconds = Number(payload.timerSeconds);
    if (Number.isFinite(seconds)) block.timerSeconds = Math.min(86400, Math.max(5, Math.round(seconds)));
  }

  let hotkeyOk = true;
  if (`${block.hotkey}|${block.hotkeyOn}` !== hotkeyBefore) hotkeyOk = applyHotkey();

  if (block.state === 'blocked') {
    if (block.timerOn && !block.until) {
      block.until = Date.now() + block.timerSeconds * 1000;
      scheduleBlockTimer();
    } else if (!block.timerOn && block.until) {
      block.until = 0;
      clearTimeout(blockTimer);
      blockTimer = null;
    }
  }

  let result = { ok: true };
  const after = block.selected.map((item) => item.exe.toLowerCase()).sort().join('|');
  if (block.state === 'blocked' && before !== after) {
    // clear and cut again in one queued operation: no other task can step in
    result = await enqueueBlockOp(async () => {
      if (isQuitting) return { ok: false, code: 'busy', state: blockPayload() };
      if (block.state !== 'blocked' || before === after) return { ok: true, state: blockPayload() };
      const cleared = await clearBlockNow();
      if (!cleared.ok) return cleared;
      const targets = block.selected.filter((item) => item && item.exe);
      if (!targets.length) return { ok: true, state: blockPayload() };
      return addRulesAndBlock(targets, {});
    });
  }

  saveBlock();
  broadcastBlock();
  return { ok: result.ok, code: result.code, detail: result.detail, hotkeyError: !hotkeyOk, state: blockPayload() };
});

handleIpc('block:toggle', async () => {
  try {
    return await toggleBlock();
  } catch (err) {
    return { ok: false, code: 'firewall', detail: err.message, state: blockPayload() };
  }
});

handleIpc('block:timed', async () => {
  try {
    return await startTimedBlock();
  } catch (err) {
    return { ok: false, code: 'firewall', detail: err.message, state: blockPayload() };
  }
});

handleIpc('block:elevate', () => relaunchAsAdmin());

handleIpc('history:summary', () => {
  const rows = Object.entries(history.days).map(([date, day]) => ({
    date,
    in: day.in || 0,
    out: day.out || 0,
    apps: Object.keys(day.apps || {}).length
  }));
  rows.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { days: rows, current: dayKey(new Date()) };
});

function appDisplayName(key, value) {
  const item = isPlainObject(value) ? value : {};
  if (typeof item.name === 'string' && item.name) return item.name;
  if (typeof item.exe === 'string' && item.exe) return path.win32.basename(item.exe) || String(key);
  if (typeof key === 'string' && key.startsWith('name:')) return key.slice(5) || 'app';
  if (typeof key === 'string' && key.startsWith('exe:')) return path.win32.basename(key.slice(4)) || 'app';
  return String(key || 'app');
}

handleIpc('history:day', (event, date) => {
  if (typeof date !== 'string' || !isValidDayKey(date) || !Object.prototype.hasOwnProperty.call(history.days, date)) return null;
  const day = history.days[date];
  if (!day) return null;
  // older days have no exe path in the file: find it by program name
  const byName = new Map();
  for (const item of Object.values(totals.apps || {})) {
    if (item && item.name && item.exe) byName.set(String(item.name).toLowerCase(), item.exe);
  }
  const appsList = Object.entries(day.apps || {}).map(([key, value]) => {
    const entry = isPlainObject(value) ? value : {};
    const fallbackExe = byName.get(appDisplayName(key, entry).toLowerCase()) || '';
    const exe = (typeof entry.exe === 'string' && entry.exe) || fallbackExe || (key.startsWith('exe:') ? key.slice(4) : '');
    return {
      name: appDisplayName(key, { ...entry, exe }),
      exe,
      in: safeNonNegative(entry.in),
      out: safeNonNegative(entry.out)
    };
  });
  appsList.sort((a, b) => (b.in + b.out) - (a.in + a.out));
  return {
    date,
    in: safeNonNegative(day.in),
    out: safeNonNegative(day.out),
    hours: Array.isArray(day.hours) && day.hours.length === 24 ? day.hours : emptyDay().hours,
    apps: appsList
  };
});

/* ---------------- history export, backup, settings, update, reset ---------------- */

handleIpc('history:export', async (event, format) => {
  if (format !== 'csv' && format !== 'json') return { ok: false, error: 'format' };
  const today = dayKey(new Date());
  const ext = format === 'csv' ? 'csv' : 'json';
  const text = trayText();
  historyExporting = true;
  try {
    const result = await dialog.showSaveDialog(win, {
      title: format === 'csv' ? text.exportCsv : text.exportJson,
      defaultPath: path.join(app.getPath('documents'), `netpulse-history-${today}.${ext}`),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    if (format === 'json') {
      writeJsonSafe(result.filePath, {
        app: 'NetPulse',
        exportedAt: new Date().toISOString(),
        history,
        totals,
        session: bootSession
      });
    } else {
      const rows = [text.csvHeader];
      for (const date of Object.keys(history.days).sort()) {
        const day = history.days[date];
        rows.push([csvSafeCell(date), csvSafeCell(text.csvDay), day.in || 0, day.out || 0, (day.in || 0) + (day.out || 0)].join(','));
        const appsList = Object.entries(day.apps || {}).sort(
          (a, b) => ((b[1].in || 0) + (b[1].out || 0)) - ((a[1].in || 0) + (a[1].out || 0))
        );
        for (const [key, value] of appsList) {
          const entry = isPlainObject(value) ? value : {};
          rows.push([csvSafeCell(date), csvSafeCell(appDisplayName(key, entry)), entry.in || 0, entry.out || 0, (entry.in || 0) + (entry.out || 0)].join(','));
        }
      }
      fs.writeFileSync(result.filePath, `\ufeff${rows.join('\r\n')}`, 'utf8');
    }
    return { ok: true, path: result.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    historyExporting = false;
    if (historyMaintenancePending) {
      historyMaintenancePending = false;
      scheduleHistoryMaintenance(200);
    }
  }
});

handleIpc('history:backup', () => {
  try {
    const dir = path.join(app.getPath('userData'), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(dir, `netpulse-backup-${stamp}.json`);
    writeJsonSafe(file, {
      app: 'NetPulse',
      createdAt: new Date().toISOString(),
      history,
      totals,
      session: bootSession
    });
    return { ok: true, path: file };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

handleIpc('settings:get', () => settingsPayload());

handleIpc('settings:set', (event, payload = {}) => {
  const before = `${settings.autoStart}|${settings.startHidden}`;
  let historyDaysChanged = false;
  if (typeof payload.autoStart === 'boolean') settings.autoStart = payload.autoStart;
  if (typeof payload.startHidden === 'boolean') settings.startHidden = payload.startHidden;
  if (typeof payload.pauseHidden === 'boolean') settings.pauseHidden = payload.pauseHidden;
  if (payload.language === 'fa' || payload.language === 'en') {
    const languageChanged = settings.language !== payload.language;
    settings.language = payload.language;
    settings.languageChosen = true;
    if (languageChanged) applyTrayMenu();
  } else if (payload.languageChosen === true && (settings.language === 'fa' || settings.language === 'en')) {
    settings.languageChosen = true;
  }
  if (payload.historyDays !== undefined) {
    const days = Number(payload.historyDays);
    if (Number.isInteger(days) && days >= 0 && days <= MAX_HISTORY_DAYS_SETTING && settings.historyDays !== days) {
      settings.historyDays = days;
      historyDaysChanged = true;
    }
  }
  saveSettings();
  if (`${settings.autoStart}|${settings.startHidden}` !== before) applyLoginItem();
  if (historyDaysChanged) scheduleHistoryMaintenance(200);
  // start drawing again at once when the hidden-window pause was just turned off
  if (!settings.pauseHidden) broadcast(Date.now());
  return settingsPayload();
});

/* ---------------- updates ---------------- */

function updateLog(level, message) {
  const text = String(message === undefined || message === null ? '' : message).replace(/[\r\n]+/g, ' ').slice(0, 1200);
  if (level === 'error') console.error('NetPulse update:', text);
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'update.log');
    try {
      if (fs.statSync(file).size > 256 * 1024) fs.writeFileSync(file, '');
    } catch (err) {
      /* no log yet */
    }
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${String(level).toUpperCase()} ${text}\n`, 'utf8');
  } catch (err) {
    /* logging must never stop an update check */
  }
}

function isPortableRuntime() {
  return Boolean(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR);
}

/* The portable exe only announces a new version. Only the installed NSIS
   build runs the in-app download and installer. In development only, explicit
   test variables can point the updater at a local test server. */
function updateMode() {
  if (app.isPackaged && !isPortableRuntime()) return 'nsis';
  if (!app.isPackaged && process.env.NETPULSE_UPDATE_TEST_NSIS === '1') return 'nsis';
  return 'portable';
}

function isAllowedLocalTestUrl(raw) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  } catch (err) {
    return false;
  }
}

function updateTestFeedUrl() {
  if (app.isPackaged) return '';
  const raw = process.env.NETPULSE_UPDATE_TEST_FEED_URL;
  if (typeof raw !== 'string' || !raw) return '';
  return isAllowedLocalTestUrl(raw) ? raw.replace(/\/+$/, '') : '';
}

function nsisFeedUrl() {
  return updateTestFeedUrl() || updateCore.UPDATE_FEED_URL;
}

function updateTestApiUrl() {
  if (app.isPackaged) return '';
  const raw = process.env.NETPULSE_UPDATE_TEST_API_URL;
  if (typeof raw !== 'string' || !raw) return '';
  return isAllowedLocalTestUrl(raw) ? raw : '';
}

function updateManifestPublicKey() {
  if (!app.isPackaged) {
    const file = process.env.NETPULSE_UPDATE_TEST_PUBLIC_KEY_FILE;
    if (typeof file === 'string' && file) {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch (err) {
        /* fall back to the key embedded in the app */
      }
    }
  }
  return updateCore.UPDATE_MANIFEST_PUBLIC_KEY;
}

function updateStatePayload() {
  return {
    mode: updateState.mode,
    phase: updateState.phase,
    scope: updateState.scope,
    current: updateState.current || app.getVersion(),
    latest: updateState.latest,
    notes: updateState.notes,
    releasesUrl: UPDATE_RELEASES_PAGE,
    percent: Math.max(0, Math.min(100, Math.round(Number(updateState.percent) || 0))),
    transferred: Math.max(0, Number(updateState.transferred) || 0),
    total: Math.max(0, Number(updateState.total) || 0),
    bytesPerSecond: Math.max(0, Number(updateState.bytesPerSecond) || 0),
    error: updateState.error,
    verified: Boolean(updateState.verified),
    canCancel: Boolean(updateState.canCancel),
    canRetry: Boolean(updateState.canRetry)
  };
}

function broadcastUpdateState() {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send('update:state', updateStatePayload());
  } catch (err) {
    /* the window may still be loading; it asks for the state when ready */
  }
}

function setUpdateState(patch) {
  Object.assign(updateState, patch);
  broadcastUpdateState();
}

function revealUpdatePrompt() {
  if (!win || win.isDestroyed()) createWindow();
  showMainWindow();
  broadcastUpdateState();
}

function normalizeUpdateError(err) {
  if (!err) return 'unknown';
  const code = String(err.code || '');
  const message = String(err.message || '');
  if (err.name === 'AbortError' || message === 'timeout') return 'timeout';
  if (message === 'network' || code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'ERR_INTERNET_DISCONNECTED') return 'network';
  if (message.startsWith('manifest-') || message.startsWith('http-')) return message.startsWith('http-') ? 'http' : message;
  if (message === 'notfound' || code.includes('CHANNEL_FILE_NOT_FOUND')) return 'notfound';
  if (message === 'file-sha512' || message === 'file-missing' || message === 'file-read') return message;
  if (code.includes('ERR_UPDATER')) return 'updater';
  return 'unknown';
}

function isCancellationError(err) {
  return Boolean(err && (err.message === 'cancelled' || err.name === 'CancellationError' || err.code === 'ERR_UPDATER_CANCELLED'));
}

async function fetchBytesWithTimeout(url, timeoutMs, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await net.fetch(url, {
      headers: {
        'Cache-Control': 'no-cache',
        'User-Agent': `NetPulse/${app.getVersion()}`,
        ...headers
      },
      signal: controller.signal
    });
    if (!response.ok) return { ok: false, status: response.status };
    const buffer = Buffer.from(await response.arrayBuffer());
    return { ok: true, status: response.status, buffer };
  } catch (err) {
    return { ok: false, error: err && err.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSignedManifestNsis() {
  const feed = nsisFeedUrl();
  let base;
  try {
    base = new URL(feed.endsWith('/') ? feed : `${feed}/`);
  } catch (err) {
    throw new Error('manifest-invalid');
  }
  if (app.isPackaged) {
    if (base.protocol !== 'https:' || base.hostname.toLowerCase() !== 'github.com') throw new Error('manifest-invalid');
    if (!/^\/Abolfazl450\/NetPulse\/releases\//i.test(base.pathname)) throw new Error('manifest-invalid');
  }
  const manifestUrl = new URL('latest.yml', base);
  manifestUrl.searchParams.set('noCache', String(Date.now()));
  const result = await fetchBytesWithTimeout(manifestUrl.toString(), UPDATE_CHECK_TIMEOUT_MS, { Accept: '*/*' });
  if (result.error) throw new Error(result.error);
  if (result.status === 404) throw new Error('notfound');
  if (!result.ok) throw new Error('http');
  if (result.buffer.length > updateCore.MAX_MANIFEST_BYTES) throw new Error('manifest-invalid');
  const verified = updateCore.verifyManifestBytes(result.buffer, updateManifestPublicKey());
  if (!verified.ok) {
    updateLog('warn', `Update manifest rejected: ${verified.error}`);
    throw new Error(verified.error);
  }
  return verified.manifest;
}

function getNsisUpdater() {
  if (updateUpdater) return updateUpdater;
  const { autoUpdater } = require('electron-updater');
  const updater = autoUpdater;
  // Never download or install without an explicit user action.
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.disableWebInstaller = true;
  updater.logger = {
    info: (message) => updateLog('info', message),
    warn: (message) => updateLog('warn', message),
    error: (message) => updateLog('error', message),
    debug: (message) => updateLog('debug', message)
  };
  if (!app.isPackaged) {
    updater.forceDevUpdateConfig = true;
    try {
      updater.updateConfigPath = path.join(app.getPath('userData'), 'app-update.yml');
    } catch (err) {
      /* the test config is optional */
    }
  }
  // electron-updater 6.8 rejects its download promise on cancel but does not
  // abort the in-flight request. Keep the requests it creates so cancel can
  // abort them and really stop the download.
  const executor = updater.httpExecutor;
  if (executor && typeof executor.createRequest === 'function' && !executor.__netpulseRequestTracker) {
    const originalCreateRequest = executor.createRequest.bind(executor);
    executor.createRequest = (options, callback) => {
      const request = originalCreateRequest(options, callback);
      if (request) activeUpdateRequests.add(request);
      return request;
    };
    executor.__netpulseRequestTracker = true;
  }
  updater.setFeedURL({ provider: 'generic', url: nsisFeedUrl() });
  updater.on('download-progress', (info) => {
    if (updateState.phase !== 'downloading') return;
    updateState.percent = Number(info && info.percent) || 0;
    updateState.transferred = Number(info && info.transferred) || 0;
    updateState.total = Number(info && info.total) || 0;
    updateState.bytesPerSecond = Number(info && info.bytesPerSecond) || 0;
    broadcastUpdateState();
  });
  updater.on('error', (err) => {
    updateLog('error', `Updater error: ${err && (err.code || err.message) ? err.code || err.message : err}`);
  });
  updateUpdater = updater;
  return updater;
}

async function checkNsisUpdate(manual) {
  const current = app.getVersion();
  if (updateCheckPromise) return updateCheckPromise;
  updateCheckPromise = (async () => {
    if (updateState.phase === 'downloading' || updateState.phase === 'ready' || updateState.phase === 'installing') {
      return {
        ok: true,
        mode: 'nsis',
        current,
        latest: updateState.latest,
        hasUpdate: updateState.phase !== 'installing',
        notes: updateState.notes,
        busy: true,
        releasesUrl: UPDATE_RELEASES_PAGE
      };
    }
    setUpdateState({ mode: 'nsis', phase: 'checking', scope: 'check', current, error: '', canCancel: false, canRetry: false });

    let manifest;
    try {
      manifest = await fetchSignedManifestNsis();
    } catch (err) {
      const error = normalizeUpdateError(err);
      updateLog('warn', `Update check failed: ${error}`);
      setUpdateState({ phase: 'idle', scope: '', error: '', current });
      return { ok: false, mode: 'nsis', current, error };
    }

    if (updateCore.compareVersions(manifest.version, current) <= 0) {
      updateManifest = null;
      updateSignedInfo = null;
      setUpdateState({
        mode: 'nsis',
        phase: manual ? 'uptodate' : 'idle',
        scope: '',
        current,
        latest: manifest.version,
        notes: '',
        error: '',
        verified: false,
        canCancel: false,
        canRetry: false
      });
      return { ok: true, mode: 'nsis', current, latest: manifest.version, hasUpdate: false, notes: '' };
    }

    let checkResult;
    try {
      const updater = getNsisUpdater();
      checkResult = await updater.checkForUpdates();
    } catch (err) {
      const error = normalizeUpdateError(err);
      updateLog('warn', `Updater check failed: ${error}`);
      setUpdateState({ phase: 'idle', scope: '', error: '', current });
      return { ok: false, mode: 'nsis', current, error };
    }
    if (!checkResult) {
      setUpdateState({ phase: 'idle', scope: '', error: '', current });
      return { ok: false, mode: 'nsis', current, error: 'updater-disabled' };
    }
    if (!checkResult.isUpdateAvailable) {
      updateLog('warn', 'Signed manifest has a newer version but electron-updater reported no update.');
      updateManifest = null;
      updateSignedInfo = null;
      setUpdateState({ phase: 'idle', scope: '', error: '', current });
      return { ok: false, mode: 'nsis', current, error: 'manifest-mismatch' };
    }
    const match = updateCore.updateInfoMatchesManifest(checkResult.updateInfo, manifest);
    if (!match.ok) {
      updateLog('error', 'electron-updater update info does not match the Ed25519-signed manifest.');
      try {
        getNsisUpdater().updateInfoAndProvider = null;
      } catch (err) {
        /* ignore */
      }
      updateManifest = null;
      updateSignedInfo = null;
      setUpdateState({ phase: 'idle', scope: '', error: '', current });
      return { ok: false, mode: 'nsis', current, error: 'manifest-mismatch' };
    }

    updateManifest = manifest;
    updateSignedInfo = checkResult.updateInfo;
    setUpdateState({
      mode: 'nsis',
      phase: 'available',
      scope: '',
      current,
      latest: manifest.version,
      notes: manifest.releaseNotes,
      error: '',
      verified: false,
      canCancel: false,
      canRetry: false,
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0
    });
    if (!manual) revealUpdatePrompt();
    return {
      ok: true,
      mode: 'nsis',
      current,
      latest: manifest.version,
      hasUpdate: true,
      notes: manifest.releaseNotes,
      releasesUrl: UPDATE_RELEASES_PAGE
    };
  })();
  try {
    return await updateCheckPromise;
  } finally {
    updateCheckPromise = null;
  }
}

async function startUpdateDownloadNsis() {
  if (updateMode() !== 'nsis') return { ok: false, error: 'unsupported' };
  if (updateState.phase === 'downloading') return { ok: true, busy: true };
  if (updateState.phase === 'ready' && updateDownloadedPath && updateManifest) {
    return { ok: true, phase: 'ready' };
  }
  if (updateState.phase === 'installing' || updateInstalling) return { ok: false, error: 'busy' };
  if (updateDownloadPromise) return updateDownloadPromise;

  updateDownloadPromise = (async () => {
    updateManifest = null;
    updateSignedInfo = null;
    updateDownloadedPath = '';

    // Verify the manifest before every download, including a retry.
    const check = await checkNsisUpdate(true);
    if (!check || !check.ok) return { ok: false, error: (check && check.error) || 'unknown' };
    if (!check.hasUpdate) return { ok: true, hasUpdate: false };
    if (!updateManifest || !updateSignedInfo) return { ok: false, error: 'manifest-mismatch' };

    const manifest = updateManifest;
    const updater = getNsisUpdater();
    const currentInfo = updater.updateInfoAndProvider && updater.updateInfoAndProvider.info;
    const match = updateCore.updateInfoMatchesManifest(currentInfo, manifest);
    if (!match.ok) {
      updateLog('error', 'Signed manifest does not match updater info before download.');
      setUpdateState({ phase: 'error', scope: 'verify', error: 'manifest-mismatch', canCancel: false, canRetry: true, verified: false });
      return { ok: false, error: 'manifest-mismatch' };
    }

    const { CancellationToken } = require('electron-updater');
    updateDownloadToken = new CancellationToken();
    activeUpdateRequests.clear();
    try {
      setUpdateState({
        mode: 'nsis',
        phase: 'downloading',
        scope: 'download',
        latest: manifest.version,
        notes: manifest.releaseNotes,
        error: '',
        verified: false,
        canCancel: true,
        canRetry: false,
        percent: 0,
        transferred: 0,
        total: manifest.size || 0,
        bytesPerSecond: 0
      });
      const files = await updater.downloadUpdate(updateDownloadToken);
      setUpdateState({ canCancel: false });
      const downloadedFile = Array.isArray(files) && files.length
        ? files[0]
        : updater.downloadedUpdateHelper && updater.downloadedUpdateHelper.file;
      if (!downloadedFile) {
        updateLog('error', 'Updater finished without a downloaded file.');
        setUpdateState({ phase: 'error', scope: 'verify', error: 'file-missing', canCancel: false, canRetry: true, verified: false });
        return { ok: false, error: 'file-missing' };
      }
      const hashResult = await updateCore.verifyFileSha512(downloadedFile, manifest.sha512);
      if (!hashResult.ok) {
        updateLog('error', `Downloaded installer rejected: ${hashResult.error}`);
        updateDownloadedPath = '';
        updateManifest = null;
        setUpdateState({ phase: 'error', scope: 'verify', error: 'file-sha512', canCancel: false, canRetry: true, verified: false });
        return { ok: false, error: 'file-sha512' };
      }
      updateDownloadedPath = downloadedFile;
      updateManifest = manifest;
      updateSignedInfo = currentInfo;
      setUpdateState({
        phase: 'ready',
        scope: '',
        error: '',
        verified: true,
        canCancel: false,
        canRetry: false,
        percent: 100,
        transferred: updateState.total || 0
      });
      updateLog('info', `Update ${manifest.version} downloaded and SHA-512 verified.`);
      return { ok: true, phase: 'ready' };
    } catch (err) {
      const cancelled = isCancellationError(err) || Boolean(updateDownloadToken && updateDownloadToken.cancelled);
      if (cancelled) {
        updateLog('info', 'Update download cancelled by the user.');
        setUpdateState({ phase: 'cancelled', scope: 'download', error: '', canCancel: false, canRetry: true, verified: false });
        return { ok: false, error: 'cancelled', canceled: true };
      }
      const error = normalizeUpdateError(err);
      updateLog('error', `Update download failed: ${error}`);
      setUpdateState({ phase: 'error', scope: 'download', error, canCancel: false, canRetry: true, verified: false });
      return { ok: false, error };
    } finally {
      updateDownloadToken = null;
      activeUpdateRequests.clear();
    }
  })();
  try {
    return await updateDownloadPromise;
  } finally {
    updateDownloadPromise = null;
  }
}

function cancelUpdateDownloadNsis() {
  if (updateMode() !== 'nsis') return { ok: false, error: 'unsupported' };
  if (updateState.phase === 'downloading' && updateDownloadToken) {
    try {
      updateDownloadToken.cancel();
    } catch (err) {
      /* the token is already cancelled */
    }
    // electron-updater rejects its promise on cancel, but its full download
    // does not abort the request. Abort every request it created and close the
    // updater session connections so the download really stops.
    let abortedRequests = 0;
    for (const request of activeUpdateRequests) {
      try {
        if (request && typeof request.abort === 'function') {
          request.abort();
          abortedRequests += 1;
        }
      } catch (err) {
        /* the request may already be closed */
      }
    }
    activeUpdateRequests.clear();
    try {
      const updaterSession = session.fromPartition('electron-updater');
      if (updaterSession && typeof updaterSession.closeAllConnections === 'function') {
        updaterSession.closeAllConnections().catch(() => {});
      }
    } catch (err) {
      updateLog('warn', `Could not close updater connections: ${err && err.message ? err.message : err}`);
    }
    updateLog('info', `Cancel requested; aborted ${abortedRequests} updater request(s).`);
    return { ok: true, cancelRequested: true };
  }
  return { ok: true, cancelRequested: false, phase: updateState.phase };
}

async function installUpdateNsis() {
  if (updateMode() !== 'nsis') return { ok: false, error: 'unsupported' };
  if (updateInstalling) return { ok: false, error: 'busy' };
  if (updateState.phase !== 'ready' || !updateManifest || !updateDownloadedPath) {
    return { ok: false, error: updateState.phase === 'ready' ? 'not-verified' : 'not-ready' };
  }
  updateInstalling = true;
  try {
    const current = app.getVersion();
    // Validate the manifest again right before install.
    let freshManifest;
    try {
      freshManifest = await fetchSignedManifestNsis();
    } catch (err) {
      const error = normalizeUpdateError(err);
      updateLog('error', `Install blocked: manifest check failed (${error}).`);
      setUpdateState({ phase: 'error', scope: 'verify', error, canCancel: false, canRetry: true, verified: false });
      return { ok: false, error };
    }
    if (
      freshManifest.version !== updateManifest.version ||
      freshManifest.sha512 !== updateManifest.sha512 ||
      freshManifest.path !== updateManifest.path ||
      updateCore.compareVersions(freshManifest.version, current) <= 0
    ) {
      updateLog('error', 'Install blocked: manifest changed before install.');
      setUpdateState({ phase: 'error', scope: 'verify', error: 'manifest-mismatch', canCancel: false, canRetry: true, verified: false });
      return { ok: false, error: 'manifest-mismatch' };
    }
    // And validate the downloaded file again right before install.
    const hashResult = await updateCore.verifyFileSha512(updateDownloadedPath, freshManifest.sha512);
    if (!hashResult.ok) {
      updateLog('error', `Install blocked: downloaded file was changed (${hashResult.error}).`);
      setUpdateState({ phase: 'error', scope: 'verify', error: 'file-sha512', canCancel: false, canRetry: true, verified: false });
      return { ok: false, error: 'file-sha512' };
    }
    const updater = getNsisUpdater();
    const installerPath = updater.installerPath;
    if (!installerPath || path.resolve(installerPath) !== path.resolve(updateDownloadedPath)) {
      updateLog('error', 'Install blocked: installer path does not match the verified file.');
      setUpdateState({ phase: 'error', scope: 'verify', error: 'manifest-mismatch', canCancel: false, canRetry: true, verified: false });
      return { ok: false, error: 'manifest-mismatch' };
    }
    const match = updateCore.updateInfoMatchesManifest(updater.updateInfoAndProvider && updater.updateInfoAndProvider.info, freshManifest);
    if (!match.ok) {
      updateLog('error', 'Install blocked: updater info does not match the signed manifest.');
      setUpdateState({ phase: 'error', scope: 'verify', error: 'manifest-mismatch', canCancel: false, canRetry: true, verified: false });
      return { ok: false, error: 'manifest-mismatch' };
    }

    updateLog('info', `Installing verified update ${freshManifest.version}.`);
    setUpdateState({ phase: 'installing', scope: '', error: '', verified: true, canCancel: false, canRetry: false });
    // Close firewall/proxy work and save all data first; the installer kills a
    // running app after a short wait in --updated mode, so the app must exit
    // by itself right after quitAndInstall starts it.
    await prepareQuitCleanup();
    setImmediate(() => {
      try {
        updater.quitAndInstall(true, true);
      } catch (err) {
        updateLog('error', `quitAndInstall failed: ${err && err.message ? err.message : err}`);
      }
    });
    return { ok: true, installing: true };
  } catch (err) {
    const error = normalizeUpdateError(err);
    updateLog('error', `Install failed before start: ${error}`);
    setUpdateState({ phase: 'error', scope: 'verify', error, canCancel: false, canRetry: true, verified: false });
    return { ok: false, error };
  } finally {
    updateInstalling = false;
  }
}

async function checkPortableUpdate(manual) {
  const current = app.getVersion();
  if (manual) {
    setUpdateState({ mode: 'portable', phase: 'checking', scope: 'check', current, error: '', canCancel: false, canRetry: false });
  } else {
    updateState.mode = 'portable';
    updateState.current = current;
  }
  const apiUrl = updateTestApiUrl() || UPDATE_API_URL;
  const response = await fetchBytesWithTimeout(apiUrl, UPDATE_CHECK_TIMEOUT_MS, { Accept: 'application/vnd.github+json' });
  let result;
  if (response.error) {
    result = { ok: false, mode: 'portable', current, error: response.error };
  } else if (response.status === 404) {
    result = { ok: false, mode: 'portable', current, error: 'notfound' };
  } else if (!response.ok) {
    result = { ok: false, mode: 'portable', current, error: 'http' };
  } else if (response.buffer.length > 512 * 1024) {
    result = { ok: false, mode: 'portable', current, error: 'bad-feed' };
  } else {
    let data = null;
    try {
      data = JSON.parse(response.buffer.toString('utf8'));
    } catch (err) {
      data = null;
    }
    const latest = data && typeof data.tag_name === 'string'
      ? data.tag_name.trim().replace(/^v/i, '')
      : data && typeof data.version === 'string'
        ? data.version.trim().replace(/^v/i, '')
        : '';
    if (!latest || !updateCore.isValidVersion(latest)) {
      result = { ok: false, mode: 'portable', current, error: 'bad-feed' };
    } else {
      const hasUpdate = updateCore.compareVersions(latest, current) > 0;
      const notes = updateCore.sanitizeReleaseNotes(data && typeof data.body === 'string' ? data.body : '');
      if (hasUpdate) {
        setUpdateState({
          mode: 'portable',
          phase: 'available',
          scope: '',
          current,
          latest,
          notes,
          error: '',
          verified: false,
          canCancel: false,
          canRetry: false
        });
        if (!manual) revealUpdatePrompt();
      } else if (manual) {
        setUpdateState({
          mode: 'portable',
          phase: 'uptodate',
          scope: '',
          current,
          latest,
          notes: '',
          error: '',
          verified: false,
          canCancel: false,
          canRetry: false
        });
      } else if (updateState.phase === 'checking') {
        setUpdateState({ phase: 'idle', scope: '', current, error: '' });
      }
      result = { ok: true, mode: 'portable', current, latest, hasUpdate, notes, releasesUrl: UPDATE_RELEASES_PAGE };
    }
  }
  if (!result.ok) {
    if (manual) setUpdateState({ phase: 'idle', scope: '', current, error: '' });
    return result;
  }
  return result;
}

async function checkForUpdate(manual = true) {
  if (updateMode() === 'nsis') return checkNsisUpdate(manual);
  return checkPortableUpdate(manual);
}

async function runBackgroundUpdateCheck() {
  if (isQuitting) return;
  try {
    const result = await checkForUpdate(false);
    if (result && !result.ok) updateLog('info', `Background update check: ${result.error}`);
  } catch (err) {
    updateLog('warn', `Background update check failed: ${err && err.message ? err.message : err}`);
  }
}

function scheduleStartupUpdateCheck() {
  if (updateStartupScheduled) return;
  updateStartupScheduled = true;
  updateState.mode = updateMode();
  updateState.current = app.getVersion();
  const timer = setTimeout(() => {
    runBackgroundUpdateCheck().catch(() => {});
  }, UPDATE_STARTUP_DELAY_MS);
  if (timer.unref) timer.unref();
}

handleIpc('app:check-update', () => checkForUpdate(true));
handleIpc('update:get-state', () => updateStatePayload());
handleIpc('update:download', () => startUpdateDownloadNsis());
handleIpc('update:cancel', () => cancelUpdateDownloadNsis());
handleIpc('update:install', () => installUpdateNsis());

handleIpc('app:open-external', (event, url) => {
  if (!isAllowedExternalUrl(url)) return false;
  shell.openExternal(url).catch(() => {});
  return true;
});

/* «صفر کردن مصرف امروز»: today's history and the current boot session go
   back to zero; earlier history days stay as they are */
handleIpc('today:reset', () => {
  for (const entry of apps.values()) {
    entry.rxTotal = 0;
    entry.txTotal = 0;
  }
  sessions.clear();
  bootSession.in = 0;
  bootSession.out = 0;
  bootSession.apps = {};
  bootSession.runs = {};
  sessionDirty = true;
  history.days[dayKey(new Date())] = emptyDay();
  historyDirty = true;
  saveHistory();
  saveSession();
  updateTrayTip();
  broadcast(Date.now());
  return { ok: true };
});

/* spreadsheet export: neutralise formula starters, then escape quotes */
function csvSafeCell(value) {
  let text = String(value === null || value === undefined ? '' : value);
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/* Quit runs the firewall and proxy cleanup in the same queue, so it never
   races with a cut or reconnect that is still running. */
async function finalizeQuit() {
  let workDone = false;
  const work = enqueueBlockOp(async () => {
    if (block.rules.length) {
      const removed = await removeRules(block.rules);
      if (removed.ok) {
        block.rules = [];
        setBlockState('unblocked', { until: 0 });
      } else {
        // keep the names Windows did not confirm gone for the next start
        if (!removed.unknown) block.rules = block.rules.filter((name) => removed.left.includes(name));
        setBlockState('unknown', { until: 0 });
      }
    }
    try {
      if (block.proxyOff || readProxyJournal()) await restoreProxy();
    } catch (err) {
      proxyUnknown = true;
    }
    workDone = true;
  });
  // never hold the quit for long: the next start repeats the cleanup from the saved state
  await Promise.race([
    work.catch(() => null),
    new Promise((resolve) => setTimeout(resolve, 25000))
  ]);
  if (!workDone) setBlockState('unknown', { until: 0 });
  saveBlock();
  saveHistory();
  saveTotals();
  saveSession();
  if (iconDiskTimer) {
    clearTimeout(iconDiskTimer);
    iconDiskTimer = null;
    saveIconDisk();
  }
}

let quitCleanupPromise = null;

function prepareQuitCleanup() {
  if (quitCleanupPromise) return quitCleanupPromise;
  quitFinalizing = true;
  isQuitting = true;
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
  globalShortcut.unregisterAll();
  clearTimeout(blockTimer);
  clearTimeout(blockRetryTimer);
  clearTimeout(proxyRetryTimer);
  clearTimeout(startupCleanupTimer);
  startupCleanupTimer = null;
  clearInterval(hotkeyCheckTimer);
  clearInterval(closeCheckTimer);
  stopCollector();
  quitCleanupPromise = finalizeQuit()
    .catch(() => {})
    .finally(() => {
      quitAllowed = true;
    });
  return quitCleanupPromise;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    migrateUserData();
    loadSettings();
    history = loadHistory();
    totals = loadTotals();
    loadSession();
    ensureDay(dayKey(new Date()));
    loadBlock();
    loadIconDisk();
    applyHotkey();
    hotkeyCheckTimer = setInterval(ensureHotkey, 4000);
    createWindow();
    createTray();
    startCollector();
    closeCheckTimer = setInterval(checkClosedTargets, 3000);

    // retention and icon cleanup run after the window is up
    scheduleHistoryMaintenance(1200);

    // background update check: portable only announces; NSIS can download on click
    scheduleStartupUpdateCheck();

    // the window opens first; the firewall work runs a moment later
    // and stays async, inside the shared block queue
    startStartupCleanup();

    app.on('activate', showMainWindow);
  });

  // the app stays alive in the tray after the window is closed
  app.on('window-all-closed', () => {
    /* quit comes from the tray menu */
  });

  app.on('before-quit', (event) => {
    if (quitAllowed) return;
    event.preventDefault();
    if (quitFinalizing) return;
    prepareQuitCleanup().finally(() => {
      app.quit();
    });
  });
}
