'use strict';

/* Real Electron UI integration tests for the update flow.
   Everything runs against a local HTTP test server, a temporary user-data
   folder and a temporary LOCALAPPDATA folder. The real user data, proxy and
   firewall rules are not changed. The app is never asked to run an installer. */

const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const core = require('../../update-core');

const root = path.join(__dirname, '..', '..');
const electronPath = require('electron');
const appVersion = require('../../package.json').version;
const nextVersion = '1.0.2';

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

function startServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}` });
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

async function launchApp(envExtra, prep) {
  const port = await getFreePort();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse-update-userdata-'));
  const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'netpulse-update-localappdata-'));
  if (typeof prep === 'function') prep({ userData, localAppData, port });
  const child = spawn(
    electronPath,
    ['.', `--user-data-dir=${userData}`, `--remote-debugging-port=${port}`, '--disable-gpu', '--no-proxy-server'],
    {
      cwd: root,
      env: { ...process.env, LOCALAPPDATA: localAppData, ...envExtra },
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

  function evaluate(expression, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP evaluate timeout: ${expression.slice(0, 100)}`));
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

  return { child, port, userData, localAppData, log: () => log, evaluate, waitFor, close };
}

async function waitAppReady(app) {
  await app.waitFor(
    "document.readyState === 'complete' && !!window.netwatch && !!document.getElementById('appVersion') && document.getElementById('appVersion').textContent !== '—'",
    25000,
    'app ready'
  );
}

function uiSnapshotExpression() {
  return `(() => {
    const g = (id) => document.getElementById(id);
    return {
      modalHidden: g('updateModal').hidden,
      title: g('updateTitle').textContent,
      current: g('updateCurrent').textContent,
      latest: g('updateLatest').textContent,
      notes: g('updateNotes').textContent,
      status: g('updateStatus').textContent,
      viewHidden: g('updateViewBtn').hidden,
      laterHidden: g('updateLaterBtn').hidden,
      downloadHidden: g('updateDownloadBtn').hidden,
      installHidden: g('updateInstallBtn').hidden,
      cancelHidden: g('updateCancelBtn').hidden,
      retryHidden: g('updateRetryBtn').hidden,
      closeHidden: g('updateCloseBtn').hidden,
      progressHidden: g('updateProgressWrap').hidden,
      note: g('updateNote').textContent
    };
  })()`;
}

async function setEnglish(app) {
  await app.evaluate("document.querySelector('.lang-btn[data-lang=\"en\"]').click(); true");
  await app.waitFor("document.documentElement.lang === 'en'", 8000, 'language en');
}

