# 顯示碰撞對髮型形狀的影響

本紀錄處理樣板捲髮貼近頭顱的問題，並不更改產品規格或聲稱 Gate 2 已驗收。

## 可重現的現行行為

`Tools/measure-collision-shape.ts` 比較同一材料弧長座標上的 Rest 曲線與現行碰撞後顯示中心線；不寫入髮型或存檔。樣本是球體頭及 C 示範髮束（40 cm），並非真人模型：

| 狀態 | Rest 折線長 | 顯示折線長 | 最大同點位移 | 最大兩點距離變化 |
|---|---:|---:|---:|---:|
| 直髮 | 400.00 mm | 562.66 mm | 143.73 mm | 189.54 mm |
| 捲髮 | 399.61 mm | 356.47 mm | 32.78 mm | 22.61 mm |

捲髮參數為 start 0.03 m、end 0.40 m、radius 0.025 m、pitch 0.08 m、phase 0.3、direction 1。折線使用現行顯示取樣點；最大兩點距離變化用同一批材料座標計算，排除整束平移仍可反映局部形狀變化。這是顯示層的幾何量度，不代表 Rest 資料改變，也不是剪後前綴 0.5 mm 測試或真機驗收的結果。

重跑：

```bash
./node_modules/.bin/esbuild Tools/measure-collision-shape.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-measure-collision-shape.cjs
node /tmp/hair-measure-collision-shape.cjs
```

## 隔離試驗及尚餘工作

