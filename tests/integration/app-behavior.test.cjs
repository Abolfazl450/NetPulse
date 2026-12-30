'use strict';

/* Real Electron checks for the first-run language gate and Windows boot
   session storage. Temporary user-data folders are used; the real user data,
   proxy and firewall rules are never touched. */

const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const electronPath = require('electron');
const appVersion = require('../../package.json').version;

const results = [];
let failed = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function check(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
    process.stdout.write(`PASS ${name}\n`);
  } catch (err) {
    failed += 1;
    results.push(`FAIL ${name}: ${err.message}`);
    process.stdout.write(`FAIL ${name}: ${err.message}\n`);
  }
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
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}

function validSettings(overrides = {}) {
  return {
    schema: 1,
    pingHost: '1.1.1.1',
    theme: 'teal',
    language: 'fa',
    autoStart: false,
    startHidden: false,
    pauseHidden: true,
    historyDays: 366,
    ...overrides
  };
}

async function launchApp(prep) {
  const port = await getFreePort();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse-behavior-userdata-'));
  const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse-behavior-localappdata-'));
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
  child.stdout.on('data', (chunk) => { log += chunk.toString(); });
  child.stderr.on('data', (chunk) => { log += chunk.toString(); });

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
    try {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new Error(message.error.message || 'CDP error'));
        else if (message.result && message.result.exceptionDetails) {
          entry.reject(new Error(JSON.stringify(message.result.exceptionDetails).slice(0, 800)));
        } else entry.resolve(message.result && message.result.result ? message.result.result.value : undefined);
      }
    } catch (err) {
      /* ignore non-JSON CDP messages */
    }
  });

  function evaluate(expression, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP evaluate timeout: ${expression.slice(0, 100)}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); },
        timer
      });
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  }

  async function waitFor(expression, timeoutMs = 20000, label = '') {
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
    try { ws.close(); } catch (err) { /* ignore */ }
    killTree(child);
    await sleep(300);
    try {
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(localAppData, { recursive: true, force: true });
    } catch (err) { /* Windows may hold a file for a moment */ }
  }

  return { child, port, userData, localAppData, log: () => log, evaluate, waitFor, close };
}

async function waitAppReady(app) {
  await app.waitFor(
    "document.readyState === 'complete' && !!window.netwatch && !!document.getElementById('appVersion') && document.getElementById('appVersion').textContent !== '—'",
    25000,
    'app ready'
  );
}

async function testFreshFirstRun() {
  const app = await launchApp();
  try {
    await waitAppReady(app);
    assert.strictEqual(await app.evaluate("document.getElementById('appVersion').textContent"), appVersion);
    await app.waitFor("!document.getElementById('langGate').hidden", 8000, 'first-run language gate');
    assert.strictEqual(await app.evaluate("document.getElementById('langGate').getAttribute('role')"), 'dialog');
    await app.evaluate("document.getElementById('langGateEn').click(); true");
    await app.waitFor(
      "document.getElementById('langGate').hidden && document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'",
      8000,
      'English chosen and gate hidden'
    );
    const saved = JSON.parse(fs.readFileSync(path.join(app.userData, 'settings.json'), 'utf8'));
    assert.strictEqual(saved.language, 'en');
    assert.strictEqual(saved.languageChosen, true);
  } finally {
    await app.close();
  }
}

async function testLegacySettingsSkipGate() {
  const app = await launchApp(({ userData }) => {
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(validSettings({ language: 'en' })));
  });
  try {
    await waitAppReady(app);
    await sleep(500);
    assert.strictEqual(await app.evaluate("document.getElementById('langGate').hidden"), true, 'legacy valid language must skip the gate');
    assert.strictEqual(await app.evaluate('document.documentElement.lang'), 'en');
    const saved = JSON.parse(fs.readFileSync(path.join(app.userData, 'settings.json'), 'utf8'));
    assert.strictEqual(saved.languageChosen, true);
  } finally {
    await app.close();
  }
}

