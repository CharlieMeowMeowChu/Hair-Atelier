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

  // The isolated second page holds the existing DB and queues a deletion;
  // subsequent opens wait behind it without necessarily emitting onblocked.
  await evaluate(other, `(async()=>{
    window.fixture='existing hairstyle';
    window.held=await new Promise((resolve,reject)=>{const r=indexedDB.open('hair-atelier',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await new Promise((resolve,reject)=>{const t=held.transaction('editor-history','readwrite');t.objectStore('editor-history').put(fixture,'current-v4');t.oncomplete=resolve;t.onabort=()=>reject(t.error);});
    held.onversionchange=()=>{};
    const r=indexedDB.deleteDatabase('hair-atelier');r.onblocked=()=>{window.blocked=true};r.onsuccess=()=>{window.deleted=true};
    return true;
  })()`);
  await waitUntil(other,'window.blocked===true','blocked deletion');
  await evaluate(client,`(() => {
    document.querySelector('#more-tools').click();document.querySelector('#manage-recovery').click();document.querySelector('#prepare-conflict-backup').click();
    Promise.all([
      import('/src/conflict-backup.ts').then(m=>m.readConflictBackup()).then(()=>false,()=>true),
      import('/src/conflict-recovery.ts').then(m=>m.listRecoveryArchives()).then(()=>false,()=>true)
    ]).then(result=>{window.blockedResults=result;});
  })()`);
  await waitUntil(client,"Array.isArray(window.blockedResults)",'blocked backup and archive reads rejected');
  if (JSON.stringify(await evaluate(client,'window.blockedResults'))!=='[true,true]') throw new Error('Blocked reads were treated as successful or empty');
  await waitUntil(client,"!document.querySelector('#conflict-backup-error').hidden && !document.querySelector('#prepare-conflict-backup').disabled",'backup error and retry enabled');
  if (!await evaluate(client,"document.querySelector('#download-conflict-backup').hidden")) throw new Error('Blocked backup produced a download');
  const preserved=await evaluate(other,`new Promise((resolve,reject)=>{const t=held.transaction('editor-history','readonly'),r=t.objectStore('editor-history').get('current-v4');r.onsuccess=()=>resolve(r.result===fixture);r.onerror=()=>reject(r.error);})`);
  if (!preserved) throw new Error('Blocked backup modified existing source');
  // Closing remains possible, and waiting operations may not later create a DB.
  await evaluate(client,"document.querySelector('#close-conflict-backup').click()");
  if (await evaluate(client,"document.querySelector('#backup-dialog').open")) throw new Error('Cannot close backup dialog');
  await evaluate(other,'held.close()');
  await waitUntil(other,'window.deleted===true','test deletion');
  await delay(500);
  if (await evaluate(other,"indexedDB.databases().then(items=>items.some(x=>x.name==='hair-atelier'))")) throw new Error('Timed-out backup request created a database');
  // Recreate only within the isolated test profile and retry the backup.
  await evaluate(other,`new Promise((resolve,reject)=>{const r=indexedDB.open('hair-atelier',1);r.onupgradeneeded=()=>r.result.createObjectStore('editor-history');r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,t=db.transaction('editor-history','readwrite');t.objectStore('editor-history').put(fixture,'current-v4');t.oncomplete=()=>{db.close();resolve()};t.onabort=()=>reject(t.error)};})`);
  await evaluate(client,"document.querySelector('#more-tools').click();document.querySelector('#manage-recovery').click();document.querySelector('#prepare-conflict-backup').click()");
  await waitUntil(client,"!document.querySelector('#download-conflict-backup').hidden",'backup retry');
  const backup=await evaluate(client,"fetch(document.querySelector('#download-conflict-backup').href).then(r=>r.json())");
  if(backup.indexedDb['current-v4']?.value!=='existing hairstyle') throw new Error('Retry backup did not preserve source');
  // Both readers must close a connection whose open completes after timeout.
  await evaluate(client,`(() => {
    const original=IDBFactory.prototype.open;window.lateReleases=[];
    IDBFactory.prototype.open=function(...args){
      const request=original.apply(this,args);
      return new Proxy(request,{
        get(target,key){const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;},
        set(target,key,value){if(key==='onsuccess'&&typeof value==='function'){target.onsuccess=(event)=>{window.lateReleases.push(()=>value.call(target,event));};return true;}return Reflect.set(target,key,value,target);}
      });
    };
    Promise.all([
      import('/src/conflict-backup.ts').then(m=>m.readConflictBackup()).then(()=>false,()=>true),
      import('/src/conflict-recovery.ts').then(m=>m.listRecoveryArchives()).then(()=>false,()=>true)
    ]).then(result=>{IDBFactory.prototype.open=original;window.lateResults=result;});
  })()`);
  await waitUntil(client,'window.lateReleases.length===2','delayed successful opens');
  await waitUntil(client,'Array.isArray(window.lateResults)','delayed opens timed out');
  if (JSON.stringify(await evaluate(client,'window.lateResults'))!=='[true,true]') throw new Error('Delayed open unexpectedly succeeded');
  await evaluate(client,'window.lateReleases.forEach(release=>release())');
  await evaluate(other,`(() => {const r=indexedDB.deleteDatabase('hair-atelier');r.onblocked=()=>{window.lateBlocked=true};r.onsuccess=()=>{window.lateDeleted=true};})()`);
  await waitUntil(other,'window.lateDeleted===true','late connections closed');
  if (await evaluate(other,'window.lateBlocked===true')) throw new Error('A timed-out backup reader leaked a connection');
  other.close();
  console.log('Blocked backup smoke passed: bounded reads, protection, close, retry and late connection cleanup');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if (profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
