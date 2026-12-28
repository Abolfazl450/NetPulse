/* Copies a small Python runtime (from the same base Python as .venv) and
   psutil into build/python, so the single-file exe can run the collector
   without needing Python on the computer. Run before electron-builder. */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const target = path.join(__dirname, 'python');
const venvCfg = path.join(root, '.venv', 'pyvenv.cfg');

function basePython() {
  let home = '';
  try {
    const text = fs.readFileSync(venvCfg, 'utf8');
    const match = text.match(/^\s*home\s*=\s*(.+?)\s*$/m);
    if (match) home = match[1].trim();
  } catch (err) {
    /* no venv: use the system Python below */
  }
  if (home && fs.existsSync(path.join(home, 'python.exe'))) return home;
  throw new Error('base Python not found in .venv/pyvenv.cfg');
}

const SKIP_LIB = new Set([
  'site-packages',
  'test',
  'idlelib',
  'tkinter',
  'ensurepip',
  'lib2to3',
  'pydoc_data',
  'turtledemo'
]);

function copyFiltered(from, to, skipDirs) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs && skipDirs.has(entry.name)) continue;
      copyFiltered(src, dst, skipDirs);
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

const base = basePython();
console.log('base python:', base);
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

for (const name of fs.readdirSync(base, { withFileTypes: true })) {
  if (!entryIsRuntimeFile(name)) continue;
  fs.copyFileSync(path.join(base, name.name), path.join(target, name.name));
}

function entryIsRuntimeFile(entry) {
  if (!entry.isFile()) return false;
  const n = entry.name.toLowerCase();
  return n === 'python.exe' || n === 'pythonw.exe' || n.endsWith('.dll');
}

copyFiltered(path.join(base, 'DLLs'), path.join(target, 'DLLs'), null);
copyFiltered(path.join(base, 'Lib'), path.join(target, 'Lib'), SKIP_LIB);

const site = path.join(target, 'Lib', 'site-packages');
fs.mkdirSync(site, { recursive: true });
const psutil = path.join(root, '.venv', 'Lib', 'site-packages', 'psutil');
if (!fs.existsSync(psutil)) throw new Error('psutil not found in .venv');
copyFiltered(psutil, path.join(site, 'psutil'), new Set(['__pycache__']));

console.log('runtime size:', (dirSize(target) / 1048576).toFixed(1), 'MB');
