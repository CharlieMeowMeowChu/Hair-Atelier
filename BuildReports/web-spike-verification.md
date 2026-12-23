# Web Core Spike 驗證紀錄

最新驗證：2026-12-02（香港）。分支：`phase0/environment-readiness`。

## 已通過

| 檢查 | 結果 | 證據 |
|---|---|---|
| Core／手勢／效能單元測試 | PASS | Vitest：29 test files、181 tests passed；包括局部 Cut、可調留髮長度電剪、Curl→Cut ≤0.5 mm、Grow 保捲、Undo/Redo、PickProxy 及 ConstraintGraph。新增 W04 Rest arc tests：不同 base／梳髮／分界／側撥下數值 Rest length 對 stored length 誤差 ≤0.05 mm、unit-speed helix、curl 邊界位置／切線連續、Curl→Cut 保留採樣點、局部 curl＋自由尾 Cut→Grow 完整恢復、v1 current／undo／redo 全部遷移至 v2，以及壞 v2 座標拒絕；另有 rendered-line segment→Rest arc `s` 插值、端點 clamp、退化段與最小 ribbon 幾何測試。 |
| Dependency audit | PASS | 2026-10-30：`npm audit --json`（production 與 development dependencies）回報 0 vulnerabilities；唯一 runtime dependency 為 `three@0.180.0`，套件宣告 MIT license。Vitest 已升至 5.0.5 以移除舊測試鏈的漏洞。 |
| TypeScript typecheck | PASS | `tsc -b` exit 0 |
| PWA shell 檢查 | PASS | `node Tools/check_pwa.mjs` 驗證 manifest、icon、HTML 引用及 Service Worker 檔案 |
| Service Worker 行為檢查 | PASS | `Tools/test_service_worker.mjs` 模擬驗證完整快取、資源格式／完整性、失敗時保護舊 cache、同名 cache 驗證、跨 scope 隔離、更新等待，以及離線背景更新不產生未處理錯誤；不取代 Safari 真機驗證。 |
| 正式建置離線及更新 | PASS | 本機 Chromium 全新 profile 首次在線載入後停止伺服器，離線重開成功顯示畫布、讀回髮型，離線修改、儲存、再重開及 Undo／Redo 通過。另以子路徑測試損壞資源的更新被拒、舊分頁保持舊版、關閉舊分頁後新版本啟用及離線存檔保留；均非 iPhone／iPad 實測。 |
| 離線準備提示 | PASS | 桌面 Chromium 子路徑正式建置驗證首次下載中、完整快取後顯示備妥、資源校驗失敗與快取被刪除後不顯示備妥；亦驗證損壞更新保留舊版提示、更新等待及新版本啟用。Worker 會重新驗證現用 shell 的資源完整性；不是 Safari 真機驗收。 |
| 既有離線版本重新註冊失敗 | PASS | 桌面 Chromium 正式建置模擬延遲拒絕和同步錯誤，現用 controller 重新驗證後仍顯示備妥；無回覆或快取被清除時顯示未確認。另停止伺服器、離線重載及核對 IndexedDB 歷史；並非 Safari 真機測試。 |
| Production build | PASS | `vite build` exit 0；產生 `dist/` |
| Production bundle 預算 | PASS | Three.js 使用靜態獨立模組，所有 JS 檔案合計及每檔均受 ≤600 KiB raw／≤150 KiB gzip 上限約束；Node 24.19.0 的總量為 575,711 B／153,130 B gzip（原單檔 577,097 B／153,592 B gzip）。這是下載量 regression guard，不取代真機 FPS／memory 量測。 |
| 本機 Web server | PASS | Vite 在 127.0.0.1:5173 回應 HTML、manifest、service worker |
| 本機 Chromium browser smoke | PASS | 2026-10-30：`npm run check:browser` 以 430×932 headless Chromium、DevTools Protocol 啟動本機 Vite，確認 canvas=1、`Rest arc s` overlay、模擬單指拖動及雙指 pinch 後畫面有變化；820×1180 tablet CSS layout 有單一 canvas、4 欄工具格及 ≥44px touch targets；按儲存後 IndexedDB v2 history 可讀回，重載後會自動讀回；待 Service Worker 接管後斷網重載仍可載入 canvas，且無 app runtime／console error（Vite 的預期 HMR 斷線訊息除外）。並驗證 430×932 直向 phone layout 的文件高度不超出 viewport、七個常用工具及「更多工具」入口存在。此為本機 smoke，不能取代 iPhone／iPad Safari 證據。 |
| 捲髮拖動目標預覽 | PASS（桌面瀏覽器） | 捲髮開始時命中的髮束會一直保持高亮，拖經其他髮束或空白位置不會改變預覽目標，與放手後實際捲曲的目標一致。隔離 Chromium 測試由 C 拖至 D，確認只有 C 改變、髮根不動，並驗證空白起手不修改、取消、Undo／Redo 與重載；修正前原版會錯誤顯示 D。`npm run check:curl-target` 可重跑；未測 iPhone／iPad Safari。 |
| 捲髮方向手勢 | PASS（桌面瀏覽器） | 放手時須相對起點水平移動至少 6 px 才決定左右方向；純垂直、水平移動不足及拖出後返回起點不建立捲髮或歷史。`npm run check:curl-direction` 驗證以上情況、取消、左右各 6 px 快速放手、Undo／Redo 與重載；修正前純垂直拖動會錯誤新增捲髮。此為桌面 Chromium 自動化，並非 iPhone／iPad Safari 真機測試。 |
| 重複相同捲髮 | PASS（桌面瀏覽器） | 再次套用後的完整捲段記錄若逐欄相同，不再新增 Undo、清除 Redo 或寫入 IndexedDB；方向、範圍、frameRoll 等實際資料不同仍會記錄。`npm run check:curl-idempotent` 驗證實際畫布拾取、重複操作、Undo／Redo 與重載；舊版即使資料不變也會新增 Undo。此為桌面 Chromium 自動化，未測 iPhone／iPad Safari。 |
| 頭顱碰撞展示層 | IMPLEMENTED | 以橢球 collider 保留髮根，對穿頭的 render／pick centerline 線段插入繞行點及對應 Rest arc `s`；HairState 與歷史資料不會被改寫。數值測試涵蓋示範髮束捲、剪、增長時的中心線及部分髮片三角面；指定範例的可見髮片剪後保形亦已測試。若碰撞路徑無法安全建立，例如舊存檔髮根位於頭內，該束會被隱藏並排除拾取，顯示持續警示，原資料保留；不能聲稱所有情況均已防穿模。 |
| 捲剪增長的髮片碰撞抽樣 | PASS | 固定種子測試對 A–D 示範導引束各取 60 組捲髮區段與方向，逐組捲→剪→增長，共檢查 720 個非空髮片的完整三角面；沒有發現穿入頭部橢球、路徑失敗或顯示層修改歷史。使用樣板捲髮工具的固定 radius／pitch／phase；不代表所有參數、真人頭模或 Safari 真機均通過。 |
| 頭皮根部髮片退化 | PARTIAL | 當髮根剛好位於橢球頭皮，Float32 髮片可能生成零面積三角形，令最近點運算出現非數值；現移除這些沒有表面的三角形。若正長度髮束完全沒有可顯示髮片，會以現有警示提示並排除拾取，原始髮型仍保留；合法零長度不顯示警告。桌面測試覆蓋四個貼頭皮根部、塌縮／恢復拾取及存檔。現有預設髮根與頭皮仍有約 1–17 mm 間距，尚未修正；這不代表碰撞形狀或裝置驗收通過。 |
| 頭皮根部接駁 | PARTIAL | 對已在解析橢球頭皮或附近的根部，以固定材料座標漸變髮片寬度，並以頭皮支持平面限制寬度；桌面 Chromium 指定案例髮根至髮片約 0.000003 mm（不等於髮根至顯示頭顱網格的距離）。80 組貼頭皮捲／剪／增長案例的髮片三角面未檢出穿頭；48 組近根部局部重捲比較，未選前綴髮片雙向偏差均不超過 0.5 mm。碰撞顯示偏移在根部首 5 mm 漸進至原有 clearance，該區只要求不穿入頭顱，不保證完整 clearance；完全塌縮尾段仍會警示及排除拾取。現有預設根部位置、耳朵碰撞及 iPhone／iPad 真機驗收仍未處理。 |
| 局部捲髮未選前綴 | FAIL（指定案例） | 從直髮開始的 4,000 組合成案例中，現行碰撞顯示中心線有 21 組的未選前綴位移超過 0.5 mm，最大約 1.126 mm；Rest 資料不因顯示碰撞而改寫。固定近根加密採樣的隔離試驗改善了該批案例，但仍須驗證既有捲髮、舊存檔、資源預算及裝置效能，尚未接入。量度和限制詳見 `Docs/collision-shape-investigation.md`。 |
| 現介面捲曲參數的前綴抽樣 | PASS（有限數值案例） | 上述失敗案例使用了目前介面尚未開放的參數。按介面固定參數及區段規則，分別抽取直髮、已有捲髮和模擬近根舊捲段各 4,000 組，中心線前綴最大偏差約 0.199／0.188／0.118 mm，沒有超過 0.5 mm；自動模式的近根組涵蓋小於 10 mm 的起點。只屬數值測試，不包含髮片表面、真實舊檔、瀏覽器手勢或真機，不能代表完整驗收。重跑命令見碰撞調查文件。 |
| 近根加密與既有髮型兼容 | FAIL（指定案例） | 隔離試驗與現行方法對比，合成 v1–v4 歷史的完整可見髮片雙向表面抽樣最大差異約 2.735 mm；這是跨版本顯示差異，並非剪後前綴誤差，原始和解析後歷史均未改寫。另有既有捲髮局部重捲的指定案例，兩種方法的未選後段顯示點對距離均改變約 271.189 mm；Rest 點對對照近零。採樣範圍及未驗證項目見 `Docs/collision-shape-investigation.md`，候選仍未接入，非真機驗收。 |
| 碰撞後髮束伸長量度 | FAIL（指定案例） | 上述重捲反例中，重捲前有一對顯示點相距約 349.925 mm，其材料弧長只有約 69.362 mm；Rest 對照接近弧長而非顯示伸長。診斷只比較 21 個指定材料座標的中心線點對；不代表全部髮型、髮片或裝置測試。`Tools/measure-suffix-stretch.ts` 可重跑；遊戲內的碰撞方法尚未修正。 |
| 介面操作後髮束伸長 | FAIL（桌面瀏覽器指定案例） | 預設 C 束以介面 20 cm 選段兩次向左捲後，指定顯示中心線兩點相距約 449.28 mm，材料弧長為 65 mm。`npm run measure:ui-stretch` 使用隔離 Chromium 的實際畫布拾取及合成滑鼠事件重跑；量度工具本身成功不代表功能通過，亦未測髮片表面、人工觸控或 iPhone／iPad。問題尚未修正。 |
| 局部框架運輸候選 | REJECTED（隔離數值試驗） | 候選在上述 C 束數值重放中消除明顯伸長，但其他固定種子重捲案例仍出現未選後段形狀退化及前綴偏移；未接入遊戲。重跑步驟與限制見 `Docs/collision-shape-investigation.md`；未測耳朵或裝置。 |
| 局部迭代 pose 候選 | REJECTED（隔離數值試驗） | 合併舊 pose 的前綴節點後，200 組合成重捲的抽樣中心線前綴位移均低於 0.5 mm；但前綴髮片表面雙向有限抽樣仍有 8 組超過 0.5 mm，最大約 1.211 mm。另外 8 組未選後段形狀比現行更差，且初次產生 pose 時指定舊畫面前綴改變約 62.53 mm。`Tools/experimental-local-pose.ts` 及 `Tools/experimental-local-pose-surface.ts` 可重跑；未接入遊戲，未驗證耳朵、舊存檔遷移或裝置。 |
| pose 接縫候選 | EXPERIMENT（隔離數值試驗） | 200 組接片中首個截面 10 組檢出相交、9 組出現超過 90° 的有向折角；改試第二截面後，該批未檢出工具指定問題。另 3 組剪增比較假設原完整網格仍在記憶體；尚未實作存檔／重新解算或裝置測試。`Tools/experimental-seam-bridge.ts` 可重跑，候選未接入遊戲。 |
| 隱藏髮尾幾何開銷 | PASS（桌面合成案例） | 髮片只為可見區間、接縫及根部方向所需的後續採樣建立；材質座標不遞增等情況保留完整處理以避免改變既有結果。Linux Node 24.22.3 的單次極端案例（記錄 1,999 m、可見 0.4 m）中，髮片建立約由 1,161 ms 降至 10 ms，前後輸出 checksum 相同；這不是 iPhone／iPad 效能測試，亦不代表所有髮型均有同等改善。完整隱藏尾部仍需取樣，該案例仍計算了 399,803 個點；進一步優化與真機量度尚未完成。可用 `Tools/benchmark-visible-tail.ts` 重跑。 |
| 近重疊樣本的髮片裁切 | PASS（合成幾何） | 極近重疊的有序採樣可能需要隱藏髮尾決定前段切線；原先截短計算可能令可見髮片退化。現於無法保證前向搜尋不受影響時保守處理完整尾段，測試確認短截點與完整路徑一致；一般可安全截短的髮束仍使用原優化。此反例是合成採樣，尚未證明可由合法髮型產生；回退可能較慢，不代表所有髮型或裝置通過。 |
| 極短髮段的弧長映射 | PASS（數值案例） | 頭顱碰撞可將非零髮段壓得短於 1 µm；先前拾取投影誤當零長，指定合法髮型的 Float32 線段中點由應為 0.0075 m 錯映為 0.005 m。現以縮放計算非零短段並保留真正零段回退，單元測試涵蓋端點、夾取及極小座標。尚未證明玩家能在畫面或真機區分該極短重疊髮段。 |
| 近重疊採樣的髮片開銷 | PASS（桌面合成案例） | 對長段幾乎重疊的中心線，以保守包圍盒跳過可確認在原有容差內的採樣；無法確定時按原次序逐點比較。Linux Node 24.22.3 的一個極端合法案例有 8,003 個採樣點，預熱後各量度五次的髮片建立中位數約由 722 ms 降至 83 ms，前後幾何 checksum 相同；A–D 指定直髮及捲髮的完整與可見幾何亦逐項一致。另一輪一般八束合成案例約由 0.896 增至 1.001 ms，量度受負載影響。這不是手機效能數據，且無法保證所有點分佈均有同等改善。可用 `Tools/benchmark-near-coincident-ribbon.ts` 重跑。 |
| 環狀近重疊採樣開銷 | PASS（指定桌面合成案例） | 合法極端髮型的 8,135 個採樣點排成細小環形，單用包圍盒難以跳過；現額外用包圍球保守排除可證明重疊的點，其餘仍逐點比較。Linux x64 Node 24.22.3、各預熱 2 次後量 5 次，髮片重建中位數約由 1,790.60 降至 49.98 ms；positions／indices／sampleIndices checksum 相同。與獨立線性搜尋比較涵蓋環形邊界、非有限值及跨區塊情況；跨所有 JavaScript 引擎的浮點誤差並無形式化證明。`Tools/benchmark-circular-ribbon.ts` 可重跑；這是極端合成輸入，非 iPhone／iPad 效能或全部髮型驗收。 |
| 樣板耳朵穿模量度 | FAIL（待修正） | 以現有耳朵凸三角網格及可見髮束中心線量度：預設 A 在左耳的材料座標約 181.29–230.14 mm、D 在右耳約 158.06–210.99 mm 穿入；B、C 的中心線沒有量到穿入。此量度不涵蓋髮片面積，耳面內側 0.1 µm 內的極淺穿入不計；耳朵幾何或變換改動時須同步更新工具。診斷不會改動畫面或存檔，不能代表問題已修正或真機通過。重跑：`./node_modules/.bin/esbuild Tools/measure-ear-penetration.ts --bundle --platform=node --format=cjs --outfile=/tmp/measure-ear-penetration.cjs`，然後 `node /tmp/measure-ear-penetration.cjs`。 |
| 樣板髮片穿耳量度 | FAIL（待修正） | 新增實際可見髮片三角面與現有凸耳網格的交疊量度；預設 A 左耳有 21 個髮片三角面交疊，面積總和約 532.60 mm²，D 右耳有 24 面、約 532.63 mm²；B、C 未量到交疊。面積是耳內髮片三角面面積之和，不是畫面可見面積或交集體積。耳面內側 0.1 µm 內的極淺穿入不計；此診斷只適用目前凸耳網格，耳朵幾何及變換更改後須同步更新，亦不代表真機驗收。重跑：`./node_modules/.bin/esbuild Tools/measure-ear-ribbon.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-ear-ribbon.cjs`，再執行 `node /tmp/hair-ear-ribbon.cjs`。 |
| 碰撞後顯示形狀 | FAIL（待改善） | C 示範髮束的顯示中心線在頭顱碰撞處理後明顯變形：指定捲髮案例 Rest 折線約 399.61 mm、顯示約 356.47 mm；直髮案例分別約 400.00 mm、562.66 mm。可執行量度工具及試驗限制見 `Docs/collision-shape-investigation.md`。這是顯示形狀問題，不等同剪後前綴數據誤差或完整 Gate 2 的最終判定；現行碰撞層仍保留。 |
| 碰撞路徑尖角回歸 | PASS（現行方法） | 新增 D 捲髮反例及剪後／增長前綴檢查；現行路徑的指定區間最大轉角約 79.2°，未平滑的隔離試驗約 171.9°，會被測試拒絕。加入轉向限制的試驗尚有捲圈扁平等問題，未接入遊戲；詳見碰撞形狀調查。 |
| 已有立體捲度防退化 | PASS（現行方法） | 固定 C、D 兩個已具立體感的捲髮案例，檢查顯示與 Rest 的最小主軸 RMS 比例；C 另驗證剪短及增長後前綴。現行方法通過，兩種隔離試驗分別在案例中退化而被拒絕。此為兩個回歸案例，並非所有髮型或真機驗收。 |
| 碰撞方向連續與髮尾尖角 | PASS（現行方法） | 新增兩個固定回歸：極小近法線擾動，以及 D 捲髮尾部的局部轉角與剪後增長；現行方法通過，隔離方向框架試驗分別產生約 20 mm 跳變及約 88° 轉角而被拒絕。兩個測試不是所有髮型或真機驗收。 |
| 直向工具版面 | IMPLEMENTED | 常用工具及「更多工具」保留直接入口，餘下工具使用 modal drawer。桌面 Chromium 的 430×932 一般畫面、430×650 短畫面及 430×700 顯示存檔警告時，主要按鈕均可直接點按；430×480 同時顯示兩個警告時，模擬觸控拖動可捲到所有工具，沒有誤切工具或改動存檔。Safari 真機可用性仍待最後一輪驗證。 |
| 觸控界面實作 | IMPLEMENTED | `pointerdown/move/up/cancel` 旋轉 3D 畫面；canvas 為 `touch-action: none`，所有按鈕與 select 的實際點按高度至少 44px，並由本機 browser smoke 檢查 |
| 自由檢視手勢 | IMPLEMENTED | 單指可水平旋轉與上下傾斜；兩指 pinch 可在 0.72–2.2 m 相機距離內縮放；尚未真機驗證手勢細節 |
| 快速旋轉放手位置 | PASS | 桌面 Chromium 以 CDP 滑鼠事件驗證沒有中途 move 時放手仍會旋轉；分段移動與同一放手位置畫面一致，輕觸及合成取消不會轉動。既有雙指縮放、手指抬起後繼續旋轉及多指防誤操作測試通過；人工操作及 Safari 真機仍未測。 |
| 工具／鏡頭手勢優先序 | IMPLEMENTED | 只有「旋轉」模式可轉頭或縮放；選取、造型及剪髮工具的 pointer move 不會穿透成鏡頭操作；造型中出現第二指會取消未提交手勢，避免誤剪；真機多點觸控仍待驗證 |
| 多指誤操作保護 | PASS | 桌面 Chromium 真實 CDP 觸控測試涵蓋增髮與剪刀：三指、先接觸介面再觸畫布、首指抬起後加入新指，均無意外修改髮型及 IndexedDB 歷史；系統觸控取消後資料保留，所有手指離開後單指操作恢復。既有雙指旋轉縮放及平移 smoke 仍通過；Safari 真機未測。 |
| 回正面視角 | IMPLEMENTED | 將水平／垂直旋轉及縮放重設為固定正面視角；不修改任何 HairState 或 Undo／Redo 歷史 |
| 觸控剪／捲／增長原型 | IMPLEMENTED | 剪刀會把 Three.js Line 命中的 rendered segment 投影並插值為 Rest arc `s`，再累積拖掃最低值，放手才 Cut；仍未使用完整 PickProxy／capsule 可見性策略。剪刀與捲髮器單次點按不會誤套用，兩者均須拖過 6 px；捲髮器對命中束的局部區間建立 Curl；增髮只對點按的髮束 Grow；Undo／Redo／重設可用 |
| 零長髮束增長拾取 | PASS（桌面瀏覽器） | 合法的零長存檔沒有可拾取的線段；現於增髮工具按髮根真實位置提供暫態點拾取，與一般髮束按深度排序，並沿用頭顱／耳朵遮擋與無法安全顯示的排除規則。隔離 Chromium 測試驗證實際增長、另一束不變、取消、Undo／Redo、重載、剪刀排除及前後遮擋；現有剪髮最短留髮規則不變。`npm run check:zero-root` 可重跑；未測 iPhone／iPad Safari。 |
| 增髮點按目標預覽 | PASS（桌面瀏覽器） | 增髮按下後，在點按門檻內維持起手目標預覽；移動超過門檻會清除預覽且不提交增髮。隔離 Chromium 測試確認兩束相距很近時預覽與實際修改一致，並驗證空白起手、取消、Undo／Redo、重載和零長髮根；正常未按下時仍可預覽。`npm run check:grow-target` 可重跑，未測 iPhone／iPad Safari。 |
| 合併事件的增髮防誤觸 | PASS（注入事件桌面測試） | 點按型工具判斷拖動門檻時會檢查同一 pointer 已送達的合併中間點；若曾移動至少 6 px，即使最後返回起點，增髮也不會誤提交。隔離 Chromium 真實畫布注入合併事件，驗證拖遠返回、6 px 邊界、短距點按、其他 pointer、API 備援、取消、多指及 Undo／Redo／重載。事件由測試注入，並非作業系統實際合併事件或 iPhone／iPad Safari 實測；若瀏覽器沒有送出中間位置，仍無法判斷未送達的移動。`npm run check:grow-coalesced` 可重跑。 |
| 電剪原型 | IMPLEMENTED | 1–20 cm 可調 guard length；拖掃命中束後放手才以該長度修短，單次點按不會誤剪，已短於 guard 的髮束不變；一次手勢一個 Undo |
| 電剪合併手勢軌跡 | PASS（注入事件桌面測試） | 電剪依序處理已送達的 pointermove 中間點並保留門檻前途經髮束，只有達到 6 px 才提交；繞開髮束的彎路不再被誤當直線剪掉兩束。`npm run check:clip-coalesced` 在隔離 Chromium 畫布驗證誤剪、漏剪、門檻、取消、多指、API 備援及 Undo／Redo／重載；原版在繞路測試失敗。事件由測試注入，並非作業系統實際合併事件或 iPhone／iPad Safari 實測。 |
| 電剪待剪目標預覽 | PASS（桌面瀏覽器） | 放手前同時標示各束實際可剪目標及設定留髮長度的切口；移至空白後保留，留髮設定改動時重算，已短於設定或受約束的髮束不列為待剪。隔離 Chromium 畫布驗證多束、空白、設定變動、短束、無效值、綁束、取消、切換、多指及 Undo／Redo／重載；舊版只顯示最後命中束。`npm run check:clip-preview` 可重跑；合併移動由測試注入；放手時才送達的最後路段由剪髮放手預覽保護處理，iPhone／iPad Safari 尚未測。 |
| 剪髮放手預覽保護 | PASS（桌面瀏覽器） | 剪刀／電剪放手後，如最終切口尚未有完整畫面呈現機會，保留標記並要求確認或取消；已繪製且相同的切口維持放手提交。切口在畫面外或被持續警示遮住時取消剪髮並提示調整視角。`npm run check:release-confirmation` 驗證快掃、同影格事件、取消、確認、Undo、畫外切口與調整後重試、失焦／WebGL loss、多指及 320×568 畫面。瀏覽器繪製不能證明人眼已看見，測試不是 iPhone／iPad Safari 真機驗收。 |
| 梳子／手指撥髮原型 | IMPLEMENTED | 命中髮束後拖動以可保存的導引方向偏移撥髮；髮根固定，剪後保留段、增長與保存均保留該方向資料 |
| 分界原型 | IMPLEMENTED | 頭皮區域水平拖動超過 6 px 後，按髮根相對分界位置重新導向左右束；根部固定、既有梳髮 direction 不被清除；尚未有頭皮貼合線及區域平滑插值 |
| 夾耳後原型 | IMPLEMENTED | 點按髮束按其髮根左右側導向對應耳後，左右狀態可獨立保存及 Undo；場景有基本耳朵幾何作定位，尚未做逐束耳朵碰撞或完整耳後軌跡約束 |
| 馬尾原型 | IMPLEMENTED | 可選高／低位；點按任一髮束，把符合長度的導引束以同一後方錨點匯合；髮根固定、錨點後尾段保留自身長度及捲曲相對幾何，非預製髮型切換；目前只有高低馬尾及基本髮圈標記 |
| 公主頭原型 | IMPLEMENTED | 點按後把選取組別綁到獨立後方錨點；沒有選取時使用示範上半部 B、C，A、D 保持自由；多個髮圈錨點可同時顯示，尚未有頭皮區域式選取或髮圈碰撞 |
| 兩束綁原型 | IMPLEMENTED | 先選取兩束或以上，按髮根位置分成左右兩組，以不同 group ID 約束到同一 anchor；一次操作可 Undo，兩組身份保留；尚未有自由圈選、逐束指定左右組別或髮圈碰撞 |
| 三股辮原型 | IMPLEMENTED | 選中剛好三束時使用該組別，否則以 B/C/D 導引束用 index 0–2 的相位分離程序化 3D 路徑交織；如三束同屬一個髮圈，樣板會從髮圈以下自由尾段開始編辮；髮根固定，剪入辮段會被保護而要求先處理約束；尚未有逐段編織手勢或辮尾固定 UI |
| 側撥原型 | IMPLEMENTED | 可選左／右側，把所有示範導引束加上可保存的側向偏移；髮根固定，原有 comb direction 不被清除；尚未有肩膀／耳朵碰撞及區域刷選 |
| 髮束選取 | IMPLEMENTED | 選取工具可點按切換髮束群組；馬尾、公主頭會套用選取組別；兩束或以上可建立按髮根位置分組的兩束綁；選中剛好三束時三股辮使用該組別，否則使用示範 B/C/D；重設或「取消選取」會清空選取 |
| 剪刀預覽及遮擋 | IMPLEMENTED | Three.js Raycaster 對髮束線段拾取；命中半徑按 pinch 後鏡頭距離調整；若頭部交點較近便排除後方髮束；命中束轉白並顯示切口環形預覽；尚未做真機觸控容差驗證 |
| 多束拖掃待剪預覽 | PASS（桌面瀏覽器） | 拖掃期間對每束實際可剪的最短位置顯示白圈，移至空白處仍保留；預覽與剪髮共用 1 cm 最短留髮計算，受約束或已不能剪短的束不顯示待剪圈。圓圈是覆蓋提示，會顯示在頭顱前方以免待剪位置被遮蓋，並不參與拾取。隔離 Chromium 截圖與存檔測試涵蓋多束、空白、1 cm、約束、遮擋、取消、Undo／Redo、回正及重載；資源安全檢查仍可能在放手後拒絕操作並保留原狀。若瀏覽器只在放手事件才提供最後位置，末段可能未及顯示預覽；未測 iPhone／iPad 手勢或效能。`npm run check:cut-target` 可重跑。 |
| 剪刀合併手勢軌跡 | PASS（注入事件桌面測試） | 當瀏覽器提供合併 pointermove 的中間位置，剪刀按順序掃描這些位置及最終點，避免把彎路錯當直線；未達 6 px 門檻的觸碰不剪髮，但若其後跨過門檻，較早途經的髮束仍會納入。隔離 Chromium 在真實畫布注入合併事件，驗證繞過髮束不虛剪、彎路途經不漏剪、門檻內轉彎、短距離觸碰不剪、預覽、Undo／Redo 與重載；不支援合併 API 時沿用送達座標。測試並非作業系統實際合併事件或 iPhone／iPad Safari 實測，亦未量測高頻手勢效能；若最後位置只在放手時送達，會由剪髮放手預覽保護處理。`npm run check:cut-coalesced` 可重跑。 |
| 剪刀游標 | IMPLEMENTED | 命中髮束時顯示相機朝向的雙刃剪刀游標；未命中或離開畫面時隱藏 |
| 快速拖掃 | IMPLEMENTED | 剪刀／電剪超過 6 px 拖動門檻後才啟動；兩個 PointerEvent 之間每 8 px 補取樣；一次手勢可剪多束，並合併成單一 Undo 指令 |
| 靜止耗電控制 | IMPLEMENTED | 取消永久 animation loop；旋轉、選取、資料更新或 resize 時才要求下一幀渲染 |
| 技術 overlay | IMPLEMENTED | 即時顯示 selected strand ID、Rest arc `s`、curl radius/pitch、cut preview `s`、geometry rebuild 毫秒數及最近 120 次 render 的 p95 耗時；render p95 不等於整體 frame time。W04 core 以 schema v2／`ArcLengthSampler` 實作並測試真實 Rest arc length；Safari 真機 Gate 2 仍未完成，見 `Docs/pick-and-constraint-contract.md`。 |
| Overlay 命中資料修正 | PASS（桌面 Chromium） | `check:curl-suffix` 實際命中同一髮束的直髮與第二段捲髮：Rest arc `s` 與剪刀預覽相符，直髮不顯示捲曲數值，第二段顯示該段的 radius／pitch；取消操作後清除過期的命中數據。iPhone／iPad Safari 尚未測試。 |
| 顯示中心線剪後保形抽樣 | PASS（單元測試） | `visible-prefix-sweep.test.ts` 固定種子測試示範 A–D 根部及 80 組不同捲髮參數；比較剪髮前後與增長後，保留區各 101 個對應材料位置的中心線，最大偏差小於 0.5 mm。這不涵蓋全部參數或髮片表面，也不等同 Safari 真機 Gate 2 驗收。 |
| 緊密捲髮取樣 | PASS（固定案例） | 原 5 mm 網格對半徑及節距均為 5 mm 的無碰撞捲髮，中點相對解析曲線偏差約 0.597 mm；局部加密後桌面 Chromium 測得約 0.038 mm，並通過非格點剪／增長、不同捲度重捲、Undo／Redo 與存讀抽樣。資源估算會預先拒絕超出預算的編輯；舊存檔若超出預算，暫不自動載入及寫入，保留原資料。理論取樣精度不保證頭顱碰撞後的形狀；頭顱變形及 iPhone／iPad Safari 驗收仍未完成。 |
| 緊密捲髮資源及存檔保護 | PASS（桌面測試，有限制） | 極端合成案例（半徑／節距各 1 μm）原可通過預算，實際單束產生約 196,707 個中心線點、約 118 萬髮片頂點；Linux Node 個別量度進程約 389 MB，並非 iPhone 效能數據。樣板現對使用自適應取樣的整個狀態暫設 10,000 個估算點上限，拒絕超限編輯並保留原始資料；超限舊存檔會暫停自動讀取與寫入。隔離 Chromium 測試驗證原存檔未變、可準備內容一致的備份、重載仍保留；20 束一般操作亦通過。上限並非正式髮型功能規格或真機效能驗收，須日後於裝置量度及改進。 |
| 最小 Guide ribbon | IMPLEMENTED | 每條 Rest arc sample 生成窄、雙面的 3D ribbon；以平行傳輸近似保持寬度，重複 sample 仍產生有限幾何。ribbon 只屬 render 衍生物，中心線仍是唯一可編輯資料；不是最終髮絲／髮片美術。 |
| 局部幾何更新 | IMPLEMENTED | renderer 同時保留每條 GuideStrand 的不可見 Line 拾取中心線與可見 ribbon；只替換資料 signature 改變的兩種 geometry，並在 overlay 顯示本次 rebuild 髮束數；移除的髮束會釋放 geometry/material；A–D 保留示範色，新增穩定 ID 會有決定性 fallback 色，支援日後擴至 20 條導引束 |
| PWA 基礎 | IMPLEMENTED | manifest、內建 SVG app icon／favicon、iOS standalone／status-bar metadata；正式建置為整套 shell 產生內容版本與完整性值，安裝完成後才可離線使用；新版等待舊受控分頁關閉後啟用。開發模式仍使用 runtime cache。未做 Safari 離線或加入主畫面真機驗證。 |
| 本機儲存／讀取 | IMPLEMENTED | 每次有效髮型操作與 Undo／Redo 寫入 IndexedDB `hair-atelier/editor-history/current-v4`；一般新編輯保留最多 20 步 Undo；現行格式可保留既有存檔的 Undo／Redo 合計最多 40 筆快照，讀取會驗證每個 history snapshot；舊 localStorage v2、v1 history 與 v1 single HairState 會兼容讀取，並在下次儲存或編輯時寫入 IndexedDB；舊 key 保留不刪除；未做 Safari 重開真機驗證 |
| 啟動讀檔保護 | PASS | 桌面 Chromium 延遲 IndexedDB 開啟期間，儲存、重設及畫布操作被暫停；讀取完成後原存檔與原髮長保留並恢復操作。此為本機模擬，並非 Safari 真機測試。 |
| 本機儲存開啟阻塞 | PASS | 隔離桌面 Chromium 實際以另一分頁保留資料庫連線並排入刪除，驗證新頁讀取等待最多 10 秒後顯示保護警示、原存檔不被改寫；另測試排隊開啟遲到時不會重建資料庫、遲到連線關閉，以及恢復後手動讀取。此為自動化測試，非 Safari 真機驗證。 |
| 讀檔失敗後恢復 | PASS | 桌面 Chromium 模擬 IndexedDB 暫時讀取失敗，原存檔保留；恢復後手動讀入有效髮型，修改及儲存，重載仍保留修改。修正前同一測試失敗；損壞存檔及跨分頁衝突保護仍通過。這是本機模擬，並非 Safari 真機測試。 |
| 舊版 localStorage 與新版存檔衝突 | PASS | 隔離 Chromium 驗證舊頁於遷移前、提交期間、遷移後及新版關閉期間修改舊鍵時，可偵測並保護資料；重載／手動讀取不會靜默解除衝突保護。亦測試較高優先鍵新增、來源標記損壞及值為 undefined、缺少 crypto.subtle 時的精確本機備援；並非 Safari 或實際區網 HTTP 真機測試。 |
| 損壞的 IndexedDB 存檔及跨頁保護 | PASS | 在隔離 Chromium 中，分別讓 v4／v3／v2 鍵存在但值為 undefined，確認啟動、儲存及讀取不會將其當作缺席或覆蓋；另測試另一分頁在讀取後加入該值，三種版本均拒絕寫入並保留來源；未儲存髮型與 Undo 歷史仍可備份。非 Safari 真機測試。 |
| 衝突存檔備份下載 | PASS | 桌面 Chromium 在隔離 profile 中實際下載 JSON，核對新版／舊版原文、來源標記及本頁未儲存歷史；取消、讀取期間舊鍵變更、不支援資料類型和關閉重開的競態均不會改寫原資料。430×932 下入口及 modal 觸控尺寸通過；不代表 Safari 真機下載已驗證。 |
| 備份與還原記錄開啟阻塞 | PASS | 隔離 Chromium 以跨頁資料庫連線及排隊刪除重現備份／還原記錄開啟無限等待；修正後最多等待 10 秒即報錯，不把未讀資料當成空白，保留原存檔，阻塞解除後可重試。另驗證遲到開啟不建立資料庫、遲到連線會關閉；Safari 真機及人工操作未測。 |
| 衝突存檔選擇及還原 | PASS | 桌面 Chromium 驗證玩家明確選取、取消、本頁與已保留版本、真實下載的備份、重載後 Undo／Redo、跨分頁修改及交易失敗回滾；IDB 交易先保存原資料再套用所選版本。未測 Safari 真機。 |
| 複雜髮型增長保護 | PASS | 對已可讀取且接近安全運算預算的 1,000 捲段髮束，桌面 Chromium 實際觸發增長：不安全的候選操作被拒，存檔原文、髮型及 Undo／Redo 保留；即場及重載後均可 Undo／Redo，一般增長亦通過。單元測試包括完整 20＋20 步歷史與無效資料拒絕。此為原型安全保護，並非最終髮長或裝置效能驗收。 |
| 20 條導引束組合 | PASS | 合成 20 個 stable ID 的資料測試逐束驗證局部剪髮，並核對捲→剪→增長、髮根、其他 19 束、保留區 101 個 Rest 採樣點及 Undo／Redo。隔離桌面 Chromium 中 20 束均完成幾何重建且無安全隱藏警告；對前景目標實際操作捲→剪→增長、比較其他束及髮根、執行 Undo／Redo、重載及明確 Save／Load，保留區最大偏差為 0 mm；同一視窗下去除暫態 overlay 後，重載前後畫面 PNG 完全一致。此合成測試不證明所有髮束同時可見、貼合真人頭皮、全頭髮量或指定裝置效能；Safari 真機與完整 Gate 2 未驗收。 |
| 整合版核心組合重驗 | PASS | 2026-12-02 於程式碼 commit `f1dc8d7`，桌面 Chromium 重跑 `check:twenty-guides` 與 `check:curl-suffix` 均通過；20 條案例的保留區最大偏差為 0 mm，其他 19 束及髮根不變，Undo／Redo、重載和 Save／Load 通過，重載前後畫面一致。另有 43 項相關核心測試通過。測試使用 Node 24.22.3（鎖定 24.19.0），並非 iPhone／iPad Safari 或整個 Gate 2 的驗收。 |
| 自訂髮束 ID 狀態 | PASS | 隔離桌面 Chromium 讀取 20 條均不叫 `C` 的有效髮束，修正前切換工具會錯誤顯示「髮束資料錯誤」；修正後顯示髮束數量，指定髮束可增長且其餘 19 束不變。Safari 真機尚未測試。 |
| 滿容量歷史讀寫 | PASS | 原本已接受的 20 筆 Undo＋20 筆 Redo 可完整搬移、序列化與讀回；單元測試逐步遍歷 40 個狀態並還原，亦驗證一般新編輯維持 20 步限制。桌面 Chromium 以 IndexedDB 驗證 Undo、重載及 Redo 後 40 筆快照一致；並非 Safari 真機測試。 |
| WebGL 中斷與恢復 | PASS | 桌面 Chromium 以 `WEBGL_lose_context` 實際觸發中斷／恢復；驗證未完成手勢取消、其他編輯鎖定、中斷期間可儲存、髮型與歷史保留、重新渲染後操作及 Undo，並測試啟動及手動讀檔時中斷。只改顯示及輸入保護層，沒有改 HairState。Safari 真機未測。 |
| 讀取存檔與未完成手勢 | PASS | 桌面 Chromium 延遲手動讀取期間開始增髮／剪髮手勢，再完成載入：先前手勢在採納存檔時取消，放手不會修改新髮型；新手勢及 Undo／Redo 仍可用。讀取期間若已完成編輯，舊讀取會被拒，未儲存結果及 Undo 可備份。Safari 真機未測。 |
| WebGL 初次啟動失敗 | PASS | 桌面 Chromium 分別模擬建立 WebGL 返回 null 與拋錯，顯示重新載入及唯讀備份入口，編輯／還原保持停用；測試 430×932 畫面觸控位置、實際下載 JSON 與存檔／舊資料／備份逐項一致、讀取錯誤及關閉重開競態均保護原資料，重新載入後亦可讀回髮型。此為本機模擬，Safari 真機未測。 |

