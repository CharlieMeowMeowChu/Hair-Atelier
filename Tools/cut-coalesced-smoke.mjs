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
  await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=cut]').click()");
  const screen=(p)=>evaluate(client,`(()=>{const r=document.querySelector('#stage canvas').getBoundingClientRect(),f=r.height/(2*Math.tan(35*Math.PI/360)),p=${JSON.stringify(p)};return{x:r.left+r.width/2+p[0]*f/(1.35-p[2]),y:r.top+r.height/2-(p[1]-.05)*f/(1.35-p[2])}})()`);
  const move=(p,buttons=0)=>client.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x,y:p.y,...(buttons?{button:'left',buttons:1}:{})});
  const press=(p)=>client.command('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
  const release=(p)=>client.command('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});
  const metric=()=>evaluate(client,"({id:document.querySelector('#metric-selected').textContent,hit:document.querySelector('#metric-length').textContent,cut:document.querySelector('#metric-cut').textContent})");
  async function ringPixels(points) {
    await delay(100);
    const screenshot = await client.command('Page.captureScreenshot', { format: 'png' });
    return evaluate(client, `(async()=>{
      const image=new Image(); image.src='data:image/png;base64,${screenshot.data}'; await image.decode();
      const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      return ${JSON.stringify(points)}.map(p=>{let n=0;for(let dy=-14;dy<=14;dy++)for(let dx=-14;dx<=14;dx++){
        const r2=dx*dx+dy*dy;if(r2<36||r2>196||Math.abs(dx)<4)continue;
        const x=Math.round(p.x)+dx,y=Math.round(p.y)+dy;if(x<0||y<0||x>=canvas.width||y>=canvas.height)continue;
        const i=(y*canvas.width+x)*4;if(pixels[i]>230&&pixels[i+1]>230&&pixels[i+2]>230)n++;
      }return n});
    })()`);
  }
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
    await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=cut]').click()");
  }
  const current=async()=>JSON.parse(await evaluate(client,getHistory));
  const original=JSON.parse(fixture);
  async function confirmCIfPending(label) {
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.3 || (!document.querySelector('#confirm-sweep').hidden && !document.querySelector('#confirm-sweep').disabled))`,label+' preview or commit');
    if(await evaluate(client,"!document.querySelector('#confirm-sweep').hidden")) {
      if(await evaluate(client,getHistory)!==fixture || (await metric()).id!=='C' || (await metric()).cut==='—')throw Error(label+' staged the wrong target or changed history');
      await evaluate(client,"document.querySelector('#confirm-sweep').click()");
    }
  }
  const leftHigh=await screen([-.14,.20,.3]),rightHigh=await screen([.13,.20,.3]);
  const leftLow=await screen([-.14,.05,.3]),rightLow=await screen([.13,.05,.3]);
  const middleC=await screen([-.08,.05,.3]);

  // The physical path goes above both strands, while the chord between the
  // delivered endpoints crosses them. It must not fabricate any cuts.
  await move(leftLow);await press(leftLow);
  await batch([leftHigh,rightHigh,rightLow]);
  if((await metric()).cut!=='—')throw Error('Path around hair previewed a fictitious cut');
  await release(rightLow);await delay(200);
  if(await evaluate(client,getHistory)!==fixture)throw Error('Path around hair produced fictitious cuts');

  // This physical path crosses C, while the chord between endpoints is above
  // all strands. Check the actual rendered pending marker before release.
  await move(leftHigh);await press(leftHigh);
  await batch([middleC,rightHigh]);
  const pending=await metric();
  if(pending.id!=='C'||pending.cut==='—')throw Error('Coalesced path through C did not preview C: '+JSON.stringify(pending));
  const cutS=parseFloat(pending.cut)/100, marker=await screen([-.08,.11-cutS,.3]);
  if((await ringPixels([marker]))[0]<8)throw Error('Coalesced cut marker did not render at its pending position');
  await release(rightHigh);
  await confirmCIfPending('coalesced C');
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.3)`,'coalesced C cut');
  const edited=await current();
  if(Math.abs(edited.current.strands.find(s=>s.id==='C').length-cutS)>.000501)throw Error('Preview differs from committed cut');
  if(JSON.stringify(edited.current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(original.current.strands.filter(s=>s.id!=='C')))throw Error('Coalesced path changed another strand');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(original.current))})`,'coalesced undo');
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(edited.current))})`,'coalesced redo');
  const saved=await evaluate(client,getHistory);await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'coalesced reload');
  if(await evaluate(client,getHistory)!==saved)throw Error('Reload changed coalesced cut');

  // Returning to the starting point must not hide a drag whose intermediate
  // point exceeded the gesture threshold and crossed hair.
  await seedAgain();await move(leftHigh);await press(leftHigh);await batch([middleC,leftHigh]);
  if((await metric()).id!=='C')throw Error('Loop returning to start lost its intermediate target');
  await release(leftHigh);
  await confirmCIfPending('loop cut');
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.3)`,'loop cut');
  if(JSON.stringify((await current()).current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(original.current.strands.filter(s=>s.id!=='C')))throw Error('Loop changed another strand');

  // A nonempty list may end before the dispatched event's final coordinates;
  // the delivered endpoint must not be lost when it differs from the list.
  await seedAgain();await move(leftHigh);await press(leftHigh);
  const intermediate=await screen([-.12,.18,.3]);
  await batch([intermediate],'present',middleC);
  if((await metric()).id!=='C')throw Error('Coalesced list dropped the distinct outer event endpoint');
  await release(middleC);
  await confirmCIfPending('distinct event endpoint');
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.3)`,'distinct event endpoint cut');
  if(JSON.stringify((await current()).current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(original.current.strands.filter(s=>s.id!=='C')))throw Error('Outer endpoint changed another strand');

  // Find the actual screen-space edge of C's hit radius. The path enters C
  // within the 6 px tap threshold, turns, and only then crosses the threshold.
  // A straight shortcut from the start to the final point stays outside C.
  await seedAgain();
  const center=await screen([-.08,.05,.3]), edge=[];
  for(let dx=-30;dx<=0;dx++) {
    const p={x:center.x+dx,y:center.y};await move(p);edge.push({...p,id:(await metric()).id});
  }
  let turn;
  for(const p of edge.filter(v=>v.id==='—')) for(const q of edge.filter(v=>v.id==='C'&&v.x>p.x&&v.x-p.x<=4)) {
    const r={x:q.x,y:q.y+3},end={x:p.x,y:p.y+7};
    if(Math.hypot(r.x-p.x,r.y-p.y)>=6)continue;
    await move(r);const rid=(await metric()).id;await move(end);const eid=(await metric()).id;
    if(rid==='C'&&eid==='—'){turn={p,q,r,end};break;}
  }
  if(!turn)throw Error('Could not locate a reliable threshold-edge path');

  // A short wiggle alone is still a tap and must not cut, even if it crosses C.
  await move(turn.p);await press(turn.p);await batch([turn.q,turn.r]);await release(turn.r);await delay(150);
  if(await evaluate(client,getHistory)!==fixture)throw Error('Sub-threshold movement cut hair');

  for(const separate of [false,true]) {
    await seedAgain();await move(turn.p);await press(turn.p);
    if(separate) {await batch([turn.q]);await batch([turn.r]);await batch([turn.end]);}
    else await batch([turn.q,turn.r,turn.end]);
    if((await metric()).id!=='C')throw Error((separate?'Separate':'Merged')+' pre-threshold turn missed C');
    await release(turn.end);
    await confirmCIfPending('threshold-edge cut');
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.3)`,'threshold-edge cut');
    if(JSON.stringify((await current()).current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(original.current.strands.filter(s=>s.id!=='C')))throw Error('Threshold-edge path changed another strand');
  }

  // Older browsers or synthetic events may not provide coalesced data, or may
  // return an empty array. The delivered endpoint must remain the fallback.
  const fallbackEnd=await screen([-.04,.05,.3]);
  for(const availability of ['missing','empty']) {
    await seedAgain();await move(leftLow);await press(leftLow);await batch([fallbackEnd],availability);
    if((await metric()).id!=='C')throw Error(availability+' coalesced data did not fall back to the endpoint');
    await release(fallbackEnd);
    await confirmCIfPending(availability+' fallback');
    await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.3)`,availability+' fallback cut');
    if(JSON.stringify((await current()).current.strands.filter(s=>s.id!=='C'))!==JSON.stringify(original.current.strands.filter(s=>s.id!=='C')))throw Error(availability+' fallback changed another strand');
  }
  console.log('Cut coalesced Chromium smoke passed: injected merged events, no false cuts, curved and threshold-edge paths, short wiggle, rendered marker, loop, outer endpoint, fallback, Undo/Redo/reload');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
