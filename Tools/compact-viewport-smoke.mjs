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
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return response; } catch { /* starting */ }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  await Promise.race([once(child, 'exit'), delay(5000)]);
}
class CDP {
  constructor(url) { this.url = url; this.next = 1; this.pending = new Map(); }
  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }
  command(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.socket.send(JSON.stringify({ id, method, params })); });
  }
  close() { this.socket?.close(); }
}
async function evaluate(client, expression) {
  const result = await client.command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function waitUntil(client, expression, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try { if (await evaluate(client, expression)) return; } catch { /* page loading */ }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function click(client, selector) {
  const point = await evaluate(client, `(() => {const el=document.querySelector(${JSON.stringify(selector)}), r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  await client.command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
  await client.command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
const inspectControls = `(() => {
  const controls = [...document.querySelectorAll('nav.tools:not(.drawer-tools) > button, nav.controls > button, label[for="clipper-length"]')].filter(el => !el.hidden);
  const details = controls.map(el => {
    const r = el.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2;
    const at = x >= 0 && x < innerWidth && y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
    return {id:el.id || el.dataset.tool || 'clipper-length-label', top:r.top, bottom:r.bottom, left:r.left, right:r.right,
      width:r.width, height:r.height, hit:at === el || el.contains(at)};
  });
  return {height:innerHeight, width:innerWidth, horizontal:document.documentElement.scrollWidth > innerWidth, details};
})()`;

const serverPort = await freePort();
let debugPort = await freePort();
while (debugPort === serverPort) debugPort = await freePort();
const appUrl = `http://127.0.0.1:${serverPort}/`;
const debugUrl = `http://127.0.0.1:${debugPort}`;
let vite, chrome, profile, client;
try {
  vite = spawn('./node_modules/.bin/vite', ['--host', '127.0.0.1', '--port', String(serverPort), '--strictPort'], { stdio: 'ignore', detached: true });
  await waitFor(appUrl);
  profile = await mkdtemp(join(tmpdir(), 'hair-compact-view-'));
  chrome = spawn(process.env.CHROMIUM_BIN ?? 'chromium', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
    '--disable-component-update', '--disable-default-apps', '--disable-extensions', '--no-first-run',
    `--user-data-dir=${profile}`, '--use-angle=swiftshader', '--enable-webgl', `--remote-debugging-port=${debugPort}`, 'about:blank',
  ], { stdio: 'ignore', detached: true });
  const targets = await (await waitFor(`${debugUrl}/json/list`)).json();
  const target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
  if (!target) throw new Error('Chromium page target unavailable');
  client = new CDP(target.webSocketDebuggerUrl);
  await client.connect(); await client.command('Runtime.enable'); await client.command('Page.enable');
  await client.command('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:5});
  for (const {height, warning} of [{height:650,warning:false},{height:700,warning:true},{height:932,warning:false}]) {
    await client.command('Emulation.setDeviceMetricsOverride', { width:430, height, deviceScaleFactor:3, mobile:true });
    await client.command('Page.navigate', {url:appUrl});
    await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", `startup at ${height}`);
    const before = await evaluate(client, "import('/src/indexeddb-storage.ts').then(m=>m.readEditorHistory()).then(JSON.stringify)");
    if (warning) await evaluate(client, `(() => {const w=document.querySelector('#storage-warning');w.hidden=false;w.textContent='無法確認舊版存檔與目前存檔是否一致，已暫停儲存以保護資料。';document.querySelector('#backup-conflict').hidden=false;})()`);
    const layout = await evaluate(client, inspectControls);
    const bad = layout.details.filter(item => item.height < 44 || item.width < 44 || item.top < 0 || item.bottom > height || item.left < 0 || item.right > 430 || !item.hit);
    if (layout.horizontal || bad.length) throw new Error(`Unreachable controls at 430×${height} warning=${warning}: ${JSON.stringify({horizontal:layout.horizontal,bad})}`);
    if (height === 932 && await evaluate(client, "document.querySelector('main').scrollHeight > document.querySelector('main').clientHeight || document.documentElement.scrollHeight > innerHeight")) throw new Error('Normal phone viewport unexpectedly requires vertical scroll');
    await click(client, '#more-tools');
    await waitUntil(client, "document.querySelector('#tool-drawer').open", 'more tools opens by touch');
    await click(client, '#close-tools');
    await waitUntil(client, "!document.querySelector('#tool-drawer').open", 'more tools closes by touch');
    if (warning) {
      await click(client, '#backup-conflict');
      await waitUntil(client, "document.querySelector('#backup-dialog').open", 'backup opens by touch');
      await click(client, '#close-conflict-backup');
      await waitUntil(client, "!document.querySelector('#backup-dialog').open", 'backup closes by touch');
    }
    if (before !== await evaluate(client, "import('/src/indexeddb-storage.ts').then(m=>m.readEditorHistory()).then(JSON.stringify)")) throw new Error(`Dialog interaction changed saved hairstyle at height ${height}`);
  }
  // In an exceptionally short window the application may scroll, but every
  // 44px control must remain reachable and hit-testable after scrolling.
  await client.command('Emulation.setDeviceMetricsOverride', {width:430,height:480,deviceScaleFactor:3,mobile:true});
  await client.command('Page.navigate', {url:appUrl});
  await waitUntil(client, "!!document.querySelector('#stage canvas') && !document.querySelector('#save').disabled", 'short startup');
  const shortBefore = await evaluate(client, "import('/src/indexeddb-storage.ts').then(m=>m.readEditorHistory()).then(JSON.stringify)");
  await evaluate(client, `(() => {
    const w=document.querySelector('#storage-warning');w.hidden=false;w.textContent='無法確認舊版存檔與目前存檔是否一致，已暫停儲存以保護資料。';
    const r=document.querySelector('#render-warning');r.hidden=false;r.textContent='部分髮束暫時無法安全顯示，原有髮型資料仍然保留。';
    document.querySelector('#backup-conflict').hidden=false;
  })()`);
  const activeTool = await evaluate(client, "document.querySelector('nav.tools button.active')?.dataset.tool");
  // Swipe from the tool region, never from the 3D stage where gestures belong
  // to the editor. This verifies a natural touch gesture can scroll.
  const swipeStart = await evaluate(client, `(() => {const main=document.querySelector('main'), hit=document.elementFromPoint(55,430);main.scrollTop=0;return {top:main.scrollTop,onMain:hit===main||main.contains(hit),onStage:!!hit?.closest('#stage'),onSlider:!!hit?.closest('input')};})()`);
  if (!swipeStart.onMain || swipeStart.onStage || swipeStart.onSlider || swipeStart.top !== 0) throw new Error('Short viewport swipe did not start in the tool region');
  await client.command('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:55,y:430,id:1}]});
  for (let y = 400; y >= 100; y -= 30) {
    await client.command('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:55,y,id:1}]});
    await delay(20);
  }
  await client.command('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await waitUntil(client, "document.querySelector('main').scrollTop > 0", 'touch swipe scrolls short viewport');
  if (activeTool !== await evaluate(client, "document.querySelector('nav.tools button.active')?.dataset.tool")) throw new Error('Touch swipe unexpectedly changed the active tool');
  await waitUntil(client, `(() => {const el=document.querySelector('#backup-conflict'),r=el.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;return r.top>=0&&r.bottom<=innerHeight&&document.elementFromPoint(x,y)===el;})()`, 'backup reachable after touch swipe');
  await click(client, '#backup-conflict');
  await waitUntil(client, "document.querySelector('#backup-dialog').open", 'short viewport backup opens after touch swipe');
  await click(client, '#close-conflict-backup');
  await waitUntil(client, "!document.querySelector('#backup-dialog').open", 'short viewport backup closes');
  if (shortBefore !== await evaluate(client, "import('/src/indexeddb-storage.ts').then(m=>m.readEditorHistory()).then(JSON.stringify)")) throw new Error('Short viewport touch swipe changed saved hairstyle');
  // Also start a natural swipe on a visible tool button, as a player might do
  // without aiming for the narrow padding. Scrolling must cancel the tap.
  const naturalStart = await evaluate(client, `(() => {
    const main=document.querySelector('main');main.scrollTop=0;
    const target=document.querySelector('nav.tools:not(.drawer-tools) > [data-tool="select"]'),r=target.getBoundingClientRect();
    const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
    return {x,y,bottom:r.bottom,hit:document.elementFromPoint(x,y)===target,tool:document.querySelector('nav.tools:not(.drawer-tools) > .active')?.dataset.tool};
  })()`);
  if (!naturalStart.hit || naturalStart.y <= 120 || naturalStart.bottom > 480) throw new Error(`Tool-area swipe start unavailable: ${JSON.stringify(naturalStart)}`);
  await client.command('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:naturalStart.x,y:naturalStart.y,id:2}]});
  for (let y = naturalStart.y - 25; y >= 90; y -= 25) {
    await client.command('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:naturalStart.x,y,id:2}]});
    await delay(20);
  }
  await client.command('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await waitUntil(client, "document.querySelector('main').scrollTop > 0", 'tool-area touch swipe scrolls');
  const toolAfter = await evaluate(client, "document.querySelector('nav.tools:not(.drawer-tools) > .active')?.dataset.tool");
  if (toolAfter !== naturalStart.tool) throw new Error(`Tool-area swipe changed tool: ${naturalStart.tool} → ${toolAfter}`);
  if (shortBefore !== await evaluate(client, "import('/src/indexeddb-storage.ts').then(m=>m.readEditorHistory()).then(JSON.stringify)")) throw new Error('Tool-area touch swipe changed saved hairstyle');
  const short = await evaluate(client, `(() => {
    const controls=[...document.querySelectorAll('nav.tools:not(.drawer-tools) > button, nav.controls > button, label[for="clipper-length"]')].filter(el=>!el.hidden);
    const bad=[];
    for(const el of controls){
      el.scrollIntoView({block:'nearest',inline:'nearest'});
      const r=el.getBoundingClientRect(), x=(r.left+r.right)/2, y=(r.top+r.bottom)/2, at=document.elementFromPoint(x,y);
      if(r.height<44||r.width<44||r.top<0||r.bottom>innerHeight||r.left<0||r.right>innerWidth||!(at===el||el.contains(at))) bad.push({id:el.id||el.dataset.tool||'clipper-length-label',top:r.top,bottom:r.bottom,height:r.height,hit:at===el||el.contains(at)});
    }
    return {bad,horizontal:document.documentElement.scrollWidth>innerWidth};
  })()`);
  if (short.horizontal || short.bad.length) throw new Error(`Short viewport controls unavailable after scroll: ${JSON.stringify(short)}`);
  await click(client, '#backup-conflict');
  await waitUntil(client, "document.querySelector('#backup-dialog').open", 'short viewport backup opens by touch');
  console.log('Compact viewport smoke passed: 430×650, 430×700 with storage warning, 430×932 without scrolling, 430×480 dual warnings and tool-area touch swipes, and touch dialogs');
} finally {
  client?.close(); await stop(chrome); await stop(vite);
  if (profile) await rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:100});
}