async function testPortable() {
  const api = {
    tag_name: `v${nextVersion}`,
    html_url: `https://github.com/Abolfazl450/NetPulse/releases/tag/v${nextVersion}`,
    body: 'Changes in 1.0.2\n- Fixed a bug'
  };
  const requests = [];
  const srv = await startServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    requests.push(u.pathname);
    if (u.pathname === '/releases/latest') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(api));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const app = await launchApp({ NETPULSE_UPDATE_TEST_API_URL: `${srv.url}/releases/latest` });
  try {
    await waitAppReady(app);
    await app.waitFor("!document.getElementById('updateModal').hidden", 20000, 'portable background update dialog');
    const snap = await app.evaluate(uiSnapshotExpression());
    assert.strictEqual(snap.current, appVersion);
    assert.strictEqual(snap.latest, nextVersion);
    assert.ok(snap.notes.includes('Changes in 1.0.2'));
    assert.strictEqual(snap.viewHidden, false, 'view new version button must be visible');
    assert.strictEqual(snap.laterHidden, false, 'later button must be visible');
    assert.strictEqual(snap.downloadHidden, true, 'portable must not show download');
    assert.strictEqual(snap.installHidden, true, 'portable must not show install');
    assert.strictEqual(snap.cancelHidden, true);
    assert.strictEqual(snap.retryHidden, true);

    await setEnglish(app);
    await app.waitFor("document.getElementById('updateTitle').textContent === 'Update available'", 5000, 'English update title');
    const en = await app.evaluate(uiSnapshotExpression());
    assert.strictEqual(en.viewHidden, false);
    assert.strictEqual(await app.evaluate("document.getElementById('updateViewBtn').textContent"), 'View new version');
    assert.strictEqual(await app.evaluate("document.getElementById('updateLaterBtn').textContent"), 'Later');
    assert.ok(en.status.includes('portable build'));

    await app.evaluate("document.getElementById('updateLaterBtn').click(); true");
    await app.waitFor("document.getElementById('updateModal').hidden", 5000, 'later closes dialog');

    // Manual check when the app is up to date.
    api.tag_name = `v${appVersion}`;
    api.body = '';
    await app.evaluate("document.getElementById('checkUpdateBtn').click(); true");
    await app.waitFor("document.getElementById('updateNote').textContent.includes('up to date')", 10000, 'manual up-to-date note');
    assert.strictEqual(await app.evaluate("document.getElementById('updateModal').hidden"), true);

    // Manual check when a newer version is published.
    api.tag_name = 'v1.0.3';
    api.body = 'Version 1.0.3 notes';
    await app.evaluate("document.getElementById('checkUpdateBtn').click(); true");
    await app.waitFor("!document.getElementById('updateModal').hidden && document.getElementById('updateLatest').textContent === '1.0.3'", 10000, 'manual update dialog');
    const manual = await app.evaluate(uiSnapshotExpression());
    assert.ok(manual.note.includes('1.0.3'));
    assert.strictEqual(manual.downloadHidden, true);

    assert.ok(requests.includes('/releases/latest'));
    assert.ok(!requests.some((item) => item.toLowerCase().endsWith('.exe')), 'portable must never download an exe');
    assert.ok(!requests.some((item) => item.includes('latest.yml')), 'portable must not read the NSIS manifest');
  } finally {
    await app.close();
    srv.server.close();
  }
}

function makeKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

function makeSignedManifest(keys, version, installerName, content, notes) {
  const sha512 = crypto.createHash('sha512').update(content).digest('base64');
  const data = {
    version,
    files: [{ url: installerName, sha512, size: content.length }],
    path: installerName,
    sha512,
    releaseDate: new Date().toISOString(),
    releaseNotes: notes
  };
  const body = yaml.dump(data, { lineWidth: 8000 });
  return {
    signed: core.signManifestBody(Buffer.from(body, 'utf8'), keys.privatePem).signed,
    unsignedBody: Buffer.from(body, 'utf8'),
    sha512,
    data
  };
}

async function testInvalidManifest() {
  const keys = makeKeyPair();
  const content = Buffer.alloc(4096, 1);
  const manifest = makeSignedManifest(keys, nextVersion, `NetPulse-Setup-${nextVersion}.exe`, content, 'Test notes');
  // Tamper with the signed text after signing.
  const tampered = Buffer.from(manifest.signed.toString('utf8').replace(nextVersion, '9.9.9'), 'utf8');
  let latestRequests = 0;
  let exeRequests = 0;
  const srv = await startServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/latest.yml') {
      latestRequests += 1;
      res.writeHead(200, { 'Content-Type': 'text/yaml' });
      res.end(tampered);
      return;
    }
    if (u.pathname.endsWith('.exe')) exeRequests += 1;
    res.writeHead(404);
    res.end();
  });
  const pubFile = path.join(os.tmpdir(), `netpulse-test-pub-${Date.now()}-${Math.random().toString(16).slice(2)}.pem`);
  fs.writeFileSync(pubFile, keys.publicPem);
  const app = await launchApp(
    {
      NETPULSE_UPDATE_TEST_NSIS: '1',
      NETPULSE_UPDATE_TEST_FEED_URL: srv.url,
      NETPULSE_UPDATE_TEST_PUBLIC_KEY_FILE: pubFile
    },
    ({ userData }) => {
      fs.writeFileSync(
        path.join(userData, 'app-update.yml'),
        `provider: generic\nurl: ${srv.url}\nupdaterCacheDirName: netpulse-invalid-test-${Date.now()}\n`
      );
    }
  );
  try {
    await waitAppReady(app);
    await setEnglish(app);
    await sleep(6500);
    assert.strictEqual(await app.evaluate("document.getElementById('updateModal').hidden"), true, 'tampered manifest must not open the update dialog');
    await app.evaluate("document.getElementById('checkUpdateBtn').click(); true");
    await app.waitFor(
      "document.getElementById('updateNote').textContent.includes('signature does not match')",
      12000,
      'invalid manifest error note'
    );
    assert.strictEqual(await app.evaluate("document.getElementById('updateModal').hidden"), true);
    assert.ok(latestRequests >= 1);
    assert.strictEqual(exeRequests, 0, 'tampered manifest must not start a download');
  } finally {
    await app.close();
    srv.server.close();
    try {
      fs.unlinkSync(pubFile);
    } catch (err) {
      /* ignore */
    }
  }
}