## 增長超出已記錄髮尾

樣板可在恢復已記錄髮型後，沿直髮尾或延續至記錄末端的捲髮段繼續增長；數值與顯示前綴、連續切線、Undo／Redo 均有自動測試。樣板暫設 2 m 運算上限（已有紀錄更長則保留），此數值需真機量測並調校，不是最終產品髮長標準。頭頸肩碰撞及指定裝置驗收仍未完成。

## 重疊捲髮樣板

支援選定有限長度重捲已有捲曲的中段；前綴世界座標保持，未選後綴以同一剛體方向變換接續，局部捲曲幾何及物理參數保留。v4 的 `frameRoll` 只在新操作時記錄後段取向；未編輯的舊存檔仍沿用原算法。桌面 Chromium 實際透過畫布在已有兩段捲髮前新增一段，檢查其他束、未選後綴及隱藏尾的相對幾何、Undo／Redo、IndexedDB 及重載前後畫面一致。此為指定合成案例；實際 iPhone／iPad 操作及完整造型驗收仍待驗證。

上述剛體保形指 Rest 資料；碰撞顯示層並非所有情況都保持未選後段形狀。指定重捲案例的顯示後段兩點距離最大變化約 85.52 mm，仍需改善；可重跑量度見 `Docs/collision-shape-investigation.md`。

