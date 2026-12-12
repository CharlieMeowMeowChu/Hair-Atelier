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
  profile = await mkdtemp(join(tmpdir(), 'hair-curl-suffix-'));
  chrome = spawn(process.env.CHROMIUM_BIN ?? 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
    '--disable-component-update', '--disable-default-apps', '--disable-extensions', '--no-first-run',
    `--user-data-dir=${profile}`, '--use-angle=swiftshader', '--enable-webgl',
    '--window-size=430,932', `--remote-debugging-port=${debugPort}`, 'about:blank',
  ], { stdio: 'ignore', detached: true });
  let target;
  const targetDeadline = Date.now() + 15_000;
  while (!target && Date.now() < targetDeadline) {
    const targets = await (await waitFor(`${debugUrl}/json/list`)).json();
    target = targets.find((candidate) => candidate.type === 'page' && candidate.webSocketDebuggerUrl);
    if (!target) await delay(100);
  }
  if (!target?.webSocketDebuggerUrl) throw new Error('Chromium did not expose a page target');
  client = new DevToolsClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.command('Runtime.enable');
  await client.command('Page.enable');
  await client.command('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 1, mobile: true });
  await client.command('Page.navigate', { url: appUrl });
  await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", 'normal startup');
  const stateFor = async (config) => evaluate(client, `import('/src/hair-core.ts').then(core=>{
    const base=core.createDemoHairState(), template=base.strands[0];
    const specs=${JSON.stringify(config)};
    const strands=specs.map(spec=>({...template,...spec,curls:[]}));
    const state={...base,strands};
    if(!core.parseHairState(JSON.stringify(state))) throw new Error('Invalid zero-root fixture');
    return JSON.stringify(new core.HairEditor(state).exportHistory());
  })`);
  async function seed(config) {
    const text=await stateFor(config);
    await evaluate(client, `new Promise((resolve,reject)=>{
      const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');
        tx.objectStore('editor-history').put(${JSON.stringify(text)},'current-v4');
        tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
    })`);
    await client.command('Page.navigate',{url:appUrl});
    await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'fixture load');
    // Warning visibility can resize the canvas; wait until layout settles
    // before projecting a root into the viewport.
    await evaluate(client, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    if(await evaluate(client,getHistory)!==text) throw new Error('Loading fixture changed history');
    return text;
  }
  const current = async () => JSON.parse(await evaluate(client,getHistory));
  const screen = (p) => evaluate(client, `(() => {
    const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360)), p=${JSON.stringify(p)};
    return {x:r.left+r.width/2+p[0]*f/(1.35-p[2]),y:r.top+r.height/2-(p[1]-.05)*f/(1.35-p[2])};
  })()`);
  const move = (p) => client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
  const press = (p) => client.command('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1});
  const release = (p) => client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',clickCount:1});
  const hit = () => evaluate(client,"document.querySelector('#metric-selected').textContent");
  const switchTo = (tool) => evaluate(client,`document.querySelector('[data-tool=${tool}]').click()`);
  const zero = (root) => ({id:'Z',root,direction:[0,1,0],length:0,maximumLength:0});
  const hair = (root) => ({id:'F',root,direction:[0,-1,0],length:.15,maximumLength:.3});

  // Real canvas picking: zero-length root in front of the head.
  const seed1=await seed([zero([0,.05,.23]),hair([.15,.12,.3])]);
  await switchTo('grow');
  const front=await screen([0,.05,.23]);
  await move(front);
  if(await hit()!=='Z') throw new Error('Visible zero-length root cannot be targeted for growth');
  await press(front);
  await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${front.x},clientY:${front.y}}))`);
  await release(front);
  await delay(150);
  if(await evaluate(client,getHistory)!==seed1) throw new Error('Cancelled zero-root gesture changed data');
  await press(front); await release(front);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='Z').length===.05)`,'zero root growth');
  const grown=await current(), old=JSON.parse(seed1);
  if(JSON.stringify(grown.current.strands.find(s=>s.id==='F'))!==JSON.stringify(old.current.strands.find(s=>s.id==='F'))) throw new Error('Growth changed another strand');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='Z').length===0)`,'undo');
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='Z').length===.05)`,'redo');
  const saved=await evaluate(client,getHistory);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'reload');
  if(await evaluate(client,getHistory)!==saved) throw new Error('Reload changed grown hairstyle');

  // Zero hair never creates a fictitious cut target.
  await seed([zero([0,.05,.23]),hair([.15,.12,.3])]);
  await switchTo('cut'); await move(await screen([0,.05,.23]));
  if(await hit()==='Z') throw new Error('Zero root became a cut target');

  // Test actual head and ear geometry as occluders, plus rejected bad roots.
  for(const [label,root] of [['head',[0,.05,-.23]],['ear',[.245,.025,-.03]],['blocked',[0,0,0]]]) {
    const text=await seed([zero(root),hair([-.16,.12,.3])]);
    await switchTo('grow'); const p=await screen(root); await move(p);
    if(await hit()==='Z') throw new Error(label+'-occluded root was targetable');
    await press(p); await release(p); await delay(120);
    if(await evaluate(client,getHistory)!==text) throw new Error(label+'-occluded root changed data');
  }
  // Compete by depth with a positive-length hair on the same ray in both orders.
  for(const [zeroDepth,hairDepth,expected] of [[.3,.4,'F'],[.4,.3,'Z']]) {
    const text=await seed([zero([0,.05,zeroDepth]),hair([0,.12,hairDepth])]);
    await switchTo('grow'); const p=await screen([0,.05,zeroDepth]); await move(p);
    if(await hit()!==expected) throw new Error('Wrong nearest target: expected '+expected+', got '+await hit());
    await press(p); await release(p);
    const start=JSON.parse(text).current.strands.find(s=>s.id===expected).length;
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='${expected}').length>${start})`,'nearest growth');
    const result=await current();
    const other=expected==='F'?'Z':'F';
    if(JSON.stringify(result.current.strands.find(s=>s.id===other))!==JSON.stringify(JSON.parse(text).current.strands.find(s=>s.id===other))) throw new Error('Changed deeper target');
  }
  console.log('Zero-root Chromium smoke passed: growth, cancellation, Undo/Redo/reload, cut exclusion, head/ear/blocked occlusion, and front/back target competition');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
