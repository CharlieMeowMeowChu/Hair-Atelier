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
async function navigateFresh(client, url, label) {
  const previousDocument = await evaluate(client, 'performance.timeOrigin');
  const navigation = await client.command('Page.navigate', { url });
  if (navigation.errorText) throw new Error(`${label}: ${navigation.errorText}`);
  await waitUntil(client, `performance.timeOrigin !== ${previousDocument} && document.readyState === 'complete'`, `${label} document`);
}
const readSaved = `new Promise((resolve, reject) => {
  const open = indexedDB.open('hair-atelier', 1);
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, read = db.transaction('editor-history', 'readonly').objectStore('editor-history').get('current-v4');
    read.onsuccess = () => { db.close(); resolve(read.result); };
    read.onerror = () => reject(read.error);
  };
})`;

const serverPort = await freePort();
let debugPort = await freePort();
while (debugPort === serverPort) debugPort = await freePort();
const appUrl = 'http://127.0.0.1:' + serverPort + '/';
const debugUrl = 'http://127.0.0.1:' + debugPort;
let vite, chrome, profile, downloadDirectory, client, other;
try {
  vite = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(serverPort), '--strictPort'], { stdio: 'ignore', detached: true });
  await waitFor(appUrl);
  profile = await mkdtemp(join(tmpdir(), 'hair-conflict-backup-'));
  downloadDirectory = await mkdtemp(join(tmpdir(), 'hair-conflict-download-'));
  chrome = spawn(process.env.CHROMIUM_BIN ?? 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
    '--disable-component-update', '--disable-default-apps', '--disable-extensions', '--no-first-run',
    '--user-data-dir=' + profile, '--use-angle=swiftshader', '--enable-webgl',
    '--window-size=430,932', '--remote-debugging-port=' + debugPort, 'about:blank',
  ], { stdio: 'ignore', detached: true });
  let initial;
  for (let i = 0; i < 150 && !initial; i += 1) {
    initial = (await (await waitFor(debugUrl + '/json/list')).json()).find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl);
    if (!initial) await delay(100);
  }
  if (!initial) throw new Error('Chromium did not expose a page target');
  client = new DevToolsClient(initial.webSocketDebuggerUrl);
  await client.connect(); await client.command('Runtime.enable'); await client.command('Page.enable');
  await client.command('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 1, mobile: true });
  await client.command('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDirectory, eventsEnabled: true });
  await navigateFresh(client, appUrl, 'initial page');
  await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save')?.disabled && document.querySelector('#status')?.textContent.includes('C：40 cm')", 'initial ready');
  await evaluate(client, "document.querySelector('#save').click()");
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('已儲存到本機瀏覽器')", 'initial save');
  const original = await evaluate(client, readSaved);
  const history = JSON.parse(original);
  history.current.strands.find((strand) => strand.id === 'C').length = 0.2;
  const savedV4 = JSON.stringify(history);
  const history3 = structuredClone(history); history3.version = 3;
  for (const item of [history3.current, ...history3.undo, ...history3.redo]) item.schemaVersion = 3;
  const savedV3 = JSON.stringify(history3);
  const history2 = structuredClone(history); history2.version = 2;
  for (const item of [history2.current, ...history2.undo, ...history2.redo]) item.schemaVersion = 2;
  const savedV2 = JSON.stringify(history2);
  await evaluate(client, `new Promise((resolve, reject) => {
    const open = indexedDB.open('hair-atelier', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('editor-history', 'readwrite'), store = tx.objectStore('editor-history');
      store.put(${JSON.stringify(savedV4)}, 'current-v4');
      store.put(${JSON.stringify(savedV3)}, 'current-v3');
      store.put(${JSON.stringify(savedV2)}, 'current-v2');
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  })`);
  await navigateFresh(client, appUrl, 'load v4 C20');
  await waitUntil(client, "!document.querySelector('#save')?.disabled && document.querySelector('#status')?.textContent.includes('已自動讀取')", 'C20 loaded');
  const writerId = (await client.command('Target.createTarget', { url: appUrl })).targetId;
  let writer;
  for (let i = 0; i < 150 && !writer; i += 1) {
    writer = (await (await waitFor(debugUrl + '/json/list')).json()).find((entry) => entry.id === writerId && entry.webSocketDebuggerUrl);
    if (!writer) await delay(100);
  }
  if (!writer) throw new Error('Could not create another page');
  other = new DevToolsClient(writer.webSocketDebuggerUrl);
  await other.connect(); await other.command('Runtime.enable'); await other.command('Page.enable');
  await waitUntil(other, "!!document.querySelector('#stage canvas') && !document.querySelector('#save')?.disabled", 'other page ready');
  const legacy = structuredClone(history); legacy.current.strands.find((strand) => strand.id === 'C').length = 0.3;
  const legacyCurrent = JSON.stringify(legacy);
  const legacyV1 = JSON.stringify({ ...legacy, version: 1, current: { ...legacy.current, schemaVersion: 1 } });
  const legacySingle = JSON.stringify({ ...legacy.current, schemaVersion: 1 });
  await evaluate(other, `(() => {
    localStorage.setItem('hair-atelier.editor-history.v2', ${JSON.stringify(legacyCurrent)});
    localStorage.setItem('hair-atelier.editor-history.v1', ${JSON.stringify(legacyV1)});
    localStorage.setItem('hair-atelier.hair-state.v1', ${JSON.stringify(legacySingle)});
  })()`);
  await waitUntil(client, "!!document.querySelector('#storage-warning') && !document.querySelector('#storage-warning').hidden", 'legacy conflict');
  if (!(await evaluate(client, "!!document.querySelector('#backup-conflict')"))) throw new Error('Conflict backup UI is missing');

  const inspect = () => evaluate(client, `new Promise((resolve, reject) => {
    const names = ['current-v4','current-v3','current-v2','localstorage-source-v1'];
    const keys = ['hair-atelier.editor-history.v2','hair-atelier.editor-history.v1','hair-atelier.hair-state.v1'];
    const local = Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)]));
    const request = indexedDB.open('hair-atelier', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('editor-history', 'readonly'), store = tx.objectStore('editor-history');
      const rows = names.map(key => ({ key, present: store.getKey(key), value: store.get(key) }));
      const archive = [], cursor = store.openCursor();
      cursor.onsuccess = () => {
        const item = cursor.result; if (!item) return;
        if (typeof item.key === 'string' && item.key.startsWith('conflict-archive-v1:')) archive.push({ id: item.key, value: item.value });
        item.continue();
      };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => {
        const indexedDb = {};
        for (const row of rows) indexedDb[row.key] = row.present.result === undefined ? { kind:'missing' }
          : row.value.result === undefined ? { kind:'undefined' }
          : row.value.result === null ? { kind:'null' }
          : typeof row.value.result === 'string' ? { kind:'string', value:row.value.result }
          : { kind:'unsupported' };
        db.close(); resolve({ indexedDb, localStorage:local, archive });
      };
    };
  })`);
  const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const openRecoveryFromWarning = async () => {
    await evaluate(client, "document.querySelector('#backup-conflict').click()");
    await waitUntil(client, "document.querySelector('#backup-dialog')?.open", 'backup dialog');
    if (!(await evaluate(client, "!!document.querySelector('#open-recovery')"))) throw new Error('Conflict recovery UI is missing');
    await evaluate(client, "document.querySelector('#open-recovery').click()");
    await waitUntil(client, "document.querySelector('#recovery-dialog')?.open", 'recovery dialog');
    await waitUntil(client, "document.querySelectorAll('[name=recovery-source]').length > 0", 'recovery candidates');
  };
  const openBackupFromMenu = async () => {
    await evaluate(client, "document.querySelector('#more-tools').click()");
    await waitUntil(client, "document.querySelector('#tool-drawer')?.open", 'tool drawer');
    await evaluate(client, "document.querySelector('#manage-recovery').click()");
    await waitUntil(client, "document.querySelector('#backup-dialog')?.open", 'backup dialog from menu');
  };
  const openRecoveryFromMenu = async () => {
    await openBackupFromMenu();
    await evaluate(client, "document.querySelector('#open-recovery').click()");
    await waitUntil(client, "document.querySelector('#recovery-dialog')?.open", 'recovery dialog from menu');
    await waitUntil(client, "document.querySelectorAll('[name=recovery-source]').length > 0", 'archive candidates');
  };
  const pick = async (value) => {
    const found = await evaluate(client, `(() => { const candidate = [...document.querySelectorAll('[name=recovery-source]')].find(item => item.value === ${JSON.stringify(value)}); if (!candidate || candidate.disabled) return false; candidate.click(); return candidate.checked; })()`);
    if (!found) throw new Error('Recovery candidate missing or unavailable: ' + value);
  };
  const finish = async () => {
    await evaluate(client, "window.confirm = () => true; document.querySelector('#confirm-recovery').click()");
    await waitUntil(client, "!document.querySelector('#recovery-dialog')?.open", 'recovery completed');
  };
  const savedState = async () => {
    const value = await evaluate(client, readSaved);
    return value === undefined ? undefined : JSON.parse(value);
  };
  const verifyAvailable = async (expr, label) => {
    const found = await evaluate(client, expr);
    if (!found) throw new Error(label);
    return found;
  };

  // A history loaded successfully in this tab remains a recovery candidate
  // even if a different tab replaces the persisted version, without any edit
  // in this tab. Restore the fixture afterward for the remaining scenarios.
  const writeV4 = async (value) => evaluate(other, `new Promise((resolve, reject) => {
    const open = indexedDB.open('hair-atelier', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('editor-history', 'readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(value)}, 'current-v4');
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  })`);
  await writeV4(legacyCurrent);
  await openRecoveryFromWarning();
  await pick('current:memory');
  await evaluate(client, "document.querySelector('#cancel-recovery').click()");
  await waitUntil(client, "!document.querySelector('#recovery-dialog')?.open", 'loaded history selection cancelled');
  await writeV4(savedV4);

  // Create genuine unsaved work: C20 was loaded, but reset C40 cannot be
  // saved because an old tab has changed the legacy source.
  await evaluate(client, "document.querySelector('#reset').click()");
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('已重設樣板')", 'unsaved edit');
  const before = await inspect();
  const memoryHistory = { version:4, current:JSON.parse(original).current, undo:[history.current], redo:[] };
  await openRecoveryFromWarning();
  const safety = await evaluate(client, `(() => {
    const selected = document.querySelectorAll('[name=recovery-source]:checked').length;
    const confirm = document.querySelector('#confirm-recovery'), cancel = document.querySelector('#cancel-recovery');
    return { selected, confirmDisabled: confirm?.disabled, confirmHeight: confirm?.getBoundingClientRect().height,
      cancelHeight: cancel?.getBoundingClientRect().height,
      noNewest: !document.querySelector('#recovery-dialog').textContent.includes('最新') };
  })()`);
  if (safety.selected !== 0 || !safety.confirmDisabled || safety.confirmHeight < 44 || safety.cancelHeight < 44 || !safety.noNewest) throw new Error('Recovery dialog did not require explicit safe choice: ' + JSON.stringify(safety));
  await evaluate(client, "document.querySelector('#cancel-recovery').click()");
  await waitUntil(client, "!document.querySelector('#recovery-dialog')?.open", 'recovery cancelled');
  if (!equal(await inspect(), before)) throw new Error('Viewing or cancelling changed source data');

  // Choose the existing v4; every nonchosen snapshot must be archived before
  // committing, including this page's previously unsaved work.
  await openRecoveryFromWarning();
  await pick('current:indexedDb:current-v4');
  await finish();
  let after = await inspect();
  if (!equal(await savedState(), history)) throw new Error('Selecting v4 did not restore its complete history');
  if (!equal(after.localStorage, before.localStorage)) throw new Error('Selecting v4 modified legacy localStorage');
  if (after.archive.length !== before.archive.length + 1) throw new Error('Selecting v4 did not create exactly one non-overwriting archive');
  const archive = after.archive.find(item => !before.archive.some(old => old.id === item.id));
  if (!archive || !equal(archive.value.backup.indexedDb, before.indexedDb) || !equal(archive.value.backup.localStorage, before.localStorage) || !equal(JSON.parse(archive.value.backup.memoryHistory), memoryHistory)) {
    throw new Error('Archive failed to preserve the unselected sources and unsaved history');
  }

  // Verify the actual downloaded JSON preserves every recovery archive, not
  // merely the current/legacy storage keys. Preparing it must be read-only.
  await openBackupFromMenu();
  await evaluate(client, "document.querySelector('#prepare-conflict-backup').click()");
  await waitUntil(client, "!document.querySelector('#download-conflict-backup')?.hidden && document.querySelector('#download-conflict-backup')?.href.startsWith('blob:')", 'backup including archives');
  const backupText = await evaluate(client, "fetch(document.querySelector('#download-conflict-backup').href).then(response => response.text())");
  const backup = JSON.parse(backupText);
  const expectedArchives = after.archive.map(({ id, value }) => ({ id, createdAt: value.createdAt, backup: value.backup }));
  if (!equal(backup.recoveryArchives, expectedArchives)) throw new Error('Downloaded backup does not contain all original recovery archives');
  await evaluate(client, "document.querySelector('#download-conflict-backup').click()");
  let downloaded;
  for (let deadline = Date.now() + 15_000; Date.now() < deadline && !downloaded;) {
    const names = (await readdir(downloadDirectory)).filter(name => name.endsWith('.json'));
    if (names.length === 1) downloaded = await readFile(join(downloadDirectory, names[0]), 'utf8');
    else await delay(100);
  }
  if (downloaded !== backupText) throw new Error('Actual downloaded backup differs from prepared file');
  if (!equal(await inspect(), after)) throw new Error('Preparing or downloading the backup modified source data');
  await evaluate(client, "document.querySelector('#close-conflict-backup').click()");
  await waitUntil(client, "!document.querySelector('#backup-dialog')?.open", 'backup closed');

  // The archived legacy choice must remain available after recovery; restore
  // C30, then use the first archive to restore the prior unsaved C40 + Undo.
  await openRecoveryFromMenu();
  const archiveLocal = await verifyAvailable(`([...document.querySelectorAll('[name=recovery-source]')].find(item => item.value.startsWith('archive:') && item.value.endsWith(':localStorage:hair-atelier.editor-history.v2') && !item.disabled)?.value)`, 'Archived legacy source is not selectable');
  await pick(archiveLocal);
  await finish();
  if (!equal(await savedState(), legacy)) throw new Error('Archived legacy version did not round-trip');
  await openRecoveryFromMenu();
  const archiveMemory = await verifyAvailable(`([...document.querySelectorAll('[name=recovery-source]')].find(item => item.value.startsWith('archive:') && item.value.endsWith(':memory') && !item.disabled)?.value)`, 'Archived unsaved work is not selectable');
  await pick(archiveMemory);
  await finish();
  if (!equal(await savedState(), memoryHistory)) throw new Error('Archived unsaved history did not round-trip');
  await navigateFresh(client, appUrl, 'recovered memory reload');
  await waitUntil(client, "!document.querySelector('#save')?.disabled && document.querySelector('#status')?.textContent.includes('已自動讀取')", 'recovered memory loaded');
  await evaluate(client, "document.querySelector('#undo').click()");
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('C：20 cm')", 'recovered undo');
  await evaluate(client, "document.querySelector('#redo').click()");
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('C：40 cm')", 'recovered redo');
  await waitUntil(client, `(${readSaved}).then(value => { try { return JSON.parse(value).current.strands.find(item => item.id === 'C').length === 0.4; } catch { return false; } })`, 'recovered redo persisted');

  // Changes after a candidate list is shown must reject the stale selection.
  await evaluate(other, `localStorage.setItem('hair-atelier.editor-history.v2', ${JSON.stringify(legacyCurrent + ' ')})`);
  await waitUntil(client, "!document.querySelector('#storage-warning')?.hidden", 'new old-page conflict');
  await openRecoveryFromWarning();
  await pick('current:indexedDb:current-v4');
  const priorRace = await inspect();
  await evaluate(other, `localStorage.setItem('hair-atelier.editor-history.v1', ${JSON.stringify(legacyV1 + ' ')})`);
  await evaluate(client, "window.confirm = () => true; document.querySelector('#confirm-recovery').click()");
  await waitUntil(client, "!document.querySelector('#recovery-error')?.hidden && document.querySelector('#recovery-error')?.textContent.trim()", 'stale snapshot rejected');
  const afterRace = await inspect();
  if (!equal(afterRace.indexedDb, priorRace.indexedDb) || !equal(afterRace.archive, priorRace.archive)) throw new Error('Stale recovery committed partial data');
  await evaluate(client, "document.querySelector('#cancel-recovery').click()");
  await waitUntil(client, "!document.querySelector('#recovery-dialog')?.open", 'stale recovery cancelled');

  // Simulate quota/transaction failure after add is queued by forcing a
  // duplicate archive key; the entire transaction must roll back.
  await openRecoveryFromWarning();
  await pick('current:indexedDb:current-v4');
  const beforeAbort = await inspect();
  const existingKey = beforeAbort.archive[0]?.id;
  if (!existingKey) throw new Error('No existing archive available for rollback probe');
  await evaluate(client, `(() => { const add = IDBObjectStore.prototype.add; window.__restoreRecoveryAdd = () => { IDBObjectStore.prototype.add = add; }; IDBObjectStore.prototype.add = function(value, key) { return typeof key === 'string' && key.startsWith('conflict-archive-v1:') ? add.call(this, value, ${JSON.stringify(existingKey)}) : add.call(this, value, key); }; })()`);
  await evaluate(client, "window.confirm = () => true; document.querySelector('#confirm-recovery').click()");
  await waitUntil(client, "!document.querySelector('#recovery-error')?.hidden && document.querySelector('#recovery-error')?.textContent.trim()", 'archive failure reported');
  await evaluate(client, 'window.__restoreRecoveryAdd()');
  const afterAbort = await inspect();
  if (!equal(afterAbort, beforeAbort)) throw new Error('Aborted archive transaction modified source data');
  await evaluate(client, "document.querySelector('#cancel-recovery').click()");
  await waitUntil(client, "!document.querySelector('#recovery-dialog')?.open", 'failed recovery cancelled');

  // Merely trying to save a freshly loaded default during a conflict is not
  // an edit and must not be presented as a recoverable in-memory hairstyle.
  await navigateFresh(client, appUrl, 'startup conflict');
  await waitUntil(client, "!document.querySelector('#storage-warning')?.hidden && !document.querySelector('#save')?.disabled", 'startup conflict detected');
  await evaluate(client, "document.querySelector('#save').click()");
  await openRecoveryFromWarning();
  if (await evaluate(client, "[...document.querySelectorAll('[name=recovery-source]')].some(item => item.value === 'current:memory')")) {
    throw new Error('An unedited startup default was falsely offered as unsaved work');
  }
  console.log('Conflict recovery smoke passed: explicit choice, cancellation, downloaded archives, stored/memory archives, reload undo/redo, stale source, atomic rollback and no false memory candidate');
} finally {
  other?.close(); client?.close();
  await stop(chrome); await stop(vite);
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (downloadDirectory) await rm(downloadDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
