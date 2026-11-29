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
  const result = await client.command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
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

  await evaluate(client, `(async () => {
    window.rec = await import('/src/conflict-recovery.ts');
    window.backup = await import('/src/conflict-backup.ts');
    const core = await import('/src/hair-core.ts');
    window.makeHistory = (length) => {
      const editor = new core.HairEditor(core.createDemoHairState());
      editor.cutAt('C', length);
      return JSON.stringify(editor.exportHistory());
    };
    window.localKeys = ['hair-atelier.editor-history.v2', 'hair-atelier.editor-history.v1', 'hair-atelier.hair-state.v1'];
    window.dbWrite = (operation) => new Promise((resolve, reject) => {
      const request = indexedDB.open('hair-atelier', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('editor-history');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction('editor-history', 'readwrite');
        try { operation(tx.objectStore('editor-history')); } catch (error) { db.close(); reject(error); return; }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
    window.reset = async () => {
      localStorage.clear();
      await window.dbWrite(store => {
        store.clear();
        store.put(window.makeHistory(0.2), 'current-v4');
        store.put(null, 'current-v3');
        store.put(undefined, 'current-v2');
      });
      localStorage.setItem(window.localKeys[0], window.makeHistory(0.3));
      return window.backup.readConflictBackup(window.makeHistory(0.1));
    };
    window.storage = async () => {
      const snapshot = await window.backup.readConflictBackup();
      return JSON.stringify({ db: snapshot.indexedDb, local: snapshot.localStorage, archives: await window.rec.listRecoveryArchives() });
    };
    return true;
  })()`);

  await evaluate(client, `new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('hair-atelier');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Database deletion blocked'));
  })`);
  const absentArchives = await evaluate(client, `rec.listRecoveryArchives()`);
  const databasesAfterListing = await evaluate(client, `indexedDB.databases().then(items => items.map(item => item.name))`);
  if (absentArchives.length || databasesAfterListing.includes('hair-atelier')) throw new Error('Listing archives created an absent database');

  const scenarios = await evaluate(client, `(async () => {
    const fail = (message) => { throw new Error(message); };
    const assert = (value, message) => { if (!value) fail(message); };
    const choice = (key) => ({source: {kind: 'indexedDb', key}});
    const snapshot = await reset();
    const candidates = rec.enumerateRecoveryCandidates(snapshot, []);
    for (const id of ['current:indexedDb:current-v4', 'current:localStorage:' + localKeys[0], 'current:memory'])
      assert(candidates.some(item => item.id === id), 'missing candidate ' + id);
    assert(!candidates.some(item => item.id.includes('current-v3') || item.id.includes('current-v2')), 'invalid candidates visible');
    assert(candidates.find(item => item.id === 'current:memory').label === '本頁目前髮型', 'memory label');
    const mixedState = {...JSON.parse(snapshot.indexedDb['current-v4'].value).current, version: 4, current: null, undo: [], redo: []};
    const mixed = JSON.stringify(mixedState);
    const mixedSnapshot = structuredClone(snapshot);
    for (const key of ['current-v4', 'current-v3', 'current-v2']) mixedSnapshot.indexedDb[key] = {kind: 'string', value: mixed};
    mixedSnapshot.localStorage[localKeys[0]] = mixed;
    mixedSnapshot.localStorage[localKeys[1]] = mixed;
    mixedSnapshot.localStorage[localKeys[2]] = JSON.stringify(JSON.parse(snapshot.indexedDb['current-v4'].value).current);
    mixedSnapshot.memoryHistory = mixed;
    const mixedArchives = [{id:'conflict-archive-v1:fixture', createdAt:'fixture', backup:mixedSnapshot}];
    const mixedCandidates = rec.enumerateRecoveryCandidates(mixedSnapshot, mixedArchives);
    assert(mixedCandidates.length === 2 && mixedCandidates.every(item => item.choice.source.kind === 'localStorage' && item.choice.source.key === localKeys[2]), 'malformed history interpreted as single hairstyle');
    const before = await storage();
    try { await rec.resolveConflict(snapshot, choice('current-v3')); fail('invalid selected source accepted'); }
    catch (error) { if (error.message === 'invalid selected source accepted') throw error; }
    assert(before === await storage(), 'invalid source modified storage');

    let races = 0;
    for (const key of ['current-v4', 'current-v3', 'current-v2', 'localstorage-source-v1']) {
      const expected = await reset();
      await dbWrite(store => store.put('external change ' + key, key));
      const changed = await storage();
      try { await rec.resolveConflict(expected, choice('current-v4')); fail('IDB race accepted ' + key); }
      catch (error) { if (error.message.startsWith('IDB race accepted')) throw error; }
      assert(changed === await storage(), 'IDB race lost data ' + key);
      races++;
    }
    for (const key of localKeys) {
      const expected = await reset();
      localStorage.setItem(key, 'external change ' + key);
      const changed = await storage();
      try { await rec.resolveConflict(expected, choice('current-v4')); fail('local race accepted ' + key); }
      catch (error) { if (error.message.startsWith('local race accepted')) throw error; }
      assert(changed === await storage(), 'local race lost data ' + key);
      races++;
    }
    let rollbacks = 0;
    for (const operation of ['add', 'current-v4', 'localstorage-source-v1']) {
      const expected = await reset(), old = await storage();
      const method = operation === 'add' ? 'add' : 'put';
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function(...args) {
        if (operation === 'add' || args[1] === operation) throw new DOMException('simulated quota', 'QuotaExceededError');
        return original.apply(this, args);
      };
      try {
        try { await rec.resolveConflict(expected, choice('current-v4')); fail('quota accepted ' + operation); }
        catch (error) { if (error.message.startsWith('quota accepted')) throw error; }
      } finally { IDBObjectStore.prototype[method] = original; }
      assert(old === await storage(), 'partial transaction after ' + operation);
      rollbacks++;
    }

    const original = await reset();
    const first = await rec.resolveConflict(original, {source: {kind: 'localStorage', key: localKeys[0]}});
    assert(!first.legacyChanged && JSON.stringify(first.history) === original.localStorage[localKeys[0]], 'local selection failed');
    let archives = await rec.listRecoveryArchives();
    assert(archives.length === 1 && archives[0].id === first.archiveId, 'archive missing');
    assert(JSON.stringify(archives[0].backup) === JSON.stringify(original), 'archive did not preserve snapshot');
    const next = await backup.readConflictBackup();
    const archival = rec.enumerateRecoveryCandidates(next, archives).find(item => item.id === 'archive:' + first.archiveId + ':indexedDb:current-v4');
    assert(archival, 'archive selection missing');
    const restored = await rec.resolveConflict(next, archival.choice);
    assert(JSON.stringify(restored.history) === original.indexedDb['current-v4'].value, 'archive restore differs');
    archives = await rec.listRecoveryArchives();
    assert(archives.length === 2 && JSON.stringify(archives.find(item => item.id === first.archiveId).backup) === JSON.stringify(original), 'archive overwritten');

    const current = await backup.readConflictBackup();
    const oldChoice = rec.enumerateRecoveryCandidates(current, archives).find(item => item.id === 'archive:' + first.archiveId + ':indexedDb:current-v4').choice;
    await dbWrite(store => store.put({format:'hair-atelier-recovery-archive', version:1, createdAt:'changed', backup: {...original, memoryHistory: makeHistory(0.15)}}, first.archiveId));
    const tampered = await storage();
    try { await rec.resolveConflict(current, oldChoice); fail('modified archive accepted'); }
    catch (error) { if (error.message === 'modified archive accepted') throw error; }
    assert(tampered === await storage(), 'archive race changed storage');

    const last = await reset();
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args) {
      const request = put.apply(this, args);
      if (args[1] === 'localstorage-source-v1') queueMicrotask(() => localStorage.setItem(localKeys[1], 'concurrent edit'));
      return request;
    };
    let changed;
    try { changed = await rec.resolveConflict(last, choice('current-v4')); }
    finally { IDBObjectStore.prototype.put = put; }
    assert(changed.legacyChanged && localStorage.getItem(localKeys[1]) === 'concurrent edit', 'post-CAS legacy edit not reported');
    assert((await rec.listRecoveryArchives()).length === 1, 'post-CAS commit archive missing');
    const afterCommit = await reset();
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args) {
      const tx = transaction.apply(this, args);
      if (args[1] === 'readwrite') tx.addEventListener('complete', () => localStorage.setItem(localKeys[2], 'post-commit edit'), {once:true});
      return tx;
    };
    let postCommit;
    try { postCommit = await rec.resolveConflict(afterCommit, choice('current-v4')); }
    finally { IDBDatabase.prototype.transaction = transaction; }
    assert(postCommit.legacyChanged && localStorage.getItem(localKeys[2]) === 'post-commit edit', 'post-commit legacy edit not reported');
    assert((await rec.listRecoveryArchives()).length === 1, 'post-commit archive missing');
    return {candidates: candidates.length, races, rollbacks, archiveRestore: true, archiveRace: true, legacyChanged: true, postCommit: true, invalidSource: true, malformedHistory: true, absentDatabase: true};
  })()`);
  console.log('Recovery storage Chromium smoke passed:', JSON.stringify(scenarios));
} finally {
  client?.close();
  await stop(chrome);
  await stop(vite);
  if (profile) await rm(profile, { recursive: true, force: true });
}
