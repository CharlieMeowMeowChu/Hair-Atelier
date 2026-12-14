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
  profile = await mkdtemp(join(tmpdir(), 'hair-grow-target-'));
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

  // Synthetic coalesced samples use the real canvas and input pipeline. They
  // do not demonstrate how iPhone/Safari batches actual operating-system input.
  async function batch(points, availability='present', endpoint=points.at(-1)) {
    await evaluate(client, `(()=>{const canvas=document.querySelector('#stage canvas'),coords=${JSON.stringify(points)},endpoint=${JSON.stringify(endpoint)};
      const options=p=>({bubbles:true,pointerId:p.pointerId??1,pointerType:'mouse',isPrimary:true,buttons:1,clientX:p.x,clientY:p.y});
      const event=new PointerEvent('pointermove',options(endpoint));
      Object.defineProperty(event,'getCoalescedEvents',{value:${availability==='missing'?'undefined':availability==='empty'?'()=>[]':availability==='throws'?'()=>{throw Error(\'unavailable\')}':'()=>coords.map(p=>new PointerEvent(\'pointermove\',options(p)))'}});
      canvas.dispatchEvent(event);})()`);
  }
  const fixture=await seed([
    {id:'C',root:[0,.1,.3],direction:[0,-1,0],length:.4,maximumLength:.6},
    {id:'D',root:[.15,.12,.3],direction:[0,-1,0],length:.15,maximumLength:.3},
  ]);
  await switchTo('grow');
  const start=await screen([0,.08,.3]), far={x:start.x+25,y:start.y}, near={x:start.x+2,y:start.y};
  await move(start);if(await hit()!=='C')throw Error('Cannot locate C on canvas');

  // The final event and release both return to the start, but the recorded
  // path exceeded the 6 px threshold. It must not be interpreted as a tap.
  await press(start);await batch([far,start]);
  if(await hit()!=='—')throw Error('Coalesced drag did not clear the grow preview');
  await release(start);await delay(400);
  if(await evaluate(client,getHistory)!==fixture)throw Error('Coalesced drag returned to start but incorrectly grew hair');

  // Exactly 6 px is already a drag, even when the final point returns.
  const boundary={x:start.x+6,y:start.y};
  await move(start);await press(start);await batch([boundary,start]);
  if(await hit()!=='—')throw Error('Exactly 6 px did not clear the grow preview');
  await release(start);await delay(200);
  if(await evaluate(client,getHistory)!==fixture)throw Error('Exactly 6 px incorrectly grew hair');

  // A plain tap still grows only C, and its state survives undo/redo/reload.
  await move(start);await press(start);await release(start);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.45)`,'plain growth');
  const grown=await current(),initial=JSON.parse(fixture);
  if(JSON.stringify(grown.current.strands.find(s=>s.id==='D'))!==JSON.stringify(initial.current.strands.find(s=>s.id==='D')))throw Error('Plain growth changed another strand');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.4)`,'undo');
  if(JSON.stringify((await current()).current)!==JSON.stringify(initial.current))throw Error('Undo did not restore initial state');
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.45)`,'redo');
  if(JSON.stringify((await current()).current)!==JSON.stringify(grown.current))throw Error('Redo did not restore grown state');
  const saved=await evaluate(client,getHistory);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'reload');
  if(await evaluate(client,getHistory)!==saved)throw Error('Reload changed history');
  await switchTo('grow');

  // A genuine sub-threshold return remains a tap, even with coalesced points.
  await move(start);await press(start);await batch([near,start]);await release(start);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.5)`,'short tap growth');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.45)`,'short tap undo');
  const afterShortUndo=await evaluate(client,getHistory);

  // A far-away event belonging to a different pointer must not convert the
  // current pointer's actual short path into a drag.
  await move(start);await press(start);await batch([{...far,pointerId:2},start]);
  if(await hit()!=='C')throw Error('Foreign pointer data cleared the target');
  await release(start);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.5)`,'foreign pointer ignored');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.45)`,'foreign sample undo');

  // Older engines and synthetic events may lack the API or return no data.
  for(const availability of ['missing','empty','throws']) {
    await move(start);await press(start);await batch([near],availability);await release(near);
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.5)`,availability+' fallback growth');
    await evaluate(client,"document.querySelector('#undo').click()");
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.45)`,availability+' fallback undo');
  }

  // A cancellation and a second contact cannot revive the first gesture.
  await move(start);await press(start);await batch([near,start]);
  await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${start.x},clientY:${start.y}}))`);
  await release(start);await delay(200);
  if(JSON.stringify((await current()).current)!==JSON.stringify(JSON.parse(afterShortUndo).current))throw Error('Cancelled gesture grew hair');
  await move(start);await press(start);await batch([near,start]);
  await evaluate(client,`(()=>{const canvas=document.querySelector('#stage canvas');const options={bubbles:true,pointerId:2,pointerType:'touch',isPrimary:false,clientX:${start.x+20},clientY:${start.y}};canvas.dispatchEvent(new PointerEvent('pointerdown',options));canvas.dispatchEvent(new PointerEvent('pointerup',options));})()`);
  await release(start);await delay(200);
  if(JSON.stringify((await current()).current)!==JSON.stringify(JSON.parse(afterShortUndo).current))throw Error('Second pointer did not cancel growth');
  console.log('Coalesced grow Chromium smoke passed: injected drag-return and 6px rejected, tap/short path, foreign pointer, API fallback, cancel, second contact, Undo/Redo/reload');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