剪短後重捲到可見髮尾時，會保留已記錄的隱藏尾段，無論原本是直髮還是捲髮；增長時接續恢復，其位置可隨前段重捲而改變。增長超過已記錄末端時，才按照該末端的直髮或捲髮形狀續長。

## 尚未通過／未聲稱完成

- 多指保護仍依賴瀏覽器交付接觸結束或取消事件；若系統吞掉這些事件且沒有失焦／背景通知，可能保守地維持編輯鎖定。iPhone／iPad Safari 系統手勢及恢復次序仍須真機測試。
- iPhone 16 Pro Max 曾由擁有人打開並初步操作較早版本；最新修改未在真機重新驗證，iPad A16、FPS、記憶體、離線與背景恢復仍為 NOT_TESTED。
- 中段重捲令修改區之前的髮片邊界移位：改用入向切線及 5 mm 固定取樣後，原本偏移約 0.565 mm 的非網格案例通過；16 組指定起點與方向的前綴表面雙向採樣距離 ≤0.5 mm，完整髮片三角面亦通過頭顱碰撞測試。相鄰段安全寬度改用獨立截面並共用細分接縫；原先合成案例的前段偏移約 2.35 mm，修正後保留前段，測試交界前、交界及交界後的裁剪與三角面防穿。此矩陣不是所有捲曲參數或裝置畫面的證明，接縫外觀與效能仍須真機驗證。
- 接縫組合回歸：在實際示範髮束 D 使用指定捲曲參數，增長至 0.44 m 後出現 0.42 m 接縫；於接縫前、接縫及接縫後剪髮，再增長、序列化／讀取 history、Undo／Redo，對應髮片幾何逐元素一致，剪前／剪後三角面亦通過橢球碰撞檢查。這是程式化參數與 history 序列化測試，並非 iPhone 實測或本案例的 IndexedDB 操作測試。
- 桌面 Chromium 以 IndexedDB 注入髮根位於頭內的有效存檔：顯示警示且手機尺寸不超出畫面，無法安全顯示的髮束不能以指標命中，正常髮束對照可命中；明確儲存後原 history 未改，載入正常存檔後警示消失。此為本機模擬，並非 Safari 真機驗收。
- 已修正存檔端點容差不一致：曲線與增長以暫態有效區間處理 schema 接受的 1 nm 內重疊／越界，不因讀取或顯示改寫舊數據；測試涵蓋末段續捲、原本直尾、極短重疊段、可見髮片、存讀及 Undo／Redo。若極端退化數值無法穩定求出續接方向，會拒絕該次增長並保留資料。
- 新增髮型操作會先在獨立副本執行並檢查新狀態；超出目前原型安全預算或不符合存檔格式時會拒絕並保留原有資料。既有已驗證的 Undo／Redo 歷史不被丟棄。編輯候選保留獨立狀態及歷史陣列，已保存的私有歷史快照共用；測試涵蓋兩份 editor 分別編輯／Undo／Redo、失敗與外部資料隔離。仍須驗證新狀態，指定 iPhone／iPad 的延遲與記憶體成本未量測；此保護不是最終產品髮型複雜度標準。
- 本機 Node 24.22.3 的合成壓力基準（1,000 個捲段、4 束、20 Undo＋20 Redo，各預熱 5 次、量測 20 次）：候選剪髮中位數約 93.87→8.99 ms，無變更操作約 81.58→0.92 ms；分別在修改前 commit `9eb4a20` 與修改後量測。資料與歷史均為合成，結果受機器負載影響，不含儲存或網格重建，不代表瀏覽器／真機效能。此環境 Node 版本與專案鎖定的 24.19.0 不同，測試與 build 均在 24.22.3 執行。
- 已修正容差內重疊紀錄重捲後可能無法讀回，以及未選中捲段被誤改方向的問題；重捲依有效區間判斷，保留其他原始紀錄的順序並在提交前驗證資料。若無法安全保留重疊紀錄，該次操作會顯示原因並保留原髮型；此特殊情況尚未支援成功重捲。
- 已修正多段局部捲髮後段變形：原反例未選後段的兩點距離由約 162.33 mm 變成 86.65 mm；修正後資料測試驗證整段含隱藏尾的多點距離、切線關係及方向，並以 v1–v4 固定座標檢查舊存檔 current／Undo／Redo 不變。無法安全保持極端容差資料時會拒絕操作並保留原狀；這些測試不代替真機或完整髮量驗收。
- 快速捲髮：修正前隔離 Chromium 重現只有按下及放開、沒有中間 move 事件時不提交捲髮；修正後同一瀏覽器測試驗證左右兩方向可保存，輕觸、低於 6 px 及合成取消事件不改資料，Undo／Redo、重新載入與未選後段幾何仍通過。這是桌面自動化測試，人工操作及 Safari 真機仍未測。
- 啟動讀取暫時失敗後，如果手動重試並確認新舊 IndexedDB 鍵、來源標記與舊 localStorage 鍵均不存在，可恢復儲存並保留目前髮型及 Undo；桌面 Chromium 自動測試涵蓋取消、孤立標記、檢查期間編輯或其他頁面寫入，以及恢復後新舊存檔跨頁衝突。損壞資料與已偵測的衝突不會以此流程解除保護；Safari 真機及人工操作未測。
- 瀏覽器若沒有恢復 WebGL，或渲染因其他原因拋錯，畫面維持提示並暫停編輯，仍可嘗試儲存；首次建立 WebGLRenderer 失敗時可重新載入或唯讀下載本機備份，能否重新載入成功取決於瀏覽器及裝置；之後其他初始化步驟拋錯未在此回歸範圍內。指定 iPhone／iPad 的中斷恢復未測。
- 一般存檔、獨立備份及還原記錄的 IndexedDB 開啟超過 10 秒會報錯並保護資料，可在阻塞解除後重試；此限制不涵蓋開啟後的交易等待。Safari 的實際時序尚未驗證。
- 從既有 20＋20 步歷史移動出單側超過 20 筆的 v4 存檔後，舊版程式可能無法讀取並會啟用存檔保護；一般跨分頁寫入衝突已在桌面測試，這個特定情況尚未以新舊程式同時開啟實測。
- 衝突備份不會自動合併版本；主要存檔和已保留備份分別讀取，並非跨所有來源的單一原子快照。可在程式內選擇可安全讀取的本機來源或已保留的版本，但目前未提供下載 JSON 的匯入。若 IDB 有無法無損編碼的資料類型會拒絕匯出並保留原資料；iPhone／iPad Safari 下載未測。
- localStorage 與 IndexedDB 不支援共同原子交易；來源標記與新版存檔在 IndexedDB 內原子保存，並於提交後、跨頁事件、回前景及重載時核對舊鍵。既有 v4 沒來源標記，或標記被單獨刪除時，建立基準前的新舊次序無法推斷；偵測衝突後暫停儲存，玩家可選擇可安全讀取的版本，但不會自動合併。缺少加密 API 時使用精確原文備援，佔用本機額外空間；空間不足會拒絕寫入。
- 一般儲存保護須手動讀取並採納有效存檔才能解除；唯一例外是上述暫時讀取失敗後，重新確認所有來源和標記都不存在。若仍有損壞資料、標記或已偵測的衝突，保護維持啟用。
- 若重新註冊與查詢現有 registration 都失敗，仍會驗證現用 controller，但未能確認是否有等待中的更新；Safari 的實際行為尚待真機驗證。
- 離線提示表示最近一次檢查時程式 shell 完整，不保證瀏覽器稍後不會清理快取，亦不代表存檔寫入已成功；頁面回到前景或網絡狀態改變時會再檢查。指定裝置 Safari 仍未驗證。
- 首次離線 app shell 及離線背景更新錯誤已在桌面測試修正；這不代表指定 iPhone／iPad Safari 離線驗收已通過。正式版更新為避免混合版本，會等待舊受控分頁全部關閉後啟用；完整性驗證失敗會保留舊版 cache；若已有不完整的同名 cache 而仍有 active／waiting worker，會拒絕安裝以保護現用資料，這種情況暫未自動修復。
- 加密取樣增加運算：本機 Node 單束路徑與髮片重建、預熱後各 30 次的中位數，0.4 m 為約 0.46→1.02 ms，2 m 為約 0.95→2.27 ms；分別由 63→123、203→403 個點。這不是瀏覽器或真機 FPS 測量，裝置效能仍待驗證。
- 同機 Node 粗略比較接縫修正前後：0.4 m 中位數約 0.70→1.08 ms，2 m 約 1.14→2.13 ms；此兩個示範髮束各為 160／800 個可見三角形，測量受負載與執行期影響，不代表所有頭髮或 iPhone／iPad 效能。
- Production build 的 Three.js 主 bundle 為約 518 KB（gzip 約 134 KB），Vite 發出 chunk-size 警告；已試明確 named imports 而體積無實質下降，尚未做動態模組拆分與 iPhone/iPad 載入／記憶體量測。
- 此原型已有命中高亮、頭部遮擋 raycast、拖掃補取樣及最小 Guide ribbon；另有未接入畫面的純 TypeScript PickProxy／ConstraintGraph 契約與單元測試。尚未提供密集髮束空間索引、髮束互相遮擋、最終髮絲／髮片材質或 ribbon LOD。這些仍須在後續 Gate 3／4 驗收。
- 這是 4 條彩色 GuideStrand 與球體，不是全頭髮、真人模型、完整物理碰撞或完整馬尾／辮子系統；上表所列的馬尾、公主頭、兩束綁與三股辮只屬資料／互動原型。
- 此 PR 每次更新會由既有 GitHub Vercel integration 自動建立 Preview deployment。2026-10-30 由未登入環境讀取時回傳 Vercel SSO 登入頁，故它不是公開的 Safari Gate 2 網址；已登入 project 帳戶才可使用。它不是正式發佈、未作 Safari／Gate 驗收，亦不代表已安裝到裝置；本次沒有手動部署、production release 或 merge。