async function testNsisDownloadCancelRetry() {
  const keys = makeKeyPair();
  const content = crypto.randomBytes(1400 * 1024);
  const manifest = makeSignedManifest(keys, nextVersion, `NetPulse-Setup-${nextVersion}.exe`, content, `NetPulse ${nextVersion}\n- Test update note`);
  let throttle = true;
  let exeRequests = 0;
  let aborted = 0;
  const srv = await startServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/latest.yml') {
      res.writeHead(200, { 'Content-Type': 'text/yaml' });
      res.end(manifest.signed);
      return;
    }
    if (u.pathname === `/NetPulse-Setup-${nextVersion}.exe`) {
      exeRequests += 1;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': content.length
      });
      if (!throttle) {
        res.end(content);
        return;
      }
      let offset = 0;
      let closed = false;
      res.on('close', () => {
        closed = true;
        if (offset < content.length) aborted += 1;
      });
      const timer = setInterval(() => {
        if (closed) {
          clearInterval(timer);
          return;
        }
        if (offset >= content.length) {
          clearInterval(timer);
          res.end();
          return;
        }
        const end = Math.min(offset + 48 * 1024, content.length);
        res.write(content.subarray(offset, end));
        offset = end;
        if (offset >= content.length) {
          clearInterval(timer);
          res.end();
        }
      }, 90);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const pubFile = path.join(os.tmpdir(), `netpulse-test-pub-${Date.now()}-${Math.random().toString(16).slice(2)}.pem`);
  fs.writeFileSync(pubFile, keys.publicPem);
  const cacheName = `netpulse-update-test-${Date.now()}`;
  const app = await launchApp(
    {
      NETPULSE_UPDATE_TEST_NSIS: '1',
      NETPULSE_UPDATE_TEST_FEED_URL: srv.url,
      NETPULSE_UPDATE_TEST_PUBLIC_KEY_FILE: pubFile
    },
    ({ userData }) => {
      fs.writeFileSync(
        path.join(userData, 'app-update.yml'),
        `provider: generic\nurl: ${srv.url}\nupdaterCacheDirName: ${cacheName}\n`
      );
    }
  );
  try {
    await waitAppReady(app);
    await app.waitFor("!document.getElementById('updateModal').hidden", 20000, 'NSIS background update dialog');
    const available = await app.evaluate(uiSnapshotExpression());
    assert.strictEqual(available.current, appVersion);
    assert.strictEqual(available.latest, nextVersion);
    assert.ok(available.notes.includes('Test update note'));
    assert.strictEqual(available.downloadHidden, false, 'download button must be visible');
    assert.strictEqual(available.installHidden, true);
    assert.strictEqual(available.viewHidden, true);
    assert.strictEqual(available.laterHidden, false);

    await app.evaluate("document.getElementById('updateLaterBtn').click(); true");
    await app.waitFor("document.getElementById('updateModal').hidden", 5000, 'later closes NSIS dialog');

    // Manual check opens the dialog again.
    await app.evaluate("document.getElementById('checkUpdateBtn').click(); true");
    await app.waitFor("!document.getElementById('updateModal').hidden && !document.getElementById('updateDownloadBtn').hidden", 12000, 'manual NSIS update dialog');

    await app.evaluate("document.getElementById('updateDownloadBtn').click(); true");
    await app.waitFor("!document.getElementById('updateCancelBtn').hidden", 15000, 'download progress and cancel button');
    const downloading = await app.evaluate(uiSnapshotExpression());
    assert.ok(/Downloading|در حال دانلود/.test(downloading.status), `status should show downloading: ${downloading.status}`);
    assert.strictEqual(downloading.progressHidden, false);
    assert.strictEqual(downloading.installHidden, true);

    await app.evaluate("document.getElementById('updateCancelBtn').click(); true");
    await app.waitFor("!document.getElementById('updateRetryBtn').hidden", 15000, 'retry button after cancel');
    const cancelledState = await app.evaluate("window.netwatch.updateGetState()");
    assert.strictEqual(cancelledState.phase, 'cancelled');
    assert.strictEqual(cancelledState.verified, false);
    assert.strictEqual(cancelledState.canRetry, true);
    for (let i = 0; i < 20 && aborted < 1; i += 1) await sleep(100);
    if (aborted < 1) {
      const logFile = path.join(app.userData, 'logs', 'update.log');
      const updateLogText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      throw new Error(`the cancelled download request should abort (aborted=${aborted}, exeRequests=${exeRequests}); update.log=${updateLogText.slice(-1500)}`);
    }

    throttle = false;
    await app.evaluate("document.getElementById('updateRetryBtn').click(); true");
    const readyState = await app.waitFor(
      `(async () => { const s = await window.netwatch.updateGetState(); return s && s.phase === 'ready' && s.verified === true ? s : null; })()`,
      25000,
      'ready after retry'
    );
    assert.strictEqual(readyState.percent, 100);
    assert.strictEqual(readyState.latest, nextVersion);
    await app.waitFor("!document.getElementById('updateInstallBtn').hidden", 8000, 'confirm install button');
    const readyUi = await app.evaluate(uiSnapshotExpression());
    assert.strictEqual(readyUi.installHidden, false);
    assert.strictEqual(readyUi.downloadHidden, true);
    assert.strictEqual(readyUi.cancelHidden, true);
    assert.strictEqual(readyUi.retryHidden, true);
    assert.ok(/SHA-512/.test(readyUi.status), `ready status should mention SHA-512: ${readyUi.status}`);

    // The downloaded file must be the verified test installer under the temporary LOCALAPPDATA.
    const cacheDir = path.join(app.localAppData, cacheName);
    function findFile(dir, name) {
      if (!fs.existsSync(dir)) return '';
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = findFile(full, name);
          if (found) return found;
        } else if (entry.name === name) return full;
      }
      return '';
    }
    const downloaded = findFile(cacheDir, `NetPulse-Setup-${nextVersion}.exe`);
    assert.ok(downloaded, `downloaded installer should be in ${cacheDir}`);
    const downloadedHash = crypto.createHash('sha512').update(fs.readFileSync(downloaded)).digest('base64');
    assert.strictEqual(downloadedHash, manifest.sha512);
    assert.ok(exeRequests >= 2, 'cancel then retry should request the installer again');

    // Change the downloaded file after verification: install must be blocked
    // before the app tries to quit or start any installer.
    fs.appendFileSync(downloaded, Buffer.from([0]));
    await app.evaluate("document.getElementById('updateInstallBtn').click(); true");
    const blockedState = await app.waitFor(
      `(async () => { const s = await window.netwatch.updateGetState(); return s && s.phase === 'error' && s.error === 'file-sha512' ? s : null; })()`,
      12000,
      'install blocked after hash change'
    );
    assert.strictEqual(blockedState.verified, false);
    assert.strictEqual(blockedState.canRetry, true);
    await app.waitFor("!document.getElementById('updateRetryBtn').hidden", 5000, 'retry visible after blocked install');
    assert.strictEqual(app.child.exitCode, null, 'app must stay running when the hash check fails');

    const logFile = path.join(app.userData, 'logs', 'update.log');
    assert.ok(fs.existsSync(logFile), 'update.log should exist');
    assert.ok(fs.readFileSync(logFile, 'utf8').includes('Install blocked'), 'update.log should report the blocked install');
  } finally {
    await app.close();
    srv.server.close();
    try {
      fs.unlinkSync(pubFile);
    } catch (err) {
      /* ignore */
    }
  }
}

