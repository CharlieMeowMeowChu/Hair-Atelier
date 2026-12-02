# Phase 1–2 修正組合驗證

2026-12-02，從 `phase0/environment-readiness` 的 `0009d57` 組合以下獨立草稿 PR，供後續審閱及集中裝置測試：

- PR #2：`07574da`，快速捲髮放開位置。
- PR #3：`ac41ce1`，暫時讀取失敗後的空存檔恢復。
- PR #4：`35f360a`，一般存檔開啟阻塞保護。
- PR #5：`4f46f10`，備份及還原記錄開啟阻塞保護（建基於 PR #4）。

PR #2 與 #3 各自更新了同一段驗證紀錄；本分支保留兩項修正的紀錄，程式碼沒有衝突。此分支不代表上述 PR 或原本的 phase0 分支已合併。

## 驗證

在隔離工作目錄，以 Node 24.22.3 執行；專案鎖定 Node 24.19.0：

- `npm run check`：181 項單元測試、Service Worker、PWA、TypeScript、正式建置及下載量預算通過。
- `npm run check:curl-suffix`：快速捲髮、輕觸及取消、保留髮束後段、Undo／Redo 與重載通過。
- `npm run check:empty-storage-recovery`：空存檔恢復、未儲存操作及歷史、取消和跨頁保護通過。
- `npm run check:blocked-storage`：隔離 Chromium 真正排隊阻塞、保留原資料、重試及遲到連線處理通過。
- `npm run check:blocked-backup`：隔離 Chromium 的備份／還原開啟阻塞、重試及遲到連線處理通過。

以上均屬桌面自動化測試；人工操作、iPhone 16 Pro Max 及 iPad A16 Safari 真機、效能及 Gate 2 均未驗收。IndexedDB 開啟後的交易等待不在新增超時範圍內。
