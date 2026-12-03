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

const serverPort = await freePort();
let debugPort = await freePort();
while (debugPort === serverPort) debugPort = await freePort();
const appUrl = `http://127.0.0.1:${serverPort}/`;
const debugUrl = `http://127.0.0.1:${debugPort}`;
const getHistory = `new Promise((resolve, reject) => {
  const open = indexedDB.open('hair-atelier', 1);
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, req = db.transaction('editor-history', 'readonly').objectStore('editor-history').get('current-v4');
    req.onsuccess = () => { db.close(); resolve(req.result); };
    req.onerror = () => reject(req.error);
  };
})`;
let vite, chrome, profile, client;
try {
  vite = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(serverPort), '--strictPort'], { stdio: 'ignore', detached: true });
  await waitFor(appUrl);
  profile = await mkdtemp(join(tmpdir(), 'hair-atelier-growth-budget-'));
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
  await evaluate(client, "document.querySelector('#save').click()");
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('已儲存到本機瀏覽器')", 'initial save');

  // All inputs pass the production parser and render guard; a single 5 cm
  // growth changes maximumLength enough to exceed the existing work budget.
  const fixture = await evaluate(client, `Promise.all([import('/src/hair-core.ts'), import('/src/runtime-budget.ts')]).then(([core,budget]) => {
    const base = core.createDemoHairState();
    const strand = {...base.strands.find(s => s.id === 'C'), root:[0,-0.15,0.2], direction:[0,-1,0], length:1.95, maximumLength:1.95,
      curls:Array.from({length:1000},(_,i)=>({startS:0.5+i*0.0002,endS:0.5001+i*0.0002,radius:0.025,pitch:0.08,phase:0.3,direction:1}))};
    const simple = {...strand, length:0.35, maximumLength:0.6, curls:[]};
    const current = {...base, strands:[strand]};
    const old = {...base, strands:[{...simple,length:0.3}]};
    const later = {...base, strands:[simple]};
    const history = {version:4,current,undo:[old],redo:[later]};
    const next = new core.HairEditor(current,history); next.growBy('C',0.05);
    return {history, parsed:!!core.parseEditorHistory(JSON.stringify(history)), initial:budget.canRenderHistory(history), after:budget.canRenderHistory(next.exportHistory())};
  })`);
  if (!fixture.parsed || !fixture.initial || fixture.after) throw new Error(`Invalid preflight fixture: ${JSON.stringify({ parsed:fixture.parsed, initial:fixture.initial, after:fixture.after })}`);
  const seeded = JSON.stringify(fixture.history);
  await evaluate(client, `new Promise((resolve, reject) => {
    const request = indexedDB.open('hair-atelier', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('editor-history', 'readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(seeded)}, 'current-v4');
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => reject(tx.error);
    };
  })`);
  await client.command('Page.navigate', { url: appUrl });
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled", 'complex valid history loaded');
  await evaluate(client, "document.querySelector('#front').click(); document.querySelector('[data-tool=grow]').click()");
  // Project a straight, visible section close to the root; inspect actual hit
  // preview to ensure this exercises C rather than a blank canvas.
  const candidates = await evaluate(client, `(() => {
    const r = document.querySelector('#stage canvas').getBoundingClientRect(), f = r.height / (2*Math.tan(35*Math.PI/360));
    return [0.02,0.04,0.06,0.08].map(s => ({x:r.left+r.width/2,y:r.top+r.height/2-(-0.15-s-0.05)*f/(1.35-0.2)})).filter(p => p.y < r.bottom-3 && p.y > r.top+3);
  })()`);
  let point;
  for (const candidate of candidates) {
    await client.command('Input.dispatchMouseEvent', {type:'mouseMoved', ...candidate});
    if ((await evaluate(client, "document.querySelector('#metric-selected').textContent")) === 'C') { point = candidate; break; }
  }
  if (!point) throw new Error('Could not hit complex C strand using canvas input');
  await client.command('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left',clickCount:1});
  const status = await evaluate(client, "document.querySelector('#status').textContent");
  if (!status.includes('髮型太複雜') || !status.includes('原髮型已保留')) throw new Error(`Unsafe growth did not report preservation: ${status}`);
  await delay(250);
  if (await evaluate(client, getHistory) !== seeded) throw new Error('Rejected growth modified saved history');
  // Check the live editor before reload too: only checking IndexedDB could
  // miss an unsafe mutation that was withheld from persistence.
  await evaluate(client, "document.querySelector('#undo').click()");
  await waitUntil(client, `${getHistory}.then(raw => JSON.parse(raw).current.strands[0].length === 0.3)`, 'live undo after rejected growth');
  await evaluate(client, "document.querySelector('#redo').click()");
  await waitUntil(client, `${getHistory}.then(raw => JSON.parse(raw).current.strands[0].length === 1.95)`, 'live redo after rejected growth');
  if (JSON.stringify(JSON.parse(await evaluate(client, getHistory))) !== seeded) throw new Error('Rejected growth changed in-memory state or history');
  await client.command('Page.navigate', { url: appUrl });
  await waitUntil(client, "document.querySelector('#status')?.textContent.includes('已自動讀取本機儲存與操作歷史') && !document.querySelector('#save').disabled", 'retained history reload');
  if (await evaluate(client, getHistory) !== seeded) throw new Error('Reload did not retain rejected history');
  await evaluate(client, "document.querySelector('#redo').click()");
  await waitUntil(client, `${getHistory}.then(raw => JSON.parse(raw).current.strands[0].length === 0.35)`, 'redo retained after rejected growth');
  await evaluate(client, "document.querySelector('#undo').click()");
  await waitUntil(client, `${getHistory}.then(raw => JSON.parse(raw).current.strands[0].length === 1.95)`, 'undo retained after rejected growth');
  const restored = JSON.parse(await evaluate(client, getHistory));
  if (JSON.stringify(restored) !== seeded) throw new Error('Rejected growth did not preserve Undo/Redo exactly');
  // Redo the ordinary short state and demonstrate the normal grow path still
  // commits and clears redo, then Undo/Redo operates normally.
  await evaluate(client, "document.querySelector('#redo').click()");
  await waitUntil(client, `${getHistory}.then(raw => JSON.parse(raw).current.strands[0].length === 0.35)`, 'ordinary history loaded');
  await evaluate(client, "document.querySelector('[data-tool=grow]').click()");
  await client.command('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left',clickCount:1});
  await client.command('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left',clickCount:1});
  await waitUntil(client, `${getHistory}.then(raw => Math.abs(JSON.parse(raw).current.strands[0].length-0.4)<1e-9)`, 'ordinary growth saved');
  await evaluate(client, "document.querySelector('#undo').click()");
  await waitUntil(client, `${getHistory}.then(raw => JSON.parse(raw).current.strands[0].length === 0.35)`, 'ordinary growth undo');
  await evaluate(client, "document.querySelector('#redo').click()");
  await waitUntil(client, `${getHistory}.then(raw => Math.abs(JSON.parse(raw).current.strands[0].length-0.4)<1e-9)`, 'ordinary growth redo');

  // A previously parseable history may now exceed the denser curl grid's
  // budget. Use an isolated browser profile and verify its exact bytes remain
  // recoverable even after a failed save and a fresh navigation.
  const denseFixture = await evaluate(client, `Promise.all([import('/src/hair-core.ts'),import('/src/runtime-budget.ts')]).then(([core,budget])=>{
    const editor=new core.HairEditor(core.createDemoHairState());
    if(!editor.curlRange('C',{startS:.04,endS:.16,radius:1e-6,pitch:1e-6,phase:0,direction:1}).changed) throw new Error('Dense fixture failed');
    const history=editor.exportHistory(),raw=JSON.stringify(history);
    return {raw,parsed:!!core.parseEditorHistory(raw),safe:budget.canRenderHistory(history)};
  })`);
  if (!denseFixture.parsed || denseFixture.safe) throw new Error('Dense fixture did not exercise the protected load');
  await evaluate(client, `new Promise((resolve,reject)=>{
    const open=indexedDB.open('hair-atelier',1);open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{const db=open.result,tx=db.transaction('editor-history','readwrite');
      tx.objectStore('editor-history').put(${JSON.stringify(denseFixture.raw)},'current-v4');
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};
  })`);
  await client.command('Page.navigate', {url:appUrl});
  await waitUntil(client,"!document.querySelector('#save').disabled && !document.querySelector('#storage-warning').hidden && !document.querySelector('#backup-conflict').hidden",'dense history protected');
  if (!(await evaluate(client,"document.querySelector('#storage-warning').textContent.includes('暫不能安全顯示存檔')"))) throw new Error('Dense history warning is missing');
  await evaluate(client,"document.querySelector('#save').click()");
  await waitUntil(client,"document.querySelector('#status').textContent.includes('拒絕')",'dense history save refused');
  if (await evaluate(client,getHistory)!==denseFixture.raw) throw new Error('Refused save changed dense history');
  await evaluate(client,"document.querySelector('#backup-conflict').click();document.querySelector('#prepare-conflict-backup').click()");
  await waitUntil(client,"!document.querySelector('#download-conflict-backup').hidden && document.querySelector('#download-conflict-backup').href.startsWith('blob:')",'dense history backup prepared');
  const backup = JSON.parse(await evaluate(client,"fetch(document.querySelector('#download-conflict-backup').href).then(response=>response.text())"));
  if (backup.indexedDb['current-v4']?.kind!=='string' || backup.indexedDb['current-v4'].value!==denseFixture.raw || 'memoryHistory' in backup) throw new Error('Backup did not preserve the exact dense history');
  await client.command('Page.navigate', {url:appUrl});
  await waitUntil(client,"!document.querySelector('#save').disabled && !document.querySelector('#storage-warning').hidden",'dense history protected after reload');
  if (await evaluate(client,getHistory)!==denseFixture.raw) throw new Error('Reload changed dense history');
  console.log('Growth budget smoke passed: rejected growth preserves undo/redo, normal growth works, over-budget dense history is protected, backed up exactly and retained after reload');
} finally {
  client?.close();
  await stop(chrome); await stop(vite);
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
