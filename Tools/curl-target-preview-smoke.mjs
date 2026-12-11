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
  const fixture = await evaluate(client, `Promise.all([import('/src/hair-core.ts'),import('/src/runtime-budget.ts')]).then(([core,budget])=>{
    const base=core.createDemoHairState();
    const headRadii=[.22,.2464,.2024],source=base.strands[0];
    const distance=Math.hypot(...source.root.map((v,i)=>v/headRadii[i]));
    const scalpRoot=source.root.map(v=>v/distance);
    const state={...base,strands:[...base.strands.map((s,i)=>({...s,root:[[-.24,-.12,0,.18][i],.10,.30],direction:[0,-1,0]})),
      {...source,id:'E',root:scalpRoot}]};
    const ed=new core.HairEditor(state);
    for (const [startS,endS,direction,radius,pitch] of [[.09,.19,-1,.025,.08],[.24,.34,1,.015,.06]])
      if (!ed.curlRange('C',{startS,endS,direction,radius,pitch,phase:.3}).changed) throw new Error('Cannot prepare curls');
    if (!ed.curlRange('B',{startS:.05,endS:.20,direction:1,radius:.005,pitch:.005,phase:0}).changed) throw new Error('Cannot prepare tight curl');
    const history=ed.exportHistory();
    return {history,parsed:!!core.parseEditorHistory(JSON.stringify(history)),safe:budget.canRenderHistory(history)};
  })`);
  if (!fixture.parsed || !fixture.safe) throw new Error('Invalid curl fixture');
  const seeded = JSON.stringify(fixture.history);
  await evaluate(client, `new Promise((resolve,reject)=>{
    const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(seeded)},'current-v4');
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
  })`);
  await client.command('Page.navigate', {url:appUrl});
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled", 'curl history loaded');
  if (await evaluate(client,getHistory) !== seeded) throw new Error('Loading modified seeded history');
  if (!await evaluate(client,"document.querySelector('#render-warning').hidden")) throw new Error('Seeded hairstyle contains hidden hair');
  await evaluate(client, "document.querySelector('#front').click();document.querySelector('#curl-span').value='0.05';document.querySelector('[data-tool=curl]').click()");
  const candidates = await evaluate(client, `import('/src/visible-hair.ts').then(module=>{
    const strands=${JSON.stringify(fixture.history.current.strands)}, collider={center:[0,0,0],radii:[.22,.2464,.2024],clearance:.018};
    const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));
    return Object.fromEntries(['C','D'].map(id=>[id,module.visibleHairSamples(strands.find(s=>s.id===id),collider).filter(v=>v.s>=.015&&v.s<=.035).map(v=>({
      x:r.left+r.width/2+v.point[0]*f/(1.35-v.point[2]),y:r.top+r.height/2-(v.point[1]-.05)*f/(1.35-v.point[2])
    })).filter(p=>p.x>=r.left+4&&p.x<=r.right-4&&p.y>=r.top+4&&p.y<=r.bottom-4)]));
  })`);
  const hitId = () => evaluate(client, "document.querySelector('#metric-selected').textContent");
  const points={};
  for(const id of ['C','D']) {
    for(const point of candidates[id]) {
      await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      if(await hitId() === id) { points[id]=point; break; }
    }
    if(!points[id]) throw new Error('Could not locate visible strand '+id);
  }
  if(Math.hypot(points.C.x-points.D.x,points.C.y-points.D.y)<6) throw new Error('Targets too close for a drag');
  const rect = await evaluate(client, "(() => { const r=document.querySelector('#stage canvas').getBoundingClientRect(); return {left:r.left,top:r.top,right:r.right,bottom:r.bottom}; })()");
  const empty={x:rect.left+30,y:rect.bottom-30};
  if(!await evaluate(client,`document.elementFromPoint(${empty.x},${empty.y})?.tagName === 'CANVAS'`)) throw new Error('Empty position is not over canvas');
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...empty});
  if(await hitId()!=='—') throw new Error('Expected empty area');
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...empty,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...points.D,button:'left',buttons:1});
  if(await hitId()!=='—') throw new Error('No-hit drag incorrectly previews a target');
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...points.D,button:'left',clickCount:1});
  await delay(150);
  if(await evaluate(client,getHistory)!==seeded) throw new Error('No-hit drag modified hairstyle');
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...points.C});
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...points.C,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...points.D,button:'left',buttons:1});
  const preview = await hitId();
  if(preview!=='C') throw new Error('Curl drag started on C but preview selected '+preview+' while over D');
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...empty,button:'left',buttons:1});
  if(await hitId()!=='C') throw new Error('Curl drag lost original target when moving to empty space');
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...points.D,button:'left',buttons:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...points.D,button:'left',clickCount:1});
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,'curl saved');
  const edited=JSON.parse(await evaluate(client,getHistory));
  if(JSON.stringify(edited.current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(fixture.history.current.strands.filter(s=>s.id!=='C'))) throw new Error('Curl changed an untargeted strand');
  const changed=edited.current.strands.find(s=>s.id==='C');
  if(JSON.stringify(changed.root)!==JSON.stringify(fixture.history.current.strands.find(s=>s.id==='C').root)) throw new Error('Curl moved root');
  if(changed.curls[0].direction!==1) throw new Error('Rightward drag produced the wrong curl direction');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===2)`,'undo');
  if(JSON.stringify(JSON.parse(await evaluate(client,getHistory)).current)!==JSON.stringify(fixture.history.current)) throw new Error('Undo changed the original hairstyle');
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,'redo');
  if(JSON.stringify(JSON.parse(await evaluate(client,getHistory)).current)!==JSON.stringify(edited.current)) throw new Error('Redo did not restore the edited hairstyle');
  const saved=await evaluate(client,getHistory);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'reload');
  if(await evaluate(client,getHistory)!==saved) throw new Error('Reload changed curl or history');
  await evaluate(client,"document.querySelector('[data-tool=curl]').click()");
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...points.C});
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...points.C,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...points.D,button:'left',buttons:1});
  await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${points.D.x},clientY:${points.D.y}}))`);
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...points.D,button:'left',clickCount:1});
  await delay(150);
  if(await evaluate(client,getHistory)!==saved) throw new Error('Cancelled drag modified history');
  if(await evaluate(client,"document.querySelector('#metric-length').textContent")!=='—') throw new Error('Cancelled drag left a stale hit position');
  console.log('Curl target Chromium smoke passed: no-hit, C→D drag, empty movement, only C modified, Undo/Redo, reload and cancellation');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