## 重跑

```bash
npm ci
npm run check
npm run dev -- --host 127.0.0.1
```

本機 Chromium 離線與升級驗證（須先完成 `npm run build`）：

```bash
npm run check:offline-browser
npm run check:offline-readiness
npm run check:offline-registration
npm run check:legacy-race
npm run check:legacy-insecure
npm run check:undefined-storage
npm run check:empty-storage-recovery
npm run check:conflict-backup
npm run check:blocked-backup
npm run check:conflict-backup-storage
npm run check:conflict-recovery
npm run check:conflict-recovery-storage
npm run check:offline-upgrade
npm run check:context-browser
npm run check:multitouch-browser
npm run check:load-gesture-race
npm run check:compact-viewport
npm run check:twenty-guides
npm run check:curl-suffix
npm run check:startup-browser
npm run check:blocked-storage
npm run check:startup-backup
npm run check:growth-budget
```

本機 Node 單束重建基準（結果受機器負載影響）：

```bash
./node_modules/.bin/esbuild Tools/benchmark-ribbon.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-atelier-bench.cjs
node /tmp/hair-atelier-bench.cjs
./node_modules/.bin/esbuild Tools/benchmark-safe-edit.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-safe-edit-bench.cjs
node /tmp/hair-safe-edit-bench.cjs
```
