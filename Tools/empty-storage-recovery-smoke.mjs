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
    window.clearSources = () => new Promise((resolve,reject) => {
      localStorage.clear(); const req=indexedDB.open('hair-atelier',1);
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').clear();tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
    });
    window.putSource = (key,value) => new Promise((resolve,reject) => {
      const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').put(value,key);tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
    });
    window.sources = () => import('/src/conflict-backup.ts').then(m=>m.readConflictBackup()).then(({indexedDb,localStorage})=>JSON.stringify({indexedDb,localStorage}));
    return true;
  })()`);

  async function startWithTransientFailure() {
    const hook=await client.command('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {const original=IDBFactory.prototype.open;IDBFactory.prototype.open=function(){throw new Error('temporary failure')};window.__restoreOpen=()=>{IDBFactory.prototype.open=original};})()`});
    await client.command('Page.navigate',{url:appUrl});
    await waitUntil(client,"!document.querySelector('#save').disabled && document.querySelector('#status').textContent.includes('本機儲存暫時無法讀取')",'protected failed startup');
    await evaluate(client,'window.__restoreOpen();window.confirm=()=>true');
    await client.command('Page.removeScriptToEvaluateOnNewDocument',{identifier:hook.identifier});
  }
  await evaluate(other,'clearSources()');
  await startWithTransientFailure();
  // Find a hair after the warning has changed the canvas layout.
  await evaluate(client, "document.querySelector('[data-tool=select]').click()");
  const bounds = await evaluate(client, `(() => {const r=document.querySelector('#stage canvas').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height};})()`);
  let point;
  for (let y=bounds.top+20; y<bounds.top+bounds.height-50 && !point; y+=15) {
    for (let x=bounds.left+20; x<bounds.left+bounds.width-20; x+=15) {
      await client.command('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
      await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
      if (await evaluate(client,"document.querySelector('#status').textContent.includes('已選取')")) { point={x,y}; break; }
    }
  }
  if (!point) throw new Error('Could not locate editable hair');
  await evaluate(client,"document.querySelector('[data-tool=grow]').click()");
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  await waitUntil(client,"!document.querySelector('#storage-warning').hidden",'unsaved warning');
  await evaluate(client,"document.querySelector('#backup-conflict').click();document.querySelector('#prepare-conflict-backup').click()");
  await waitUntil(client,"!document.querySelector('#download-conflict-backup').hidden",'unsaved backup');
  const before = await evaluate(client,"fetch(document.querySelector('#download-conflict-backup').href).then(r=>r.json()).then(b=>b.memoryHistory)");
  if (!before || JSON.parse(before).undo.length < 1) throw new Error('Expected unsaved edit and history');
  await evaluate(client,"document.querySelector('#close-conflict-backup').click();window.confirm=()=>false;document.querySelector('#load').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('已取消讀取')",'cancelled recovery');
  if (await evaluate(client,"document.querySelector('#storage-warning').hidden")) throw new Error('Cancelled recovery removed protection');
  await evaluate(client,"window.confirm=()=>true;document.querySelector('#load').click()");
  await waitUntil(client,"document.querySelector('#storage-warning').hidden && document.querySelector('#status').textContent.includes('沒有舊存檔')",'empty storage recovery');
  const empty = JSON.parse(await evaluate(other,'sources()'));
  if (Object.values(empty.indexedDb).some(v=>v.kind!=='missing')) throw new Error('Recovery unexpectedly wrote storage');
  await evaluate(client,"document.querySelector('#save').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('已儲存到本機瀏覽器')",'save after recovery');
  const saved = JSON.parse(await evaluate(other,'sources()')).indexedDb['current-v4'].value;
  if (saved !== before) throw new Error('Recovery changed unsaved hair or undo history');
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status').textContent.includes('已自動讀取')",'reload saved recovery');
  if (JSON.parse(await evaluate(other,'sources()')).indexedDb['current-v4'].value !== before) throw new Error('Reload changed recovered history');

  // An orphaned marker is evidence, not an empty storage source.
  await evaluate(other,'clearSources()');
  await evaluate(other,"putSource('localstorage-source-v1',undefined)");
  const marker = await evaluate(other,'sources()');
  await startWithTransientFailure();
  await evaluate(client,"document.querySelector('#load').click()");
  await delay(500);
  if (await evaluate(client,"document.querySelector('#storage-warning').hidden")) throw new Error('Orphan marker was treated as empty');
  if (await evaluate(other,'sources()') !== marker) throw new Error('Orphan marker changed');

  // Another page writes while the full-source verification is still opening.
  await evaluate(other,'clearSources()');
  await startWithTransientFailure();
  await evaluate(client,`(() => {
    const original=IDBFactory.prototype.open;
    IDBFactory.prototype.open=function(...args){
      const request=original.apply(this,args);
      if(args.length!==1) return request;
      IDBFactory.prototype.open=original;
      return new Proxy(request,{
        get(target,key){const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;},
        set(target,key,value){if(key==='onsuccess'&&typeof value==='function'){target.onsuccess=(event)=>{window.__releaseBackupOpen=()=>value.call(target,event);};return true;}return Reflect.set(target,key,value,target);}
      });
    };
    document.querySelector('#load').click();
  })()`);
  await waitUntil(client,"typeof window.__releaseBackupOpen==='function'",'delayed full-source check');
  await evaluate(other,`putSource('current-v4',${JSON.stringify(before)})`);
  const insertedDuringCheck=await evaluate(other,'sources()');
  await evaluate(client,'window.__releaseBackupOpen()');
  await waitUntil(client,"document.querySelector('#storage-warning').textContent.includes('偵測到本機存檔資料')",'concurrent source detected');
  if (await evaluate(other,'sources()') !== insertedDuringCheck) throw new Error('Source written during check was modified');

  // A completed edit during the check invalidates the pending recovery.
  await evaluate(other,'clearSources()');
  await startWithTransientFailure();
  await evaluate(client,`(() => {
    document.querySelector('[data-tool=grow]').click();
    const original=IDBFactory.prototype.open;
    IDBFactory.prototype.open=function(...args){
      const request=original.apply(this,args);
      if(args.length!==1) return request;
      IDBFactory.prototype.open=original;
      return new Proxy(request,{
        get(target,key){const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;},
        set(target,key,value){if(key==='onsuccess'&&typeof value==='function'){target.onsuccess=(event)=>{window.__releaseEditedCheck=()=>value.call(target,event);};return true;}return Reflect.set(target,key,value,target);}
      });
    };
    document.querySelector('#load').click();
  })()`);
  await waitUntil(client,"typeof window.__releaseEditedCheck==='function'",'delayed check before edit');
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  await delay(200);
  await evaluate(client,'window.__releaseEditedCheck()');
  await waitUntil(client,"document.querySelector('#status').textContent.includes('檢查期間髮型或畫面已改變')",'edited recovery rejected');
  if (await evaluate(client,"document.querySelector('#storage-warning').hidden")) throw new Error('Edit during check removed protection');
  if (Object.values(JSON.parse(await evaluate(other,'sources()')).indexedDb).some(v=>v.kind!=='missing')) throw new Error('Edit during check wrote storage');

  // If another page creates a save after the empty check, saving must refuse it.
  await evaluate(other,'clearSources()');
  await startWithTransientFailure();
  await evaluate(client,"document.querySelector('#load').click()");
  await waitUntil(client,"document.querySelector('#storage-warning').hidden && document.querySelector('#status').textContent.includes('沒有舊存檔')",'empty recovery before cross-tab write');
  await evaluate(other,`putSource('current-v4',${JSON.stringify(before)})`);
  const inserted=await evaluate(other,'sources()');
  await evaluate(client,"document.querySelector('#save').click()");
  await waitUntil(client,"!document.querySelector('#storage-warning').hidden",'cross-tab write rejected');
  if (await evaluate(other,'sources()') !== inserted) throw new Error('Cross-tab save was overwritten');

  await evaluate(other,'clearSources()');
  await startWithTransientFailure();
  await evaluate(client,"document.querySelector('#load').click()");
  await waitUntil(client,"document.querySelector('#storage-warning').hidden && document.querySelector('#status').textContent.includes('沒有舊存檔')",'empty recovery before legacy write');
  await evaluate(other,"localStorage.setItem('hair-atelier.editor-history.v2','new-old-tab-data')");
  const legacyInserted=await evaluate(other,'sources()');
  await evaluate(client,"document.querySelector('#save').click()");
  await waitUntil(client,"!document.querySelector('#storage-warning').hidden",'cross-tab legacy write rejected');
  if (await evaluate(other,'sources()') !== legacyInserted) throw new Error('Cross-tab legacy save was overwritten');
  other.close();
  console.log('Empty storage recovery smoke passed: unsaved history, reload, orphan marker, during-check and cross-tab save protection');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
