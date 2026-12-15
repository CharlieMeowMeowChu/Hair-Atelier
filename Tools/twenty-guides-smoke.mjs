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
  const fixture = await evaluate(client, `Promise.all([import('/src/hair-core.ts'), import('/src/runtime-budget.ts')]).then(([core,budget]) => {
    const base = core.createDemoHairState();
    const template = base.strands.find(s => s.id === 'C');
    const others = Array.from({length:19},(_,i) => ({ ...template, id: 'guide-' + String(i+1).padStart(2,'0'),
      root: [i < 10 ? -0.25 + i*0.02 : 0.07 + (i-10)*0.02, 0.10, 0.30], direction:[0,-1,0],
      length:0.36 + (i%3)*0.02, maximumLength:0.6, curls:[] }));
    const target = {...template, root:[0,0.10,0.30], direction:[0,-1,0], length:0.4, maximumLength:0.6, curls:[]};
    const history = {version:4,current:{...base,strands:[...others,target]},undo:[],redo:[]};
    return { history, parsed:!!core.parseEditorHistory(JSON.stringify(history)), safe:budget.canRenderHistory(history) };
  })`);
  if (!fixture.parsed || !fixture.safe || fixture.history.current.strands.length !== 20) throw new Error('20-guide fixture invalid');
  const seeded = JSON.stringify(fixture.history);
  await evaluate(client, `new Promise((resolve, reject) => {
    const request = indexedDB.open('hair-atelier',1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('editor-history','readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(seeded)}, 'current-v4');
      tx.oncomplete = () => {db.close();resolve();}; tx.onabort = () => reject(tx.error);
    };
  })`);
  await client.command('Page.navigate', {url:appUrl});
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled", '20-guide history loaded');
  const initialUi = await evaluate(client, `({ mesh:document.querySelector('#metric-mesh').textContent, warning:document.querySelector('#render-warning').hidden })`);
  if (!initialUi.warning || !/\/\s*20\s*$/.test(initialUi.mesh)) throw new Error('20-guide rebuild failed or reported hidden hair: '+JSON.stringify(initialUi));
  if (await evaluate(client,getHistory) !== seeded) throw new Error('Loading modified the seeded history');
  const others = (history) => history.current.strands.filter(s => s.id !== 'C');
  const targetOf = (history) => history.current.strands.find(s => s.id === 'C');
  const roots = fixture.history.current.strands.map(({id,root}) => ({id,root}));
  const checkPreserved = (history, action) => {
    if (history.current.strands.length !== 20 || JSON.stringify(others(history)) !== JSON.stringify(others(fixture.history))) throw new Error(action+' modified an untargeted guide');
    if (JSON.stringify(history.current.strands.map(({id,root})=>({id,root}))) !== JSON.stringify(roots)) throw new Error(action+' moved a root');
  };
  const read = async () => JSON.parse(await evaluate(client,getHistory));
  const waitSaved = async (predicate, label) => {
    const deadline = Date.now()+15000;
    while (Date.now()<deadline) {
      const value=await read();
      if (predicate(value)) return value;
      await delay(100);
    }
    throw new Error('Timed out waiting for '+label);
  };
  await evaluate(client, "document.querySelector('#front').click(); document.querySelector('[data-tool=curl]').click()");
  const point = await evaluate(client, `(() => {
    const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));
    return {x:r.left+r.width/2, y:r.top+r.height/2-(0.10-0.07-0.05)*f/(1.35-0.30)};
  })()`);
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  if ((await evaluate(client,"document.querySelector('#metric-selected').textContent")) !== 'C') throw new Error('Curl gesture does not target C');
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x+12,y:point.y,button:'left',buttons:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+12,y:point.y,button:'left',clickCount:1});
  const curled = await waitSaved(h=>targetOf(h).curls.length === 1,'curl');
  checkPreserved(curled,'Curl');
  if (!await evaluate(client,"document.querySelector('#render-warning').hidden")) throw new Error('Curl caused hidden hair warning');
  await evaluate(client,"document.querySelector('[data-tool=cut]').click()");
  const candidates = await evaluate(client, `import('/src/visible-hair.ts').then(module=>{
    const strand=${JSON.stringify(targetOf(curled))};
    const collider={center:[0,0,0],radii:[0.22,0.2464,0.2024],clearance:0.018};
    const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));
    return module.visibleHairSamples(strand,collider).filter(v=>v.s>=0.14&&v.s<=0.29).map(v=>({
      x:r.left+r.width/2+v.point[0]*f/(1.35-v.point[2]),
      y:r.top+r.height/2-(v.point[1]-0.05)*f/(1.35-v.point[2])
    })).filter(p=>p.x>=r.left+4&&p.x<=r.right-20&&p.y>=r.top+4&&p.y<=r.bottom-4);
  })`);
  let cutPoint;
  for (const candidate of candidates) {
    await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...candidate});
    const selected=await evaluate(client,`({id:document.querySelector('#metric-selected').textContent,s:parseFloat(document.querySelector('#metric-cut').textContent)})`);
    if (selected.id==='C' && selected.s>=14 && selected.s<=29) {cutPoint=candidate;break;}
  }
  if (!cutPoint) throw new Error('Could not locate C curled section for cut');
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...cutPoint,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:cutPoint.x+12,y:cutPoint.y,button:'left',buttons:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:cutPoint.x+12,y:cutPoint.y,button:'left',clickCount:1});
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.4 || (!document.querySelector('#confirm-sweep').hidden && !document.querySelector('#confirm-sweep').disabled))`,'cut preview or commit');
  if(await evaluate(client,"!document.querySelector('#confirm-sweep').hidden")) {
    if(JSON.stringify(await read())!==JSON.stringify(curled) || await evaluate(client,"document.querySelector('#metric-selected').textContent")!=='C') throw new Error('20-guide cut staged wrong target or changed history');
    await evaluate(client,"document.querySelector('#confirm-sweep').click()");
  }
  const cut = await waitSaved(h=>targetOf(h).length<0.4,'cut');
  checkPreserved(cut,'Cut');
  if (JSON.stringify(targetOf(cut).curls)!==JSON.stringify(targetOf(curled).curls)) throw new Error('Cut changed curl parameters');
  const error = await evaluate(client,`Promise.all([import('/src/hair-core.ts')]).then(([core])=>{
    const before=${JSON.stringify(targetOf(curled))},after=${JSON.stringify(targetOf(cut))};
    let max=0;
    for(let i=0;i<=100;i++) {const s=after.length*i/100,a=core.pointAt(before,s),b=core.pointAt(after,s);max=Math.max(max,Math.hypot(...a.map((n,j)=>n-b[j])));}
    return max;
  })`);
  if (error > 0.0005) throw new Error(`CurlLock exceeded 0.5 mm: ${error}`);
  await evaluate(client,"document.querySelector('[data-tool=grow]').click()");
  const growthCandidates = await evaluate(client, `import('/src/visible-hair.ts').then(module=>{
    const strand=${JSON.stringify(targetOf(cut))};
    const collider={center:[0,0,0],radii:[0.22,0.2464,0.2024],clearance:0.018};
    const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360));
    return module.visibleHairSamples(strand,collider).filter(v=>v.s>=0.01&&v.s<=0.10).map(v=>({
      x:r.left+r.width/2+v.point[0]*f/(1.35-v.point[2]),
      y:r.top+r.height/2-(v.point[1]-0.05)*f/(1.35-v.point[2])
    })).filter(p=>p.x>=r.left+4&&p.x<=r.right-4&&p.y>=r.top+4&&p.y<=r.bottom-4);
  })`);
  let growthPoint;
  for (const candidate of growthCandidates) {
    await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...candidate});
    if ((await evaluate(client,"document.querySelector('#metric-selected').textContent")) === 'C') {growthPoint=candidate;break;}
  }
  if (!growthPoint) throw new Error('Could not locate C for grow');
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...growthPoint,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...growthPoint,button:'left',clickCount:1});
  const grown = await waitSaved(h=>targetOf(h).length>targetOf(cut).length,'grow');
  checkPreserved(grown,'Grow');
  if (Math.abs(targetOf(grown).length-targetOf(cut).length-0.05)>1e-8 || JSON.stringify(targetOf(grown).curls)!==JSON.stringify(targetOf(curled).curls)) throw new Error('Grow did not preserve prior curl / expected increment');
  await evaluate(client,"document.querySelector('#undo').click()");
  const undone=await waitSaved(h=>targetOf(h).length===targetOf(cut).length,'undo');
  checkPreserved(undone,'Undo');
  if(JSON.stringify(undone.current)!==JSON.stringify(cut.current)) throw new Error('Undo differs from cut state');
  await evaluate(client,"document.querySelector('#redo').click()");
  const redone=await waitSaved(h=>targetOf(h).length===targetOf(grown).length,'redo');
  if(JSON.stringify(redone.current)!==JSON.stringify(grown.current)) throw new Error('Redo differs from grown state');
  // Isolate the canvas visually: hover/technical text and offline status are
  // transient UI, not hairstyle geometry. Keep both screenshots at the same
  // viewport and compare actual browser pixels around the entire stage.
  const prepareStageImage = async () => {
    await evaluate(client, `(() => {
      document.querySelector('[data-tool=rotate]').click();
      document.querySelector('#overlay').style.visibility='hidden';
      document.querySelector('#offline-status').style.visibility='hidden';
    })()`);
    await delay(200);
    const bounds = await evaluate(client,`(() => {const r=document.querySelector('#stage').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()`);
    const shot = await client.command('Page.captureScreenshot',{format:'png',clip:bounds});
    return {bounds,data:shot.data};
  };
  const beforeReloadImage=await prepareStageImage();
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'20-guide reload');
  if(JSON.stringify(await read())!==JSON.stringify(redone)) throw new Error('Reload changed 20-guide history');
  if(!await evaluate(client,"document.querySelector('#render-warning').hidden")) throw new Error('Reloaded 20-guide hair has hidden render warning');
  const afterReloadImage=await prepareStageImage();
  const sameImage=JSON.stringify(beforeReloadImage.bounds)===JSON.stringify(afterReloadImage.bounds) && beforeReloadImage.data===afterReloadImage.data;
  if (!sameImage) throw new Error('The stage screenshot changed after reload at the same viewport');
  await evaluate(client,"document.querySelector('#undo').click()");
  const afterReloadUndo=await waitSaved(h=>targetOf(h).length===targetOf(cut).length,'undo after reload');
  if(JSON.stringify(afterReloadUndo.current)!==JSON.stringify(cut.current)) throw new Error('Undo after reload differs from cut state');
  await evaluate(client,"document.querySelector('#redo').click()");
  const afterReloadRedo=await waitSaved(h=>targetOf(h).length===targetOf(grown).length,'redo after reload');
  if(JSON.stringify(afterReloadRedo.current)!==JSON.stringify(grown.current)) throw new Error('Redo after reload differs from grown state');
  await evaluate(client,"document.querySelector('#save').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('已儲存到本機瀏覽器')",'explicit save');
  if(JSON.stringify(await read())!==JSON.stringify(afterReloadRedo)) throw new Error('Explicit save changed the 20-guide history');
  // Replace disk with a different valid 20-guide snapshot. Re-saving after
  // manual Load verifies the live editor adopted it, not merely that the
  // Load button left the prior IndexedDB value untouched.
  const replacement = JSON.stringify(cut);
  await evaluate(client, `new Promise((resolve,reject)=>{
    const open=indexedDB.open('hair-atelier',1);open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{const db=open.result,tx=db.transaction('editor-history','readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(replacement)},'current-v4');
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
  })`);
  await evaluate(client,"document.querySelector('#load').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('已讀取本機儲存與操作歷史')",'explicit load');
  await evaluate(client,"document.querySelector('#save').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('已儲存到本機瀏覽器')",'save after explicit load');
  if(JSON.stringify(await read())!==replacement) throw new Error('Explicit load failed to adopt the changed 20-guide history');
  // Valid stable IDs do not have to include the demo strand named C.
  const withoutDemoId = structuredClone(fixture.history);
  withoutDemoId.current.strands.find(strand=>strand.id==='C').id = 'guide-20';
  await evaluate(client, `new Promise((resolve,reject)=>{
    const open=indexedDB.open('hair-atelier',1);open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{const db=open.result,tx=db.transaction('editor-history','readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(JSON.stringify(withoutDemoId))},'current-v4');
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
  })`);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'20 guides without C loaded');
  await evaluate(client,"document.querySelector('[data-tool=rotate]').click()");
  const genericStatus=await evaluate(client,"document.querySelector('#status').textContent");
  if (genericStatus.includes('髮束資料錯誤') || !genericStatus.includes('20')) throw new Error('Valid guides without C reported as invalid: '+genericStatus);
  await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=grow]').click()");
  await client.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  if (await evaluate(client,"document.querySelector('#metric-selected').textContent") !== 'guide-20') throw new Error('Could not target guide-20');
  await client.command('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  const grownGeneric=await waitSaved(h=>h.current.strands.find(s=>s.id==='guide-20')?.length>0.4,'grow guide without C');
  if (JSON.stringify(grownGeneric.current.strands.filter(s=>s.id!=='guide-20'))!==JSON.stringify(withoutDemoId.current.strands.filter(s=>s.id!=='guide-20'))) throw new Error('Grow without C modified other strands');
  await evaluate(client,"document.querySelector('[data-tool=rotate]').click()");
  if ((await evaluate(client,"document.querySelector('#status').textContent")).includes('髮束資料錯誤')) throw new Error('Edited valid guide state reported as invalid');
  console.log(`20-guide Chromium smoke passed: 20 rebuilt without hidden warning, Curl→Cut→Grow, CurlLock max ${(error*1000).toFixed(6)} mm, other 19 guides / roots preserved, Undo/Redo and reload, explicit Save/Load, valid IDs without C and localized growth; viewport screenshot match=${sameImage}`);
} finally {
  client?.close();
  await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
