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
  const head=await screen([-.08,.11-.05,.3]),tail=await screen([-.08,.11-.18,.3]);
  await move(head);const before=await metric();if(before.id!=='C')throw Error('Cannot find C at start: '+JSON.stringify(before));
  await press(head);await move(tail,1);
  const during=await metric();
  if(during.id!=='C'||during.hit!==during.cut)throw Error('Preview point does not match pending cut: '+JSON.stringify(during));
  const pending=parseFloat(during.cut)/100;
  const marker=await screen([-.08,.11-pending,.3]);
  const ring=await ringPixels([marker]);
  if(ring[0]<8)throw Error('No visible 3D marker at pending cut: '+JSON.stringify({marker,ring,during}));
  // Add D while retaining C; both pending cuts must remain visible after the
  // pointer exits all hair. Pixel checks inspect the rendered canvas rings.
  const dTail=await screen([.08,.11-.18,.3]), dHead=await screen([.08,.11-.09,.3]);
  await move(dTail,1);await move(dHead,1);
  const two=await metric();
  if(two.id!=='D'||two.hit!==two.cut)throw Error('D preview does not match pending cut: '+JSON.stringify(two));
  const pendingD=parseFloat(two.cut)/100;
  const markerD=await screen([.08,.11-pendingD,.3]);
  const twoRings=await ringPixels([marker,markerD]);
  if(twoRings.some(n=>n<8))throw Error('Missing one of the two visible cut markers: '+JSON.stringify(twoRings));
  const rect=await evaluate(client,"(()=>{const r=document.querySelector('#stage canvas').getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom}})()");
  const empty={x:rect.right-20,y:dHead.y};
  await move(empty,1);
  const outside=await metric(), outsideRings=await ringPixels([marker,markerD]);
  if(outside.cut==='—'||outsideRings.some(n=>n<8))throw Error('Pending markers disappeared over empty canvas: '+JSON.stringify({outside,outsideRings}));
  await release(empty);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length<.3 && JSON.parse(raw).current.strands.find(s=>s.id==='D').length<.3)`,'both cuts saved');
  const after=JSON.parse(await evaluate(client,getHistory));
  if(Math.abs(after.current.strands.find(s=>s.id==='C').length-pending)>.000501)throw Error('Cut differs from pending preview');
  if(Math.abs(after.current.strands.find(s=>s.id==='D').length-pendingD)>.000501)throw Error('D cut differs from pending preview');
  const original=JSON.parse(fixture);
  for(const id of ['H','S'])if(JSON.stringify(after.current.strands.find(s=>s.id===id))!==JSON.stringify(original.current.strands.find(s=>s.id===id)))throw Error('Changed untouched '+id);

  // Programmatic/keyboard-style history actions must cancel the old pointer
  // before adopting a different state: pointerup cannot apply a stale cut.
  const cShort=await screen([-.08,.11-.02,.3]),cShortEnd=await screen([-.08,.11-.04,.3]);
  await move(cShort);await press(cShort);await move(cShortEnd,1);
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(original.current))})`,'undo restored fixture');
  await release(cShortEnd);await delay(150);
  if(JSON.stringify(JSON.parse(await evaluate(client,getHistory)).current)!==JSON.stringify(original.current))throw Error('Pointerup after Undo applied stale cut');
  if((await ringPixels([await screen([-.08,.11-.02,.3])]))[0]>=8)throw Error('Undo left a stale cut marker');

  await move(head);await press(head);await move(tail,1);
  await evaluate(client,"document.querySelector('#redo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(after.current))})`,'redo restored cuts');
  await release(tail);await delay(150);
  if(JSON.stringify(JSON.parse(await evaluate(client,getHistory)).current)!==JSON.stringify(after.current))throw Error('Pointerup after Redo applied stale cut');
  const saved=await evaluate(client,getHistory);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'reload');
  if(await evaluate(client,getHistory)!==saved)throw Error('Reload changed cut or history');

  await evaluate(client,"document.querySelector('[data-tool=cut]').click()");
  // Recenter may also be activated by keyboard while the pointer is down.
  await move(cShort);await press(cShort);await move(cShortEnd,1);
  if((await metric()).cut==='—')throw Error('No pending cut before view reset');
  await evaluate(client,"document.querySelector('#front').click()");
  await release(cShortEnd);await delay(150);
  if(await evaluate(client,getHistory)!==saved)throw Error('Pointerup after view reset applied stale cut');
  if((await metric()).cut!=='—'||(await ringPixels([cShort]))[0]>=8)throw Error('View reset left a stale cut marker');

  await move(cShort);await press(cShort);await move(cShortEnd,1);
  await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${cShortEnd.x},clientY:${cShortEnd.y}}))`);
  await release(cShortEnd);await delay(150);
  if(await evaluate(client,getHistory)!==saved)throw Error('Cancelled gesture changed history');
  if((await ringPixels([await screen([-.08,.11-.02,.3])]))[0]>=8)throw Error('Cancelled gesture left a stale cut marker');

  // A strand already at minimum stubble cannot be shortened and must not show
  // a pending marker. H is behind the head and must not become a target.
  const s=await screen([.16,.105,.3]),sAway={x:s.x+25,y:s.y};
  await move(s);if((await metric()).id!=='S')throw Error('Cannot locate short strand');
  await press(s);await move(sAway,1);
  if((await metric()).cut!=='—'||(await ringPixels([s]))[0]>=8)throw Error('Already-minimum strand previewed a cut');
  await release(sAway);await delay(150);
  if(await evaluate(client,getHistory)!==saved)throw Error('Already-minimum strand was cut');
  const hidden=await screen([0,.04,-.3]),hiddenEnd={x:hidden.x+15,y:hidden.y};
  await move(hidden);if((await metric()).id==='H')throw Error('Head-occluded strand was targetable');
  await press(hidden);await move(hiddenEnd,1);await release(hiddenEnd);await delay(150);
  if(await evaluate(client,getHistory)!==saved)throw Error('Occluded gesture changed history');

  // A cut touched below the minimum stubble must preview the clamped 1 cm
  // location, rather than the raw near-root touch position.
  const rootCenter=await screen([-.08,.11,.3]),awayFromRoot=await screen([-.08,.11-.035,.3]);
  let veryNearRoot;
  for(let dy=-20;dy<=6;dy+=1){const point={x:rootCenter.x,y:rootCenter.y+dy};await move(point);const result=await metric();
    if(result.id==='C'&&parseFloat(result.hit)<1){veryNearRoot=point;break;}}
  if(!veryNearRoot)throw Error('Cannot locate C below 1 cm');
  await press(veryNearRoot);await move(awayFromRoot,1);
  const clamped=await metric(),clampMarker=await screen([-.08,.11-.01,.3]);
  if(clamped.cut!=='1.0 cm'||clamped.hit!==clamped.cut||(await ringPixels([clampMarker]))[0]<8)throw Error('Minimum stubble was not previewed at its actual location: '+JSON.stringify(clamped));
  await release(awayFromRoot);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.01)`,'clamped cut saved');
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(after.current))})`,'undo clamped cut');

  // A pending free-tail cut becomes invalid after sweeping inside a tie;
  // the previous marker must disappear and release must not change the hair.
  const tied=await evaluate(client,`import('/src/hair-core.ts').then(core=>{const state=${JSON.stringify(original.current)};
    state.strands=state.strands.map(s=>s.id==='D'?{...s,tie:{id:'preview-test',anchor:[.08,-.04,.3],gatherS:.15}}:s);
    return JSON.stringify(new core.HairEditor(state).exportHistory());})`);
  await evaluate(client,`new Promise((resolve,reject)=>{const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').put(${JSON.stringify(tied)},'current-v4');
    tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};})`);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'tied fixture');
  if(await evaluate(client,getHistory)!==tied)throw Error('Tied fixture changed during load');
  await evaluate(client,"document.querySelector('[data-tool=cut]').click()");
  const dFree=await screen([.08,.11-.23,.3]),dFreeNext=await screen([.08,.11-.20,.3]),dBlocked=await screen([.08,.11-.07,.3]);
  await move(dFree);if((await metric()).id!=='D')throw Error('Cannot locate tied strand free tail');
  await press(dFree);await move(dFreeNext,1);
  const free=await metric();if(free.id!=='D'||free.cut==='—')throw Error('Free tail did not preview a cut');
  await move(dBlocked,1);
  if((await metric()).cut!=='—'||(await ringPixels([dBlocked]))[0]>=8)throw Error('Blocked tie location still previewed a cut');
  await release(dBlocked);await delay(150);
  if(await evaluate(client,getHistory)!==tied)throw Error('Cut a blocked tied strand');
  console.log('Cut target Chromium smoke passed: rendered markers, multistrand, empty movement, exact cuts, history/view interruption, cancellation, reload, minimum stubble, blocked tie and occlusion');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
