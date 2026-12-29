'use strict';

/* Unit tests for the firewall app guard: path checks, Windows process
   protection, selection cleanup and merging of many processes of one app.
   These tests touch no real firewall rule and no proxy setting. */

const assert = require('assert');
const guard = require('../../block-guard');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write(`PASS ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`FAIL ${name}: ${err.message}\n`);
  }
}

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const FIREFOX = 'C:\\Program Files\\Mozilla Firefox\\firefox.exe';
const OPTIONS = { systemRoot: 'C:\\Windows', resolveReal: false };

test('Chrome and Firefox are valid and not protected', () => {
  for (const exe of [CHROME, FIREFOX]) {
    const check = guard.validateExecutable(exe, OPTIONS);
    assert.strictEqual(check.ok, true, `${exe} should be allowed`);
    assert.strictEqual(check.protected, false);
    assert.strictEqual(check.reason, '');
  }
});

test('protected system process names are rejected everywhere', () => {
  const names = ['System', 'svchost.exe', 'LSASS.EXE', 'services.exe', 'csrss.exe', 'winlogon.exe', 'smss.exe', 'wininit.exe', 'registry', 'explorer.exe'];
  for (const name of names) {
    assert.strictEqual(guard.isProtectedProcessName(name), true, `${name} is a system name`);
  }
  const checks = [
    'C:\\Windows\\System32\\svchost.exe',
    'C:\\Windows\\System32\\lsass.exe',
    'C:\\Windows\\System32\\services.exe',
    'C:\\Windows\\System32\\csrss.exe',
    'C:\\Windows\\System32\\winlogon.exe',
    'C:\\Windows\\System32\\smss.exe',
    'C:\\Temp\\copies\\svchost.exe'
  ];
  for (const exe of checks) {
    const result = guard.validateExecutable(exe, OPTIONS);
    assert.strictEqual(result.ok, false, `${exe} must be rejected`);
    assert.strictEqual(result.protected, true, `${exe} must be protected`);
  }
});

test('any executable inside Windows\\System32 and SysWOW64 is protected', () => {
  const checks = [
    'C:\\Windows\\System32\\cmd.exe',
    'c:\\windows\\SYSTEM32\\notepad.exe',
    'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    'C:\\Windows\\SysWOW64\\cmd.exe',
    'C:\\WINDOWS\\system32\\drivers\\etc\\tool.exe'
  ];
  for (const exe of checks) {
    const result = guard.validateExecutable(exe, OPTIONS);
    assert.strictEqual(result.ok, false, `${exe} must be rejected`);
    assert.strictEqual(result.protected, true, `${exe} must be protected`);
    assert.strictEqual(result.reason, 'system-folder');
  }
  const custom = guard.validateExecutable('D:\\Win\\System32\\cmd.exe', { systemRoot: 'D:\\Win', resolveReal: false });
  assert.strictEqual(custom.protected, true);
});

test('normal programs in other folders are not protected', () => {
  const paths = [
    CHROME,
    FIREFOX,
    'C:\\Users\\Administrator\\AppData\\Local\\Discord\\app-1.0.9275\\Discord.exe',
    'C:\\Users\\Administrator\\AppData\\Local\\Medal\\current\\Medal.exe',
    'C:\\Program Files\\Pingura\\Pingura.exe',
    'C:\\Program Files\\Some App\\tool.exe'
  ];
  for (const exe of paths) {
    const result = guard.validateExecutable(exe, OPTIONS);
    assert.strictEqual(result.ok, true, `${exe} should be allowed`);
    assert.strictEqual(result.protected, false);
  }
});

test('invalid paths and non executable files are rejected', () => {
  const bad = [
    '',
    '   ',
    'chrome.exe',
    'Program Files\\chrome.exe',
    '..\\evil.exe',
    'C:\\Program Files\\..\\Windows\\System32\\cmd.exe',
    '\\\\server\\share\\chrome.exe',
    'C:\\Program Files\\app.txt',
    'C:\\Program Files\\app',
    'C:\\Program Files\\app.exe\0hidden',
    `C:\\${'a'.repeat(guard.MAX_EXE_PATH)}\\app.exe`
  ];
  for (const exe of bad) {
    const result = guard.validateExecutable(exe, OPTIONS);
    assert.strictEqual(result.ok, false, `${JSON.stringify(exe)} must be rejected`);
    assert.strictEqual(result.reason, 'invalid');
  }
  const quoted = guard.validateExecutable(`"${CHROME}"`, OPTIONS);
  assert.strictEqual(quoted.ok, true, 'quoted path is accepted');
  assert.strictEqual(quoted.exe, CHROME);
});

test('sanitizeSelection keeps valid apps, drops duplicates and keeps closed apps', () => {
  const closed = 'C:\\Program Files\\NetPulse Test\\ClosedApp.exe';
  const result = guard.sanitizeSelection(
    [
      { exe: CHROME, name: 'Chrome' },
      { exe: CHROME.toUpperCase(), name: 'Chrome again' },
      { exe: FIREFOX, name: 'Firefox' },
      { exe: closed, name: 'Closed App' }
    ],
    OPTIONS
  );
  assert.strictEqual(result.rejected.length, 0);
  assert.strictEqual(result.selected.length, 3);
  assert.deepStrictEqual(result.selected.map((item) => item.name), ['Chrome', 'Firefox', 'Closed App']);
  assert.ok(result.selected.some((item) => item.exe.toLowerCase() === closed.toLowerCase()), 'closed app stays selected');
});

test('sanitizeSelection reports protected and invalid items', () => {
  const result = guard.sanitizeSelection(
    [
      { exe: 'C:\\Windows\\System32\\svchost.exe', name: 'svchost' },
      { exe: 'C:\\Windows\\System32\\cmd.exe', name: 'cmd' },
      { exe: '..\\evil.exe', name: 'evil' },
      null,
      'text'
    ],
    OPTIONS
  );
  assert.strictEqual(result.selected.length, 0);
  assert.strictEqual(result.rejected.length, 5);
  assert.strictEqual(result.rejected[0].protected, true);
  assert.strictEqual(result.rejected[1].protected, true);
  assert.strictEqual(result.rejected[2].protected, false);
  assert.strictEqual(guard.sanitizeSelection('not an array', OPTIONS).rejected.length, 1);
});

test('mergeProcessRows merges Chrome processes into one app and prefers the window', () => {
  const rows = [
    { pid: 100, name: 'chrome.exe', exe: CHROME, windowed: false },
    { pid: 55, name: 'chrome.exe', exe: CHROME, windowed: true },
    { pid: 40, name: 'chrome.exe', exe: CHROME.toLowerCase(), windowed: false },
    { pid: 70, name: 'chrome.exe', exe: CHROME, windowed: false },
    { pid: 90, name: 'firefox.exe', exe: FIREFOX, windowed: false },
    { pid: 91, name: 'firefox.exe', exe: FIREFOX, windowed: true },
    { pid: 92, name: 'firefox.exe', exe: FIREFOX, windowed: false }
  ];
  const merged = guard.mergeProcessRows(rows, OPTIONS);
  assert.strictEqual(merged.length, 2);
  const chrome = merged.find((item) => /chrome\.exe$/i.test(item.exe));
  const firefox = merged.find((item) => /firefox\.exe$/i.test(item.exe));
  assert.ok(chrome, 'Chrome must be in the list');
  assert.ok(firefox, 'Firefox must be in the list');
  assert.strictEqual(chrome.pids, 4);
  assert.strictEqual(chrome.pid, 55, 'the process with the main window is used');
  assert.strictEqual(chrome.windowed, true);
  assert.strictEqual(chrome.background, false);
  assert.strictEqual(chrome.protected, false);
  assert.strictEqual(firefox.pids, 3);
  assert.strictEqual(firefox.pid, 91);
  assert.strictEqual(firefox.windowed, true);
});

test('mergeProcessRows merges case variants and marks protected rows', () => {
  const merged = guard.mergeProcessRows(
    [
      { pid: 10, name: 'svchost.exe', exe: 'C:\\Windows\\System32\\svchost.exe', windowed: false },
      { pid: 12, name: 'svchost.exe', exe: 'c:\\windows\\system32\\SVCHOST.EXE', windowed: false },
      { pid: 4, name: 'System', exe: '', windowed: false },
      { pid: 5, name: 'bad', exe: 'relative\\app.exe', windowed: false },
      { pid: 6, name: 'tool', exe: 'C:\\Windows\\System32\\cmd.exe', windowed: false }
    ],
    OPTIONS
  );
  assert.strictEqual(merged.length, 2, 'System and bad paths are skipped, svchost and cmd stay as rows');
  const svchost = merged.find((item) => /svchost\.exe$/i.test(item.exe));
  assert.ok(svchost);
  assert.strictEqual(svchost.pids, 2);
  assert.strictEqual(svchost.protected, true);
  assert.strictEqual(svchost.protection, 'system-process');
  const cmd = merged.find((item) => /cmd\.exe$/i.test(item.exe));
  assert.ok(cmd);
  assert.strictEqual(cmd.protected, true);
  assert.strictEqual(cmd.protection, 'system-folder');
});

test('merged rows are unique by executable path', () => {
  const rows = [];
  for (let i = 0; i < 30; i += 1) rows.push({ pid: 1000 + i, name: 'chrome.exe', exe: CHROME, windowed: i === 7 });
  const merged = guard.mergeProcessRows(rows, OPTIONS);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].pids, 30);
  assert.strictEqual(merged[0].pid, 1007);
});

process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exitCode = 1;
