'use strict';

/* Guard for the firewall app picker.
   It has three jobs:
   1. decide which executable paths are valid for selection;
   2. protect Windows processes and system folders from ever being cut;
   3. merge many processes of one executable path into one app row.
   main.js uses it for every IPC write, the saved block.json file and the
   running-process list. The page only shows the flags that main sends. */

const fs = require('fs');
const path = require('path');

const MAX_EXE_PATH = 1024;

/* System processes that must never be cut. The name is checked on its own,
   so a copy in another folder is protected too. */
const PROTECTED_NAMES = Object.freeze([
  'system',
  'registry',
  'smss.exe',
  'csrss.exe',
  'wininit.exe',
  'services.exe',
  'lsass.exe',
  'winlogon.exe',
  'svchost.exe',
  'spoolsv.exe',
  'dwm.exe',
  'fontdrvhost.exe',
  'explorer.exe'
]);
const PROTECTED_NAME_SET = new Set(PROTECTED_NAMES);

function normalizeExePath(exePath) {
  if (typeof exePath !== 'string') return '';
  const raw = exePath.trim().replace(/^"|"$/g, '');
  if (!raw || raw.length > MAX_EXE_PATH || raw.includes('\0')) return '';
  if (/(^|[\\/])\.\.([\\/]|$)/.test(raw)) return '';
  if (!/^[A-Za-z]:[\\/]/.test(raw)) return '';
  let normalized;
  try {
    normalized = path.win32.normalize(raw);
  } catch (err) {
    return '';
  }
  if (!path.win32.isAbsolute(normalized)) return '';
  return normalized.replace(/\//g, '\\');
}

function isExecutableName(exePath) {
  return /\.(exe|com)$/i.test(String(exePath || ''));
}

function resolveRealPath(exePath) {
  try {
    const real = fs.realpathSync.native(exePath);
    return typeof real === 'string' && real ? real : '';
  } catch (err) {
    return '';
  }
}

function systemRoots(options = {}) {
  const roots = new Set();
  const sources = [options.systemRoot, process.env.SystemRoot, process.env.WINDIR, 'C:\\Windows'];
  for (const value of sources) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const normalized = normalizeExePath(value);
    if (!normalized) continue;
    roots.add(normalized.replace(/\\+$/, '').toLowerCase());
  }
  return Array.from(roots);
}

function sensitiveDirs(options = {}) {
  const dirs = [];
  for (const root of systemRoots(options)) {
    dirs.push(`${root}\\system32`, `${root}\\syswow64`);
  }
  return Array.from(new Set(dirs));
}

/* Returns { protected, reason } for one executable path.
   reason is 'system-process' for a protected image name and 'system-folder'
   for any file inside Windows\System32 or Windows\SysWOW64. The real path is
   checked too, so short 8.3 names, links and mixed case do not get around it. */
function protectionFor(exePath, options = {}) {
  const normalized = normalizeExePath(exePath);
  if (!normalized) return { protected: false, reason: '' };
  const candidates = [normalized];
  if (options.resolveReal !== false) {
    const real = resolveRealPath(normalized);
    const cleanReal = real ? normalizeExePath(real) : '';
    if (cleanReal && !candidates.includes(cleanReal)) candidates.push(cleanReal);
  }
  for (const candidate of candidates) {
    const base = path.win32.basename(candidate).toLowerCase();
    if (PROTECTED_NAME_SET.has(base)) return { protected: true, reason: 'system-process' };
  }
  const dirs = sensitiveDirs(options);
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    for (const dir of dirs) {
      if (lower === dir || lower.startsWith(`${dir}\\`)) return { protected: true, reason: 'system-folder' };
    }
  }
  return { protected: false, reason: '' };
}

