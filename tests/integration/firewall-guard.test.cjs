'use strict';

/* Real Electron checks for the firewall app list and its guard.
   The app runs with a temporary user-data folder and a temporary LOCALAPPDATA.
   The test never calls Cut/Reconnect, so no Windows Firewall rule, system
   proxy setting or real block.json file is changed. */

const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const electronPath = require('electron');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`PASS ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`FAIL ${name}: ${err.message}\n`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      child.kill('SIGKILL');
    } catch (err) {
      /* already gone */
    }
  }
}

function imageRunning(name) {
  if (process.platform !== 'win32') return false;
  try {
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `@(Get-Process -Name ${name} -ErrorAction SilentlyContinue).Count`],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    );
    return parseInt(String(result.stdout || '0').trim(), 10) > 0;
  } catch (err) {
    return false;
  }
}

async function launchApp(prep) {
  const port = await getFreePort();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse-guard-userdata-'));
  const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse-guard-localappdata-'));
  if (typeof prep === 'function') prep({ userData, localAppData });
  const child = spawn(
    electronPath,
    ['.', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`, '--disable-gpu', '--no-proxy-server'],
    {
      cwd: root,
      env: { ...process.env, LOCALAPPDATA: localAppData },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  let log = '';
  child.stdout.on('data', (chunk) => {
    log += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    log += chunk.toString();
  });

  let target = null;
  for (let i = 0; i < 200; i += 1) {
    if (child.exitCode !== null) throw new Error(`Electron exited early (${child.exitCode}): ${log.slice(-2000)}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      target = list.find((item) => item.type === 'page' && item.url && item.url.includes('renderer/index.html'));
      if (target && target.webSocketDebuggerUrl) break;
    } catch (err) {
      /* still starting */
    }
    await sleep(100);
  }
  if (!target) {
    killTree(child);
    throw new Error(`No CDP page target: ${log.slice(-2000)}`);
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP websocket failed')), { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (err) {
      return;
    }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message || 'CDP error'));
      else if (message.result && message.result.exceptionDetails) {
        entry.reject(new Error(`Renderer exception: ${JSON.stringify(message.result.exceptionDetails).slice(0, 800)}`));
      } else entry.resolve(message.result && message.result.result ? message.result.result.value : undefined);
    }
  });

  function evaluate(expression, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP evaluate timeout: ${expression.slice(0, 120)}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
        timer
      });
      ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      );
    });
  }

  async function waitFor(expression, timeoutMs = 25000, label = '') {
    const start = Date.now();
    let last;
    while (Date.now() - start < timeoutMs) {
      try {
        last = await evaluate(expression);
        if (last) return last;
      } catch (err) {
        last = err.message;
      }
      await sleep(100);
    }
    throw new Error(`Timeout waiting for ${label || expression} (last=${JSON.stringify(last)}); log=${log.slice(-2000)}`);
  }

  async function close() {
    try {
      ws.close();
    } catch (err) {
      /* ignore */
    }
    killTree(child);
    await sleep(300);
    try {
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(localAppData, { recursive: true, force: true });
    } catch (err) {
      /* Windows may still hold a file for a moment */
    }
  }

  return { child, userData, log: () => log, evaluate, waitFor, close };
}

const CLOSED_APP = 'C:\\Program Files\\NetPulse Test\\Closed App.exe';

function writeTamperedBlockFile(userData) {
  fs.writeFileSync(
    path.join(userData, 'block.json'),
    JSON.stringify({
      schema: 1,
      selected: [
        { exe: electronPath, name: 'electron.exe' },
        { exe: 'C:\\Windows\\System32\\svchost.exe', name: 'svchost.exe' },
        { exe: '..\\evil.exe', name: 'evil' },
        { exe: CLOSED_APP, name: 'Closed App' }
      ],
      hotkey: '',
      hotkeyOn: false,
      timerOn: false,
      timerSeconds: 300,
      rules: [],
      proxyOff: false,
      unblockClosed: false,
      state: 'unblocked'
    }),
    'utf8'
  );
}

async function main() {
  const chromeRunning = imageRunning('chrome');
  const firefoxRunning = imageRunning('firefox');
  process.stdout.write(`NOTE chrome running=${chromeRunning} firefox running=${firefoxRunning}\n`);

  const app = await launchApp(({ userData }) => writeTamperedBlockFile(userData));
  try {
    await app.waitFor(
      "document.readyState === 'complete' && !!window.netwatch && !!document.getElementById('appVersion') && document.getElementById('appVersion').textContent !== '—'",
      25000,
      'app ready'
    );

    await check('tampered block.json is cleaned on load: protected and bad paths are removed', async () => {
      const state = await app.evaluate('window.netwatch.blockGet()');
      const exes = state.selected.map((item) => item.exe.toLowerCase());
      assert.ok(exes.includes(electronPath.toLowerCase()), 'valid app stays selected');
      assert.ok(exes.includes(CLOSED_APP.toLowerCase()), 'closed app stays selected');
      assert.ok(!exes.some((exe) => exe.includes('svchost.exe')), 'protected system app is removed');
      assert.ok(!exes.some((exe) => exe.includes('evil.exe')), 'invalid path is removed');
    });

    await check('IPC: protected and invalid selections are rejected and the old selection stays', async () => {
      const before = await app.evaluate('window.netwatch.blockGet()');
      const attempts = [
        { selected: [{ exe: 'C:\\Windows\\System32\\svchost.exe', name: 'svchost.exe' }], expect: 'protected' },
        { selected: [{ exe: 'C:\\Windows\\System32\\cmd.exe', name: 'cmd.exe' }], expect: 'protected' },
        { selected: [{ exe: 'C:\\Temp\\lsass.exe', name: 'lsass.exe' }], expect: 'protected' },
        { selected: [{ exe: '..\\evil.exe', name: 'evil' }], expect: 'invalid' },
        { selected: [{ exe: 'C:\\Program Files\\note.txt', name: 'note' }], expect: 'invalid' },
        { selected: 'not-an-array', expect: 'invalid' }
      ];
      for (const attempt of attempts) {
        const result = await app.evaluate(`window.netwatch.blockSet(${JSON.stringify({ selected: attempt.selected })})`);
        assert.strictEqual(result.ok, false, `must reject: ${JSON.stringify(attempt.selected)}`);
        assert.strictEqual(result.code, attempt.expect, `wrong code for ${JSON.stringify(attempt.selected)}`);
      }
      const mixed = await app.evaluate(
        `window.netwatch.blockSet(${JSON.stringify({
          selected: [
            { exe: electronPath, name: 'electron.exe' },
            { exe: 'C:\\Windows\\System32\\svchost.exe', name: 'svchost.exe' }
          ]
        })})`
      );
      assert.strictEqual(mixed.ok, false);
      assert.strictEqual(mixed.code, 'protected');
      const after = await app.evaluate('window.netwatch.blockGet()');
      assert.deepStrictEqual(
        after.selected.map((item) => item.exe.toLowerCase()).sort(),
        before.selected.map((item) => item.exe.toLowerCase()).sort(),
        'a rejected request must not change the selection'
      );
      const disk = JSON.parse(fs.readFileSync(path.join(app.userData, 'block.json'), 'utf8'));
      const diskExes = disk.selected.map((item) => String(item.exe).toLowerCase());
      assert.ok(!diskExes.some((exe) => exe.includes('svchost.exe')), 'protected app is not written to disk');
      assert.ok(!diskExes.some((exe) => exe.includes('evil.exe')), 'invalid path is not written to disk');
    });

    await check('IPC: a valid selection is saved and duplicates collapse', async () => {
      const result = await app.evaluate(
        `window.netwatch.blockSet(${JSON.stringify({
          selected: [
            { exe: electronPath, name: 'electron.exe' },
            { exe: electronPath.toUpperCase(), name: 'electron again' },
            { exe: CLOSED_APP, name: 'Closed App' }
          ]
        })})`
      );
      assert.strictEqual(result.ok, true, result.detail || '');
      const exes = result.state.selected.map((item) => item.exe.toLowerCase());
      assert.strictEqual(exes.length, 2, 'duplicate path collapses');
      assert.ok(exes.includes(electronPath.toLowerCase()));
      assert.ok(exes.includes(CLOSED_APP.toLowerCase()));
    });

    await check('running-process source sees Chrome and Firefox even behind a local proxy', async () => {
      const result = await app.evaluate('window.netwatch.blockProcesses()');
      assert.strictEqual(result.ok, true, 'process list query must work');
      assert.ok(Array.isArray(result.apps) && result.apps.length > 0, 'list must not be empty');
      const exes = result.apps.map((item) => String(item.exe).toLowerCase());
      assert.strictEqual(new Set(exes).size, exes.length, 'one row per executable path');
      for (const item of result.apps) {
        assert.ok(/^[a-z]:\\.+\.(exe|com)$/i.test(item.exe), `valid exe path: ${item.exe}`);
        assert.strictEqual(typeof item.protected, 'boolean');
        assert.ok(Number(item.pids) >= 1, 'process count is kept');
        if (item.protected) assert.ok(item.protection === 'system-process' || item.protection === 'system-folder', 'protected rows carry a reason');
        if (/\\windows\\(system32|syswow64)\\/i.test(item.exe.replace(/\//g, '\\'))) {
          assert.strictEqual(item.protected, true, `system folder file must be protected: ${item.exe}`);
        }
      }
      if (chromeRunning) {
        const chrome = result.apps.find((item) => /\\chrome\.exe$/i.test(item.exe));
        assert.ok(chrome, 'Chrome must be in the process list');
        assert.strictEqual(chrome.protected, false, 'Chrome must be selectable');
      }
      if (firefoxRunning) {
        const firefox = result.apps.find((item) => /\\firefox\.exe$/i.test(item.exe));
        assert.ok(firefox, 'Firefox must be in the process list');
        assert.strictEqual(firefox.protected, false, 'Firefox must be selectable');
      }
    });

    await check('Firewall UI: one row per exe, protected rows disabled, scope note shown', async () => {
      await app.evaluate('document.querySelector(\'.tab[data-tab="stats"]\').click(); true');
      await app.waitFor(
        "(() => { const items = [...document.querySelectorAll('#pickList .pick-item')]; return items.length > 0 && items.some((b) => b.dataset.protected === '1'); })()",
        25000,
        'firewall pick list'
      );
      const ui = await app.evaluate(`(() => {
        const items = [...document.querySelectorAll('#pickList .pick-item')].map((b) => ({
          exe: b.dataset.exe || '',
          name: b.dataset.name || '',
          protected: b.dataset.protected === '1',
          disabled: b.disabled,
          reason: (b.querySelector('.pick-reason') || {}).textContent || '',
          tag: (b.querySelector('.pick-tag') || {}).textContent || '',
          cls: b.className
        }));
        const exes = items.map((item) => item.exe.toLowerCase());
        const scope = document.querySelector('[data-i18n="settings.appsScopeNote"]');
        return {
          items,
          duplicates: exes.filter((exe, index) => exes.indexOf(exe) !== index),
          scopeNote: scope ? scope.textContent.trim() : ''
        };
      })()`);
      assert.strictEqual(ui.duplicates.length, 0, 'no duplicate rows for one exe');
      assert.ok(ui.scopeNote.length > 0, 'the note about all windows of the app is shown');
      const protectedItems = ui.items.filter((item) => item.protected);
      assert.ok(protectedItems.length > 0, 'protected system processes are listed with a reason');
      for (const item of protectedItems) {
        assert.strictEqual(item.disabled, true, `protected row must be disabled: ${item.exe}`);
        assert.ok(item.cls.includes('is-protected'));
        assert.ok(item.reason.length > 0, 'protected row shows a short reason');
        assert.ok(item.tag.length > 0);
      }
      const selectable = ui.items.find((item) => item.exe.toLowerCase() === electronPath.toLowerCase());
      assert.ok(selectable, 'running electron.exe is listed');
      assert.strictEqual(selectable.protected, false);
      assert.strictEqual(selectable.disabled, false);
      if (chromeRunning) {
        const chrome = ui.items.find((item) => /\\chrome\.exe$/i.test(item.exe));
        assert.ok(chrome, 'Chrome row is shown in the Firewall list');
        assert.strictEqual(chrome.protected, false);
        assert.strictEqual(chrome.disabled, false);
      }
      if (firefoxRunning) {
        const firefox = ui.items.find((item) => /\\firefox\.exe$/i.test(item.exe));
        assert.ok(firefox, 'Firefox row is shown in the Firewall list');
        assert.strictEqual(firefox.protected, false);
        assert.strictEqual(firefox.disabled, false);
      }
      const closed = ui.items.find((item) => item.exe.toLowerCase() === CLOSED_APP.toLowerCase());
      assert.ok(closed, 'selected closed app stays in the list');
      assert.strictEqual(closed.protected, false);
      assert.ok(closed.tag.length > 0, 'closed app has a status tag');

      // A click on a protected row must not change the selection.
      const before = await app.evaluate('window.netwatch.blockGet().then((s) => s.selected.length)');
      await app.evaluate("(() => { const row = document.querySelector('#pickList .pick-item[data-protected=\"1\"]'); if (row) row.click(); return true; })()");
      const after = await app.evaluate('window.netwatch.blockGet().then((s) => s.selected.length)');
      assert.strictEqual(after, before, 'protected row cannot be selected by a click');
    });
  } finally {
    await app.close();
  }

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exitCode = 1;
});
