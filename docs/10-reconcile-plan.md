# 10 — 信用卡自動對帳計畫（2026-12-08）

> 取代 v1.10.0「依銀行帳單金額反推延後」（`src/lib/deferMatch.js`）。
> 舊做法只拿總額差 `App − 銀行` 去湊組合；只要有漏記，差額就被抵銷，結果必錯。

## 1. 問題與根因

- 總額是一個數字，分不開「延後（App 有、銀行沒收）」與「漏記（銀行有、App 沒有）」兩股相反的差異。
- 也不能用日期切：記帳日 ≠ 店家請款日，且各店家請款延遲不同（A：「我記帳日不一定是店家向銀行請款的日期」）。
- 唯一可靠的資訊是**銀行帳單的逐筆明細**，逐筆配對即可同時找出延後與漏記。

## 2. 定案決策

| # | 決策 | 來源 |
|---|---|---|
| D1 | 不採日期切點 | A「我一定不接受用日期切」 |
| D2 | 要自動對帳 | A「我想要做自動對帳」 |
| D3 | 明細來源：銀行 App 截圖 | B「銀行 App 截圖」 |
| D4 | 3 張以上信用卡，走通用截圖辨識，不逐家寫格式解析 | B「3 張以上」 |
| D5 | 配對結果先顯示、使用者確認後才套用 | B「先看結果再確認 (Recommended)」 |
| D6 | 辨識走 Cloud Function 呼叫 OpenAI vision（沿用 `OPENAI_API_KEY` 與 `requireOwner`） | C 模型判斷 |
| D7 | 截圖不存檔，只在 callable 請求中傳遞，辨識完即丟 | C 模型判斷 |
| D8 | 配對規則：金額完全相同、銀行「消費日」與 App `tradeDate` 相差 ≤ 3 天；多筆候選取日期最近，平手再比商家名相似度 | C 模型判斷 |
| D9 | 刪除 `deferMatch.js` 與 `MatchResult`，手動勾選延後保留（單筆左滑入口不變） | C 模型判斷 |
| D10 | R1–R3 一次做完再交付測試 | A「你一次做完，我直接測」 |
| D11 | 「只有銀行有」改為對帳畫面內直接補記（分類「未分類」、備註「對帳補記」、商家＝銀行描述），不跳記帳頁——跳頁會丟失對帳畫面的狀態 | C 模型判斷（取代 §3 原寫的「開記帳頁預填」） |
| D12 | 長截圖不按長邊縮（字會糊），改限寬 1200px、每 2000px 切一段（上下重疊 80px），上限 12 段 | C 模型判斷（取代 §5 原預設「最多 6 張」） |

## 3. 配對口徑

App 側候選：
- 該期 `period.charges`（本期帳單內的消費）
- 該期結帳日以前消費、但已被延後到之後的（`deferredCharges`）——銀行這期可能已經收了

銀行側：截圖辨識出的明細列 `{ txDate, postDate?, amount, desc }`，退款為負數。

三組結果與確認後的動作：

| 組別 | 意義 | 確認後動作 |
|---|---|---|
| 對上 | 兩邊都有 | App 那筆若目前是延後狀態 → 入帳日改回本期（取消延後）；否則不動 |
| 只有 App 有 | 銀行還沒收 | 入帳日改為該期結帳日隔天（延後） |
| 只有銀行有 | 漏記 | 列出，每筆一顆「補記」→ 開記帳頁預填卡片、金額、日期、備註＝銀行描述 |

外幣消費、分期等金額對不上的，會落在「只有 App」與「只有銀行」各一筆；UI 提供手動把兩筆配成一對。

## 4. 階段

| 階段 | 內容 | 驗收 | 狀態 |
|---|---|---|---|
| R1 | 純函式 `src/lib/reconcile.js`＋`node:test` 測試（不加依賴） | 測試涵蓋：完全對上、漏記、延後、漏記與延後同時發生且金額相近、同金額多筆、退款、已延後項被銀行收走 | 2026-12-08 完成，`npm test` 11/11 通過 |
| R2 | Cloud Function `extractCardStatement`（vision，回結構化明細）＋前端截圖壓縮 `src/lib/imageCompress.js` | 用你 3 家銀行的真實截圖各一張，辨識筆數與金額全對 | 2026-12-08 已實作並部署該函式，**待使用者實測** |
| R3 | 卡片頁「自動對帳」畫面 `src/components/card/ReconcileSheet.jsx`：上傳截圖 → 三組結果 → 手動配對／拆開 → 確認套用（D11 內嵌補記）；移除 DeferSheet 的帳單金額反推 | 本機 dev server 用 R2 的截圖走完整流程 | 2026-12-08 已實作，**待使用者實測**（Browser pane 未登入，模型無法帶資料驗證） |
| R4 | 部署 functions＋前端、真機實測一期帳單 | 你在手機上對完一張卡的一期帳單 | 未開始 |

## 5. 待裁（附預設，未回覆即照預設）

- 配對日期容忍天數：預設 ±3 天。
- 辨識用模型：預設 `gpt-5-mini`（發票分類用的 nano 對截圖表格可能不夠準），另立常數 `OPENAI_VISION_MODEL`。
- 一次可上傳截圖數：預設最多 6 張（明細長要捲好幾頁）。

## 6. 各階段開場 prompt

### R1
```
AtomCoins 信用卡自動對帳 R1。先讀 docs/10-reconcile-plan.md §2–§4。
在 src/lib/reconcile.js 寫純函式 reconcile(appCharges, bankLines, opts)，回 { matched, appOnly, bankOnly }，
口徑照 §3 與 D8；不可 import 有 firebase 相依的檔。用 node:test 寫 src/lib/reconcile.test.js，
涵蓋 §4 R1 驗收列的全部情境，並在 package.json 加 "test": "node --test src/lib/"。
做完跑測試與 lint，交付測試輸出，停下等確認。
```

### R2
```
AtomCoins 信用卡自動對帳 R2。先讀 docs/10-reconcile-plan.md 與 functions/index.js 的 suggestInvoiceCategories。
新增 onCall extractCardStatement：requireOwner、收 base64 圖片陣列、OpenAI vision＋json_schema 回
[{ txDate, postDate, amount, desc }]，模型常數 OPENAI_VISION_MODEL。前端寫截圖壓縮（長邊 1600px JPEG）。
圖片不落地（D7）。交付本機 emulator 或部署後的測試方式，等使用者用真實截圖驗收。
```

### R3
```
AtomCoins 信用卡自動對帳 R3。先讀 docs/10-reconcile-plan.md、src/pages/CardDetailPage.jsx 的 DeferSheet、
src/pages/AddTransactionPage.jsx。新增自動對帳畫面（§3 三組＋手動配對＋確認套用），記帳頁支援
?accountId=&amount=&note= 預填，刪除 deferMatch.js 與 MatchResult（D9）。起 dev server 用 Browser pane 驗證，停下等確認。
```

### R4
```
AtomCoins 信用卡自動對帳 R4。先讀 docs/10-reconcile-plan.md 與 CHANGELOG.md。
跑 judgment §7 部署前兩道閘，部署 functions 與前端，交付真機驗收清單。
```