async function testInvalidLanguageShowsGate() {
  const app = await launchApp(({ userData }) => {
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(validSettings({ language: 'xx' })));
  });
  try {
    await waitAppReady(app);
    await app.waitFor("!document.getElementById('langGate').hidden", 8000, 'invalid language shows gate');
    await app.evaluate("document.getElementById('langGateFa').click(); true");
    await app.waitFor("document.getElementById('langGate').hidden && document.documentElement.lang === 'fa'", 8000, 'Persian chosen');
    const saved = JSON.parse(fs.readFileSync(path.join(app.userData, 'settings.json'), 'utf8'));
    assert.strictEqual(saved.language, 'fa');
    assert.strictEqual(saved.languageChosen, true);
  } finally {
    await app.close();
  }
}

function currentBootTimeMs() {
  return Math.round(Date.now() - os.uptime() * 1000);
}

async function testSameBootSessionKept() {
  const boot = currentBootTimeMs();
  const app = await launchApp(({ userData }) => {
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(validSettings({ languageChosen: true })));
    fs.writeFileSync(
      path.join(userData, 'session.json'),
      JSON.stringify({
        schema: 1,
        bootTimeMs: boot,
        in: 123456789,
        out: 9876543,
        apps: {
          'exe:c:\\program files\\demo\\demo.exe': { name: 'demo.exe', exe: 'C:\\Program Files\\Demo\\demo.exe', in: 50000000, out: 100000 }
        },
        runs: {}
      })
    );
  });
  try {
    await waitAppReady(app);
    const snap = await app.waitFor(
      `(async () => { const s = await window.netwatch.snapshotGet(); return s && s.net && s.net.in >= 123456789 ? s : null; })()`,
      15000,
      'same boot session loaded'
    );
    assert.ok(snap.net.out >= 9876543, 'upload of the same boot must be kept');
    assert.ok(snap.net.in < 500000000, 'session must not grow by a huge fake amount');
  } finally {
    await app.close();
  }
}

async function testOldBootSessionReset() {
  const oldBoot = currentBootTimeMs() - 3600000;
  const app = await launchApp(({ userData }) => {
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(validSettings({ languageChosen: true })));
    fs.writeFileSync(
      path.join(userData, 'session.json'),
      JSON.stringify({
        schema: 1,
        bootTimeMs: oldBoot,
        in: 999999999999,
        out: 888888888888,
        apps: {
          'exe:c:\\program files\\demo\\demo.exe': { name: 'demo.exe', exe: 'C:\\Program Files\\Demo\\demo.exe', in: 999999999999, out: 888888888888 }
        },
        runs: { '1:1': { rx: 999999999999, tx: 888888888888 } }
      })
    );
  });
  try {
    await waitAppReady(app);
    const snap = await app.waitFor(
      `(async () => { const s = await window.netwatch.snapshotGet(); return s && s.net && s.net.in < 1000000000 && s.net.out < 1000000000 ? s : null; })()`,
      15000,
      'old boot session reset'
    );
    assert.ok(snap.net.in < 1000000000);
    assert.ok(snap.net.out < 1000000000);
    const oldApp = (snap.apps || []).find((item) => item.exe && item.exe.toLowerCase().includes('demo.exe'));
    assert.strictEqual(oldApp, undefined, 'old boot app total must not appear');
  } finally {
    await app.close();
  }
}

async function main() {
  await check('Fresh install: language gate is shown and English choice is saved', testFreshFirstRun);
  await check('Existing valid language: language gate is not shown again', testLegacySettingsSkipGate);
  await check('Missing/invalid language: language gate is shown and Persian choice is saved', testInvalidLanguageShowsGate);
  await check('Same Windows boot: session usage is kept across NetPulse start', testSameBootSessionKept);
  await check('Old Windows boot: previous session usage is not added to the new session', testOldBootSessionReset);
  process.stdout.write(`\n${results.length - failed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exit(1);
});
