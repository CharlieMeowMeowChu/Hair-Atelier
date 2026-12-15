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
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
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

  // A real CDP press/release directly at different positions delivers a final
  // sweep segment which was never previewed. Both cuts must wait for consent.
  const controls=()=>evaluate(client,"(()=>{const c=document.querySelector('#confirm-sweep'),x=document.querySelector('#cancel-sweep');return {confirm:!!c&&!c.hidden&&c.getClientRects().length>0,cancel:!!x&&!x.hidden&&x.getClientRects().length>0}})()");
  const choose=async tool=>evaluate(client,`document.querySelector('[data-tool=${tool}]').click()`);
  async function fastGesture(tool){await choose(tool);await move(leftLow);await press(leftLow);await release(rightLow);}
  async function stageExpected(tool){
    await fastGesture(tool);await delay(250);
    if(await evaluate(client,getHistory)!==fixture)throw Error(tool+' unpreviewed release committed before confirmation');
    const visible=await controls();if(!visible.confirm||!visible.cancel)throw Error(tool+' did not show confirmation and cancellation: '+JSON.stringify(visible));
    await expectRings([c6,d6],[true,true],tool+' staged markers');
  }
  for(const tool of ['cut','clip']){
    await seedAgain();await stageExpected(tool);
    await evaluate(client,"document.querySelector('#cancel-sweep').click()");
    await delay(200);if(await evaluate(client,getHistory)!==fixture)throw Error(tool+' cancellation changed saved history');
    if((await controls()).confirm)throw Error(tool+' cancellation left confirmation open');

    await stageExpected(tool);
    await evaluate(client,"document.querySelector('#confirm-sweep').click()");
    await waitUntil(client,`${getHistory}.then(raw=>{const h=JSON.parse(raw);return h.current.strands.find(s=>s.id==='C').length<.3&&h.current.strands.find(s=>s.id==='D').length<.3})`,tool+' confirmation');
    const edited=await current();if(edited.undo.length!==original.undo.length+1)throw Error(tool+' confirmation was not one undo entry');
    await evaluate(client,"document.querySelector('#undo').click()");
    await waitUntil(client,`${getHistory}.then(raw=>JSON.stringify(JSON.parse(raw).current)===${JSON.stringify(JSON.stringify(original.current))})`,tool+' undo');

    // A completed preview drawn before release should retain normal immediate
    // commit, provided the final cursor position introduces no new target.
    await seedAgain();await choose(tool);await move(leftLow);await press(leftLow);await move(rightLow,1);
    await expectRings([c6,d6],[true,true],tool+' visible before release');
    await release(rightLow);
    await waitUntil(client,`${getHistory}.then(raw=>{const h=JSON.parse(raw);return h.current.strands.find(s=>s.id==='C').length<.3&&h.current.strands.find(s=>s.id==='D').length<.3})`,tool+' previewed immediate commit');
    if((await controls()).confirm)throw Error(tool+' unnecessarily requested confirmation after visible preview');
  }
  // A scissors sweep can keep the same target ID while the final segment
  // moves its shortest cut. The exact previously painted s, not just the
  // target set, must match before an immediate commit.
  await seedAgain();await choose('cut');
  const leftLong=await screen([-.14,.11-.2,.3]),cLong=await screen([-.08,.11-.2,.3]);
  await move(leftLong);await press(leftLong);await move(cLong,1);
  await expectRings([c20],[true],'scissors earlier cut position');
  await release(middleC);await delay(200);
  if(await evaluate(client,getHistory)!==fixture)throw Error('same strand with changed cut position committed without preview');
  if(!(await controls()).confirm)throw Error('same strand with changed cut position did not request confirmation');
  await expectRings([c6,c20],[true,false],'scissors final changed cut position');
  await evaluate(client,"document.querySelector('#cancel-sweep').click()");await unchanged('changed cut position cancellation');

  // Repeated movement on the same clipper target with the same guard does not
  // change the displayed cut. Its already presented preview remains valid.
  await seedAgain();await choose('clip');await move(leftLow);await press(leftLow);await move(middleC,1);
  await expectRings([c6],[true],'unchanged clipper preview');
  const cSame=await screen([-.08,.11-.09,.3]);
  await evaluate(client,`(()=>{const canvas=document.querySelector('#stage canvas'),p=${JSON.stringify(cSame)};
    const e={bubbles:true,pointerId:1,pointerType:'mouse',isPrimary:true,buttons:1,clientX:p.x,clientY:p.y};
    canvas.dispatchEvent(new PointerEvent('pointermove',e));canvas.dispatchEvent(new PointerEvent('pointerup',{...e,buttons:0}));})()`);
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.06)`,'unchanged preview immediate commit');
  if((await controls()).confirm)throw Error('unchanged target unnecessarily requested confirmation');
  if((await current()).current.strands.find(s=>s.id==='D').length!==.3)throw Error('unchanged target changed D');
  await release(cSame);

  // The move and up can be delivered before the browser gets a chance to
  // render: a calculated marker is not automatically a painted preview.
  for(const tool of ['cut','clip']){
    await seedAgain();await choose(tool);await move(leftLow);await press(leftLow);
    await evaluate(client,`(()=>{const canvas=document.querySelector('#stage canvas'),p=${JSON.stringify(rightLow)};
      const props={bubbles:true,pointerId:1,pointerType:'mouse',isPrimary:true,buttons:1,clientX:p.x,clientY:p.y};
      canvas.dispatchEvent(new PointerEvent('pointermove',props));
      canvas.dispatchEvent(new PointerEvent('pointerup',{...props,buttons:0}));})()`);
    await delay(250);if(await evaluate(client,getHistory)!==fixture)throw Error(tool+' same-task move/up committed before display');
    const visible=await controls();if(!visible.confirm||!visible.cancel)throw Error(tool+' same-task gesture did not request confirmation');
    await expectRings([c6,d6],[true,true],tool+' same-task markers');
    await evaluate(client,"document.querySelector('#cancel-sweep').click()");
    await release(rightLow);await unchanged(tool+' same-task cancellation');
  }

  // An A→B→A change within one task invalidates an older paint callback.
  // No stale callback may certify a later preview and enable a silent commit.
  await seedAgain();await choose('clip');await move(leftLow);await press(leftLow);await move(rightLow,1);
  await expectRings([c6,d6],[true,true],'guard A before revision');
  await evaluate(client,`(()=>{const el=document.querySelector('#clipper-length');
    el.value='20';el.dispatchEvent(new Event('input',{bubbles:true}));el.value='6';el.dispatchEvent(new Event('input',{bubbles:true}));
    const canvas=document.querySelector('#stage canvas'),p=${JSON.stringify(rightLow)};
    canvas.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:1,pointerType:'mouse',isPrimary:true,buttons:0,clientX:p.x,clientY:p.y}));})()`);
  await delay(250);if(await evaluate(client,getHistory)!==fixture)throw Error('A-B-A preview revision silently committed');
  if(!(await controls()).confirm)throw Error('A-B-A preview revision did not request confirmation');
  await expectRings([c6,d6],[true,true],'A-B-A final preview');
  await evaluate(client,"document.querySelector('#cancel-sweep').click()");await release(rightLow);await unchanged('A-B-A cancelled');

  // Control rAF callbacks to reproduce a stale A→B→A certification race:
  // render A, render B, return to A before A's paint-certification callback,
  // then dispatch that old callback and release in the same JS task.
  await seedAgain();await choose('clip');await move(leftLow);await press(leftLow);
  await evaluate(client,"new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  await evaluate(client,"(()=>{window.__nativeRaf=window.requestAnimationFrame;window.__heldRaf=[];window.requestAnimationFrame=cb=>{window.__heldRaf.push(cb);return 123};})()");
  await move(rightLow,1);
  await evaluate(client,`(()=>{const q=window.__heldRaf;if(q.length!==1)throw Error('expected first A draw '+q.length);
    q.shift()(performance.now());if(q.length!==1)throw Error('expected stale A certificate '+q.length);
    const oldA=q.shift(),el=document.querySelector('#clipper-length');el.value='20';el.dispatchEvent(new Event('input',{bubbles:true}));
    if(q.length!==1)throw Error('expected B draw '+q.length);q.shift()(performance.now());
    el.value='6';el.dispatchEvent(new Event('input',{bubbles:true}));oldA(performance.now());
    const canvas=document.querySelector('#stage canvas'),p=${JSON.stringify(rightLow)};
    canvas.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:1,pointerType:'mouse',isPrimary:true,buttons:0,clientX:p.x,clientY:p.y}));
    const native=window.__nativeRaf;window.requestAnimationFrame=native;for(const cb of q.splice(0))native(cb);})()`);
  await delay(250);if(await evaluate(client,getHistory)!==fixture)throw Error('stale A paint certificate silently committed');
  if(!(await controls()).confirm)throw Error('stale A paint certificate did not require confirmation');
  await expectRings([c6,d6],[true,true],'stale A certificate final preview');
  await evaluate(client,"document.querySelector('#cancel-sweep').click()");await release(rightLow);await unchanged('stale A certificate cancelled');

  // A change to the guard after release must never commit the old preview for
  // the new length: either cancel the stage or redraw before asking to confirm.
  await seedAgain();await stageExpected('clip');await setGuard('20');await delay(200);
  if(await evaluate(client,getHistory)!==fixture)throw Error('guard changed persisted data while waiting');
  if((await controls()).confirm){
    await expectRings([c6,d6,c20,d20],[false,false,true,true],'changed staged guard');
    await evaluate(client,"document.querySelector('#confirm-sweep').click()");
    await waitUntil(client,`${getHistory}.then(raw=>{const s=JSON.parse(raw).current.strands;return s.find(x=>x.id==='C').length===.2&&s.find(x=>x.id==='D').length===.2})`,'updated guard committed');
  }

  // New mode or a hidden/lost drawing surface invalidates a pending edit.
  for(const interruption of ['tool','hidden','context']){
    await seedAgain();await stageExpected('clip');
    if(interruption==='tool') await evaluate(client,"document.querySelector('[data-tool=grow]').click()");
    if(interruption==='hidden') await evaluate(client,"Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));delete document.hidden");
    if(interruption==='context') await evaluate(client,"document.querySelector('#stage canvas').dispatchEvent(new Event('webglcontextlost',{cancelable:true}))");
    await delay(200);if(await evaluate(client,getHistory)!==fixture)throw Error(interruption+' modified pending history');
    if((await controls()).confirm)throw Error(interruption+' left stale confirmation');
  }

  // A strand already shorter than the guard is not a destructive target and
  // must not manufacture a pending confirmation from a fast flick.
  await seedAgain();await choose('clip');const short=await screen([.16,.105,.3]);
  const shortEnd={x:short.x+25,y:short.y};await move(short);await press(short);await release(shortEnd);
  await unchanged('short strand');if((await controls()).confirm)throw Error('short strand wrongly requested confirmation');

  // Detect a concurrent legacy storage conflict while a destructive preview
  // is waiting. It must close and cannot be committed afterwards.
  await seedAgain();await stageExpected('clip');
  await evaluate(client,`(()=>{const key='hair-atelier.editor-history.v2';localStorage.setItem(key,'external-conflict');
    window.dispatchEvent(new StorageEvent('storage',{key,newValue:'external-conflict'}));})()`);
  await delay(200);if((await controls()).confirm)throw Error('known storage conflict left a confirmable preview');
  if(await evaluate(client,getHistory)!==fixture)throw Error('known storage conflict changed persisted history');
  await evaluate(client,"localStorage.removeItem('hair-atelier.editor-history.v2')");

  // A manual load must invalidate any staged action from the previous editor.
  await seedAgain();await stageExpected('clip');
  const replacement=JSON.stringify({...original,current:{...original.current,strands:original.current.strands.map(s=>s.id==='C'?{...s,length:.25}:s)}});
  await evaluate(client,`new Promise((resolve,reject)=>{const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').put(${JSON.stringify(replacement)},'current-v4');
    tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};})`);
  await evaluate(client,"document.querySelector('#load').click()");
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已讀取本機儲存與操作歷史')",'manual load after pending sweep');
  if((await controls()).confirm)throw Error('manual load left stale confirmation');
  await evaluate(client,"document.querySelector('#confirm-sweep').click()");await delay(200);
  if(await evaluate(client,getHistory)!==replacement)throw Error('stale preview modified loaded history');

  // A slow manual load started before the flick must also prevent an edit
  // created against the previous editor from committing after the load.
  await seedAgain();await choose('clip');
  await evaluate(client,`new Promise((resolve,reject)=>{const req=indexedDB.open('hair-atelier',1);req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{const db=req.result,tx=db.transaction('editor-history','readwrite');tx.objectStore('editor-history').put(${JSON.stringify(replacement)},'current-v4');
    tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};})`);
  await evaluate(client,`(()=>{const original=IDBFactory.prototype.open;
    IDBFactory.prototype.open=function(...args){IDBFactory.prototype.open=original;const request=original.apply(this,args);return new Proxy(request,{
      get(target,key){const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;},
      set(target,key,value){if(key==='onsuccess'&&typeof value==='function'){target.onsuccess=event=>{globalThis.__releasePendingLoad=()=>value.call(target,event)};return true;}return Reflect.set(target,key,value,target);}
    })};document.querySelector('#load').click();})()`);
  await waitUntil(client,"typeof globalThis.__releasePendingLoad==='function'",'delayed manual load');
  await move(leftLow);await press(leftLow);await release(rightLow);await delay(200);
  if((await controls()).confirm)throw Error('old editor flick staged during manual load');
  await evaluate(client,'globalThis.__releasePendingLoad()');
  await waitUntil(client,"document.querySelector('#status')?.textContent.includes('已讀取本機儲存與操作歷史')",'delayed manual load completes');
  if((await controls()).confirm||await evaluate(client,getHistory)!==replacement)throw Error('delayed load left an old edit or modified replacement');

  // A second touch while a stage is present must not silently commit it.
  await seedAgain();await stageExpected('clip');
  await client.command('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const firstTouch={...leftLow,id:51},secondTouch={...rightLow,id:52};
  await client.command('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[firstTouch]});
  await client.command('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[firstTouch,secondTouch]});
  await client.command('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[firstTouch]});
  await client.command('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await delay(200);if(await evaluate(client,getHistory)!==fixture)throw Error('multitouch committed an unconfirmed edit');
  if((await controls()).cancel)await evaluate(client,"document.querySelector('#cancel-sweep').click()");
  await client.command('Emulation.setTouchEmulationEnabled',{enabled:false});

  // A real pinch can put the guard cut point outside the canvas even when the
  // contacted portion of the strand remains pickable. Do not cut an unseen
  // target; restoring the view must still allow the same operation.
  await seedAgain();await choose('rotate');
  await client.command('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const zoomTouch=(type,points)=>client.command('Input.dispatchTouchEvent',{type,touchPoints:points});
  await zoomTouch('touchStart',[{x:180,y:327,id:1},{x:240,y:327,id:2}]);
  await zoomTouch('touchMove',[{x:25,y:327,id:1},{x:395,y:327,id:2}]);
  await zoomTouch('touchEnd',[]);
  await client.command('Emulation.setTouchEmulationEnabled',{enabled:false});
  await choose('clip');await setGuard('20');
  const zoomPoint={x:135,y:290},zoomEnd={x:143,y:290};
  await move(zoomPoint);
  if((await evaluate(client,"document.querySelector('#metric-selected').textContent"))!=='C')throw Error('Cannot locate the zoomed C strand');
  await press(zoomPoint);await move(zoomEnd,1);await delay(300);await release(zoomEnd);await delay(200);
  if(await evaluate(client,getHistory)!==fixture||(await controls()).confirm)throw Error('Offscreen cut was not cancelled');
  if(!(await evaluate(client,"document.querySelector('#status').textContent")).includes('切口不在可見畫面'))throw Error('Missing offscreen cut explanation');
  await evaluate(client,"document.querySelector('#front').click();document.querySelector('[data-tool=clip]').click()");
  await move(middleC);await press(middleC);await move({x:middleC.x+8,y:middleC.y},1);await delay(300);await release({x:middleC.x+8,y:middleC.y});
  await waitUntil(client,`${getHistory}.then(raw=>JSON.parse(raw).current.strands.find(s=>s.id==='C').length===.2)`,'visible guard retry');

  // The temporary controls must fit the phone viewport and not require scroll.
  await seedAgain();await stageExpected('clip');
  const layout=await evaluate(client,`(()=>{const c=document.querySelector('#confirm-sweep').getBoundingClientRect(),x=document.querySelector('#cancel-sweep').getBoundingClientRect();return {height:innerHeight,documentHeight:document.documentElement.scrollHeight,confirm:c.toJSON(),cancel:x.toJSON()}})()`);
  if(layout.documentHeight>layout.height+1||layout.confirm.top<0||layout.confirm.bottom>layout.height||layout.cancel.top<0||layout.cancel.bottom>layout.height)throw Error('staged controls overflow phone viewport: '+JSON.stringify(layout));
  await evaluate(client,"document.querySelector('#cancel-sweep').click()");
  // At a compact 320×568 phone viewport, the actual canvas markers for both
  // targets must remain visible instead of being covered by technical overlays.
  await client.command('Emulation.setDeviceMetricsOverride',{width:320,height:568,deviceScaleFactor:1,mobile:true});
  await seedAgain();await waitUntil(client,'innerWidth===320 && innerHeight===568','compact viewport');
  const smallLeft=await screen([-.14,.05,.3]),smallRight=await screen([.13,.05,.3]);
  const smallC=await screen([-.08,.11-.06,.3]),smallD=await screen([.08,.11-.06,.3]);
  const beforeSmall=await evaluate(client,"({height:innerHeight,scroll:document.documentElement.scrollHeight,overlay:getComputedStyle(document.querySelector('#overlay')).visibility})");
  const compactPixels=async()=>{const screenshot=await client.command('Page.captureScreenshot',{format:'png'});return evaluate(client,`(async()=>{
    const img=new Image();img.src='data:image/png;base64,${screenshot.data}';await img.decode();const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);const pixels=ctx.getImageData(0,0,c.width,c.height).data;
    return ${JSON.stringify([smallC,smallD])}.map(p=>{let n=0;for(let dy=-5;dy<=5;dy++)for(let dx=-5;dx<=5;dx++){
      if(dx*dx+dy*dy>25)continue;const x=Math.round(p.x)+dx,y=Math.round(p.y)+dy;if(x<0||y<0||x>=c.width||y>=c.height)continue;
      const i=(y*c.width+x)*4;if(pixels[i]>200&&pixels[i+1]>200&&pixels[i+2]>200)n++;}return n});})()`)};
  const compactBefore=await compactPixels();
  await move(smallLeft);await press(smallLeft);await release(smallRight);await delay(250);
  if(await evaluate(client,getHistory)!==fixture||!(await controls()).confirm)throw Error('compact preview not staged');
  const compactAfter=await compactPixels();
  for(let i=0;i<2;i++)if(compactAfter[i]<6||compactAfter[i]<compactBefore[i]+4)throw Error('compact markers not visible: '+JSON.stringify({compactBefore,compactAfter}));
  const smallLayout=await evaluate(client,`(()=>{const c=document.querySelector('#confirm-sweep').getBoundingClientRect(),x=document.querySelector('#cancel-sweep').getBoundingClientRect();return {height:innerHeight,scroll:document.documentElement.scrollHeight,confirm:c.toJSON(),cancel:x.toJSON()}})()`);
  if(smallLayout.scroll>beforeSmall.scroll+1||smallLayout.confirm.top<0||smallLayout.confirm.bottom>smallLayout.height||smallLayout.cancel.top<0||smallLayout.cancel.bottom>smallLayout.height)throw Error('compact preview controls overflow: '+JSON.stringify({beforeSmall,smallLayout}));
  await evaluate(client,"document.querySelector('#cancel-sweep').click()");
  if(await evaluate(client,"getComputedStyle(document.querySelector('#overlay')).visibility")!==beforeSmall.overlay)throw Error('technical overlay not restored after cancellation');

  console.log('Release confirmation Chromium smoke passed for scissors and clipper: fast release, markers, cancel, confirmation, single undo, previewed immediate commit');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if(profile) await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
