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
  const scalpGap=await evaluate(client, `Promise.all([import('/src/visible-hair.ts'),import('/src/visible-ribbon.ts')]).then(([hair,ribbon])=>{
    const strand=${JSON.stringify(fixture.history.current.strands.find(s=>s.id==='E'))};
    const collider={center:[0,0,0],radii:[.22,.2464,.2024],clearance:.018};
    const mesh=ribbon.buildVisibleRibbon(hair.fullHairSamples(strand,collider),.02,.006,collider);let gap=Infinity;
    for(const i of mesh.indices)gap=Math.min(gap,Math.hypot(...strand.root.map((v,k)=>v-mesh.positions[i*3+k])));
    return gap;
  })`);
  if (!Number.isFinite(scalpGap)||scalpGap>0.000001) throw new Error('Scalp root did not attach to the visible ribbon: '+scalpGap);
  const tightError=await evaluate(client, `Promise.all([import('/src/visible-hair.ts'),import('/src/hair-core.ts')]).then(([render,core])=>{
    const strand=${JSON.stringify(fixture.history.current.strands.find(s=>s.id==='B'))};
    const samples=render.visibleHairSamples(strand,{center:[0,0,0],radii:[.22,.2464,.2024],clearance:.018});let max=0;
    for(let i=1;i<samples.length;i++){const a=samples[i-1],b=samples[i];if(a.s<.05-1e-10||b.s>.20+1e-10)continue;
      const p=core.pointAt(strand,(a.s+b.s)/2);max=Math.max(max,Math.hypot(...p.map((v,k)=>v-(a.point[k]+b.point[k])/2)));}
    return max;
  })`);
  if (!Number.isFinite(tightError)||tightError>.0005) throw new Error('Tight curl display lost shape: '+tightError);
  const original=fixture.history.current.strands.find(s=>s.id==='C');
  const originalOthers=fixture.history.current.strands.filter(s=>s.id!=='C');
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
  const readOverlay=()=>evaluate(client,"({s:document.querySelector('#metric-length').textContent, cut:document.querySelector('#metric-cut').textContent, curl:document.querySelector('#metric-curl').textContent})");
  const straightOverlay=await readOverlay();
  if (straightOverlay.s!==straightOverlay.cut || straightOverlay.curl!=='—') throw new Error('Straight hit showed incorrect arc or curl: '+JSON.stringify(straightOverlay));
  const laterCandidates=await evaluate(client, `import('/src/visible-hair.ts').then(module=>{
    const strand=${JSON.stringify(original)},collider={center:[0,0,0],radii:[.22,.2464,.2024],clearance:.018};
    const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));
    return module.visibleHairSamples(strand,collider).filter(v=>v.s>=.25&&v.s<=.33).map(v=>({
      x:r.left+r.width/2+v.point[0]*f/(1.35-v.point[2]),y:r.top+r.height/2-(v.point[1]-.05)*f/(1.35-v.point[2])
    })).filter(p=>p.x>=r.left+4&&p.x<=r.right-4&&p.y>=r.top+4&&p.y<=r.bottom-4);
  })`);
  let laterPoint;
  for (const candidate of laterCandidates) {
    await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...candidate});
    const hit=await evaluate(client,"({id:document.querySelector('#metric-selected').textContent,s:parseFloat(document.querySelector('#metric-cut').textContent)})");
    if (hit.id==='C' && hit.s>=25 && hit.s<34) {laterPoint=candidate;break;}
  }
  if (!laterPoint) throw new Error('Could not locate second curl segment');
  const laterOverlay=await readOverlay();
  if (laterOverlay.s!==laterOverlay.cut || laterOverlay.curl!=='1.5 / 6.0 cm') throw new Error('Second curl showed incorrect arc or curl: '+JSON.stringify(laterOverlay));
  await evaluate(client,"document.querySelector('[data-tool=curl]').click()");
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  // A tap and a sub-threshold release must not create curls.
  for (const dx of [0, 5]) {
    await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+dx,y:point.y,button:'left',clickCount:1});
    await delay(150);
    if (await evaluate(client,getHistory)!==seeded) throw new Error('Tap or short movement modified hairstyle');
  }
  // A cancelled gesture must stay cancelled even if its final coordinates are far away.
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${point.x+12},clientY:${point.y}}))`);
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+12,y:point.y,button:'left',clickCount:1});
  await delay(150);
  if (await evaluate(client,getHistory)!==seeded) throw new Error('Cancelled gesture modified hairstyle');
  const cancelledOverlay=await readOverlay();
  if (cancelledOverlay.s!=='—' || cancelledOverlay.curl!=='—') throw new Error('Cancelled gesture left a stale picked position: '+JSON.stringify(cancelledOverlay));
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  // Fast releases may arrive without any intervening pointermove.
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+12,y:point.y,button:'left',clickCount:1});
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,'third curl saved');
  const edited=JSON.parse(await evaluate(client,getHistory));
  if (!await evaluate(client,"document.querySelector('#render-warning').hidden")) throw new Error('Edited hairstyle contains hidden hair');
  const changed=edited.current.strands.find(s=>s.id==='C');
  if (changed.curls[0].direction !== 1) throw new Error('Rightward flick created the wrong curl direction');
  if (JSON.stringify(edited.current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(originalOthers) || JSON.stringify(changed.root)!==JSON.stringify(original.root)) throw new Error('An untargeted guide or root changed');
  const summary=await evaluate(client,`import('/src/arc-length.ts').then(arc=>{
    const before=${JSON.stringify(original)},after=${JSON.stringify(changed)},start=after.curls[0].endS;
    let error=0,prefix=0;
    const points=Array.from({length:81},(_,i)=>start+(before.maximumLength-start)*i/80);
    for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++){
      const a=arc.restPointAt(before,points[i]),b=arc.restPointAt(before,points[j]);
      const c=arc.restPointAt(after,points[i]),d=arc.restPointAt(after,points[j]);
      error=Math.max(error,Math.abs(Math.hypot(...a.map((v,k)=>v-b[k]))-Math.hypot(...c.map((v,k)=>v-d[k]))));
    }
    for(let i=0;i<=30;i++) {const s=after.curls[0].startS*i/30,a=arc.restPointAt(before,s),b=arc.restPointAt(after,s);prefix=Math.max(prefix,Math.hypot(...a.map((v,k)=>v-b[k])));}
    return {error,prefix,start};
  })`);
  if(summary.error>1e-7||summary.prefix>1e-9) throw new Error('Untouched suffix changed shape or prefix moved: '+JSON.stringify(summary));
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===2)`,'undo');
  if(JSON.stringify(JSON.parse(await evaluate(client,getHistory)).current)!==JSON.stringify(fixture.history.current)) throw new Error('Undo changed original hairstyle');
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,'redo');
  if(JSON.stringify(JSON.parse(await evaluate(client,getHistory)).current)!==JSON.stringify(edited.current)) throw new Error('Redo changed hairstyle');
  const beforeReload=await evaluate(client,getHistory);
  // Hide transient UI and hover markers, keeping exactly the same viewport.
  const stageImage=async()=>{
    await evaluate(client,"document.querySelector('[data-tool=rotate]').click();document.querySelector('#overlay').style.visibility='hidden';document.querySelector('#offline-status').style.visibility='hidden'");
    await delay(200);
    const bounds=await evaluate(client,"(() => {const r=document.querySelector('#stage').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()");
    const shot=await client.command('Page.captureScreenshot',{format:'png',clip:bounds});
    return {bounds,data:shot.data};
  };
  const imageBefore=await stageImage();
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'reload');
  if(await evaluate(client,getHistory)!==beforeReload) throw new Error('Reload altered saved hairstyle');
  if (!await evaluate(client,"document.querySelector('#render-warning').hidden")) throw new Error('Reloaded hairstyle contains hidden hair');
  const imageAfter=await stageImage();
  if (JSON.stringify(imageBefore)!==JSON.stringify(imageAfter)) throw new Error('Stage screenshot changed after reload');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===2)`,'undo after reload');
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,'redo after reload');
  if(JSON.stringify(JSON.parse(await evaluate(client,getHistory)).current)!==JSON.stringify(edited.current)) throw new Error('Reload redo changed hairstyle');
  await evaluate(client,"document.querySelector('#undo').click();document.querySelector('[data-tool=curl]').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===2)`,'undo before leftward flick');
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x-12,y:point.y,button:'left',clickCount:1});
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').curls.length===3)`,'leftward flick saved');
  if (JSON.parse(await evaluate(client,getHistory)).current.strands.find(s=>s.id==='C').curls[0].direction !== -1) throw new Error('Leftward flick created the wrong curl direction');
  console.log(`Curl suffix Chromium smoke passed: no-move left/right flick, tap, short movement, synthetic cancellation, hidden tail, prefix, other guides, Undo/Redo and reload, matching stage screenshot; max pair error ${(summary.error*1000).toFixed(6)} mm; tight-curl midpoint error ${(tightError*1000).toFixed(6)} mm; scalp ribbon gap ${(scalpGap*1000).toFixed(6)} mm`);
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
