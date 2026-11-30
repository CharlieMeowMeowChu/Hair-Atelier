import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

// All storage operations use a temporary Chromium profile and local origin.
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}
async function waitFor(url) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return response; } catch { /* starting */ }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  await Promise.race([once(child, 'exit'), delay(5000)]);
}
class CDP {
  constructor(url) { this.url = url; this.next = 1; this.pending = new Map(); }
  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }
  command(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.socket.send(JSON.stringify({ id, method, params })); });
  }
  close() { this.socket?.close(); }
}
async function evaluate(client, expression) {
  let timer;
  const result = await Promise.race([
    client.command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Evaluation timed out: ${expression.slice(0, 100)}`)), 15000); }),
  ]).finally(() => clearTimeout(timer));
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function waitUntil(client, expression, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try { if (await evaluate(client, expression)) return; } catch { /* page loading */ }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const serverPort = await freePort();
let debugPort = await freePort();
while (debugPort === serverPort) debugPort = await freePort();
const appUrl = `http://127.0.0.1:${serverPort}/`;
const debugUrl = `http://127.0.0.1:${debugPort}`;
let vite, chrome, profile, client;
try {
  vite = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(serverPort), '--strictPort'], { stdio: 'ignore', detached: true });
  await waitFor(appUrl);
  profile = await mkdtemp(join(tmpdir(), 'hair-recovery-storage-'));
  chrome = spawn(process.env.CHROMIUM_BIN ?? 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
    '--disable-component-update', '--disable-default-apps', '--disable-extensions', '--no-first-run',
    `--user-data-dir=${profile}`, '--use-angle=swiftshader', '--enable-webgl',
    `--remote-debugging-port=${debugPort}`, 'about:blank',
  ], { stdio: 'ignore', detached: true });
  let target;
  const deadline = Date.now() + 15000;
  while (!target && Date.now() < deadline) {
    target = (await (await waitFor(`${debugUrl}/json/list`)).json()).find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
    if (!target) await delay(100);
  }
  if (!target) throw new Error('Chromium page target unavailable');
  client = new CDP(target.webSocketDebuggerUrl);
  await client.connect(); await client.command('Runtime.enable'); await client.command('Page.enable');
  await client.command('Page.navigate', { url: appUrl });
  await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", 'app startup');

  const created = await client.command('Target.createTarget', {url:appUrl});
  let secondTarget;
  while (!secondTarget) {
    secondTarget = (await (await waitFor(`${debugUrl}/json/list`)).json()).find(item => item.id === created.targetId && item.webSocketDebuggerUrl);
    if (!secondTarget) await delay(100);
  }
  const other = new CDP(secondTarget.webSocketDebuggerUrl);
  await other.connect();
  await other.command('Runtime.enable');
  await waitUntil(other, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", 'second page');

  await evaluate(other, `(async () => {
    const core = await import('/src/hair-core.ts');
    window.validHistory = (() => { const e = new core.HairEditor(core.createDemoHairState()); e.cutAt('C', .2); return JSON.stringify(e.exportHistory()); })();
    window.setFixture = (key) => new Promise((resolve, reject) => {
      localStorage.clear();
      localStorage.setItem('hair-atelier.editor-history.v2', window.validHistory);
      const request = indexedDB.open('hair-atelier', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction('editor-history','readwrite'), store = tx.objectStore('editor-history');
        store.clear();
        if (key === 'current-v4') store.put(window.validHistory, 'current-v3');
        if (key === 'current-v3') store.put(window.validHistory, 'current-v2');
        store.put(undefined, key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
    window.putUndefined = (key) => new Promise((resolve, reject) => {
      const request = indexedDB.open('hair-atelier',1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { const db=request.result, tx=db.transaction('editor-history','readwrite'); tx.objectStore('editor-history').put(undefined,key); tx.oncomplete=()=>{db.close();resolve();}; tx.onabort=()=>reject(tx.error); };
    });
    window.deleteKey = (key) => new Promise((resolve, reject) => {
      const request = indexedDB.open('hair-atelier',1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { const db=request.result, tx=db.transaction('editor-history','readwrite'); tx.objectStore('editor-history').delete(key); tx.oncomplete=()=>{db.close();resolve();}; tx.onabort=()=>reject(tx.error); };
    });
    window.clearDb = () => new Promise((resolve, reject) => {
      localStorage.clear(); const request=indexedDB.open('hair-atelier',1);
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{const db=request.result, tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').clear();tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
    });
    window.inspectAll = async () => { const b=await import('/src/conflict-backup.ts'); return JSON.stringify((({indexedDb,localStorage})=>({indexedDb,localStorage}))(await b.readConflictBackup())); };
    return true;
  })()`);

  for (const key of ['current-v4', 'current-v3', 'current-v2']) {
    await evaluate(other, `setFixture(${JSON.stringify(key)})`);
    const before = await evaluate(other, 'inspectAll()');
    await client.command('Page.navigate', {url: appUrl});
    await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", `startup for ${key}`);
    const protectedState = await evaluate(client, `!document.querySelector('#storage-warning').hidden`);
    if (!protectedState) throw new Error(`${key} present-but-undefined was treated as absent at startup`);
    await evaluate(client, "document.querySelector('#save').click()");
    await waitUntil(client, "document.querySelector('#status').textContent.includes('拒絕')", `protected save for ${key}`);
    if (await evaluate(other, 'inspectAll()') !== before) throw new Error(`${key} present-but-undefined was overwritten during save`);
    await evaluate(client, "window.confirm = () => true; document.querySelector('#load').click()");
    await delay(300);
    if (await evaluate(other, 'inspectAll()') !== before) throw new Error(`${key} present-but-undefined was overwritten during load`);
  }

  // A second tab inserts an undefined-valued key after a clean read. The
  // compare-and-swap must detect presence changes even when get() is unchanged.
  await evaluate(client, `(async()=>{window.st=await import('/src/indexeddb-storage.ts');return true;})()`);
  for (const key of ['current-v4', 'current-v3', 'current-v2']) {
    await evaluate(other, 'clearDb()');
    await evaluate(client, `(async()=>{window.observed=await st.readEditorHistory(); window.guard=await st.makeLegacyGuard(st.snapshotLegacyLocalStorage(), false); return true;})()`);
    await evaluate(other, `putUndefined(${JSON.stringify(key)})`);
    const before = await evaluate(other, 'inspectAll()');
    const outcome = await evaluate(client, `(async()=>{try{await st.writeEditorHistory('new-history',{...window.observed.token,localGuard:window.guard});return 'accepted';}catch(error){return error instanceof st.StorageConflictError?'conflict':'error:'+String(error);}})()`);
    if (outcome !== 'conflict') throw new Error(`${key} presence race accepted or misreported: ${outcome}`);
    if (await evaluate(other, 'inspectAll()') !== before) throw new Error(`${key} race modified storage`);
  }

  // Start with valid v3 and no v4. A new undefined v4 from a second page must
  // not be overwritten when the player's unsaved reset is committed.
  await evaluate(other, "setFixture('current-v4')");
  await evaluate(other, "deleteKey('current-v4')");
  await client.command('Page.navigate', {url:appUrl});
  await waitUntil(client, "!document.querySelector('#save').disabled && document.querySelector('#status').textContent.includes('已自動讀取')", 'valid v3 loaded');
  await evaluate(other, "putUndefined('current-v4')");
  const beforeEdit = await evaluate(other, 'inspectAll()');
  await evaluate(client, "document.querySelector('#reset').click()");
  await waitUntil(client, "!document.querySelector('#storage-warning').hidden", 'cross-page conflict after edit');
  if (await evaluate(other, 'inspectAll()') !== beforeEdit) throw new Error('Cross-page undefined v4 was overwritten by unsaved reset');
  await evaluate(client, "document.querySelector('#backup-conflict').click(); document.querySelector('#prepare-conflict-backup').click()");
  await waitUntil(client, "!document.querySelector('#download-conflict-backup').hidden", 'unsaved memory backup');
  const memory = await evaluate(client, "fetch(document.querySelector('#download-conflict-backup').href).then(r=>r.json()).then(b=>JSON.parse(b.memoryHistory))");
  if (memory.current.strands.find(s=>s.id==='C')?.length !== 0.4 || memory.undo.at(-1)?.strands.find(s=>s.id==='C')?.length !== 0.2) throw new Error('Unsaved reset or its undo history was lost after conflict');
  if (await evaluate(other, 'inspectAll()') !== beforeEdit) throw new Error('Backing up unsaved work altered sources');
  other.close();
  console.log('Undefined storage smoke passed: v4/v3/v2 startup protection, cross-tab presence races and unsaved history preservation');
} finally {
  client?.close();
  await stop(chrome); await stop(vite);
  if (profile) await rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:100});
}

