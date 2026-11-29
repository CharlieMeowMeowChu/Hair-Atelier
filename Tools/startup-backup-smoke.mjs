import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}
async function waitFor(url) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return response; } catch { /* still starting */ }
    await delay(100);
  }
  throw new Error('Local browser or production server did not start');
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  await Promise.race([once(child, 'exit'), delay(5_000)]);
}
class DevToolsClient {
  constructor(url) { this.url = url; this.nextId = 1; this.pending = new Map(); }
  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('Cannot connect to Chromium')), { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
    });
  }
  command(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { this.socket?.close(); }
}
async function evaluate(client, expression) {
  const result = await client.command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}
async function waitUntil(client, expression, label) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try { if (await evaluate(client, expression)) return; } catch { /* navigation may replace the context */ }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const serverPort = await freePort();
let debugPort = await freePort();
while (debugPort === serverPort) debugPort = await freePort();
const appUrl = `http://127.0.0.1:${serverPort}/`;
const debugUrl = `http://127.0.0.1:${debugPort}`;
let vite, chrome, profile, downloadDirectory, client;
try {
  vite = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(serverPort), '--strictPort'], { stdio: 'ignore', detached: true });
  await waitFor(appUrl);
  profile = await mkdtemp(join(tmpdir(), 'hair-startup-backup-'));
  downloadDirectory = await mkdtemp(join(tmpdir(), 'hair-startup-download-'));
  chrome = spawn(process.env.CHROMIUM_BIN ?? 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
    '--disable-component-update', '--disable-default-apps', '--disable-extensions', '--no-first-run',
    `--user-data-dir=${profile}`, '--use-angle=swiftshader', '--enable-webgl',
    '--window-size=430,932', `--remote-debugging-port=${debugPort}`, 'about:blank',
  ], { stdio: 'ignore', detached: true });
  const targets = await (await waitFor(`${debugUrl}/json/list`)).json();
  const target = targets.find((candidate) => candidate.type === 'page');
  if (!target?.webSocketDebuggerUrl) throw new Error('Chromium did not expose a page target');
  client = new DevToolsClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.command('Runtime.enable');
  await client.command('Page.enable');
  await client.command('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 1, mobile: true });
  await client.command('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDirectory, eventsEnabled: true });
  await client.command('Page.navigate', { url: appUrl });
  await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", 'normal startup');
  // The failed WebGL path must export exact bytes even if they are not valid
  // hairstyles; backup does not interpret or migrate the source payload.
  const local = {
    'hair-atelier.editor-history.v2': 'old history two',
    'hair-atelier.editor-history.v1': 'old history one',
    'hair-atelier.hair-state.v1': 'old state',
  };
  const indexed = {
    'current-v4': { kind: 'string', value: 'current v4 raw text' },
    'current-v3': { kind: 'null' },
    'current-v2': { kind: 'undefined' },
    'localstorage-source-v1': { kind: 'string', value: 'marker raw text' },
  };
  const priorBackup = { format: 'hair-atelier-conflict-backup', version: 1, createdAt: '2026-01-02T00:00:00.000Z', indexedDb: indexed, localStorage: local, memoryHistory: 'unparsed unsaved history' };
  const archiveId = 'conflict-archive-v1:startup-test';
  const archive = { format: 'hair-atelier-recovery-archive', version: 1, createdAt: '2026-01-03T00:00:00.000Z', backup: priorBackup };
  await evaluate(client, `new Promise((resolve, reject) => {
    for (const [key, value] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(key, value);
    const open = indexedDB.open('hair-atelier', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('editor-history', 'readwrite'), store = tx.objectStore('editor-history');
      store.put('current v4 raw text', 'current-v4'); store.put(null, 'current-v3'); store.put(undefined, 'current-v2');
      store.put('marker raw text', 'localstorage-source-v1'); store.put(${JSON.stringify(archive)}, ${JSON.stringify(archiveId)});
      tx.oncomplete = () => { db.close(); resolve(true); }; tx.onerror = () => reject(tx.error);
    };
  })`);
  const inspect = `new Promise((resolve, reject) => {
    const keys = ['current-v4', 'current-v3', 'current-v2', 'localstorage-source-v1'];
    const locals = ['hair-atelier.editor-history.v2', 'hair-atelier.editor-history.v1', 'hair-atelier.hair-state.v1'];
    const open = indexedDB.open('hair-atelier', 1); open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('editor-history', 'readonly'), store = tx.objectStore('editor-history');
      const entries = keys.map(key => ({ key, exists: store.getKey(key), value: store.get(key) }));
      const backup = store.get(${JSON.stringify(archiveId)});
      tx.oncomplete = () => {
        const values = {};
        for (const row of entries) { const value = row.value.result; values[row.key] = row.exists.result === undefined ? {kind:'missing'} : value === null ? {kind:'null'} : value === undefined ? {kind:'undefined'} : typeof value === 'string' ? {kind:'string',value} : value instanceof Uint8Array ? {kind:'bytes',value:[...value]} : {kind:'other'}; }
        db.close(); resolve({ indexedDb: values, localStorage: Object.fromEntries(locals.map(key => [key, localStorage.getItem(key)])), archive: backup.result });
      }; tx.onerror = () => reject(tx.error);
    };
  })`;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const mode of ['null', 'throw']) {
    const injected = await client.command('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        if (['webgl2', 'webgl', 'experimental-webgl'].includes(kind)) {
          if (${JSON.stringify(mode)} === 'throw') throw new Error('Simulated failure');
          return null;
        }
        return original.call(this, kind, ...args);
      };
    })();` });
    await client.command('Page.navigate', { url: appUrl });
    await waitUntil(client, "document.querySelector('#context-warning') && !document.querySelector('#context-warning').hidden", `${mode} warning`);
    const editingLocked = await evaluate(client, `['save','load','undo','redo','reset'].every(id => document.getElementById(id)?.disabled) && [...document.querySelectorAll('[data-tool], input, select')].every(item => item.disabled)`);
    if (!editingLocked) throw new Error(`Startup WebGL ${mode} left editing controls available`);
    const available = await evaluate(client, `(() => { const b = document.querySelector('#backup-conflict'), rect = b?.getBoundingClientRect(); return !!b && !b.hidden && !b.disabled && rect.width > 0 && rect.height >= 44 && rect.bottom <= innerHeight && document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2) === b ? {x:rect.x + rect.width/2,y:rect.y + rect.height/2} : null; })()`);
    if (!available) throw new Error(`Startup WebGL ${mode} does not provide accessible backup entry`);
    await client.command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: available.x, y: available.y });
    await client.command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: available.x, y: available.y });
    await waitUntil(client, "document.querySelector('#backup-dialog')?.open", 'backup dialog');
    const recoveryDisabled = await evaluate(client, "document.querySelector('#open-recovery').hidden || document.querySelector('#open-recovery').disabled");
    if (!recoveryDisabled) throw new Error('Editing recovery is enabled while 3D initialization failed');
    const before = await evaluate(client, inspect);
    if (!same(before.indexedDb, indexed) || !same(before.localStorage, local) || !same(before.archive, archive)) throw new Error('Test data was unexpectedly changed before backup');
    await evaluate(client, "document.querySelector('#prepare-conflict-backup').click()");
    await waitUntil(client, "!document.querySelector('#download-conflict-backup')?.hidden && document.querySelector('#download-conflict-backup')?.href.startsWith('blob:')", 'backup prepared');
    const prepared = await evaluate(client, "fetch(document.querySelector('#download-conflict-backup').href).then(r => r.text())");
    const oldFiles = new Set(await readdir(downloadDirectory));
    await evaluate(client, "document.querySelector('#download-conflict-backup').click()");
    let filename;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !filename) { filename = (await readdir(downloadDirectory)).find(name => !oldFiles.has(name) && name.endsWith('.json')); if (!filename) await delay(100); }
    if (!filename) throw new Error(`Actual JSON file was not downloaded; directory=${JSON.stringify(await readdir(downloadDirectory))}; element=${JSON.stringify(await evaluate(client, "document.querySelector('#download-conflict-backup')?.outerHTML"))}`);
    const downloaded = await readFile(join(downloadDirectory, filename), 'utf8');
    await rm(join(downloadDirectory, filename));
    if (prepared !== downloaded) throw new Error('Downloaded file differs from prepared Blob');
    const parsed = JSON.parse(downloaded);
    if (parsed.format !== 'hair-atelier-conflict-backup' || parsed.version !== 1 || !same(parsed.indexedDb, indexed) || !same(parsed.localStorage, local) || !same(parsed.recoveryArchives, [{id: archiveId, createdAt: archive.createdAt, backup: priorBackup}]) || 'memoryHistory' in parsed) throw new Error('Downloaded startup backup omitted or changed source data');
    if (!same(await evaluate(client, inspect), before)) throw new Error('Preparing startup backup changed source data');

    // Invalid stored values must not be silently converted to JSON or leave a
    // stale downloadable Blob. Source bytes and archived versions stay intact.
    await evaluate(client, `new Promise((resolve, reject) => {
      const open = indexedDB.open('hair-atelier', 1);
      open.onsuccess = () => { const db = open.result, tx = db.transaction('editor-history','readwrite'); tx.objectStore('editor-history').put(new Uint8Array([0, 255]), 'current-v3'); tx.oncomplete = () => { db.close(); resolve(true); }; tx.onerror = () => reject(tx.error); };
    })`);
    const unsupportedBefore = await evaluate(client, inspect);
    await evaluate(client, "document.querySelector('#prepare-conflict-backup').click()");
    await waitUntil(client, "!document.querySelector('#conflict-backup-error').hidden", 'unsupported storage rejected');
    if (!(await evaluate(client, "document.querySelector('#download-conflict-backup').hidden"))) throw new Error('Invalid source retained a stale downloadable file');
    if (!same(await evaluate(client, inspect), unsupportedBefore)) throw new Error('Failed preparation changed source data');
    await evaluate(client, `new Promise((resolve, reject) => {
      const open = indexedDB.open('hair-atelier', 1);
      open.onsuccess = () => { const db = open.result, tx = db.transaction('editor-history','readwrite'); tx.objectStore('editor-history').put(null, 'current-v3'); tx.oncomplete = () => { db.close(); resolve(true); }; tx.onerror = () => reject(tx.error); };
    })`);

    // Denied storage access is reported and cannot change the source either.
    await evaluate(client, `(() => { const original = IDBFactory.prototype.open; window.__restoreStartupOpen = () => { IDBFactory.prototype.open = original; }; IDBFactory.prototype.open = function () { throw new DOMException('Access denied', 'SecurityError'); }; })()`);
    await evaluate(client, "document.querySelector('#prepare-conflict-backup').click()");
    await waitUntil(client, "!document.querySelector('#conflict-backup-error').hidden", 'blocked storage rejected');
    await evaluate(client, 'window.__restoreStartupOpen()');
    if (!(await evaluate(client, "document.querySelector('#download-conflict-backup').hidden")) || !same(await evaluate(client, inspect), before)) throw new Error('Denied storage access changed data or exposed stale backup');

    if (mode === 'null') {
      // An old delayed read may resolve after the dialog was closed and opened
      // again; it must not overwrite or revoke the new prepared download.
      await evaluate(client, `(() => {
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (...args) {
          const request = open.apply(this, args);
          return new Proxy(request, {
            get(target, key) { const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; },
            set(target, key, value) {
              if (key === 'onsuccess' && typeof value === 'function') {
                target.onsuccess = event => { IDBFactory.prototype.open = open; window.__releaseStartupRead = () => value.call(target, event); };
                return true;
              }
              return Reflect.set(target, key, value, target);
            },
          });
        };
      })()`);
      await evaluate(client, "document.querySelector('#prepare-conflict-backup').click()");
      await waitUntil(client, "typeof window.__releaseStartupRead === 'function'", 'delayed first read');
      await evaluate(client, "document.querySelector('#close-conflict-backup').click(); document.querySelector('#backup-conflict').click(); document.querySelector('#prepare-conflict-backup').click()");
      await waitUntil(client, "!document.querySelector('#download-conflict-backup').hidden", 'second backup prepared');
      const href = await evaluate(client, "document.querySelector('#download-conflict-backup').href");
      await evaluate(client, "document.querySelector('#backup-dialog').dispatchEvent(new Event('close')); window.__releaseStartupRead()");
      await delay(300);
      if (!(await evaluate(client, `!document.querySelector('#download-conflict-backup').hidden && document.querySelector('#download-conflict-backup').href === ${JSON.stringify(href)}`))) throw new Error('Old preparation invalidated reopened backup');
      if (!same(await evaluate(client, inspect), before)) throw new Error('Overlapping startup backup changed source data');
    }
    await evaluate(client, "document.querySelector('#close-conflict-backup').click()");
    await client.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier });
  }
  console.log('Startup backup smoke passed: WebGL null/throw, accessible entry, locked editing, actual download, retained archives, invalid/denied storage, reopened dialog race, no source writes');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (downloadDirectory) await rm(downloadDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
