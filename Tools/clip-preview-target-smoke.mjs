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
  profile = await mkdtemp(join(tmpdir(), 'hair-clip-preview-'));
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

  const setGuard=async value=>evaluate(client,`(()=>{const el=document.querySelector('#clipper-length');el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const markerAt=async(id,meters)=>screen([id==='C'?-.08:.08,.11-meters,.3]);
  const c6=await markerAt('C',.06),d6=await markerAt('D',.06),c20=await markerAt('C',.2),d20=await markerAt('D',.2);
  const sweep=async()=>{await move(leftLow);await press(leftLow);await move(middleC,1);await move(rightLow,1)};
  async function expectRings(points,expected,label){const result=await ringPixels(points);for(let i=0;i<result.length;i++)if((result[i]>=8)!==expected[i])throw Error(label+' incorrect markers '+JSON.stringify(result));}
  async function unchanged(label){await delay(200);if(await evaluate(client,getHistory)!==fixture)throw Error(label+' changed saved history');}

  // Both C and D remain pending over empty canvas; markers are at guard length,
  // not at the current pointer or the crossing position.
  await sweep();
  await expectRings([c6,d6],[true,true],'two pending 6cm cuts');
  if((await metric()).cut!=='6.0 cm')throw Error('Preview does not describe guard length: '+JSON.stringify(await metric()));
  const rect=await evaluate(client,"(()=>{const r=document.querySelector('#stage canvas').getBoundingClientRect();return{right:r.right}})()");
  const empty={x:rect.right-20,y:rightLow.y};await move(empty,1);
  await expectRings([c6,d6],[true,true],'markers after moving into empty space');
  await setGuard('20');
  await expectRings([c6,d6,c20,d20],[false,false,true,true],'changed guard');
  if((await metric()).cut!=='20.0 cm')throw Error('Overlay did not update when guard changed');
  await setGuard('6');await expectRings([c6,d6,c20,d20],[true,true,false,false],'guard restored');
  await release(empty);
  await waitUntil(client,`${getHistory}.then(raw=>{const s=JSON.parse(raw).current.strands;return s.find(x=>x.id==='C').length===.06&&s.find(x=>x.id==='D').length===.06})`,'two clipped strands');
  const clipped=await current();
  for(const id of ['H','S'])if(JSON.stringify(clipped.current.strands.find(s=>s.id===id))!==JSON.stringify(original.current.strands.find(s=>s.id===id)))throw Error('Changed untouched '+id);
  await evaluate(client,"document.querySelector('#undo').click()");
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(original.current))})`,'undo');
  await sweep();await expectRings([c6,d6],[true,true],'before pending redo');
  await evaluate(client,"document.querySelector('#redo').click()");
  await expectRings([c6,d6],[false,false],'redo cancels pending preview');
  await release(rightLow);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(clipped.current))})`,'redo');
  const saved=await evaluate(client,getHistory);await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'reload');
  if(await evaluate(client,getHistory)!==saved)throw Error('Reload changed saved history');

  // Too short for the 6 cm guard: S should neither preview nor commit.
  await seedAgain();const short=await screen([.16,.105,.3]),shortAway={x:short.x+25,y:short.y};
  await move(short);if((await metric()).id!=='S')throw Error('Could not locate short S');
  await press(short);await move(shortAway,1);
  if((await metric()).cut!=='—')throw Error('Short S incorrectly previewed as pending');
  await expectRings([short],[false],'short strand');await release(shortAway);await unchanged('short strand');

  // Values outside the valid finite positive guard contract cannot preview or commit.
  await seedAgain();await sweep();
  await evaluate(client,`(()=>{const el=document.querySelector('#clipper-length');Object.defineProperty(el,'value',{configurable:true,get:()=> 'invalid'});el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await expectRings([c6,d6],[false,false],'invalid guard');
  if((await metric()).cut!=='—')throw Error('Invalid guard still showed a pending cut');
  await release(rightLow);await unchanged('invalid guard');
  await evaluate(client,"delete document.querySelector('#clipper-length').value");

  // Cancelling, switching tools, and adding a second finger clear every marker
  // and prevent the previously pending edit from being committed.
  await seedAgain();await sweep();await expectRings([c6,d6],[true,true],'before cancellation');
  await evaluate(client,`document.querySelector('#stage canvas').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse',clientX:${rightLow.x},clientY:${rightLow.y}}))`);
  await expectRings([c6,d6],[false,false],'cancelled');await release(rightLow);await unchanged('cancelled');
  await seedAgain();await sweep();await evaluate(client,"document.querySelector('[data-tool=grow]').click()");
  await expectRings([c6,d6],[false,false],'tool switch');await release(rightLow);await unchanged('tool switch');
  await seedAgain();await client.command('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const touch=(type,points)=>client.command('Input.dispatchTouchEvent',{type,touchPoints:points});
  const first={...leftLow,id:41},moving={...rightLow,id:41},second={x:rightLow.x+20,y:rightLow.y+20,id:42};
  await touch('touchStart',[first]);await touch('touchMove',[moving]);
  await expectRings([c6,d6],[true,true],'touch before second finger');
  await touch('touchStart',[moving,second]);await expectRings([c6,d6],[false,false],'multitouch');
  await touch('touchEnd',[moving]);await touch('touchEnd',[]);await unchanged('multitouch');
  await client.command('Emulation.setTouchEmulationEnabled',{enabled:false});

  // A tied strand can be clipped beyond its tie, but cannot be cut inside it.
  // Changing guard must therefore remove the pending marker immediately.
  const tied=await evaluate(client,`import('/src/hair-core.ts').then(core=>{const state=${JSON.stringify(original.current)};
    state.strands=state.strands.map(s=>s.id==='D'?{...s,tie:{id:'preview-test',anchor:[.08,-.04,.3],gatherS:.15}}:s);
    return JSON.stringify(new core.HairEditor(state).exportHistory());})`);
  await evaluate(client,`new Promise((resolve,reject)=>{const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').put(${JSON.stringify(tied)},'current-v4');
    tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};})`);
  await client.command('Page.navigate',{url:appUrl});
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled",'tied fixture');
  await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=clip]').click()");await setGuard('20');
  const dFree=await screen([.08,.11-.23,.3]),dFreeNext=await screen([.08,.11-.20,.3]);
  await move(dFree);if((await metric()).id!=='D')throw Error('Cannot locate tied free tail');
  await press(dFree);await move(dFreeNext,1);await expectRings([d20],[true],'free tail');
  await setGuard('6');await expectRings([d6,d20],[false,false],'blocked tie');
  if((await metric()).cut!=='—')throw Error('Blocked tie still previewed a cut');
  await release(dFreeNext);await delay(200);
  if(await evaluate(client,getHistory)!==tied)throw Error('Blocked tie changed history');
  console.log('Clipper preview Chromium smoke passed: guard markers, multistrand, empty space, short/invalid/blocked, guard changes, cancellation, switch, multitouch, Undo/Redo/reload');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