- 現有 A–D 示範髮根至解析橢球頭皮最近距離分別約 11.03、12.06、16.63、0.94 mm，尚未真正貼合。隔離試驗將根部投向頭皮後，部分捲髮更扁，現有髮片亦會產生零面積三角形；不能單靠更改預設座標宣稱問題解決。應保留舊存檔及舊測試，再驗證新預設的碰撞形狀與真實操作。
- 對已有頭皮根部的髮束，髮片接駁採固定材料座標漸變及支持平面限制；首 5 mm 的顯示碰撞 clearance 由髮根實際間距漸進，中心線仍按既有容差避開裸頭，但不保證該區達完整 clearance。這可減少局部密捲新增採樣點時的根部位移；對首 5 mm 的舊畫面可能有純顯示差異，髮型資料及歷史不會因此改寫。此修正不會自動移動現有預設根部，也不解決整束捲髮碰撞變形。
- A／D 示例中心線部分穿過耳朵幾何，耳朵亦會遮擋拾取；現行渲染碰撞只處理頭部橢球。處理耳朵需要另行設計並測試多碰撞體，不能以隱藏耳朵或忽略遮擋代替。
- 一個向耳外側推點的隔離試驗並未接入遊戲：120 組固定種子捲髮中，21 組原有中心線穿耳、24 組有髮片穿耳；試驗後此批未量到中心線穿頭或髮片穿耳。但六組原無中心線穿耳亦被改形，最差轉角由約 53.18° 增至 97.90°，最大成對距離變化約 18.86 mm。這些只是指定 6 mm 髮片、中心線抽樣與局部形狀量度，並非所有髮型或真機驗收；方案因變形被拒。可重跑 `./node_modules/.bin/esbuild Tools/experimental-ear-offset.ts --bundle --platform=node --format=cjs --outfile=/tmp/experimental-ear-offset.cjs`，再執行 `node /tmp/experimental-ear-offset.cjs`。
- 平滑避耳位移的隔離試驗亦不可接入：50 mm 平滑視窗下，上述固定種子 120 組中雖未量到髮片穿耳，但局部捲髮後有 68 組未選前綴位移超過 0.5 mm；最差約 22.27 mm，同一案例現行方法約 0.040 mm。100 mm 視窗另使髮根最多移動約 5.96 mm。六組指定剪後／增長前綴接近一致，不足以推翻上述局部捲髮反例。這些只是有限採樣，不能代表所有髮型或真機驗收；正式程式未採用。重跑：`./node_modules/.bin/esbuild Tools/experimental-ear-smooth.ts --bundle --platform=node --format=cjs --outfile=/tmp/experimental-ear-smooth.cjs`，再執行 `node /tmp/experimental-ear-smooth.cjs 0.05` 或 `node /tmp/experimental-ear-smooth.cjs 0.1`。
- 現行碰撞路徑亦有局部捲髮前綴反例：從直髮開始的 4,000 個固定種子案例中，21 個未選前綴中心線位移超過 0.5 mm，最差約 1.126 mm；Rest 曲線不因此改變。將髮根後首 30 mm 的固定格在隔離試驗加密至 1.25 mm，同一批中心線最大偏差約 0.287 mm，沒有案例超過 0.5 mm；另 480 組原始／貼頭皮根部髮片的雙向表面抽樣最大偏差約 0.431 mm，未檢出超既有容差的頭顱穿入。表面距離只抽查頂點、邊中點及重心，不是精確 Hausdorff 距離；有限案例亦不代表完整驗收。此輪測試只涵蓋原本直髮及非末端捲曲；既有捲髮與舊存檔的後續比較見下項。新採樣須納入資源估算及測試裝置效能，故尚未接入正式程式。重跑：`./node_modules/.bin/esbuild Tools/experimental-near-root-prefix.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-near-root-prefix.cjs`，再執行 `node /tmp/hair-near-root-prefix.cjs`。
- 後續兼容性抽樣顯示，直接替所有髮型啟用上述加密格會改變既有畫面：指定 v1–v4 合成歷史的 current／Undo／Redo 頭髮，舊版與候選的完整可見髮片雙向表面抽樣距離最多約 2.735 mm；輸入和解析後資料均沒有改寫。此數值比較舊版與候選畫面，不是剪後前綴誤差；沒有瀏覽器或真機視覺驗證。200 組既有捲髮再局部重捲、80 組末端捲髮剪後增長的數值比較中，候選改善了該批前綴位移，但兩種方法均有一個未選後段顯示點對距離改變約 271.189 mm 的重捲案例；Rest 對照約 1.26e-13 mm。這是指定 21 個後段中心線點的對照，並非所有髮型、剪後保捲或精確表面距離。新增固定格亦須和自適應捲髮分開計算，否則長直髮存檔可能被誤判超過自適應預算；舊預算接受集合及新增工作上界均須核對。故候選仍未接入遊戲。可重跑：`./node_modules/.bin/esbuild Tools/compare-near-root-history.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-legacy-visual.cjs` 再執行 `node /tmp/hair-legacy-visual.cjs`；及 `./node_modules/.bin/esbuild Tools/experimental-existing-curl-prefix.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-existing-curl-prefix.cjs` 再執行 `node /tmp/hair-existing-curl-prefix.cjs`。
- 上述 1.126 mm 前綴反例使用了目前介面尚未開放的捲曲參數；不能因此說目前介面必定重現該數值。另按目前介面固定的 radius 25 mm、pitch 80 mm、phase 0.3，以及實際區段選擇規則，對 A–D 各做合成直髮、已有捲髮、近根舊捲段各 4,000 組數值比較，未選中心線前綴最大分別約 0.199、0.188、0.118 mm，均未超過 0.5 mm；近根舊捲段模式的起點均小於 10 mm。比較包含兩條折線的全部節點及編輯邊界，但未覆蓋全部髮型、髮片表面、真實舊檔、瀏覽器手勢或真機，不等於整體驗收。重跑：`./node_modules/.bin/esbuild Tools/measure-ui-curl-prefix.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-ui-curl-prefix.cjs`，再執行 `node /tmp/hair-ui-curl-prefix.cjs`。
- 上述 271.189 mm 反例的重捲前畫面本身已嚴重伸長：指定兩點相距的材料弧長約 69.362 mm，顯示中心線兩點卻相距約 349.925 mm，因頭內的 Rest 點被沿不同方向徑向投影；這違反同一不可伸長髮束的弦長不應大於材料長度。重捲後此批另有點對顯示弦長比材料長度多約 36.289 mm。單純固定舊顯示後段不能消除既有變形。`Tools/measure-suffix-stretch.ts` 比較 21 個指定材料座標的點對，Rest 對照誤差接近零；只屬指定中心線抽樣，不證明髮片、所有髮型或裝置通過。重跑：`./node_modules/.bin/esbuild Tools/measure-suffix-stretch.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-suffix-stretch.cjs`，再執行 `node /tmp/hair-suffix-stretch.cjs`。
- 現有介面參數亦能產生嚴重伸長：在隔離的桌面 Chromium 畫布以預設 C 束、20 cm 選段向左捲兩次，實際拾取位置約為 0.175 m 與 0.220 m，產生的捲段分別為 0.175–0.220 m、0.220–0.400 m。顯示中心線在材料座標 0.330–0.395 m 的兩端相距約 449.28 mm，但該段材料長只有 65 mm。`npm run measure:ui-stretch` 會以合成滑鼠事件重跑拾取、操作及中心線量度；診斷工具成功執行不表示功能通過，結果亦不代表人工觸控、髮片表面或 iPhone／iPad 實測。該問題仍未修正。
- 另一隔離試驗以固定每段長度及就近可行方向避開頭顱：B 反例的完整 45 cm 已記錄路徑，由現行顯示折線約 770.86 mm 改為約 449.87 mm，與原取樣折線長一致；但 200 組既有捲髮重捲中，13 組未選後段的點對距離變化比現行更大，最大退化約 48.25 mm，且有 2 組未選前綴偏差超過 0.5 mm（最大約 1.387 mm）。A／D 預設可見髮片仍分別有 38／36 個三角面與耳朵交疊。80 組末端捲髮剪後及增長前綴一致，不能抵消上述失敗；試驗沒有接入遊戲，並非所有髮型或真機驗收。重跑：分別對 `Tools/experimental-length-preserving-cases.ts` 與 `Tools/experimental-length-preserving-recurl.ts` 執行 `./node_modules/.bin/esbuild <檔案> --bundle --platform=node --format=cjs --outfile=/tmp/hair-length-test.cjs`，然後執行 `node /tmp/hair-length-test.cjs`。
- 局部框架運輸試驗將避碰轉向向後傳遞，並保持抽樣線段長度。對上述由介面操作所得的 C 束狀態，完整傳遞候選的可見中心線最大抽樣弦長超額由約 384.28 mm 降至浮點誤差；指定可見髮片三角面未檢出穿入頭顱。但 200 組不同捲曲參數的重捲案例中，有 25 組未選後段點對距離變化比現行更大，最差一組由約 19.11 mm 增至 123.59 mm；另有 2 組未選前綴位移超過 0.5 mm，最差約 1.387 mm。只傳遞一半轉向亦不可接入：同一批中 28 組後段比現行更差，最差由約 12.49 mm 增至 103.02 mm，1 組前綴位移約 1.387 mm；另 200 組使用目前介面固定捲度的合成重捲中有 4 組後段退化，最差由約 10.05 mm 增至 64.49 mm。這些是有限抽樣，未證明每組可由畫布拾取，未覆蓋耳朵或真機。候選不接入遊戲。重跑：先執行 `./node_modules/.bin/esbuild Tools/experimental-transport-ui.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-transport-ui.cjs` 及 `./node_modules/.bin/esbuild Tools/experimental-transport-recurl.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-transport-recurl.cjs`，再以 `node /tmp/hair-transport-ui.cjs 1`、`node /tmp/hair-transport-ui.cjs 0.5`、`node /tmp/hair-transport-recurl.cjs 1`、`node /tmp/hair-transport-recurl.cjs 0.5` 及 `node /tmp/hair-transport-recurl.cjs 0.5 --ui-params` 量度。
- 局部迭代試驗以先前求得的 pose 固定重捲前綴，並加入距離、彎曲及避頭約束。指定 C 狀態的中心線最大抽樣弦長超額由現行約 384.28 mm 降至約 0.031 mm，但初次建立 pose 時，既有顯示前綴最大位移約 62.53 mm，尚未解決舊畫面遷移。200 組固定介面捲度的合成重捲中，固定新採樣點仍有 10 組前綴超過 0.5 mm；合併舊 pose 的所有前綴節點及精確接縫後，此批前綴最大差約 5.4e-17 mm，但仍有 8 組未選後段比現行更差，最差由約 10.05 mm 增至 61.00 mm。該批中心線段及可見髮片三角面抽樣未檢出穿入裸頭；Node 24.22.3 x64 指定單束預熱後 5 次中位數約 2.01 ms，不是裝置效能。這不是成品 solver：未處理耳朵、舊存檔遷移或實際 Undo／Redo，未證明所有形狀與收斂。候選不接入遊戲。重跑：`./node_modules/.bin/esbuild Tools/experimental-local-pose.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-local-pose.cjs`，再執行 `node /tmp/hair-local-pose.cjs` 與 `node /tmp/hair-local-pose.cjs --union`。
- 上述合併前綴節點的 200 組中，中心線幾乎不動不代表髮片表面不變：雙向比較三角形頂點、邊中點及重心的最近表面距離，8 組超過 0.5 mm，最大約 1.211 mm；最差案例集中於非格點接縫附近。這是有限點抽樣，並非精確 Hausdorff 距離或剪髮 Gate 2 驗收；候選尚未接入。重跑：`./node_modules/.bin/esbuild Tools/experimental-local-pose-surface.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-pose-surface.cjs`，再執行 `node /tmp/hair-pose-surface.cjs`。
- 接縫隔離試驗保留舊前段已裁切的三角面，接往新尾段之後的截面；在同一 200 組合成重捲中，第一截面有 10 組檢出相交、9 組有向面角超過 90°；對這 19 組試下一截面後，該批未再檢出工具指定的交叉、近共面重疊或穿裸頭。被接片取代的新尾段最長約 7.156 mm，接片最大有向相鄰面角約 51.65°；90° 只是排除明顯折返的試驗紅旗，不是產品標準或平順保證。舊前段雙向表面抽樣最大差約 0.00000963 mm；另有 3 組接縫橫截面中點距離超過材料跨度，最大超額約 0.056 mm，這只是代理量度，不能證明權威中心線保長。另對 3 組、9 個非格點剪位作數值裁切與重新顯示，前段誤差均小於 4e-14 mm，但只在保留同一完整記憶體網格的假設下成立；並未實作 pose 存檔、重新解算、Undo／Redo、耳碰撞、拾取或真機測試。所有相交檢查均依賴有限輸入和浮點容差，不能證明所有形狀安全；候選未接入遊戲。重跑：`./node_modules/.bin/esbuild Tools/experimental-seam-bridge.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-seam-bridge.cjs`，再執行 `node /tmp/hair-seam-bridge.cjs`。
- 接片試驗原本以座標距離推斷頂點屬於舊／新截面；不同頂點若座標相同，可將舊截面誤標為新截面的材料座標。現在試驗按頂點來源識別，碰到跨截面共用同一物件或無法識別來源時明確拒絕；合成重合頂點測試包括非零面積的接片。尚未證明此情況可由遊戲操作或已通過完整安全篩選的接片產生，亦未接入遊戲。
- 簡單累積碰撞位移可改善此捲髮例子，但另一個直髮例子的顯示折線壓縮至約 251 mm，不能採用。
- 切線滑動概念在上述指定 C 捲髮例子保留約 399.61 mm 折線長；720 個局部捲／剪／增長抽樣沒有檢出穿頭。這個試驗尚未納入產品。指定例子的成對距離最大誤差仍約 9.54 mm；一項既有的實際髮片窄接縫回歸因原接縫不再出現而失敗，不能忽略或直接刪除該測試。
- 後續發現未平滑試驗會在正常 D 捲髮參數下產生約 171.9° 折返；新增的現行顯示回歸測試可抓到這個反例。加入轉向限制後，獨立試驗在該局部區間最大轉角約 45.0°，720 個抽樣髮片未檢出穿頭；但另一 D 捲髮案例首圈的最小 3D 主軸 RMS，Rest 約 9.07 mm、現行約 0.73 mm、試驗約 2.13 mm，仍明顯變扁。此數值是點雲形狀指標，不等同捲髮半徑。試驗轉向上限屬暫定工程參數，不是產品標準。
- 反射加限角的第二個隔離試驗，在上述 D 案例主軸 RMS 約 3.39 mm；720 個抽樣髮片未檢出穿頭，但 100 組長捲髮中有 5 組主軸相對 Rest 的誤差比現行更大。當中 C 束現行保留約 94.7% 的主軸 RMS，試驗只保留約 86.6%；原切線試驗在另一 D 束由約 94.2% 降至 52.1%。新增兩個已具立體感的現行案例回歸，避免以改善平均值犧牲這些例子；測試的 90% 界線僅保護兩個固定案例，不是所有髮型的產品標準。兩個試驗均未接入遊戲。
- 第三個方向框架試驗在 720 個抽樣髮片未檢出穿頭，但不能採用：近乎垂直頭皮的兩條輸入，髮尾相差僅 0.0002 mm，試驗輸出竟相差約 20.03 mm；另一個 D 捲髮髮尾的轉角，Rest 約 5.83°、現行顯示約 5.92°、試驗約 88.14°。已將這兩個現行方法通過、試驗失敗的反例加入回歸測試。試驗加大向外偏移雖可改善一個捲圈的立體量度，但畫面中直髮明顯向外翹起；不可以用改善數值代替視覺及其他驗收。
- 最小主軸 RMS 不足以單獨判斷捲圈保形：另一指定 D 束在 0.125–0.295 m 的取樣中，Rest 約 9.07 mm、方向框架試驗約 8.40 mm（約 92.6%）；但同一批點相對 Rest 的最大兩點距離變化仍約 27.44 mm，現行顯示約 58.57 mm。比較工具新增 `D-volume-blind-spot` 輸出；兩點距離可排除整體平移與旋轉，但不是正式剪後前綴 0.5 mm 驗收或通用視覺標準。
- 額外發現現行顯示層的局部重捲後段仍可變形：指定 C 案例中，未選後段的 Rest 兩點距離變化接近 0 mm，但現行顯示最大變化約 85.52 mm，方向框架試驗約 38.31 mm。這是重捲後未選後段的顯示形狀比較，不是剪後保留前綴的 0.5 mm 正式 Gate 2 測試；兩者均未達到可視後段形狀保持的目的。
- 新的隔離剛體旋轉試驗以不動前綴、對齊入向切線及掃描捲段方向保持後段兩點距離。六個固定例子的捲後尾段近乎剛體，但同一 C 束的 300 次局部重捲中，依整段後髮選角有 60 次改變角度或前綴偏差超過 0.5 mm，另有 7 次找不到安全角；最大抽樣前綴位移約 148.44 mm。改用固定 0.20 m 假想延續選角後，該 300 次抽樣未出現重選角或前綴超過 0.5 mm，最大約 0.1173 mm；但簡單碰撞回退造成 14 組有超過 100° 轉角、18 組有局部線段超過材料步長 2 倍，最大約 163.03°／3.85 倍。100°／2 倍是試驗紅旗而非產品驗收線；兩個試驗均不可接入遊戲。這些數字只涉及指定數值場景，不能代表完整畫面、所有髮型或裝置驗收。
- 可執行的隔離試驗放在 `Tools/experimental-tangent-routing.ts`，不被遊戲載入。以下命令比較現行與試驗路徑；720 個抽樣只覆蓋指定示範參數，亦不是完整渲染器、所有參數或裝置驗證：

  ```bash
  ./node_modules/.bin/esbuild Tools/compare-experimental-collision.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-compare-experiment.cjs
  node /tmp/hair-compare-experiment.cjs
  node /tmp/hair-compare-experiment.cjs --reflection
  node /tmp/hair-compare-experiment.cjs --frame
  node /tmp/hair-compare-experiment.cjs --frame --bias=0.5
  ./node_modules/.bin/esbuild Tools/experimental-rigid-curl-validation.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-rigid-validation.cjs
  node /tmp/hair-rigid-validation.cjs
  ```

- 後續需保留原窄接縫反例作獨立幾何測試，另驗證實際渲染、剪後保捲、增長、舊存檔、更多方向及參數，再量度 iPhone／iPad 效能；如無法安全保持原需求，須按總規格處理。

上述結果不證明全部參數安全、全部頭髮無穿模或裝置效能達標；正式程式目前仍使用原碰撞顯示層。
