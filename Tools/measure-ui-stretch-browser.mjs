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

// Isolated desktop Chromium diagnostic. It uses actual hit testing and injected
// mouse events, not manual interaction or iPhone/iPad measurements. A numeric
// result is not a pass/fail claim, and a future geometry fix may change it.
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
  profile = await mkdtemp(join(tmpdir(), 'hair-ui-stretch-'));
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

  await evaluate(client,"document.querySelector('#front').click();document.querySelector('#curl-span').value='0.2';document.querySelector('[data-tool=cut]').click()");
  const getStrand = async()=>await evaluate(client,`${getHistory}.then(raw=>raw ? JSON.parse(raw).current.strands.find(s=>s.id==='C') : import('/src/hair-core.ts').then(core=>core.createDemoHairState().strands.find(s=>s.id==='C')))`) ;
  async function candidates(strand,target){
    return await evaluate(client,`import('/src/visible-hair.ts').then(module=>{
      const strand=${JSON.stringify(strand)},collider={center:[0,0,0],radii:[.22,.2464,.2024],clearance:.018};
      const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));
      return module.visibleHairSamples(strand,collider).filter(v=>Math.abs(v.s-${target})<.035).sort((a,b)=>Math.abs(a.s-${target})-Math.abs(b.s-${target})).flatMap(v=>[0,-4,4,-8,8].flatMap(dx=>[0,-4,4].map(dy=>({
        x:r.left+r.width/2+v.point[0]*f/(1.35-v.point[2])+dx,y:r.top+r.height/2-(v.point[1]-.05)*f/(1.35-v.point[2])+dy,rawS:v.s
      })))).filter(p=>p.x>=r.left+15&&p.x<=r.right-15&&p.y>=r.top+15&&p.y<=r.bottom-15);
    })`);
  }
  async function locate(strand,target){
    const points=await candidates(strand,target);let best;
    for(const p of points){await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x,y:p.y});
      const hover=await evaluate(client,"({id:document.querySelector('#metric-selected').textContent,s:parseFloat(document.querySelector('#metric-length').textContent)/100})");
      if(hover.id==='C'&&Number.isFinite(hover.s)&&(!best||Math.abs(hover.s-target)<Math.abs(best.s-target)))best={...p,s:hover.s};
      if(best&&Math.abs(best.s-target)<.001)break;
    }
    return best;
  }
  const steps = [];
  let inconclusive;
  for(const target of [.17344878155272456,.21976745306514206]){
    await evaluate(client,"document.querySelector('[data-tool=cut]').click()");
    const before=await getStrand();
    const p=await locate(before,target);
    if(!p||Math.abs(p.s-target)>.025){
      inconclusive={reason:'Could not locate a pickable point near the target',target,closest:p??null};
      break;
    }
    const beforeHistory=await evaluate(client,getHistory);
    await evaluate(client,"document.querySelector('[data-tool=curl]').click()");
    await client.command('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
    await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x-12,y:p.y,button:'left',clickCount:1});
    try {
      await waitUntil(client,`${getHistory}.then(raw=>raw && raw!==${JSON.stringify(beforeHistory)})`,'curl saved');
    } catch (error) {
      if (!String(error).includes('Timed out waiting for curl saved')) throw error;
      inconclusive={reason:'The curl gesture did not change the saved history',target,hover:p};
      break;
    }
    steps.push({target,hover:p,curls:(await getStrand()).curls});
  }
  if(inconclusive){
    console.log(JSON.stringify({status:'INCONCLUSIVE',inconclusive,steps},null,2));
  }else{
    const strand=await getStrand();
    const report=await evaluate(client,`import('/src/visible-hair.ts').then(module=>{
      const path=module.visibleHairSamples(${JSON.stringify(strand)},{center:[0,0,0],radii:[.22,.2464,.2024],clearance:.018});let best;
      for(let i=0;i<path.length;i++)for(let j=i+1;j<path.length;j++){const a=path[i],b=path[j],material=b.s-a.s,chord=Math.hypot(...a.point.map((v,k)=>v-b.point[k])),excess=chord-material;if(!best||excess>best.excess)best={startS:a.s,endS:b.s,material,chord,excess};}
      return {sampleCount:path.length,largestChordExcess:best??null};
    })`);
    console.log(JSON.stringify({status:'MEASURED',unit:'metres',meaning:'largest visible centreline sample-pair chord minus material interval; no pass threshold',steps,...report,
      limitations:'desktop Chromium with injected mouse events; no ribbon-surface, manual touch, Safari or device performance evidence'},null,2));
  }
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