function isProtectedProcessName(name) {
  const text = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (!text) return false;
  const base = path.win32.basename(text.replace(/\//g, '\\'));
  return PROTECTED_NAME_SET.has(base) || PROTECTED_NAME_SET.has(`${base}.exe`);
}

/* Full facts about one path. valid means "a local absolute .exe/.com path
   with no traversal"; protected is separate so the list can show it. */
function inspectExecutable(exePath, options = {}) {
  const normalized = normalizeExePath(exePath);
  if (!normalized || !isExecutableName(normalized)) {
    return { valid: false, exe: '', protected: false, protection: '', fileExists: false };
  }
  let canonical = normalized;
  let fileExists = false;
  try {
    const stat = fs.statSync(normalized);
    fileExists = stat.isFile();
  } catch (err) {
    fileExists = false;
  }
  if (options.resolveReal !== false) {
    const real = resolveRealPath(normalized);
    const cleanReal = real ? normalizeExePath(real) : '';
    if (cleanReal) canonical = cleanReal;
  }
  const guard = protectionFor(canonical, options);
  return {
    valid: true,
    exe: canonical,
    protected: guard.protected,
    protection: guard.reason,
    fileExists
  };
}

/* ok means "this path can be selected for a firewall rule".
   reason is 'invalid', 'missing' or the protection reason. */
function validateExecutable(exePath, options = {}) {
  const info = inspectExecutable(exePath, options);
  if (!info.valid) return { ok: false, protected: false, reason: 'invalid', exe: '' };
  if (info.protected) return { ok: false, protected: true, reason: info.protection, exe: info.exe };
  if (options.requireFile && !info.fileExists) {
    return { ok: false, protected: false, reason: 'missing', exe: info.exe };
  }
  return { ok: true, protected: false, reason: '', exe: info.exe };
}

/* Checks a whole selection before it is saved or sent to Windows.
   Duplicates collapse; any invalid or protected item is reported in rejected
   so the caller can refuse the write. Closed apps stay selected because a
   saved path does not have to exist now. */
function sanitizeSelection(items, options = {}) {
  if (!Array.isArray(items)) {
    return { selected: [], rejected: [{ exe: '', name: '', reason: 'invalid', protected: false }] };
  }
  const selected = [];
  const rejected = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      rejected.push({ exe: '', name: '', reason: 'invalid', protected: false });
      continue;
    }
    const rawExe = typeof item.exe === 'string' ? item.exe : '';
    const rawName = typeof item.name === 'string' ? item.name.trim().slice(0, 200) : '';
    const check = validateExecutable(rawExe, { ...options, requireFile: options.requireFile === true });
    if (!check.ok) {
      rejected.push({
        exe: rawExe.trim().replace(/^"|"$/g, '').slice(0, 300),
        name: rawName,
        reason: check.reason,
        protected: Boolean(check.protected)
      });
      continue;
    }
    const key = check.exe.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push({
      exe: check.exe,
      name: rawName || path.win32.basename(check.exe) || 'app'
    });
  }
  return { selected, rejected };
}

/* Turns raw process rows ({ pid, name, exe, windowed }) into one row per
   executable path. The process with the main window wins, then the lowest
   PID. Every row keeps the count of processes and the protection flag. */
function mergeProcessRows(rows, options = {}) {
  const merged = new Map();
  if (!Array.isArray(rows)) return [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const info = inspectExecutable(row.exe, options);
    if (!info.valid) continue;
    if (options.requireFile && !info.fileExists) continue;
    const pidValue = Number(row.pid);
    const pid = Number.isFinite(pidValue) ? pidValue : 0;
    const windowed = Boolean(row.windowed);
    const rawName = typeof row.name === 'string' ? row.name.trim().slice(0, 200) : '';
    const name = rawName || path.win32.basename(info.exe) || 'app';
    const key = info.exe.toLowerCase();
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        exe: info.exe,
        name,
        pid,
        pids: 1,
        windowed,
        background: !windowed,
        protected: info.protected,
        protection: info.protection
      });
      continue;
    }
    existing.pids += 1;
    const better =
      (windowed && !existing.windowed) ||
      (windowed === existing.windowed && pid > 0 && (existing.pid === 0 || pid < existing.pid));
    if (better) {
      existing.name = name;
      existing.pid = pid;
      existing.windowed = windowed;
      existing.background = !windowed;
    }
    existing.protected = existing.protected || info.protected;
    if (!existing.protection && info.protection) existing.protection = info.protection;
  }
  return Array.from(merged.values());
}

module.exports = {
  PROTECTED_NAMES,
  MAX_EXE_PATH,
  normalizeExePath,
  isProtectedProcessName,
  protectionFor,
  inspectExecutable,
  validateExecutable,
  sanitizeSelection,
  mergeProcessRows
};
