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

  // Keep a real IndexedDB connection open, then queue a deletion behind it.
  // A new page's open is queued behind that blocked deletion in Chromium.
  await evaluate(other, `(async()=>{
    const core=await import('/src/hair-core.ts');
    const editor=new core.HairEditor(core.createDemoHairState());editor.cutAt('C',.2);
    window.originalHistory=JSON.stringify(editor.exportHistory());
    window.heldDatabase=await new Promise((resolve,reject)=>{const r=indexedDB.open('hair-atelier',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await new Promise((resolve,reject)=>{const t=heldDatabase.transaction('editor-history','readwrite');t.objectStore('editor-history').put(originalHistory,'current-v4');t.oncomplete=resolve;t.onabort=()=>reject(t.error);});
    heldDatabase.onversionchange=()=>{};
    const deletion=indexedDB.deleteDatabase('hair-atelier');
    deletion.onblocked=()=>{window.deletionBlocked=true;};
    deletion.onsuccess=()=>{window.deletionDone=true;};
    return true;
  })()`);
  await waitUntil(other,"window.deletionBlocked===true",'queued blocked deletion');
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled && !document.querySelector('#storage-warning').hidden",'blocked storage startup fails safely');
  const warning=await evaluate(client,"document.querySelector('#storage-warning').textContent");
  if (!warning.includes('暫時無法讀取')) throw new Error('Missing storage warning: '+warning);
  await evaluate(client,"document.querySelector('#save').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('拒絕')",'protected save');
  const preserved=await evaluate(other,`new Promise((resolve,reject)=>{const t=heldDatabase.transaction('editor-history','readonly');const r=t.objectStore('editor-history').get('current-v4');r.onsuccess=()=>resolve(r.result===window.originalHistory);r.onerror=()=>reject(r.error);})`);
  if (!preserved) throw new Error('Blocked startup modified the original save');
  // The deletion is intentional and isolated to this temporary browser
  // profile. A timed-out late open must not silently recreate the database.
  await evaluate(other,'heldDatabase.close()');
  await waitUntil(other,'window.deletionDone===true','queued deletion completion');
  await delay(500);
  if (await evaluate(other,"indexedDB.databases().then(items=>items.some(item=>item.name==='hair-atelier'))")) throw new Error('Timed-out open created a late database');
  await evaluate(other,`new Promise((resolve,reject)=>{
    const r=indexedDB.open('hair-atelier',1);r.onupgradeneeded=()=>r.result.createObjectStore('editor-history');r.onerror=()=>reject(r.error);
    r.onsuccess=()=>{const db=r.result,t=db.transaction('editor-history','readwrite');t.objectStore('editor-history').put(window.originalHistory,'current-v4');t.oncomplete=()=>{db.close();resolve();};t.onabort=()=>reject(t.error);};
  })`);
  await evaluate(client,"window.confirm=()=>true;document.querySelector('#load').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('已讀取本機儲存與操作歷史') && document.querySelector('#storage-warning').hidden",'retry after storage restored');
  const restored=await evaluate(client,"import('/src/indexeddb-storage.ts').then(m=>m.readEditorHistory()).then(x=>x.value)");
  if (restored !== await evaluate(other,'window.originalHistory')) throw new Error('Retry failed to preserve restored history');

  // Delay an already-successful open past its timeout, then deliver the late
  // callback. The stale connection must be closed, not block later upgrades.
  const lateHook=await client.command('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
    const original=IDBFactory.prototype.open;
    IDBFactory.prototype.open=function(...args){
      IDBFactory.prototype.open=original;
      const request=original.apply(this,args);
      return new Proxy(request,{
        get(target,key){const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;},
        set(target,key,value){if(key==='onsuccess'&&typeof value==='function'){target.onsuccess=(event)=>{window.__releaseLateOpen=()=>value.call(target,event);};return true;}return Reflect.set(target,key,value,target);}
      });
    };
  })()`});
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"typeof window.__releaseLateOpen==='function'",'delayed open callback');
  await waitUntil(client,"!document.querySelector('#save').disabled && !document.querySelector('#storage-warning').hidden",'late open timeout');
  await evaluate(client,'window.__releaseLateOpen()');
  await client.command('Page.removeScriptToEvaluateOnNewDocument',{identifier:lateHook.identifier});
  await evaluate(other,`(() => { const r=indexedDB.deleteDatabase('hair-atelier');r.onblocked=()=>{window.lateDeleteBlocked=true};r.onsuccess=()=>{window.lateDeleteDone=true}; })()`);
  await waitUntil(other,'window.lateDeleteDone===true','late connection closed');
  if (await evaluate(other,'window.lateDeleteBlocked===true')) throw new Error('Timed-out open leaked a database connection');
  other.close();
  console.log('Blocked storage smoke passed: queued open, protected history, late upgrade abort, retry and late connection cleanup');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if (profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
