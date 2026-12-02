import { mkdtemp, rm } from 'node:fs/promises';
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

// Isolated desktop Chromium functional check; this is not a device benchmark.
const serverPort = await freePort();
let debugPort = await freePort();
while (debugPort === serverPort) debugPort = await freePort();
const appUrl = `http://127.0.0.1:${serverPort}/`;
const debugUrl = `http://127.0.0.1:${debugPort}`;
const getHistory = `new Promise((resolve, reject) => {
  const open = indexedDB.open('hair-atelier', 1);
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, read = db.transaction('editor-history', 'readonly').objectStore('editor-history').get('current-v4');
    read.onsuccess = () => { db.close(); resolve(read.result); };
    read.onerror = () => reject(read.error);
  };
})`;
let vite, chrome, profile, client;
try {
  vite = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(serverPort), '--strictPort'], { stdio: 'ignore', detached: true });
  await waitFor(appUrl);
  profile = await mkdtemp(join(tmpdir(), 'hair-atelier-twenty-guides-'));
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
  await client.command('Page.navigate', { url: appUrl });
  await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", 'normal startup');
  // Both editor states share a visible strand ID but have different lengths.
  const fixtures = await evaluate(client, `import('/src/hair-core.ts').then(core => {
    const base=core.createDemoHairState();
    const c={...base.strands.find(s=>s.id==='C'),root:[0,0.10,0.30],direction:[0,-1,0],length:0.4,maximumLength:0.6,curls:[]};
    const history=(length)=>({version:4,current:{...base,strands:[{...c,length}]},undo:[],redo:[]});
    return {old:JSON.stringify(history(0.4)),replacement:JSON.stringify(history(0.2))};
  })`);
  const put = (value) => evaluate(client, `new Promise((resolve,reject)=>{const open=indexedDB.open('hair-atelier',1);open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').put(${JSON.stringify(value)},'current-v4');tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};})`);
  for (const mode of ['grow', 'cut']) {
    await put(fixtures.old);
    await client.command('Page.navigate',{url:appUrl});
    await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取') && !document.querySelector('#load').disabled",'old hairstyle loaded');
    await evaluate(client,`document.querySelector('#front').click();document.querySelector('[data-tool=${mode}]').click()`);
    const point=await evaluate(client,`(() => {const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));return {x:r.left+r.width/2,y:r.top+r.height/2-(0.10-0.07-0.05)*f/(1.35-0.30)};})()`);
    await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    if(await evaluate(client,"document.querySelector('#metric-selected').textContent")!=='C') throw new Error('Could not target C on old hairstyle');
    await put(fixtures.replacement);
    await evaluate(client,`(() => {
      const original=IDBFactory.prototype.open;
      IDBFactory.prototype.open=function(...args){IDBFactory.prototype.open=original;const request=original.apply(this,args);return new Proxy(request,{
        get(target,key){const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;},
        set(target,key,value){if(key==='onsuccess'&&typeof value==='function'){target.onsuccess=(event)=>{globalThis.__releaseManualRead=()=>value.call(target,event);};return true;}return Reflect.set(target,key,value,target);}
      });};
      document.querySelector('#load').click();
    })()`);
    await waitUntil(client,"typeof globalThis.__releaseManualRead==='function'",'delayed manual read');
    await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    const endPoint = mode === 'cut' ? {x:point.x+12,y:point.y} : point;
    if(mode==='cut') await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...endPoint,button:'left',buttons:1});
    await evaluate(client,'globalThis.__releaseManualRead()');
    await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已讀取本機儲存與操作歷史')",'manual read completed');
    await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...endPoint,button:'left',clickCount:1});
    await delay(500);
    const actual=await evaluate(client,getHistory);
    if(actual!==fixtures.replacement) throw new Error(`A ${mode} gesture started before Load modified the newly loaded hairstyle: ${JSON.stringify({before:JSON.parse(fixtures.replacement).current.strands[0].length,after:JSON.parse(actual).current.strands[0].length,status:await evaluate(client,"document.querySelector('#status').textContent")})}`);
    await evaluate(client,"document.querySelector('#save').click()");
    await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已儲存到本機瀏覽器')",'save current editor');
    if(await evaluate(client,getHistory)!==fixtures.replacement) throw new Error(`Old ${mode} gesture changed the live hairstyle after manual Load`);
    // A new gesture after Load must still work and remain undoable.
    await evaluate(client,"document.querySelector('[data-tool=grow]').click()");
    await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    if(await evaluate(client,"document.querySelector('#metric-selected').textContent")!=='C') throw new Error('Could not target C after Load');
    await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
    await waitUntil(client,`${getHistory}.then(raw => {const h=JSON.parse(raw);return h.current.strands[0].length===0.25 && h.undo.length===1;})`,'new grow after Load');
    await evaluate(client,"document.querySelector('#undo').click()");
    await waitUntil(client,`${getHistory}.then(raw => {const h=JSON.parse(raw);return h.current.strands[0].length===0.2 && h.undo.length===0 && h.redo.length===1;})`,'undo new grow after Load');
    const undone = JSON.parse(await evaluate(client,getHistory));
    if(JSON.stringify(undone.current)!==JSON.stringify(JSON.parse(fixtures.replacement).current) || undone.redo[0].strands[0].length!==0.25) throw new Error('Undo failed to restore the loaded hairstyle');
    await evaluate(client,"document.querySelector('#redo').click()");
    await waitUntil(client,`${getHistory}.then(raw => {const h=JSON.parse(raw);return h.current.strands[0].length===0.25 && h.undo.length===1;})`,'redo new grow after Load');
  }
  // A complete edit while a manual Load is pending is user work, not an
  // unfinished gesture. Its revision must cause the stale Load to be rejected.
  await put(fixtures.old);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取') && !document.querySelector('#load').disabled",'old hairstyle before complete edit');
  await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=grow]').click()");
  const completedPoint=await evaluate(client,`(() => {const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));return {x:r.left+r.width/2,y:r.top+r.height/2-(0.10-0.07-0.05)*f/(1.35-0.30)};})()`);
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...completedPoint});
  if(await evaluate(client,"document.querySelector('#metric-selected').textContent")!=='C') throw new Error('Could not target C for completed edit');
  await put(fixtures.replacement);
  await evaluate(client,`(() => {
    const original=IDBFactory.prototype.open;
    IDBFactory.prototype.open=function(...args){IDBFactory.prototype.open=original;const request=original.apply(this,args);return new Proxy(request,{
      get(target,key){const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;},
      set(target,key,value){if(key==='onsuccess'&&typeof value==='function'){target.onsuccess=(event)=>{globalThis.__releaseManualRead=()=>value.call(target,event);};return true;}return Reflect.set(target,key,value,target);}
    });};
    document.querySelector('#load').click();
  })()`);
  await waitUntil(client,"typeof globalThis.__releaseManualRead==='function'",'delayed read before complete edit');
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...completedPoint,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...completedPoint,button:'left',clickCount:1});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已對 C 增長')",'completed grow during read');
  await evaluate(client,'globalThis.__releaseManualRead()');
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('讀取期間髮型已改變')",'stale read rejected');
  if(await evaluate(client,getHistory)!==fixtures.replacement) throw new Error('Conflict overwrote the separately saved hairstyle');
  await waitUntil(client,"!document.querySelector('#backup-conflict').hidden",'unsaved-edit warning');
  await evaluate(client,"document.querySelector('#backup-conflict').click(); document.querySelector('#prepare-conflict-backup').click()");
  await waitUntil(client,"!document.querySelector('#download-conflict-backup').hidden",'backup with completed edit');
  const memory=await evaluate(client,"fetch(document.querySelector('#download-conflict-backup').href).then(r=>r.json()).then(b=>JSON.parse(b.memoryHistory))");
  if(memory.current.strands[0].length!==0.45 || memory.undo.at(-1)?.strands[0].length!==0.4) throw new Error('Completed edit or its Undo was lost during Load');
  if(await evaluate(client,getHistory)!==fixtures.replacement) throw new Error('Backup modified separately saved hairstyle');
  console.log('Load gesture race smoke passed: in-flight grow/cut cancelled; new grow works; completed edit retained with Undo when stale Load rejected');
} finally {
  client?.close();
  await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