async function testManifestSwap() {
  const keys = makeKeyPair();
  const content = Buffer.alloc(8192, 2);
  const newer = makeSignedManifest(keys, '1.0.3', 'NetPulse-Setup-1.0.3.exe', content, 'Version 1.0.3');
  const olderBody = Buffer.from(
    yaml.dump({
      version: appVersion,
      files: [{ url: `NetPulse-Setup-${appVersion}.exe`, sha512: newer.sha512, size: content.length }],
      path: `NetPulse-Setup-${appVersion}.exe`,
      sha512: newer.sha512,
      releaseDate: new Date().toISOString()
    }),
    'utf8'
  );
  let phase = 'uptodate';
  let latestRequests = 0;
  let exeRequests = 0;
  const srv = await startServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/latest.yml') {
      latestRequests += 1;
      res.writeHead(200, { 'Content-Type': 'text/yaml' });
      if (phase === 'uptodate') {
        // signed manifest for the current version: the background check stops here
        const current = makeSignedManifest(keys, appVersion, `NetPulse-Setup-${appVersion}.exe`, content, 'Current');
        res.end(current.signed);
      } else {
        // our app reads the signed newer manifest, then electron-updater reads a
        // different (older) latest.yml: the app must reject the mismatch.
        res.end(latestRequests % 2 === 1 ? newer.signed : olderBody);
      }
      return;
    }
    if (u.pathname.endsWith('.exe')) exeRequests += 1;
    res.writeHead(404);
    res.end();
  });
  const pubFile = path.join(os.tmpdir(), `netpulse-test-pub-${Date.now()}-${Math.random().toString(16).slice(2)}.pem`);
  fs.writeFileSync(pubFile, keys.publicPem);
  const app = await launchApp(
    {
      NETPULSE_UPDATE_TEST_NSIS: '1',
      NETPULSE_UPDATE_TEST_FEED_URL: srv.url,
      NETPULSE_UPDATE_TEST_PUBLIC_KEY_FILE: pubFile
    },
    ({ userData }) => {
      fs.writeFileSync(
        path.join(userData, 'app-update.yml'),
        `provider: generic\nurl: ${srv.url}\nupdaterCacheDirName: netpulse-swap-test-${Date.now()}\n`
      );
    }
  );
  try {
    await waitAppReady(app);
    await setEnglish(app);
    await sleep(6500);
    assert.strictEqual(await app.evaluate("document.getElementById('updateModal').hidden"), true);
    phase = 'swap';
    latestRequests = 0;
    await app.evaluate("document.getElementById('checkUpdateBtn').click(); true");
    await app.waitFor(
      "document.getElementById('updateNote').textContent.includes('manifest is not valid')",
      12000,
      'manifest swap rejected'
    );
    assert.strictEqual(await app.evaluate("document.getElementById('updateModal').hidden"), true);
    assert.ok(latestRequests >= 2, 'both the app and electron-updater should have read latest.yml');
    assert.strictEqual(exeRequests, 0, 'a mismatched manifest must not download anything');
  } finally {
    await app.close();
    srv.server.close();
    try {
      fs.unlinkSync(pubFile);
    } catch (err) {
      /* ignore */
    }
  }
}

async function main() {
  await check('Portable: background notice, language, Later, manual check, no download', testPortable);
  await check('NSIS: tampered Ed25519 manifest is rejected before download', testInvalidManifest);
  await check('NSIS: download progress, cancel, retry, SHA-512 verified, install confirmation shown', testNsisDownloadCancelRetry);
  await check('NSIS: signed manifest swapped between checks is rejected', testManifestSwap);
  process.stdout.write(`\n${results.length - failed} passed, ${failed} failed\n`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exitCode = 1;
});
