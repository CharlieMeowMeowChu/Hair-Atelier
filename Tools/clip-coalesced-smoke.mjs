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
  profile = await mkdtemp(join(tmpdir(), 'hair-clip-coalesced-'));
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
  const fixture = await evaluate(client, `import('/src/hair-core.ts').then(core=>{
    const base=core.createDemoHairState(), template=base.strands[0];
    const strands=[{...template,id:'C',root:[-.08,.11,.3],direction:[0,-1,0],length:.3,maximumLength:.45,curls:[]},
      {...template,id:'D',root:[.08,.11,.3],direction:[0,-1,0],length:.3,maximumLength:.45,curls:[]},
      {...template,id:'H',root:[0,.05,-.3],direction:[0,-1,0],length:.05,maximumLength:.05,curls:[]},
      {...template,id:'S',root:[.16,.11,.3],direction:[0,-1,0],length:.01,maximumLength:.01,curls:[]}];
    const state={...base,strands};if(!core.parseHairState(JSON.stringify(state)))throw Error('Invalid fixture');
    return JSON.stringify(new core.HairEditor(state).exportHistory());
  })`);
  await evaluate(client, `new Promise((resolve,reject)=>{
    const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(fixture)},'current-v4');
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
  })`);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'fixture load');
  if(await evaluate(client,getHistory)!==fixture) throw Error('Fixture loading changed history');
  await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=clip]').click()");
  const screen=(p)=>evaluate(client,`(()=>{const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360)),p=${JSON.stringify(p)};return{x:r.left+r.width/2+p[0]*f/(1.35-p[2]),y:r.top+r.height/2-(p[1]-.05)*f/(1.35-p[2])}})()`);
  const move=(p,buttons=0)=>client.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x,y:p.y,...(buttons?{button:'left',buttons:1}:{})});
  const press=(p)=>client.command('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
  const release=(p)=>client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});
  const metric=()=>evaluate(client,"({id:document.querySelector('#metric-selected').textContent,hit:document.querySelector('#metric-length').textContent,cut:document.querySelector('#metric-cut').textContent})");
  // These paths are injected as a controllable coalesced PointerEvent into the
  // real canvas after a CDP mouse press. The individual points model browser
  // coalescing; this does not claim actual OS or Safari event delivery.
  async function batch(points, availability='present', endpoint=points.at(-1)) {
    await evaluate(client, `(()=>{const canvas=document.querySelector('#stage canvas'),coords=${JSON.stringify(points)},endpoint=${JSON.stringify(endpoint)};
      const options=p=>({bubbles:true,pointerId:1,pointerType:'mouse',isPrimary:true,buttons:1,clientX:p.x,clientY:p.y});
      const event=new PointerEvent('pointermove',options(endpoint));
      Object.defineProperty(event,'getCoalescedEvents',{value:${availability==='missing'?'undefined':availability==='empty'?'()=>[]':'()=>coords.map(p=>new PointerEvent(\'pointermove\',options(p)))'}});
      canvas.dispatchEvent(event);})()`);
  }
  async function seedAgain() {
    await evaluate(client, `new Promise((resolve,reject)=>{const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').put(${JSON.stringify(fixture)},'current-v4');
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};})`);
    await client.command('Page.navigate',{url:appUrl});
    await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'fixture reload');
    if(await evaluate(client,getHistory)!==fixture)throw Error('Fixture changed during reset');
    await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=clip]').click()");
  }
  const current=async()=>JSON.parse(await evaluate(client,getHistory));
  const original=JSON.parse(fixture);
  const leftHigh=await screen([-.14,.20,.3]),rightHigh=await screen([.13,.20,.3]);
  const leftLow=await screen([-.14,.05,.3]),rightLow=await screen([.13,.05,.3]);
  const middleC=await screen([-.08,.05,.3]);


  async function unchanged(label) {
    await delay(300);
    if(await evaluate(client,getHistory)!==fixture)throw Error(label+' unexpectedly changed saved history');
  }
  async function assertOnlyC(label) {
    // Some fast releases now retain a preview for explicit confirmation. Keep
    // checking the intended target and unchanged saved history before accepting.
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.06 || (!document.querySelector('#confirm-sweep').hidden && !document.querySelector('#confirm-sweep').disabled))`,label+' preview or commit');
    if(await evaluate(client,"!document.querySelector('#confirm-sweep').hidden")) {
      if(await evaluate(client,getHistory)!==fixture || (await metric()).id!=='C')throw Error(label+' staged the wrong target or changed history');
      await evaluate(client,"document.querySelector('#confirm-sweep').click()");
    }
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.06)`,label);
    const edited=await current();
    if(JSON.stringify(edited.current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(original.current.strands.filter(s=>s.id!=='C')))throw Error(label+' changed another strand');
    return edited;
  }
  // Endpoint chord crosses C and D, while the actual intermediate path avoids them.
  await move(leftLow);await press(leftLow);await batch([leftHigh,rightHigh,rightLow]);await release(rightLow);
  await unchanged('path around hair');

  // Path crosses C, though the endpoint chord is above all strands.
  await move(leftHigh);await press(leftHigh);await batch([middleC,rightHigh]);await release(rightHigh);
  const edited=await assertOnlyC('curved path through C');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(original.current))})`,'undo');
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(edited.current))})`,'redo');
  const saved=await evaluate(client,getHistory);await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'reload');
  if(await evaluate(client,getHistory)!==saved)throw Error('Reload changed clip history');

  // Returning to start after crossing hair remains a drag.
  await seedAgain();await move(leftHigh);await press(leftHigh);await batch([middleC,leftHigh]);await release(leftHigh);
  await assertOnlyC('loop crossing C');
  // A delivered event endpoint beyond the coalesced list must be included.
  await seedAgain();await move(leftHigh);await press(leftHigh);
  const intermediate=await screen([-.12,.18,.3]);await batch([intermediate],'present',middleC);await release(middleC);
  await assertOnlyC('outer event endpoint');

  // Locate a boundary at which the tentative sub-threshold path touches C,
  // then turns away; the later straight chord from start to end misses C.
  await seedAgain();
  const center=await screen([-.08,.05,.3]), edge=[];
  for(let dx=-30;dx<=0;dx++) {const p={x:center.x+dx,y:center.y};await move(p);edge.push({...p,id:(await metric()).id});}
  let turn;
  for(const p of edge.filter(v=>v.id==='—')) for(const q of edge.filter(v=>v.id==='C'&&v.x>p.x&&v.x-p.x<=4)) {
    const r={x:q.x,y:q.y+3},end={x:p.x,y:p.y+7};
    if(Math.hypot(r.x-p.x,r.y-p.y)>=6)continue;
    await move(r);const rid=(await metric()).id;await move(end);const eid=(await metric()).id;
    if(rid==='C'&&eid==='—'){turn={p,q,r,end};break;}
  }
  if(!turn)throw Error('Could not locate threshold-edge path');
  await move(turn.p);await press(turn.p);await batch([turn.q,turn.r]);await release(turn.r);
  await unchanged('sub-threshold wiggle');
  for(const separate of [false,true]){
    await seedAgain();await move(turn.p);await press(turn.p);
    if(separate){await batch([turn.q]);await batch([turn.r]);await batch([turn.end]);}
    else await batch([turn.q,turn.r,turn.end]);
    await release(turn.end);await assertOnlyC((separate?'separate':'merged')+' threshold-edge path');
  }

  // Threshold is inclusive, including when only pointerup carries the movement.
  await seedAgain();await move(middleC);await press(middleC);await release({x:middleC.x+5,y:middleC.y});
  await unchanged('5px pointerup-only');
  await move(middleC);await press(middleC);await release({x:middleC.x+6,y:middleC.y});
  await assertOnlyC('6px pointerup-only');

  // A canceled pending sweep never edits. The following native touch sequence
  // verifies that introducing a second finger also cancels a pending clip.
  await seedAgain();await move(leftHigh);await press(leftHigh);await batch([middleC]);
  await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${middleC.x},clientY:${middleC.y}}))`);
  await release(middleC);await unchanged('pointer cancellation');
  await seedAgain();await client.command('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const touch=(type,points)=>client.command('Input.dispatchTouchEvent',{type,touchPoints:points});
  const first={...leftHigh,id:41},moving={...middleC,id:41},second={x:middleC.x+30,y:middleC.y+20,id:42};
  await touch('touchStart',[first]);await touch('touchMove',[moving]);await touch('touchStart',[moving,second]);await touch('touchEnd',[moving]);await touch('touchEnd',[]);
  await unchanged('multi-touch cancellation');
  await client.command('Emulation.setTouchEmulationEnabled',{enabled:false});

  // Older browsers can have no coalesced API or an empty coalesced array.
  const fallbackEnd=await screen([-.04,.05,.3]);
  for(const availability of ['missing','empty']){
    await seedAgain();await move(leftLow);await press(leftLow);await batch([fallbackEnd],availability);await release(fallbackEnd);
    await assertOnlyC(availability+' fallback');
  }
  console.log('Clipper coalesced Chromium smoke passed: injected merged events, curved paths, loops, threshold turns and 6px edge, cancel, multitouch, fallback, Undo/Redo/reload');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
