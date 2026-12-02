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

- 簡單累積碰撞位移可改善此捲髮例子，但另一個直髮例子的顯示折線壓縮至約 251 mm，不能採用。
- 切線滑動概念在上述指定 C 捲髮例子保留約 399.61 mm 折線長；720 個局部捲／剪／增長抽樣沒有檢出穿頭。這個試驗尚未納入產品。指定例子的成對距離最大誤差仍約 9.54 mm；一項既有的實際髮片窄接縫回歸因原接縫不再出現而失敗，不能忽略或直接刪除該測試。
- 後續發現未平滑試驗會在正常 D 捲髮參數下產生約 171.9° 折返；新增的現行顯示回歸測試可抓到這個反例。加入轉向限制後，獨立試驗在該局部區間最大轉角約 45.0°，720 個抽樣髮片未檢出穿頭；但另一 D 捲髮案例首圈的最小 3D 主軸 RMS，Rest 約 9.07 mm、現行約 0.73 mm、試驗約 2.13 mm，仍明顯變扁。此數值是點雲形狀指標，不等同捲髮半徑。試驗轉向上限屬暫定工程參數，不是產品標準。
- 反射加限角的第二個隔離試驗，在上述 D 案例主軸 RMS 約 3.39 mm；720 個抽樣髮片未檢出穿頭，但 100 組長捲髮中有 5 組主軸相對 Rest 的誤差比現行更大。當中 C 束現行保留約 94.7% 的主軸 RMS，試驗只保留約 86.6%；原切線試驗在另一 D 束由約 94.2% 降至 52.1%。新增兩個已具立體感的現行案例回歸，避免以改善平均值犧牲這些例子；測試的 90% 界線僅保護兩個固定案例，不是所有髮型的產品標準。兩個試驗均未接入遊戲。
- 可執行的隔離試驗放在 `Tools/experimental-tangent-routing.ts`，不被遊戲載入。以下命令比較現行與試驗路徑；720 個抽樣只覆蓋指定示範參數，亦不是完整渲染器、所有參數或裝置驗證：

  ```bash
  ./node_modules/.bin/esbuild Tools/compare-experimental-collision.ts --bundle --platform=node --format=cjs --outfile=/tmp/hair-compare-experiment.cjs
  node /tmp/hair-compare-experiment.cjs
  node /tmp/hair-compare-experiment.cjs --reflection
  ```

- 後續需保留原窄接縫反例作獨立幾何測試，另驗證實際渲染、剪後保捲、增長、舊存檔、更多方向及參數，再量度 iPhone／iPad 效能；如無法安全保持原需求，須按總規格處理。

上述結果不證明全部參數安全、全部頭髮無穿模或裝置效能達標；正式程式目前仍使用原碰撞顯示層。
