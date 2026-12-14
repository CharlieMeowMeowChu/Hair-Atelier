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
  const original=fixture.history.current.strands.find(s=>s.id==='C');
  await evaluate(client, "document.querySelector('#front').click();document.querySelector('#curl-span').value='0.05';document.querySelector('[data-tool=cut]').click()");
  const candidates=await evaluate(client, `import('/src/visible-hair.ts').then(module=>{
    const strand=${JSON.stringify(original)},collider={center:[0,0,0],radii:[.22,.2464,.2024],clearance:.018};
    const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));
    return module.visibleHairSamples(strand,collider).filter(v=>v.s>=.015&&v.s<=.035).map(v=>({
      x:r.left+r.width/2+v.point[0]*f/(1.35-v.point[2]),y:r.top+r.height/2-(v.point[1]-.05)*f/(1.35-v.point[2])
    })).filter(p=>p.x>=r.left+4&&p.x<=r.right-20&&p.y>=r.top+4&&p.y<=r.bottom-4);
  })`);
  let point;
  for (const candidate of candidates) {
    await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...candidate});
    const hit=await evaluate(client,"({id:document.querySelector('#metric-selected').textContent,s:parseFloat(document.querySelector('#metric-cut').textContent)})");
    if (hit.id==='C' && hit.s>=1.4 && hit.s<=3.8) {point=candidate;break;}
  }
  if (!point) throw new Error('Could not locate original C before existing curls');

  await evaluate(client,"document.querySelector('[data-tool=curl]').click()");
  const readHistory=async()=>await evaluate(client,getHistory);
  const readCurrent=async()=>JSON.parse(await readHistory()).current;
  const send=async(type,x,y,buttons)=>client.command('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1,...(buttons===undefined?{}:{buttons})});
  const gesture=async(moves,end,cancel=false)=>{
    await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    await send('mousePressed',point.x,point.y);
    for(const [dx,dy] of moves) await send('mouseMoved',point.x+dx,point.y+dy,1);
    if(cancel) await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${point.x+end[0]},clientY:${point.y+end[1]}}))`);
    await send('mouseReleased',point.x+end[0],point.y+end[1]);
  };
  // Assert complete saved history, not just visible curl count: a no-op must not
  // create an undo entry or replace an existing style.
  const noOp=async(name,moves,end,cancel=false)=>{
    const before=await readHistory();
    await gesture(moves,end,cancel);
    await delay(300);
    if(await readHistory()!==before) throw new Error(name+' unexpectedly modified persisted history');
  };
  await noOp('vertical down',[[0,25]],[0,25]);
  await noOp('vertical up',[[0,-25]],[0,-25]);
  await noOp('diagonal below horizontal threshold',[[5,25]],[5,25]);
  await noOp('returned to start',[[25,0],[0,0]],[0,0]);
  await noOp('returned near start',[[25,0],[5,0]],[5,0]);
  await noOp('tap',[],[0,0]);
  await noOp('short horizontal',[],[5,0]);
  await noOp('cancelled',[[25,0]],[25,0],true);
  const assertCommit=async(name,dx,direction,checkHistory=false)=>{
    const before=await readCurrent();
    await gesture([],[dx,0]); // No pointermove between press and release.
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,name+' committed');
    const edited=await readCurrent(), strand=edited.strands.find(s=>s.id==='C');
    if(strand.curls[0].direction!==direction) throw new Error(name+' has wrong direction');
    await evaluate(client,"document.querySelector('#undo').click()");
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===2)`,name+' undo');
    if(JSON.stringify(await readCurrent())!==JSON.stringify(before)) throw new Error(name+' undo changed baseline');
    if(checkHistory){
      await evaluate(client,"document.querySelector('#redo').click()");
      await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,name+' redo');
      if(JSON.stringify(await readCurrent())!==JSON.stringify(edited)) throw new Error(name+' redo changed hairstyle');
      const beforeReload=await readHistory();
      await client.command('Page.navigate',{url:appUrl});
      await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",name+' reload');
      if(await readHistory()!==beforeReload) throw new Error(name+' reload changed saved history');
      await evaluate(client,"document.querySelector('#undo').click()");
      await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===2)`,name+' undo after reload');
      if(JSON.stringify(await readCurrent())!==JSON.stringify(before)) throw new Error(name+' undo after reload changed baseline');
      await evaluate(client,"document.querySelector('[data-tool=curl]').click()");
    }
  };
  await assertCommit('right fast release',6,1,true);
  await assertCommit('left fast release',-6,-1);
  console.log('Curl direction Chromium smoke passed: vertical, diagonal below threshold, return-to-start, tap, short horizontal, cancellation, no-move ±6px fast release, Undo/Redo/reload');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
