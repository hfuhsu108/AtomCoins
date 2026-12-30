# 09 — 功能擴充計畫（2026-07-20）

> 來源：與 MOZE 功能比對後選定 7 個功能（2026-07-20 拍板）。本檔為**權威規格**，供後續（opus / sonnet 等級模型）逐批次實作。
> 每批次含：規格、涉及檔案、驗證方式、自包含開場 prompt。實作時**先讀本檔該批次全文＋列出的參考章節**，先列子步驟經確認再動手。
> 已拍板決策（AskUserQuestion，2026-07-20）：推播後端用 **Cloud Functions（升級 Blaze）**；主力手機 **Android**；每日記帳提醒採**「當日沒記帳才提醒」**；本計畫落檔 docs/09。

## 0. 進度追蹤表

| 批次 | 內容 | 規模 | 相依 | 狀態 |
|---|---|---|---|---|
| 1 | 搜尋篩選（＋6a 淨資產每日快照先行） | M | — | ✅ 完成（2026-07-21，驗收通過） |
| 2 | 範本（快速記帳） | M | — | ✅ 完成（2026-07-21，驗收通過） |
| 3 | 商家欄位＋別名＋商家排行 | M | — | ✅ 完成（2026-07-21，驗收通過） |
| 4 | 年度報表（月／年視角切換） | M | — | ✅ 完成（2026-07-21，驗收通過） |
| 5 | 日曆檢視＋年度消費熱力圖 | M | 批次 4（熱力圖掛年視角） | ✅ 完成（2026-07-21，驗收通過） |
| 6 | 淨資產趨勢圖 UI | S | 6a 快照已上線且累積數日 | ✅ 完成（2026-07-21，驗收通過；趨勢資料自快照啟用日累積） |
| 7 | Web Push 推播（Cloud Functions） | L | 批次 3（通知文案用商家別名，弱相依） | ✅ 完成，**2026-07-25 真機驗收通過**（v1.1.1；上線踩坑見批次 7「部署與真機驗收」） |

**建議順序**：1 → 2 → 3 → 4 → 5 → 6 → 7。**6a（快照寫入）併入批次 1 先上線**——趨勢圖資料自快照啟用日起累積，越早上線批次 6 可看的資料越多。

## 1. 全批次共用注意事項

- **口徑鐵律**（docs/02、CLAUDE.md 三大核心觀念）：報表一律對**拆帳列**聚合；只有 expense/income 進收支統計＋轉帳手續費計入支出；餘額用 postingDate、收支歸月用 tradeDate。新增任何統計都不得偏離。
- **新增 collection 的固定動作**：`src/db/DataProvider.jsx` 的 `COLLECTIONS` 陣列加名稱（備份匯出 `useAllCollections` 由它驅動，加了即自動納入 JSON 備份）；`firestore.rules` 是 `users/{uid}/**` 全開，**免改**。
- **repo.js 慣例**：新 entity 一律走 `buildRecord`＋`createDoc`/`patchDoc`（自動 id、戳記、`stripUndefined`），元件不直接碰 Firestore 寫入 API。
- **UI 慣例**：Font Awesome 6（禁手寫 svg icon；**資料視覺化圖形例外**——熱力圖、折線圖可用 div grid / SVG）；金額千分位＋語意色 token；卡片樣式抄現有 `bg-surface border border-line rounded-card shadow-card`；深色模式靠既有 CSS token，不寫死色碼。
- **純函式進 `src/lib/`**（好測、供 Cloud Functions 複製共用），元件只做組裝。
- **每批次完成時**：更新本檔進度表；schema 有變動則回寫 docs/01；不自行 commit / bump 版號，交付驗證步驟後停下等使用者實測。
- **dev server**：起服務前先確認沒有舊的在跑（全域 CLAUDE.md §11）。

---

## 批次 1 — 搜尋篩選（＋6a 快照先行）

### 規格

明細頁（帳本 tab）加全域搜尋：**跨月、不受當前月份限制**，純 client-side filter（DataProvider 已整包在記憶體，個人資料量無壓力）。

- **入口**：明細頁 header 在遮金額按鈕旁加放大鏡按鈕（`faMagnifyingGlass`）。點擊進入搜尋模式：月份摘要卡與月導航隱藏，改顯示搜尋列＋篩選 chips＋結果列表；再點 ✕ 退出還原。
- **條件**（全部 AND 組合）：
  - 關鍵字：比對 `note`、`merchant`（批次 3 後才有此欄，先寫上不影響）、拆帳列分類名、counterparty 名；金額輸入純數字時額外比對交易金額（splits 合計或 amount）精確相等。
  - 類型 chips：支出／收入／轉帳／應收／應付（多選）。
  - 分類：沿用 `CategoryPicker`，選母分類含其子分類。
  - 帳戶：沿用 `AccountPicker`（比對 accountId／fromAccountId／toAccountId）。
  - 日期區間快捷 chips：本月／近 3 月／今年／全部（預設全部），另提供自訂起訖（兩個 `<input type="date">`，比對 tradeDate）。
  - 金額範圍：min／max 兩欄（比對交易總額）。
- **結果**：沿用現有「日期分組＋TransactionRow」列表（新到舊）；頂部顯示合計列：`N 筆・支出 $X・收入 $Y`。點列開編輯（同現有 `navigate('/add?id=')`）。結果超過 200 筆只渲染前 200＋「共 N 筆，請縮小條件」提示（防萬筆級卡頓）。
- **邏輯落點**：`src/lib/search.js` 純函式 `filterTransactions(txns, criteria, lookups)`；criteria 形狀 `{ keyword, types:[], categoryId, accountId, dateFrom, dateTo, amountMin, amountMax }`。UI 元件 `src/components/transaction/SearchPanel.jsx`，由 TransactionsPage 帳本 tab 條件渲染。

### 6a — 淨資產每日快照（併入本批次先上線）

- 新 collection `netWorthSnapshots`：docId＝`YYYY-MM-DD`，欄位 `{ date, total, holdingsValue, createdAt }`（total＝netWorth 全口徑，holdingsValue＝持股市值；現金部分可由差值推得，不另存）。
- 先把 HomePage 現有的 netWorth 計算（`computeHoldings`＋`netWorth`，含 stockTxns／pendingStockNet 口徑）抽成 `src/hooks/useNetWorth.js`，HomePage 改用之——**快照與首頁顯示必須同一口徑**，不得複製兩份算式。
- 新 hook `src/hooks/useDailySnapshot.js`，掛在 `AppLayout`：登入且資料就緒（判定：settings 單例已載入）且 `netWorthSnapshots` 無今日 doc → `setDoc` 寫入。模組級防重入（仿 DataProvider 的 `startupRanFor` 模式），同日重複寫入是冪等覆寫、無害但要避免每次 render 觸發。
- `COLLECTIONS` 加 `'netWorthSnapshots'`。UI 本批次不做（批次 6）。

### 驗證

- 搜尋：關鍵字、各條件單獨與組合、跨月結果正確；空結果提示；退出還原月視圖。
- 快照：登入後 Firestore 出現當日 doc，數值與首頁淨資產一致；重整不重複寫（doc updatedAt 不變）。

### 開場 prompt（自包含，可直接貼用）

```
請實作 AtomCoins 批次 1（搜尋篩選＋淨資產每日快照）。權威規格：docs/09-features-plan.md「批次 1」全節，先讀完。
參考：CLAUDE.md 三大核心觀念；src/pages/TransactionsPage.jsx（現有列表與日分組）；src/pages/HomePage.jsx（netWorth 計算，需抽成 useNetWorth hook）；src/db/DataProvider.jsx（COLLECTIONS 與資料就緒判定）；src/db/repo.js（寫入慣例）；src/lib/engine.js（netWorth／computeHoldings 口徑）。
注意：搜尋為純 client-side filter，邏輯放 src/lib/search.js 純函式；快照與首頁淨資產必須同一口徑（抽 hook 共用，不複製算式）；新 collection 記得加進 COLLECTIONS。
請先列出子步驟計畫等我確認再動手；完成後更新 docs/09 進度表、回寫 docs/01 schema（netWorthSnapshots），交付驗證步驟後停下。
```

---

## 批次 2 — 範本（快速記帳）

### 規格

- **Template entity**（docs/01 §3.12 已預留）：`{ id, name, payload, sortOrder, createdAt, updatedAt }`。`payload`＝可還原表單的交易欄位子集（type、accountId／fromAccountId／toAccountId、splits `[{categoryId, amount}]`、amount、fee、note、merchant、counterpartyId），**不含** id／日期／戳記。`sortOrder` 用建立時間序即可，不做拖曳。
- **建立入口**：TransactionForm 進階區加「存為範本」按鈕 → 彈輸入名稱（沿用 Sheet 慣例）→ 以目前表單狀態組 payload 存入。**限制**：股票、分期、週期、含代墊拆帳（advanceCounterpartyId 有值）的表單不可存範本，按鈕 disabled＋說明文字。
- **套用入口**：記帳頁（AddTransactionPage）在類型列下方顯示範本 chips 橫向捲動列（有範本才顯示）；點擊 → 以 payload 重建表單 state（新函式 `stateFromTemplate(template)`，寫法仿 `stateFromTx`：日期一律今天、金額空值代表不預填；**2026-12-30 起日期改為沿用表單上的日期**，見 `01-schema.md §3.12`）。已進入編輯（initialTx）或歸帳（initialInvoice）模式不顯示。
- **payload 剝殼邏輯**沿用 `src/lib/recurring.js` 的 `occurrenceFromRule` 同款做法（剝 id／createdAt／updatedAt）。
- **管理**：SettingsPage 加「範本」區塊：清單（名稱＋摘要）、改名、刪除（刪除走 `useConfirm`）。
- **repo.js**：`createTemplate` / `updateTemplate` / `deleteTemplate`；`COLLECTIONS` 加 `'templates'`。

### 驗證

存範本（各類型）→ chips 出現 → 點擊帶入正確欄位（日期為今天）→ 正常送出；受限類型按鈕 disabled；改名／刪除生效；備份 JSON 含 templates。

### 開場 prompt

```
請實作 AtomCoins 批次 2（交易範本）。權威規格：docs/09-features-plan.md「批次 2」全節，先讀完。
參考：src/components/transaction/TransactionForm.jsx 的 stateFromTx／stateFromInvoice（59-111 行，範本重建 state 仿此）與 buildList；src/lib/recurring.js occurrenceFromRule（payload 剝殼先例）；src/pages/AddTransactionPage.jsx（chips 掛載點）；src/db/repo.js 寫入慣例；docs/01 §3.12（Template 預留欄位）。
注意：股票／分期／週期／代墊拆帳不可存範本；日期一律套用當天；COLLECTIONS 加 'templates'。
請先列出子步驟計畫等我確認再動手；完成後更新 docs/09 進度表、回寫 docs/01，交付驗證步驟後停下。
```

---

## 批次 3 — 商家欄位＋別名＋商家排行

### 規格

**目標**：交易帶「商家」維度；載具發票的冗長公司名（例：統一超商股份有限公司澎湖縣第xx分公司）可設別名（例：7-11 xx店）；報表出商家排行。

- **Transaction 加欄位** `merchant?: string`（交易層，不入拆帳列；expense／income 適用）。
- **TransactionForm**：進階區加「商家」列（RowButton → 文字輸入），輸入時下拉建議（來源：既有交易 merchant 去重＋全部別名 alias，前綴／包含比對，最多 8 筆）。
- **MerchantAlias entity**（新 collection `merchantAliases`）：`{ id, match, alias, createdAt, updatedAt }`。
  - 解析規則：`resolveMerchant(raw, aliases)`（放 `src/lib/merchant.js`）——raw 空回 null；取 `raw.includes(match)` 命中者中 **match 最長**的一條回其 alias；無命中回 raw。contains 比對讓「統一超商股份有限公司」一條規則吃下所有分公司；要對特定分公司給店名時，設更長的 match（如「澎湖縣第xx分公司」）自然勝出。
- **歸帳流程變更**：`stateFromInvoice` 改為 `merchant = resolveMerchant(invoice.merchant, aliases)`、`note` 不再帶商家名（原始名永遠保留在 invoice.merchant，別名只影響顯示與交易欄位）。發票列（InvoiceRow）與歸帳表單顯示別名後名稱。
- **別名設定入口**：① SettingsPage「商家別名」管理區（列表＋新增＋編輯＋刪除，兩欄：比對字串／顯示名稱）；② 歸帳表單商家列旁「設別名」快捷（開同一編輯 Sheet，match 預填發票原始商家名，使用者通常會手動刪短）。
- **商家排行報表**：FlowReport（月視角）加「商家排行」卡：對當月 `kind` 交易依商家聚合 top 10（金額＋筆數），無商家者不列。**舊資料相容**：聚合時商家取 `tx.merchant ?? invoiceById[tx.invoiceId]?.merchant`，再過 `resolveMerchant`——歷史歸帳交易免遷移即納入統計。聚合函式 `merchantStats(txns, invoices, aliases, kind, {from, to})` 放 `src/lib/merchant.js`（做成日期區間版，批次 4 年視角直接重用）。
- **backup.js**：交易 CSV 匯出加 `merchant` 欄；JSON 隨 COLLECTIONS 自動涵蓋 `merchantAliases`。
- **TransactionRow**：有 merchant 時副標顯示商家（實作前先讀該檔現有副標邏輯，商家優先於 note、二者並存時「商家・note」）。

### 驗證

設別名「統一超商股份有限公司→7-11」後：發票列顯示 7-11；歸帳帶入 merchant=7-11；商家排行聚合正確（含歷史歸帳交易 fallback）；更長 match 勝出；CSV 有 merchant 欄。

### 開場 prompt

```
請實作 AtomCoins 批次 3（商家欄位＋別名＋商家排行）。權威規格：docs/09-features-plan.md「批次 3」全節，先讀完。
參考：src/components/transaction/TransactionForm.jsx stateFromInvoice（92-111 行，歸帳帶入點）；src/components/invoice/InvoiceRow.jsx（顯示別名）；src/components/report/FlowReport.jsx（排行卡掛載）；src/lib/engine.js monthlyCategoryStats（聚合寫法先例）；src/lib/backup.js（CSV 欄位）；src/db/repo.js。
注意：invoice.merchant 原始名永不改寫，別名只影響顯示層與交易 merchant 欄位；商家統計要做 tx.merchant ?? 發票 merchant 的 fallback（舊資料免遷移）；聚合函式做成日期區間版供批次 4 重用；COLLECTIONS 加 'merchantAliases'。
請先列出子步驟計畫等我確認再動手；完成後更新 docs/09 進度表、回寫 docs/01（Transaction.merchant 與 MerchantAlias），交付驗證步驟後停下。
```

---

## 批次 4 — 年度報表（月／年視角）

### 規格

- **engine.js 泛化**（保持純函式、口徑不變）：
  - `categoryStatsRange(txns, categories, kind, from, to)`：把 `monthlyCategoryStats` 的月前綴比對泛化成 `from ≤ tradeDate ≤ to`；原函式改為呼叫 range 版的薄包裝（保留簽名，呼叫端不動）。
  - `yearlySummary(txns, year)`：12 個月 `monthlySummary` 加總（income／expense／balance）。
- **FlowReport 加視角切換**：月導航列旁加「月／年」segment（state `view: 'month' | 'year'`）。年視角：
  - 年份導航（◀ 2026 年 ▶，禁未來）。
  - 統計摘要卡：本年支出/收入總額＋較去年 chip（沿用 ChangeChip）＋月均／筆數／分類數。
  - 12 個月收支柱狀圖（`monthlyTrend(txns, year, 12, 12)` 該年 1-12 月；沿用現有 Bar 元件，label 1月…12月）。
  - 分類 donut＋排名：`categoryStatsRange` 全年（沿用現有 donut／RankRow，top 6＋其他規則不變）。
  - 商家排行卡：重用批次 3 的 `merchantStats` 帶全年區間。
- 月視角維持現狀零變動。自訂起訖區間報表**列為保留**（本批次不做，未來需要再議）。

### 驗證

年視角各卡與「該年 12 個月月視角手動加總」一致（抽 1-2 個月核對）；轉帳手續費計入年支出；跨年導航正確；月視角無回歸。

### 開場 prompt

```
請實作 AtomCoins 批次 4（年度報表）。權威規格：docs/09-features-plan.md「批次 4」全節，先讀完。
參考：src/components/report/FlowReport.jsx（全檔——年視角完全沿用其卡片、donut、RankRow、Bar、ChangeChip 元件）；src/lib/engine.js monthlyCategoryStats／monthlySummary／monthlyTrend（泛化對象，口徑鐵律：拆帳列聚合＋轉帳手續費計入支出＋tradeDate 歸期）。
注意：monthlyCategoryStats 泛化後保留原簽名做薄包裝，月視角呼叫端不動；禁止未來年導航；商家排行重用批次 3 的 merchantStats。
請先列出子步驟計畫等我確認再動手；完成後更新 docs/09 進度表，交付驗證步驟後停下。
```

---

## 批次 5 — 日曆檢視＋年度消費熱力圖

### 規格

**日曆檢視**（明細頁帳本 tab）：

- 月份摘要卡右側加「列表／日曆」切換按鈕（`faList` / `faCalendarDays`，state 記憶於當次瀏覽即可）。
- 月曆網格：7 欄（週日起始，表頭沿用 `date.js` 的 WEEKDAYS 日～六）、5-6 列；每格：日數字＋當日支出金額（有支出才顯示，`text-expense` 小字；有收入另加一顆 `bg-income` 小圓點）。金額 ≥ 10000 縮寫為 `x.x萬`，否則千分位整數（縮寫函式放 `src/lib/format.js`）。非當月格留空；今日格框線高亮。
- 點日期 → 該格高亮，網格下方列該日交易（沿用 TransactionRow，點列開編輯）；預設選今日（非當月則不選）。
- 日聚合直接重用 TransactionsPage 現有 `days` useMemo 的資料（依 tradeDate 分組＋dayIn/dayOut），不另寫聚合。

**年度消費熱力圖**（報表頁年視角，掛在批次 4 的年報表卡之後）：

- GitHub 風格：週為欄（該年約 53 欄）× 7 列（日～六），cell 約 10px 方格、圓角 2px；容器 `overflow-x-auto` 橫向捲動，頂部月份刻度（1月…12月對齊該月第一週欄）。
- 資料：全年每日支出合計（拆帳列口徑＋轉帳手續費，聚合函式 `dailyExpenseTotals(txns, year)` 放 `src/lib/engine.js`）。
- 色階 5 級：0＝`var(--color-surface-alt)`；非零日金額按該年非零值的四分位數分 4 級，用 `color-mix(in srgb, var(--color-expense) N%, transparent)`，N＝25／45／70／100（深色模式由 token 自動適配，不寫死色碼）。
- 點格 → 熱力圖下方 caption 顯示「M/D 週X・支出 $N」（手機無 hover，用點擊）。
- 未來日期格不上色（淡於 0 級或不渲染）。用 div CSS grid 實作（資料視覺化屬 svg 禁令的例外，但 div grid 更簡單）。

### 驗證

日曆各日金額與列表日合計一致；跨月切換、點日列表正確；熱力圖級距合理（抽 2-3 日核對金額）、橫捲順暢、深淺主題皆可讀；iPad／桌面 RWD 不破版。

### 開場 prompt

```
請實作 AtomCoins 批次 5（日曆檢視＋年度消費熱力圖）。權威規格：docs/09-features-plan.md「批次 5」全節，先讀完。
參考：src/pages/TransactionsPage.jsx（days 聚合直接重用；切換按鈕掛載點）；src/components/report/FlowReport.jsx 年視角（批次 4 產物，熱力圖掛此）；src/lib/date.js（WEEKDAYS／daysInMonth 等工具）；src/lib/engine.js（日聚合口徑：拆帳列＋轉帳手續費）。
注意：熱力圖與日曆均用 div grid，顏色一律 CSS token＋color-mix（不寫死色碼，深色模式才能自動適配）；金額縮寫函式放 format.js；未來日期不上色。
請先列出子步驟計畫等我確認再動手；完成後更新 docs/09 進度表，交付驗證步驟後停下。
```

---

## 批次 6 — 淨資產趨勢圖 UI

### 規格

前提：6a（批次 1）已上線並累積若干天快照。

- **ReportsPage TABS 加「資產」**（flow／invest／assets）。
- 內容：
  - 目前淨資產大字（重用 `useNetWorth`，即時值）＋所選區間變化額與 %（區間首筆快照 vs 即時值）。
  - 折線／面積圖：X＝日期、Y＝快照 total；區間 chips：30 天／90 天／1 年／全部。SVG polyline＋漸層面積（資料視覺化例外；viewBox 響應寬度），線色 `var(--color-brand)`。缺日（沒開 App 的天）不補值，點間直連。Y 軸取區間 min/max 加 8% padding，標 2-3 條水平刻度線＋金額標籤。
  - 點擊/拖曳圖面 → 顯示最近資料點的日期＋金額 caption（手機無 hover）。
  - 快照 < 2 筆：空狀態「淨資產快照自啟用日起每日累積，累積數日後可見趨勢」。
- **歷史不回補**：現金部分雖可用 `netWorth(asOf)` 回算，但持股市值缺歷史股價（stockPrices 只存最新，Stage 4 已知限制），回補會產生誤導性混合口徑——明確不做。

### 驗證

快照數 0／1／多筆三種狀態；區間切換；趨勢值與 Firestore 快照原始值抽查一致；深淺主題；桌面 RWD。

### 開場 prompt

```
請實作 AtomCoins 批次 6（淨資產趨勢圖）。權威規格：docs/09-features-plan.md「批次 6」全節，先讀完。
參考：src/pages/ReportsPage.jsx（TABS 結構與卡片樣式）；src/hooks/useNetWorth.js 與 netWorthSnapshots collection（批次 1 產物）；src/lib/format.js。
注意：SVG 折線屬資料視覺化例外可手寫；顏色用 CSS token；缺日不補值；不回補歷史（原因見規格）。
請先列出子步驟計畫等我確認再動手；完成後更新 docs/09 進度表，交付驗證步驟後停下。
```

---

## 批次 7 — Web Push 推播（Cloud Functions）

### 架構（沿用 CoTravel 驗證過的路線，後端換 Firebase 元件）

CoTravel 做法（已調查，2026-07-20）：自建 **VAPID Web Push**（`web-push` 套件＋`PushManager`，非 FCM）；SW 以 workbox `importScripts` 掛 `public/push-handler.js`（push→showNotification、notificationclick→openWindow）；訂閱存 DB；後端排程掃描到期項目發送。AtomCoins 對應替換：

| CoTravel | AtomCoins |
|---|---|
| Supabase pg_cron＋Edge Function | **Cloud Functions v2 scheduled**（`onSchedule`，需 Blaze 方案——已拍板） |
| Postgres `push_subscriptions` 表 | Firestore `users/{uid}/pushSubscriptions/{id}` |
| Edge Function 用 service_role key | firebase-admin（Functions 內建預設憑證，**不需下載 SA 金鑰**，不觸組織政策） |
| VAPID 私鑰放 Edge secret | `firebase functions:secrets:set VAPID_PRIVATE_KEY`（Secret Manager） |

VAPID 公鑰＝公開值，寫死前端（同 GAS proxy 先例，CLAUDE.md 機密分層）；私鑰只進 Secret Manager，**絕不進 repo**。金鑰產生：`npx web-push generate-vapid-keys`（產生與貼 Secret 的步驟指引使用者本人操作）。

### 推播情境總表（發送端邏輯全在 Functions）

| # | 情境 | 觸發 | 條件（重用 src/lib 純函式） | 去重 |
|---|---|---|---|---|
| A | 每日記帳提醒 | 排程 21:00 | 當日 tradeDate 無任何 transactions 才推「今天還沒記帳」 | 天然（日一次） |
| B | 新發票待歸帳 | Firestore trigger：`users/{uid}/meta/scraperStatus` 寫入 | 本次新增張數 > 0 → 推「N 張新發票待歸帳」 | 以 scraperStatus 寫入為準 |
| C | 信用卡繳費 | 排程 09:00 | `dueCardPayments` 口徑；**D-7、D-1、逾期日**各推一次，直到 isPaid | pushLog：`card|{accountId}|{periodEnd}|{stage}` |
| D | 交割缺口 | 排程 09:00 | `settlementShortfalls`；有缺口**每日推**直到補足（高嚴重度） | 天然（日一次掃描） |
| E | 週期 reminder 待確認 | 排程 09:00 | `dueReminders` 口徑（nextDate ≤ 今天的 reminder 規則），每日推直到處理 | 天然 |
| F | 週期自動扣款預告 | 排程 09:00 | immediate/deferred 規則 nextDate＝明天 → 「明天將自動入帳：{note} $N」 | pushLog：`recur|{ruleId}|{nextDate}` |
| G | 爬蟲停擺告警（選配） | 排程 09:00 | scraperStatus.lastRunAt（欄位名以爬蟲實寫為準）距今 > 48h | pushLog：3 天一次 |

- 排程兩支：`morningDigest`（`0 9 * * *`，Asia/Taipei；C＋D＋E＋F＋G 彙總，同類合併成一則、最多數則）、`eveningNudge`（`0 21 * * *`；A）。timeZone 參數必填 `'Asia/Taipei'`。
- 情境 B 前置：**爬蟲需在 scraperStatus 補寫「本次新增張數」欄位**（如 `newCount`）——scraper 在 repo 外 `CLAUDE工作區\atomcoins-scraper\`，實作時先讀該專案確認 scraperStatus 實際欄位，補欄位屬小改；若暫不改爬蟲，B 退為 morningDigest 掃 `invoices` 中 `status='inbox'` 且 createdAt 在 24h 內的張數（日一次、非即時）。
- 去重紀錄：`users/{uid}/meta/pushLog` 單文件 map `{ [dedupeKey]: sentAtISO }`，發送前查、發送後寫；key 規則見表。
- 每情境開關存 settings 文件 `pushPrefs: { daily, invoice, card, settlement, recurring, scraperHealth }`（預設前五 true、G false），Functions 發送前逐情境檢查。
- 通知 payload：`{ title, body, url, tag }`；url 深連結（hash 路由）：發票→`#/transactions?tab=invoice`、信用卡→`#/cards/{id}`（以實際路由為準，實作時查 App.jsx）、其他→`#/`。同 tag 覆蓋舊通知。
- 發送失敗 410/404 → 從 pushSubscriptions 刪除該失效訂閱（fail loud 記 log，不吞其他錯誤）。

### 工程結構

- `firebase init functions`（專案根尚無 firebase.json——會一併建立；語言 JavaScript、Node 20、ESM）。順帶把 `firestore.rules` 納入 firebase.json 的 rules 部署（今後 `firebase deploy --only firestore:rules`，取代手動貼 console——貼上未發布是 M0 已踩的坑）。
- `functions/` 相依：`firebase-admin`、`firebase-functions`、`web-push`。
- **共用純函式**：`functions/predeploy` script 把 `src/lib/{engine,date,notifications,recurring}.js` 複製到 `functions/shared/`（recurring 只用得到 `dueReminders`，其 import 有 firebase 相依——複製前確認：只搬純函式部分，必要時把 `dueReminders` 移到 notifications.js 再共用）。禁止手抄第二份口徑。
- Functions 掃描對象：`users` collection 下所有 uid（單人使用＝1 個，仍寫成通用迴圈）。
- 費用護欄：Blaze 升級後於 GCP 設**預算告警**（如 NT$100）；本用量（每日 2 排程＋1 trigger）遠低於免費額度。升級與預算設定指引使用者本人在 console 操作。

### 前端

- `public/push-handler.js`：照 CoTravel 模式——`push` 事件 `showNotification(title, { body, icon: 'pwa-192x192.png', data: { url }, tag })`；`notificationclick` → 已開視窗 focus＋導航，否則 `openWindow(url)`。
- `vite.config.js` VitePWA 加 `workbox: { importScripts: ['push-handler.js'] }`。
- `src/lib/push.js`：`isPushSupported()`／`getSubscriptionState()`／`subscribeToPush()`（`reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`，訂閱寫入 `pushSubscriptions`：`{ id, endpoint, keys: { p256dh, auth }, userAgent, createdAt }`，寫入前以 endpoint 查重 upsert）／`unsubscribe()`（退訂＋刪 doc）。SW registration 從 PwaProvider 的 regRef 取得（需把 reg 暴露進 context）。
- SettingsPage「推播通知」區塊：總開關（訂閱本裝置，**必須在點擊 handler 內呼叫**——權限請求需 user gesture）＋六情境開關（寫 settings.pushPrefs）＋「發送測試通知」按鈕（callable function `sendTestPush`，驗證全鏈路）。
- 主力裝置 Android（已拍板）：Chrome／已安裝 PWA 皆可訂閱，引導從簡。iOS 僅顯示提示行「iOS 需 16.4+ 並先加入主畫面」（PwaProvider 已有 isIOS／installed 判定），完整 iOS 引導 Sheet 列為選配。

### 驗證（真機限定——judgment.md §5：推播屬本機驗不準項目）

本機只能驗：訂閱寫入 Firestore、SW importScripts 無建置錯誤、`sendTestPush` callable 回 200。真機（Android、部署後）：測試通知收到、21:00／09:00 排程到達（可臨時把 cron 調近測試再改回）、點通知深連結正確、退訂後不再收到。**完成報告不得寫「測試通過」，寫「待真機驗證」交使用者驗收。**

### 實作結果（2026-07-23，程式碼完成、待部署＋真機驗證）

**拍板決策**：情境 B 採「改爬蟲補 `newCount` → Firestore trigger 即時推」（非每日掃 invoices 退路）；VAPID 公鑰先留 `REPLACE_WITH_VAPID_PUBLIC_KEY` placeholder，待使用者產金鑰後替換 `functions/index.js` 與 `src/lib/push.js` 兩處。

**檔案**：
- 後端 `functions/`：`index.js`（`morningDigest` 09:00 C+D+E+F+G／`eveningNudge` 21:00 A／`onScraperStatus` trigger B／`sendTestPush` callable；web-push 發送、pushLog 去重、pushPrefs 逐情境檢查、410/404 清失效訂閱、region `asia-east1`、`taipeiToday()` 避 UTC 時區錯位）、`copy-shared.mjs`、`package.json`、`firebase.json`、`.firebaserc`（上個 session 已建 package.json／firebase.json／.firebaserc／shared 骨架）。
- 前端：`src/lib/push.js`（新）、`components/PwaProvider.jsx`（暴露 `swRegistration` state）、`lib/firebase.js`（`functions` export＝`asia-east1`）、`pages/SettingsPage.jsx`（「推播通知」子區塊）、`vite.config.js`＋`public/push-handler.js`（上個 session 已改）、共用純函式 `dueReminders`／`dueRecurringPostings` 在 `notifications.js`。
- 爬蟲：`atomcoins-scraper/firestore_upload.py` scraperStatus 補 `newCount`（=created）。
- schema：docs/01 §3.15／§3.16。

**踩坑**：`shared/*.js` 的 relative import 無副檔名，在 Vite 沒事但 Cloud Functions（Node 20 純 ESM）會 `ERR_MODULE_NOT_FOUND`；`copy-shared.mjs` 改為複製時 regex 補 `.js`。Functions runtime 為 UTC，純函式 `todayStr()` 會取到 UTC 日期，故一律用 `taipeiToday()`（`Intl.DateTimeFormat` en-CA）餵 asOf。

**本機已驗**：`npm run build` 綠燈、`dist/sw.js` 含 `importScripts("push-handler.js")` 且入 precache；`functions/index.js`＋shared `node --check` 通過；`copy-shared.mjs` 產物 import 帶副檔名。**未驗（真機限定，judgment §5）**：實際收到推播、排程到點、深連結、退訂——交使用者部署後真機驗收。

### 部署與真機驗收（2026-07-25，通過）

手機成功安裝 standalone PWA 並實際收到推播。從 2026-07-23 commit 到可用中間卡了兩天，**四個獨立故障疊在一起**，逐一記錄以免重蹈：

1. **VAPID 公私鑰不配對 → 403**。前端 `src/lib/push.js`、`functions/index.js`、Secret Manager 三處必須來自同一次 `generate-vapid-keys`。`firebase functions:secrets:set VAPID_PRIVATE_KEY` 是**互動式**輸入（只給名稱按 Enter，再於隱藏提示貼私鑰），設完要重 deploy functions；換金鑰後手機須關掉再打開推播開關重新訂閱。修正 commit `e0cf453`。
2. **Cloud Functions runtime SA 缺 `roles/datastore.user` → `sendTestPush` 回 `INTERNAL`**（log 為 Firestore `PERMISSION_DENIED`）。runtime SA＝`881497798441-compute@developer.gserviceaccount.com`；`gcloud projects add-iam-policy-binding … --role="roles/datastore.user"` 即解，IAM 約 1–2 分鐘生效、**不必重 deploy**。組織政策禁下載 SA 金鑰，這類問題只能走 IAM 授權。
3. **`workbox.importScripts` 的產物缺陷**：上方「本機已驗」只確認了 `dist/sw.js` **含有** `importScripts`，沒看它**落在哪裡**——它被打包進 AMD `define()` 的非同步 factory，連帶 fetch handler 也延到微任務才註冊。加 `inlineWorkboxRuntime: true` 解決（commit `855936e`）。教訓：驗產物要驗語意位置，不是驗字串存在。
4. **Android Chrome 只給「加入主畫面」**（桌機能裝）：**與程式碼無關**，`chrome://webapks` 全空、`beforeinstallprompt` 沒觸發，**重啟手機**（Google Play 服務 WebAPK minting）即解，清網站資料無效。這是本專案第二次命中同一坑，排查順序見全域 `handbook/pitfalls-frontend.md` 第 7 條——症狀出現時應先照表跑①→⑤，不要先讀 code。

完整踩坑與雲端設定事實見專案 memory `batch7-push-pitfalls`。

### 開場 prompt

```
請實作 AtomCoins 批次 7（Web Push 推播）。權威規格：docs/09-features-plan.md「批次 7」全節（架構、情境總表、工程結構、前端、驗證），先讀完。
參考：CoTravel 專案（C:\Users\Hope\Desktop\CLAUDE工作區\CoTravel）的 public/push-handler.js、src/lib/pushSubscription.ts、src/components/PushSettingRow.tsx——架構直接移植、程式碼改寫為 Firebase 版；AtomCoins 的 src/lib/notifications.js＋recurring.js（情境判定純函式）、src/components/PwaProvider.jsx（SW registration）、vite.config.js（VitePWA 設定）；爬蟲專案 CLAUDE工作區\atomcoins-scraper（scraperStatus 欄位確認＋補 newCount）。
注意：VAPID 私鑰只進 functions:secrets，公鑰寫死前端；升級 Blaze、產金鑰、設預算告警等 console 操作指引使用者本人執行；訂閱動作必須綁使用者點擊；共用純函式用 predeploy 複製、禁止手抄second份；410/404 清失效訂閱；本批次為 L 規模，請先列子步驟並分段確認。
完成後更新 docs/09 進度表、回寫 docs/01（pushSubscriptions／pushLog／pushPrefs），交付真機驗證清單後停下——推播屬真機限定驗證，不得自行宣告測試通過。
```

---

## 後續調整（2026-07-21，批次 1–6 完成後使用者追加，已完成、待實測）

批次 1–6 上線後使用者提的 4 項改進，已實作（build 綠燈、lint 乾淨、空資料冒煙通過）：

1. **發票明細**（拍板：兩者都要）：① `InvoiceRow` 已歸帳的發票也可展開品項明細（原本只在未歸帳時可展開），展開區加「查看記帳 →」跳交易；② `stateFromInvoice` 歸帳時把品項摘要（`品名×數量、…`）帶入交易備註。**發票刪除**：`InvoiceEditSheet` 本就有刪除鈕，補「編輯」入口——`InvoiceRow` 對 `source==='manual'` 且未歸帳的發票顯示鉛筆鈕開 `InvoiceEditSheet`（誤加可刪；已歸帳需先取消歸帳）。
2. **設定頁二層級**（仿 CoTravel）：`SettingsPage` 改 `section` 狀態 menu→子區塊。選單列：帳戶／券商／週期／範本／商家別名／帳號與雲端／備份匯出（各 subsection，返回鈕帶標題）；主題與關於留主頁。
3. **帳戶刪除**（拍板：cascade）：`repo.deleteAccountCascade` 刪帳戶＋所有引用交易/股票/帳單/分期，清其他帳戶的 linkedDebit/settlementBank 參照；`AccountEditSheet` 加刪除鈕（與封存並列），確認框顯示關聯記錄數。
4. **證券帳戶期初持股**（拍板：不扣現金）：`engine.stockPostings` 對 `isOpening` 回空（不動交割銀行現金）；`AccountEditSheet` 新增證券帳戶時可填「已持有證券」（代號/股名/股數/平均成本）→ 建 `isOpening:true` buy 交易，只計持股市值與成本。docs/01 §3.9 加 `isOpening`。

第二批（拍板：上下箭頭排序、刪分類改歸未分類、預設色盤、色套 icon＋報表）：

5. **分類管理**：設定頁新增「分類管理」子區塊（`CategoryManager`＋`CategoryEditSheet`）——支出/收入切換、母子清單、上下箭頭排序、新增/編輯/刪除大小分類，可選 `icon`（`icons.js` 擴充約 60 個 FA6＋`CATEGORY_ICON_NAMES`）與 `color`（`CATEGORY_COLORS` 15 色盤）。刪除 `repo.deleteCategoryReassign`（母連子刪、引用交易改歸未分類、保護系統退路分類）。`engine.categoryStatsRange` rollup 帶 `color`；分類色套用於 `CategoryPicker`（母子 icon）、`TransactionRow`（明細列 icon）、`FlowReport`（圓餅/排行，未設色退回圖表色盤）。
6. **自訂排序**：帳戶（設定頁帳戶列，同型別內）與分類皆用上下箭頭鈕與相鄰項交換 `sortOrder`（`repo.setSortOrders` 批次；`ReorderBtns` 共用元件）。

---

## 後續調整（2026-07-25，第三批：借貸功能補完＋捷徑鎖死修復）

使用者回報三個問題：① 沒有查詢欠款／還款狀態的入口，也要能編輯對象 ② 互相代墊、最後淨額結清一筆該怎麼記 ③ PWA 捷徑「記一筆」按儲存不跳出、左上叉叉沒反應。

查證後發現對象（`counterparties`）的資料層本來就完整（collection、`counterpartyId`、`outstanding`／`settlementStatus`、淨資產已納入），缺的是整個 UI；而且**「登錄還款」從未實作**（`repayments` 全 codebase 都硬寫 `[]`），所以結清狀態永遠停在「未結清」。

**三個拍板決策**：① 借貸總覽入口＝**首頁獨立卡片**（無未結清時整張卡隱藏）② 記帳表單加「**由他人代墊**」快捷（自動產 `expense`＋`payable` 綁 `linkGroupId`）③ 淨額結清＝**兩邊各記全額還款到同一帳戶**（引擎不用改）。

### 階段 A：Bug 修復

1. **編輯借還款會清空還款記錄**（尚未爆發的資料遺失路徑）：`buildList()` 對 receivable/payable 無條件回 `repayments: []`，編輯即整包覆寫。修法＝編輯同型別時**完全不放這個 key**（`patchDoc` 走 `updateDoc`，patch 語義原樣保留），改型別才寫 `[]` 且先 confirm 筆數。刻意不「讀回 state 再寫回」——表單開著時他裝置新增的還款會被陳舊快照覆寫。應收↔應付互換也算改型別（還款現金流方向會反轉）。順帶把 loan 區塊硬寫的「未結清」badge 改成真實狀態＋已還金額（唯讀）。
2. **捷徑／推播冷啟動被鎖死**：捷徑 URL 是 `/AtomCoins/#/add`，冷啟動時 session history 只有一筆，`navigate(-1)` → `history.go(-1)` 超出範圍是**靜默 no-op**；`/add` 又在 `AppLayout` 之外（無底部導覽）且 `fixed inset-0`，於是完全出不去，儲存成功也只是畫面不動。新增 `hooks/useCloseView.js`：`window.history.state?.idx > 0` 才 `navigate(-1)`，否則 `navigate('/', { replace: true })`（用 replace 讓系統返回鍵直接離開 App）。套用於 `AddTransactionPage` 與 `CardDetailPage`（後者在推播深連結下有同樣問題）。不用 `useNavigationType()`——冷啟動與按上一頁回本頁都是 `POP`，區分不了。
3. **收入拆帳列標記代墊會靜默丟掉金額**（探索中發現）：`SplitRows` 的「標記代墊」沒有型別守衛，但 `buildList` 的 `advances` 只在支出時取，該列兩邊都不入而金額消失，畫面 `total` 卻仍算進去。修：`canAdvance` prop＋`normal` 過濾兜底。

### 階段 B：借貸總覽＋還款登錄＋一次結清

- `engine`：`loanTotals` / `counterpartyLoanStats` / `netSettlementPlan`（見 docs/02 §4.3.1，含「Σ 對象列＝全域合計」不變式）；`HomePage` 的 inline reduce 改用 `loanTotals` 統一口徑。
- `repo`：`updateCounterparty` / `deleteCounterparty`（有引用即 throw）/ `addRepayment` / `removeRepayment` / `addRepaymentsBatch`；`createCounterparty` 補 `sortOrder`。**禁用 `arrayUnion`**（同日同額同帳戶會被去重）。
- `components/loan/`：`LoanCard`（首頁，空則隱藏；明細開著時不連同 Sheet 一起卸載）、`CounterpartyLoanSheet`（未結清/全部切換、逐筆展開還款、編輯這筆）、`RepaymentSheet`（金額硬上限＝未結清餘額）、`NetSettleSheet`（淨額與方向白話、批次寫入）。三態 badge 由 `TransactionRow` export `STATUS` 共用。

### 階段 C：對象管理＋反向代墊

- `CounterpartyManager`＋`CounterpartyEditSheet`（設定頁「借貸對象」子區塊單行掛載）；`CounterpartyPicker` 每列加鉛筆鈕改名（不放刪除）、依 `sortOrder` 排序。編輯 Sheet 自己訂閱 `transactions`，讓從 Picker 開啟時刪除守衛照樣有效。
- `TransactionForm` 加 `advancedBy`＋`AdvancedByBox`：開關打開即開對象選擇器（選完才設值，不會有半殘狀態），`buildList` 追加同額同帳戶的 `payable`。**互斥**：代墊拆帳列、分期、週期、存範本（後三者只保留主筆，會靜默丟掉應付）、編輯既有交易。歸帳允許使用（`recordInvoice` 本就支援多筆）。
- `TransactionRow` 的群組筆標籤分方向：應收＝「代墊」、應付＝「代付」。

### 進度

階段 A–D 全部完成，**2026-07-25 真機驗收通過**，發布 **v1.1.2**。驗收後依使用者要求把借貸卡從「本月收支下方」移到**帳戶列表下方**（首頁優先序：淨資產→本月收支→帳戶→借貸）。

## 後續調整（2026-07-25，第四批：取消 CSV 匯入＋自訂圖示＋別名排序搜尋＋AI 發票分類）

使用者四項要求：取消 CSV 發票匯入規劃、分類圖示要能自訂任意 Font Awesome、商家別名依名稱排序並支援搜尋、AI 輔助載具自動分類。

### ① 取消 CSV 發票匯入

爬蟲每日穩定運作，備援路徑無實際需求。CLAUDE.md／docs 00・05・07・08 與專案 memory 全部改記為「已取消」而非刪除，保留決策軌跡。docs/09 與 docs/05 提到的備份匯出 CSV 與此無關，不動。

### ② 分類圖示開放全部 FA

**策略**：主程式包不變，選圖器懶載入完整目錄，選定後把該圖示的向量資料存進分類文件，渲染端零成本。

- `scripts/gen-icon-catalog.mjs` → `public/fa-icons.json`（1422 個 solid 圖示、800 KB，commit 進版控）。**不進 PWA 預快取**——`vite-plugin-pwa` 預設 globPatterns 不含 `.json`，故無需改 vite.config。
- `lib/icons.js` `getIcon(value)` 擴充為同時吃內建名稱字串與 `{ n, w, h, p }` 物件（組回 FA definition，module Map 快取）。**維持同步，12 處呼叫端零改動**——含 `TransactionRow`／`FlowReport` 這兩處在資料整形階段就取 icon 物件的 eager 呼叫。
- `IconPickerSheet`：fetch 目錄一次、搜尋比對英文名＋FA7 aliases（含 FA6 舊名）＋`ICON_KEYWORDS_ZH`（約 60 組中文橋接詞），一次最多畫 120 格；離線 fetch 失敗顯示退路提示。
- 實測 bundle：主 chunk 1,280.81 → 1,285.90 kB（+5.09 kB），precache 1315.38 → 1320.51 KiB（+5.13 KiB），確認 800 KB 目錄沒被打包或預快取。
- **注意**：專案實際依賴是 **Font Awesome 7.3.0**，docs 多處仍寫「FA6」（未一併更名，僅在此註記）。

### ③ 商家別名排序＋搜尋

`SettingsPage` 別名清單排序由「match 字串長度」改為 module-level `Intl.Collator('zh-Hant')` 依 alias 排（專案首次引入 Collator；中文實測為筆畫序），加搜尋列同時比對 alias 與 match、無結果顯示提示。`filter()` 先產生新陣列再 `sort()`，不動來源。不加 `sortOrder`、不接 `ReorderBtns`。

### ④ AI 輔助發票自動分類

兩層架構，建議寫入獨立 collection `invoiceSuggestions`（schema 與「為何不寫回 invoice」見 docs/01 §3.17）。

- **第一層**（免費、即時）：`src/lib/autoCategory.js` `suggestFromHistory`，純函式經 `copy-shared.mjs` 與後端共用（`FILES` 加 `merchant.js`／`autoCategory.js`）。商家取值重用 `merchantStats` 的 `tx.merchant ?? invoiceById[tx.invoiceId]?.merchant` fallback，故舊歸帳交易免遷移即納入。
- **第二層**（僅新商家）：`functions/index.js` `classifyInbox` → OpenAI `gpt-5-nano` ＋ structured outputs（`strict:true`），單次上限 30 張；`categoryId` 寫入前驗證仍存在。金鑰走 `defineSecret('OPENAI_API_KEY')`。
- **觸發**：`onScraperStatus` 內（排在推播偏好判斷之前，分類不受推播開關影響；失敗只記 log 不擋推播）＋ 發票匣「分析」鈕（`suggestInvoiceCategories` callable）。已有建議者略過，重按不重複計費。
- **前端**：`DERIVED_COLLECTIONS` 訂閱但不進 `COLLECTIONS`（backup.js 因此零改動）；`InvoiceRow` 未歸帳列顯示分類 chip＋來源標記；`stateFromInvoice` 預填分類（仍須按儲存）；`recordInvoice` 同批刪建議。

### 驗收調整（2026-07-26）

使用者實測後回饋兩項，皆屬**既有的不一致**（非本批次引入）：

- **明細列改顯示子分類圖示**：`TransactionRow.categoryView` 原本寫死取母分類圖示，與 `CategoryPicker`（早就是 `c.icon ?? activeParent?.icon`）對不上，也不符 docs/01 §3.2「子 icon 為 null 才沿用母」的欄位語義。改為 `cat?.icon ?? parent?.icon`。**顏色仍取母分類**——顏色代表分類群組的識別，圖示代表具體項目；且 `color: null` 的語義是「中性色」而非「沿用母」，不可比照 icon 處理。
- **CategoryPicker 選中態改吃分類自訂色**：母分類選中原本一律 `bg-brand`（藍底白 icon）；改為有自訂色時選中＝實心該色＋白 icon、未選＝同色淡底，沒設色才退回品牌藍。子分類列與「使用母分類」按鈕的選中背景／文字／勾勾同步改用 accent（`c.color ?? activeParent?.color`，兩者都沒設才用品牌藍）。

### 進度

四項程式碼與文件完成、build/lint 綠燈、邏輯以腳本驗證（Collator 排序、`suggestFromHistory` 五種情境）、dev server 冒煙通過。**使用者已實測確認**：新圖示在首頁交易列／分類選擇器／報表分類排行三處皆正確顯示，AI 分類流程 OK。上述驗收調整待再次實測。**AI 分類的線上行為仍待部署後驗收**（需先設 `OPENAI_API_KEY` secret）。

## 後續調整（2026-07-26，第五批：專案標籤）

需求：為記錄打上 `#福岡自由行` 這類專案標籤，一筆可多個；**被拆帳的交易要能為單獨的拆帳列打標籤**。目的是事後把一趟旅行的所有花費撈出來看總額。

**前提：這是補完既有欄位，不是新功能。** `docs/01 §3.3` 早已定義 Tag，`tags` 已在 `COLLECTIONS`（已即時訂閱、JSON 備份自動涵蓋），`repo.createTag` 已存在（零呼叫），CSV 的「標籤」欄與 split 層繼承邏輯（`backup.js:80`）也早就寫好。因此 **`firestore.rules`／`backup.js`／`DataProvider` 零改動**；又因為檢視落點只做搜尋篩選（不做報表分頁），**`engine.js` 也零改動**，連帶不必碰 `functions/copy-shared.mjs`（`search.js` 不在共用清單內）。

### 拍板決策（兩輪 AskUserQuestion）

1. **實體化**：`tags` collection（`name`＋`color?`），設定頁可管理，改名即時反映到所有記錄。不用純字串。
2. **標籤只存拆帳列**，交易層 `tagIds` 平常留空。單一維度聚合，不會有「交易有標籤、列沒有」的口徑分裂。
3. **僅支出／收入**可打標籤。
4. **代墊邊界**：拆帳列標了標籤又標記代墊時，標籤寫入拆出的那筆 `receivable` 的交易層（應收本金不進收支統計，不影響專案花費）。**刻意不讓它靜默消失**——本專案已踩過「收入拆帳列標記代墊會丟金額」的同類坑。
5. **合計只算掛該標籤的拆帳列**：1000 元裡只有 300 元那列掛標籤，專案花費就是 300。現有 `searchTotals` 是整筆加總會高估，故加第二參數 `criteria`。
6. **多標籤＝OR**（任一命中），與既有「交易型別」多選一致。
7. **刪除＝清引用再刪**（`deleteTagCleanup`），不擋刪、不需退路分類。
8. **不做封存、不加 `sortOrder`**：靠 `Intl.Collator('zh-Hant')` 名稱序＋選擇器搜尋列。

檢視落點只做**搜尋面板加標籤條件**（使用者選定）：不做報表標籤分頁、不做首頁專案卡、不做 `TagDetailPage`。Project（單值維度）維持未實作。

### 實作

- **資料層**：`repo.updateTag`／`deleteTagCleanup`（掃全部交易濾掉兩層 `tagIds`，每 450 筆一 batch，仿 `deleteCategoryReassign`）。`createTag` 沿用現況（不走 `buildRecord`，同 `createCounterparty` 風格）。
- **純函式** `search.js`：`tagIdsOf`（單一口徑來源，與 `backup.js:80` 對齊）／`tagMatches`（收支逐拆帳列、其餘型別比交易層——**不能照抄 `categoryMatches` 的「非收支一律不符」**，否則漏掉代墊應收）／`taggedTotal`；criteria 加 `tagIds`；`matchKeyword` 的 hay 納入標籤名（打「福岡」不必先選條件）；`searchTotals(txns, criteria = {})`。
- **共用元件** `components/TagChip.jsx`：記帳表單／明細列／標籤編輯預覽三處共用，避免配色漂移（同 `TransactionRow` export `STATUS` 的理由）。自訂色走 `color-mix`。
- **管理**：`TagManager`＋`TagEditSheet`（設定頁「標籤管理」一行掛載，MENU icon 用 `faTags`，`faTag` 已被分類管理占用）。EditSheet 自己訂閱 `transactions` 算引用筆數（它也從記帳表單的 Picker 開啟）。
- **選擇器** `TagPicker`：多選（點選不關閉、底部「完成（已選 N）」），輸入框一框兩用（過濾＋新增，同名不給新增），先產 `newId()` 再寫入以容忍離線 `settle` 逾時；`manage=false` 時只選取（搜尋面板用）。
- **記帳表單**：`emptySplit` 加 `tagIds`；三個 `stateFrom*` 還原；**`addSplit` 新列繼承第一列的標籤**（取代「套用到全部列」按鈕——拆帳多半是同一次消費的細分，零額外 UI）；`TagRow` 常駐列（僅未拆帳時，操作 `splits[0]`）；`SplitRows` 每列第二行放 chips＋「＋標籤」，該行**顯示條件從 `(advance || canAdvance)` 放寬為一律渲染**（否則收入的列不會有這一行）；`buildList` 的 `evaluated` 必須帶 `tagIds`（否則後面全丟）、主筆 splits 帶值、代墊 receivable 存交易層；分期取用的那一列標籤跟著走。
- **顯示**：`TransactionRow` 的 `describe`／`splitView` 產出 `tags`（在資料整形階段就解析成物件，同該檔 icon 的慣例），chip 放**第二行**帳戶 chip 之後（第一行已有 5 種 badge），最多 2 個＋餘數。`lookups` 加 `tag` 的**三處**建立點：`TransactionsPage`／`CardDetailPage`／`TransactionForm`。
- **搜尋**：`SearchPanel` 加 `tagIds` state＋獨立一行 `FilterRow`（開 `TagPicker`，顯示「福岡自由行 +1」），合計傳 `criteria`。

### 進度

程式碼完成，`npm run lint`／`npm run build` 綠燈（主 chunk +約 4 kB），dev server 冒煙通過：未登入渲染正常、console 無錯誤、設定頁「標籤管理」空狀態、記帳表單「標籤／未設定」常駐列、`TagPicker` 空狀態與新增鈕條件。**使用者已測試驗收通過**（新增／改名／換色／刪除、單筆與拆帳列標籤、代墊邊界、搜尋篩選與合計口徑、CSV 匯出）。2026-07-26 發布 **v1.1.4**。

## 後續調整（2026-07-28，第六批：六項使用體驗修補）

v1.1.4 上線後實際使用暴露的六個摩擦點，性質都是「補完既有機制」。分兩階段做：階段一不動計算口徑（②③⑤④①），階段二動帳單切期（⑥）。

### ① 借還款分批結清（勾選欲結清項目）

原本 `NetSettleSheet` 對該對象**全部**未結清各記一筆全額還款，實務上常常只還其中幾筆。`engine.netSettlementPlan(txns, counterpartyId, txIds = null)` 加第三參數（`null`＝全部，向後相容）；面板呼叫兩次——不帶 `txIds` 取候選清單、帶已勾選的算摘要與寫入，**淨額一律由 engine 算，UI 不自行 reduce**（`engine.js` 借貸聚合區塊的鐵律）。開啟時預設全選以維持原手感；刻意**不隨 `txns` 重置選取**（多裝置同步進來的新項目不該被自動勾選），而勾到已結清／已刪除的 id 由 engine 自動排除，UI 不必清 `selected`。寫入沿用 `addRepaymentsBatch`，不新增 repo 函式；單筆部分金額仍走 `RepaymentSheet`。入口鈕文案「一次結清」→「結清」。

### ② 記帳表單分類 icon 跟隨分類色

`TransactionForm` 是全站最後一個沒吃 `category.color` 的地方。`SingleCategoryChip` 有設色→實心該色＋白 icon（同 `CategoryPicker` 選中態）、**沒設色維持品牌藍**——seed 分類的 `color` 全是 `null`，若一律改成淡底會讓「已選／未選」的視覺回饋消失。`SplitRows` 每列走 15% `color-mix`（同 `TransactionRow`），代墊列維持中性色（那顆 icon 表示代墊、不是分類）。顏色取母分類、icon 取 `cat?.icon ?? parent?.icon`（後者是第四批漏改的語義）。

### ③ 動作列改成 拆帳／應收／應付／進階

「由他人代墊」原本是 toggle switch，與上方「代墊」按鈕兩種互動做同一件事（產生借貸關係）。改為四顆按鈕：**應收**＝原「代墊」、**應付**＝原 toggle（複用既有 `toggleAdvancedBy`，已具備「已設就清掉、未設就開 picker」語義）。`ActionBtn` 加 `active` 態——移除 switch 後這是唯一的開關狀態指示，不可省略。`AdvancedByBox` 拿掉 Switch 與 `blocked` 文案，只在選定對象後渲染資訊框；互斥的解釋改由按鈕 disabled 承擔。

> 實作時發現的洞：**切換交易型別不會清掉 `state.advancedBy`**，原本是靠 `AdvancedByBox` 顯示條件裡的 `type === 'expense'` 擋住。抽成 `canAdvancedBy` 給按鈕與資訊框共用，否則設完應付再切到收入，框還在但 `buildList` 不會產生那筆應付。

拆帳列內的「代墊／標記代墊／取消代墊」與借貸明細頁的「代墊／代付」**維持不改**（使用者拍板）：按鈕是動作名（應收），列是情境名（代墊），改了會讓兩頁命名分裂。

### ④ 首頁現金／銀行帳戶 → 明細頁篩選該帳戶

`search.js` 的 `accountId` 條件（同時比對 `accountId`／`fromAccountId`／`toAccountId`）早就寫好，只差入口。首頁 cash/bank 的 `onClick` 原本是 `undefined`（點了沒反應），改成帶 `?accountId=`；`TransactionsPage` 讀到就把 `searching` 初值設 true 並傳 `initialAccountId` 給 `SearchPanel`；**關閉搜尋時一併清 URL 參數**，否則本頁重掛會又被帶回篩選狀態。信用卡維持進卡片頁、證券維持進股票分頁（那兩個目的地資訊更豐富）。

### ⑤ 發票歸帳備註帶入金額

`invoiceItemsSummary` 加金額段 →「品名×2 $30、品名 $75」。數量 1 不贅述；`amount` 為 `null` 時**省略金額段而非印 `$0`**（爬蟲偶有品項沒帶 amount，印 0 會誤導對帳）。

### ⑥ 信用卡延後入帳（改帳單切期口徑）

**問題**：店家尚未向銀行請款時該筆不在銀行帳單上，但 App 依 `tradeDate` 就把它算進本期，對帳對不起來；手動設「入帳日」也沒用——帳單切期完全不看 `postingDate`。

**拍板**：帳單歸期改看入帳日，卡片「已用額度／餘額」跟著延（銀行還沒請款＝還沒欠，兩邊同口徑；也正是三大核心觀念第 1 條的既有引擎）。口徑細節見 `docs/02 §4.1.1`。

- `engine.statementPeriods` 納入判定 `tx.tradeDate` → `tx.postingDate || tx.tradeDate`。**既有資料的 `postingDate` 一律等於 `tradeDate`，故現存帳單金額零變動**；分期各期同樣 `tradeDate === postingDate`，零影響。報表歸月仍用 `tradeDate`，鐵律不動。
- 新增純函式 `engine.deferredCharges(account, txns, afterDate)`。**刻意不讓 `statementPeriods` 多產生一期未來期**——那會讓 `CardDetailPage` 的 `openPeriod = periods.find(p => p.isOpen)` 抓到下期而非本期。
- 新增 `repo.setPostingDates(entries)`（單一 `writeBatch`）。收回＝傳該筆 `tradeDate`（`postingDate` 欄位一律存實際日期，不存 `null`）。
- `CardDetailPage`：本期明細標題加「延後入帳」批次鈕、每列加「延後」小鈕（同一個 `DeferSheet`，帶 `preselectId` 就是逐列模式）；新增「已延後至下期」區塊可「收回」。`DeferSheet` 預設日期＝`addDays(periodEnd, 1)`（下期期初，最早能落入下期的日期），`min` 取已選筆中最大的 `tradeDate`（入帳日不得早於消費日）。
- **連帶**：`notifications.dueCardPayments` 走同一個 `statementPeriods`，卡費提醒金額自動跟著新口徑（正確連動），但 **Cloud Functions 必須重新 `firebase deploy --only functions`** 才會生效（`copy-shared.mjs` 在 predeploy 自動同步 `functions/shared/`）。`payCreditCardStatement` 存的 `totalAmount: period.total` 自動跟著，無需改動。

### ⑦ 卡片頁期別導航（階段三，驗收階段二後追加）

**問題**：延後入帳做完後，卡片頁仍只看得到**本期**明細——「帳單」卡列出近 6 期金額但點不進去，過去期的消費明細在這頁查不到。

**拍板**：移除近 6 期一覽卡改成期別導航（避免資訊重複）、可翻到下一期（往回 12 期／往前 1 期）、「已延後至下期」區塊只在本期顯示。

- `statementPeriods` 加 `future = 0`（迴圈由 `i = -future` 起跳）＋每期多回 `isFuture: asOf < periodStart`。**`isFuture` 是必要的**：加了未來期之後 `isOpen`（`asOf <= periodEnd`）對未來期同樣為真，狀態 badge 會把下一期誤標成「本期累計」；同理 `periods.find(p => p.isOpen)` 這種抓本期的寫法會抓到下一期，階段二留下的三處（`openPeriod`／`DeferSheet` 預設日期／`deferredCharges` 起算點）一併改成 `periods[FUTURE]`。`future` 預設 0 → 既有呼叫端（`notifications.dueCardPayments`）行為不變。
- `CardDetailPage`：`FUTURE = 1`／`MONTHS = 12`、`periods` 包 `useMemo`（13 期 × txns，原本沒快取）、`idx` state（`idx--` 往未來、`idx++` 往過去）。導航卡版面沿用 `TransactionsPage` 的月份摘要卡；標題 `{monthLabel(y, m)}帳單`（`y/m` 取自 `periodEnd`，結帳日所在月＝信用卡慣例）；badge 五態（未開始／本期累計／已繳／未繳／無消費）。明細改吃 `periods[idx].charges`，空狀態「這期尚無消費」。
- **逐列「延後」鈕與批次鈕只在本期顯示**：過去期已出帳、銀行帳單已開出，改入帳日會讓該筆跑到別期而與已繳快照對不上；未來期的消費本來就還沒入帳。
- 不做：「回到本期」快捷鈕（明細帳本頁也沒有）、按日分組的明細（每列尾端已有「延後」鈕，再分組版面過擠）。

### ⑧ 修 BUG：刪掉繳費轉帳後帳單仍顯示「已繳」（階段三驗收時回報）

`payCreditCardStatement` 以 `writeBatch` 原子寫入「繳費轉帳 ＋ `creditCardStatements` 快照」，但 `deleteTransaction` 只刪交易、不管快照 → 留下 `isPaid: true` 的孤兒。**隱藏的另一半**：`dueCardPayments` 也用同一份快照判已繳，所以刪掉繳費記錄後不只顯示錯，**推播從此不再提醒該期繳費**。

兩層都補：

- **顯示端（治標＋修既有髒資料）**：新增 `engine.paidStatementSet(statements, txns)` → `Set<accountId|periodEnd>`，快照的 `paymentTransactionId` 指向的交易不存在就視為未繳。`CardDetailPage` 與 `notifications.dueCardPayments`（原本各寫一份 `isPaid` 比對）改為共用它。沒有 `paymentTransactionId` 的舊快照維持原樣，向後相容。
- **寫入端（治本）**：`repo.deleteTransaction` 先 `where('paymentTransactionId', '==', id)` 查一次，有孤兒就連同交易一起 `writeBatch` 刪掉。刪除是低頻操作，多一次 query 可接受。

只做治本無法修使用者手上**已經產生**的孤兒快照，只做治標會讓孤兒 doc 持續累積（還會進備份匯出），所以兩層都要。

### ⑨ 非當期帳單也可延後入帳（階段三驗收時追加）

⑦ 原本把延後鈕限制在本期，理由是「過去期已出帳、改了會與已繳快照對不上」。實際使用推翻了這個收斂——**對帳時發現銀行沒收的那筆，多半正是已出帳期別裡的消費**，限制在本期反而擋掉主要情境。

- 逐列「延後」鈕與批次鈕在每一期都提供；`DeferSheet` 的 `charges` 與 `defaultDate`（`addDays(該期 periodEnd, 1)`）改吃當前瀏覽的期別，`defaultDate` 併入面板的重置 key，換期再開才會重算。
- 明細列按鈕改**雙態**：該筆已延後（`postingDate > tradeDate`）就顯示「收回」，不必回到本期才收得回來。
- **已繳期允許延後但顯示警告**（依全域「警告＋允許」原則，不硬擋——這不是資料毀損，且可收回）：面板提示「這期帳單已繳費，延後後帳單金額會與當初的繳款金額不符」。

### 進度

階段一：`npm run lint`／`npm run build` 綠燈，dev server 冒煙通過（動作列四顆渲染、`?accountId=` 自動開搜尋面板、按取消清 URL 參數、既有 `?tab=stock` 未破壞、console 無錯）；`netSettlementPlan` 的 `txIds` 過濾以 node 驗 9/9（含向後相容、部分還款只算未結清餘額、失效 id 自動排除、分批合計＝全選合計）。**使用者已測試驗收通過。**

階段二：lint／build 綠燈；帳單口徑以 node 驗 14/14——**既有資料（`postingDate === tradeDate`）帳單金額不變**、缺 `postingDate` 的舊資料仍正確歸期、延後後本期減該筆且不落在任何一期、`deferredCharges` 排除他卡與轉帳、已用額度同步減少、收回完全回復。

階段三：lint／build 綠燈、dev server 冒煙無錯；`future` 參數以 node 驗 16/16，其中 **`future:1` 的 `slice(1)` 與 `future:0` 逐欄位完全相同**（最強的向後相容證明）、下一期 `isFuture` 真而 `isOpen` 也真（故不可只靠 `isOpen` 判本期）、被延後的消費確實落在下一期、無 `statementDay` 仍回空陣列。階段一、二的 node 測試回歸通過（9/9、14/14）。

⑧⑨：lint／build 綠燈、dev server 冒煙無錯；繳費快照以 node 驗 7/7——繳費轉帳存在→已繳、**已刪→不算已繳且推播重新提醒**、`isPaid:false` 不算、無 `paymentTransactionId` 的舊快照仍已繳、多卡 key 不混淆。三份既有 node 測試全數回歸通過（9/9、14/14、16/16）。

**全部六批＋兩個 bug 修復皆已使用者實機測試驗收通過（2026-07-28），發布 v1.2.0。**

## 後續調整（2026-08-05，第七批：選擇器擴充、週期規則事先設定、設定頁管理器化）

使用者回報的七項，分兩輪交付、皆已驗收通過，發布 v1.6.0。

### ① 圖示目錄擴到 1988（實心＋品牌）

`scripts/gen-icon-catalog.mjs` 從只收 `free-solid` 改成 `[['fas', solid], ['fab', brands]]`。**刻意不收 `free-regular`**——實測它那 169 個 `iconName` 與 solid 完全重複（同一圖示的細線版），收進來只是讓每個名字出現兩次。實測數量：solid 唯一 1422、regular 169、brands 566；`solid∩regular = 169`、`solid∩brands = 2`（`font-awesome`、`web-awesome`）。故 1422＋566−2＝**1988**，這是 FA 免費版不重複圖示的天花板（官方宣稱的「2000+」是三套風格加總的 2157 個變體）。

- 去重 key 從 `iconName` 改為 `` `${prefix}:${iconName}` ``；entry 加 `s` 欄位，**solid 省略不寫**（既有已存的分類資料沒有這個欄位，讀取端一律以「缺 `s` ＝ solid」解讀，向下相容且省約 10 KB）。
- `lib/icons.js` 的 `toDefinition` **快取 key 與 prefix 都必須帶風格**（`` `${v.s ?? 'fas'}:${v.n}` ``）——不改的話同名的實心與品牌會共用快取，先渲染的那個會把另一個的字形蓋掉。`getIcon` 簽章與 14 個呼叫端零改動。
- `IconPickerSheet`：加「實心／品牌」風格分頁（分頁對搜尋一律生效，切到品牌才搜得到 LINE、Apple）；`LIMIT = 120` 改成 `visibleCount` 分頁（每次 +160），移除搜尋迴圈裡的 `starts.length >= LIMIT` 早退（要完整命中清單才能分頁）；React key 加 prefix 前綴。
- 目錄檔 800 KB → 1357 KB。已驗證 **brands 套件沒有進前端主 chunk**（品牌圖示名 grep 命中 0）、`fa-icons.json` 仍不進 PWA 預快取。

**捲動載入用 scroll 事件而非 IntersectionObserver，且必須另留一顆「載入更多」按鈕**：螢幕夠高時一頁可能填不滿捲動空間，捲不動就等於剩下的永遠載不出來。（驗證環境限制見 pitfalls-services 第 9 節。）

### ② 分類／標籤色盤 15 → 24 色

`CATEGORY_COLORS` 保留既有 15 色**原值不動**（存量分類直接存 hex，改值會讓既有分類在編輯時找不到自己那顆、看不到選中環），新增 9 色並依色相排成 3×8：`#FA5252` 亮紅、`#D9480F` 磚橘、`#9C6B30` 棕（補齊完全缺席的土色系）、`#5C940D` 橄欖、`#099268` 松綠、`#0B7285` 深湖藍、`#339AF0` 天藍、`#845EF7` 亮紫、`#CC5DE8` 蘭花紫。同色相成對者以明度區分。兩處色盤 UI（`CategoryEditSheet`、`TagEditSheet`）從 `flex flex-wrap` 改 `grid grid-cols-8 justify-items-center`。

### ③ 明細頁搜尋的分類選單分收支兩段

`SearchPanel` 原本把 `categories` 原樣傳進 `CategoryPicker`，沒有像 `TransactionForm` 那樣先 `filter(c => c.kind === type)`。修法是給 `CategoryPicker` 加**可選 prop `groupByKind`（預設 false）**：為真時左欄母分類分「支出」「收入」兩段顯示。預設值維持「由呼叫端過濾」的原契約，記帳表單那條主路徑零影響。

### ④ 週期性收支可事先設定（不必先記一筆）

設定頁的「週期性收支」原本只能列出／暫停／刪除，**沒有新增也沒有編輯**（空狀態文案還在叫使用者回記帳表單建立）。新增 `components/settings/RecurringManager.jsx`，新增與編輯都開整張記帳表單（`ruleMode`）——規則的 `payload` 本來就是一筆交易，另寫精簡表單等於把金額鍵盤、拆帳、分類選擇器再實作一次，口徑必然分岔。

- `TransactionForm` 加 `ruleMode` / `initialRule`；`stateFromRule` 直接重用 `stateFromTx`（payload 是交易形狀），再覆寫日期與 `recurring`。
- **`nextDate` 語義差異**：事先設定時直接採用使用者指定的首次發生日，**不呼叫 `advanceDate`**（這正是與「記一筆順便設週期」的分野）。日期欄標籤在 ruleMode 顯示「首次 M/D」。
- 編輯時 patch **刻意不含 `isActive`**，靠 patch 語義保留使用者按過的「暫停」。存完呼叫一次 `processRecurringRules()`，讓「首次＝今天＋自動入帳」當場生效。
- 表單走**本地 fixed overlay 而非路由**：設定頁的 `section` 是純 local state，導去 `/add` 再回來會掉回選單。
- `ruleMode` 關掉：範本 chips、存為範本、分期、代墊應收／應付、入帳日、已對帳；型別只留支出／收入。**「應收」（代墊拆帳）必須關**——它會讓 `buildList` 產出兩筆而規則只存主筆，每期都會靜默丟掉應收那筆。一般拆帳不受影響（仍是同一筆交易的多個拆帳列）。

### ⑤ 週期規則新增「幾號／星期幾」與「隔 N 期」，並修掉日期永久漂移

`advanceDate` **本來就支援 `interval`**（`addDays(str, 7*interval)`、`m + interval`），只是 UI 把它寫死 1。真正要修的是漂移：原本從「上一期的日期」往後推，所以「每月 31 號」在 2 月被夾成 28 之後，3 月會從 28 再推 → **永遠回不到 31**。

修法是 `frequency` 增加可選欄位 `anchorDay`（1–31，month／year 用；week 不需要，+7 天不會漂），`advanceDate` 的 `const day = anchorDay ?? d.getDate()`——每期都從原始錨點重算，被夾的月份只影響那一個月。順帶把 year 分支從 `setFullYear` 改成與 month 同款的夾月底寫法（原寫法遇 2/29 會滑到 3/1，那是漂移不是夾住）。**沒有 `anchorDay` 的既有規則走原路徑，行為完全不變。**

`RecurringBox` 擴充：間隔數字輸入（1–99，邊界夾住）、每月幾號（1–31 grid，選 31 時提示月底行為）、每週星期幾（沿用 `WEEKDAYS`）、首次發生日常駐（`DateInput`，選幾號／星期幾時自動重算，也可手動覆寫）。

離線驗算 19/19：31 號連推 6 期不漂移（對照組確認舊行為真的會停在 28）、閏年 2/29 年度規則在 2032 回到 29、interval 2/3 的三種單位、既有行為回歸、非法 unit 仍 fail loud。

### ⑥ 範本可在設定頁新增與改內容；範本／週期清單套用左滑抽屜

- 新增 `components/settings/TemplateManager.jsx`，把 `templateSummary`／`TemplateRenameSheet` 從 `SettingsPage` 搬過來。
- `TransactionForm` 加 `templateMode` / `initialTemplate`，並把 `ruleMode` 的「只存 payload」判斷抽成共用的 **`payloadOnly = ruleMode || templateMode`**（入帳日、已對帳、分期、代墊應收、存為範本、範本 chips 一律共用同一批條件）。範本另支援轉帳與借還款，只排除股票；不顯示日期欄（套用時一律當天）；`canSave` 換成 `canSaveTemplate`（範本可以只有分類沒有金額）。新增範本沿用既有的 `TemplateNameSheet` 取名流程，編輯則直接覆蓋 `payload`。
- 兩個清單都改用 `SwipeRow`：**單擊列＝編輯內容**，抽屜放其餘動作（範本「改名／刪除」、週期「暫停／啟用」「刪除」）。暫停中的規則在摘要行加註「（已暫停）」——暫停鈕收進抽屜後只剩淡化不夠明顯。容器改 `overflow-hidden`、左右 padding 移到列上（同 v1.4.0 `StockPanel` 漏改導致方角抽屜外露的坑）。

### ⑦ 借貸對象可填期初餘額

新增對象時多一區「期初借貸餘額（選填）」：他欠我／我欠他、金額、起算日；建立時寫一筆帶 `isOpening: true` 的 `receivable`／`payable`。

**不可照抄股票期初持股**：`stockPostings` 對 `isOpening` 是整筆回空，但借貸不行——期初借出之後登錄的還款是真實的現金進帳，必須照常入帳。所以 `transactionPostings` 只跳過**本金**那一筆 posting，`repayments` 迴圈照跑。又因為還款 posting 用的是 `r.accountId` 而非交易的 `accountId`，期初借貸連帳戶都不必選，`accountId` 直接給 `null` 最誠實。未結清金額與淨資產天然不受影響——`outstandingAsOf` 只看 `amount` 與 `repayments`，`netWorth` 對借貸也是走這條獨立路徑而非 `accountBalances`。期初只寫單筆、不設 `linkGroupId`，與手動記一般借貸的既有寫法相同。

離線驗算 13/13：本金不動帳戶（對照組確認一般借出會扣）、還款仍 +2000、未結清與一般借貸同口徑、`loanTotals`／`counterpartyLoanStats` 照算、淨資產正確（期初借出 5000 → 淨資產 +5000；一般借出 → 0）。

### 進度

第一輪（①②③）與第二輪（④⑤）：lint 對改動檔零輸出、`npm run build` 通過、dev server 冒煙驗證（圖示筆數 1988／品牌 566、分頁遞增 160→320→480→640 與載完後入口消失、品牌頁搜 `line` 命中 LINE、中文「咖啡」橋接、24 色票與 `grid-cols-8`、規則表單的幾號／星期幾／間隔連動與邊界夾值、規則模式該關的區塊都不出現）。引擎改動另以 node 離線驗算 19/19。

第三輪（⑥⑦）：lint／build 綠燈、dev server 冒煙通過；期初借貸以 node 驗 13/13。過程中 lint 攔下一個會在執行期直接爆錯的殘留——搬走範本區塊後 `tplLookups` 仍引用已刪除的 `categories`（build 不會抓，runtime 才 ReferenceError）。

**全部七項皆已使用者測試驗收通過（2026-08-05），發布 v1.6.0。**

> **部署注意**：本輪改到 `engine.js` 與 `date.js`，兩者都在 `copy-shared.mjs` 的複製清單內，上線時必須一併 `firebase deploy --only functions`，否則推播的卡費／週期判定會與前端分岔。

## 後續調整（2026-08-05，第八批：設定頁分組、抽屜擴用、期初可調、歸帳自動選帳戶）

使用者回報三件事：設定區域混亂想分組、借貸期初餘額事後改不了、發票歸帳希望依過往紀錄自動選帳戶。四個決定皆由使用者拍板。

### ① 設定頁重新分組（`SettingsPage.jsx`）

`MENU` 11 項原本完全平鋪、沒有任何分組；「偏好／主題」與「關於與更新」又不在選單裡、直接展開在主頁底部，兩種呈現方式並存是「混亂」的另一半來源。改為 `MENU_GROUPS` 五群：**主檔設定**（帳戶／分類／標籤／借貸對象／券商）、**輸入輔助**（範本／週期性收支）、**偏好設定**（外觀主題／商家別名／推播通知）、**資料同步**（雲端同步／備份匯出），**關於與更新**維持在主頁底部直接展開（它沒有可設定的東西，進選單只是多一次點擊）。

**刻意維持單層**：分群只是視覺歸類，不多一層點擊——11 項平鋪找不到東西，但收成 4 個大類再進二層又要每個設定都多點一次。「外觀主題」新增 `theme` section key 升為正式選單項，主題三段切換整段搬進該子區塊。`TITLES` 改由 `MENU_GROUPS.flatMap(g => g.items)` 推導，其餘 `section` 條件渲染零改動。

### ② 滑動抽屜擴用到三個清單

`SwipeRow` 原本只用在週期性收支與範本。本輪擴到**標籤管理、券商設定、商家別名**，統一成「點列＝編輯、左滑＝其餘動作」。

**帳戶管理與分類管理刻意不套**：這兩個列上有 `ReorderBtns` 上下排序箭頭，而抽屜的動作鈕點完會 `close()`（`SwipeRow.jsx`），排序放進抽屜會變成「滑一次排一次」。排序箭頭留在列上是正確解。

容器一律加 `overflow-hidden`、左右 padding 從容器移到列上（v1.4.0 踩過的方角外露）；`EmptyState` 需另外用 `<div className="px-3.5">` 包住，否則失去內距。刪除確認文案抽成 `tagDeleteMessage`（`TagEditSheet.jsx`）與 `brokerDeleteMessage`（`BrokerEditSheet.jsx`）具名匯出——這兩個 Sheet 也從記帳表單的選擇器開啟，兩個入口都要能刪，但文案只能有一份。

### ③ 借貸對象期初餘額可事後調整（`CounterpartyEditSheet.jsx`）

期初區塊原本被 `{isNew && …}` 擋住（當初的顧慮是「編輯時開放容易被重複建立成第二筆期初」）。改為永遠顯示，並用 `txns.find(t => t.counterpartyId === cp.id && t.isOpening)` 找出既有那筆來預填——**建立入口唯一，所以最多一筆，重複建立的顧慮由「找到就改同一筆」直接消解**。

四種情形：無→有建立、有→有 `updateTransaction` patch、有→清空刪除（先確認）、無→0 不動。**patch 只寫 `type`／`amount`／`tradeDate`／`postingDate`，不寫 `repayments` 與 `isOpening`**——靠 `updateDoc` 的 patch 語義保留，表單也就不會用陳舊快照覆寫別的裝置剛登錄的還款（同 v1.6.0「編輯週期規則的 patch 刻意不含 `isActive`」）。

兩個防呆：**金額不可低於已登錄還款總額**（否則 `outstanding` 變負，docs/01 §3.5 的不變式，先前只有 `RepaymentSheet` 管上限、金額端沒有反向檢查）；**有還款時鎖住方向切換**（engine 依 `type` 決定 posting 正負，改方向等於把既有還款的現金流向整個反轉），刪除同理擋下。

預填時序有個坑：原本的重置是 render-phase 的 `lastKey` 比對，只在對象 id 變化時跑一次；交易訂閱若比對象晚一步到齊，`openingTx` 會從 null 變成有值而欄位停在空白。解法是把 `openingTx?.id` 併進 key。

**順修**：`TransactionForm` 的借貸 payload 改為 `accountId: initialTx?.isOpening ? null : accountId`。原本從借貸明細「編輯這筆」存檔，會讓 `accountId` 從 `null` 退回 `settings.defaultAccountId`（金額不會錯，engine 對 isOpening 跳過本金 posting，但破壞「期初本金不屬於任何帳戶」的不變式）。期初開放編輯後這條路徑更常被走到。

### ④ 發票歸帳依歷史自動選帳戶

現況是**不管哪家店都預選現金**：`stateFromInvoice` 給 `accountId: null` → 退回 `settings.defaultAccountId`，而該值只在 `seed.js` 種子時寫成現金帳戶、全站沒有修改 UI。

`autoCategory.js` 新增 `suggestAccountFromHistory`，重用同檔的 `txMerchantName` 做商家比對（交易層 `merchant` 優先、舊歸帳交易退回發票商家、都經別名解析），把投票對象從 `sp.categoryId` 換成 `tx.accountId`。**與分類版的關鍵差異是一筆一票**——帳戶是交易層欄位，不像分類要對每個拆帳列各投一票。發票文件沒有卡號之類的付款欄位（docs/01 §3.7），歷史交易是唯一可行的推論來源。

**刻意走前端即時算、不寫 `invoiceSuggestions`**：這層不需要 LLM，即時算才吃得到使用者剛記的帳；爬蟲抓進來當下算好的建議反而會過時。函式所在的 `autoCategory.js` 在 `copy-shared.mjs` 清單內，新函式會一併複製到 `functions/shared/`（無害，functions 不呼叫它）。

`TransactionForm` 端**用 fallback 而非改 `stateFromInvoice` 的初始值**：`useState` 的 initializer 只跑一次，Firestore 快取回填前算不出建議；改成 `state.accountId ?? accountSugg?.accountId ?? defaultAccountId` 就沒有時序問題，且使用者一旦手動選過就永遠優先。帳戶列下方顯示來源說明（「依『全家』過去 5 筆紀錄自動選填帳戶」），手動選過即消失；`suggestAccountFromHistory` 為此一併回傳 `merchant`（別名解析後的名稱）。

### 進度

`npm run lint` 對改動檔零錯誤；dev server 冒煙驗證（五群標題與歸屬、外觀主題子頁三段切換實際生效、四個子頁進出、空狀態排版、記帳表單渲染正常、console 全乾淨）。`suggestAccountFromHistory` 以 node 離線驗算 **12/12**：多數決、拆帳只投一票、舊交易靠 `invoiceId` 回填商家、別名解析、`accountId` 為 null 不計票、只算支出、新商家回 null、無商家名回 null、同票取先遇到、空值不炸。

**四項皆已使用者測試驗收通過（2026-08-05），發布 v1.7.0。**

> **部署注意**：本輪**不需要** `firebase deploy --only functions`——`engine.js`／`date.js`／`notifications.js` 零改動，`autoCategory.js` 只新增前端專用函式，functions 端邏輯完全沒變。

## 後續調整（2026-08-07，第九批：發票分類分歧降級送 LLM ＋ 依品項金額建議拆帳）

使用者回報：「付款方式用過去店家紀錄合理，但類別僅用店家不行——像全聯，買的東西會分到不同類別。」

追查後確認問題有三層，且比表面更深：

1. **第一層是贏者全拿**：`suggestFromHistory` 只要該商家有任何一筆歷史（`tally.size > 0`）就回傳最高票，**永遠不會落到看得見品項的第二層 LLM**。歷史是 `{食物 6、日用品 5、寵物 3}` 也照樣建議「食物」。
2. **confidence 只看絕對票數**：`count >= 3 → high`，3/14 票也標 high，發票列的「歷史」徽章反而讓錯誤建議更有說服力。
3. **單一分類本來就是錯答案**：一次買生鮮＋衛生紙，正解是拆帳。但建議 schema 只有單值 `categoryId`、`stateFromInvoice` 也硬寫單列。

帳戶建議（`suggestAccountFromHistory`）**刻意不動**——付款方式與店家的相關性本來就高，第八批的一筆一票設計成立。

### ① 分歧判定（`autoCategory.js`）

`suggestFromHistory` 回傳擴充 `share`／`dispersed`／`top`／`totalVotes`，判定集中於此檔（在 `copy-shared.mjs` 清單內，前後端同一份）：

- `dispersed`＝最高票佔比 `< 0.6` **或**與第二名差 `< 2` 票。**只有一類時一律不分歧**——`lead` 會等於 `best.count`，不加這條會被 `LEAD_MIN` 誤判。
- `confidence` 改雙條件：`high` 需 `count >= 3 且 share >= 0.7`；`medium` 需 `count >= 2 且 share >= 0.5`。關鍵對照組是「票數夠但佔比不夠」，舊版會把 3/14 標成 high。
- `top` 回前 3 名供表單快捷 chips。

函式簽章與 `categoryId` 語義都沒動，呼叫端不加判斷時行為與改動前完全一致。

### ② 分歧商家降級送 LLM（`functions/index.js`）

分流條件加 `!hit.dispersed`。送進 prompt 的兩處加料：

- **品項帶數量與金額**（`衛生紙 ×2 =265`），上限 8→20。只給名稱模型拆不出金額，這是拆帳建議能成立的前提。
- 分歧商家附一行 `此商家歷史分類：食物 6 次、日用品 5 次`，用**分類名稱**讓模型好讀（回傳仍限定 id）。

**LLM 漏回的退路**：模型可能漏掉某張或回不合格內容。若該張有 hint 就退回寫歷史建議——分歧商家的低信心建議仍勝過完全沒建議（confidence 已如實反映佔比，不會假裝篤定）。沒這條的話本次改動會製造覆蓋率回歸：改前全聯至少有個（不太準的）建議，改後可能什麼都沒有。hint 只在 `validIds.has(hit.categoryId)` 時保留，因為它會被直接寫進建議。

超過 `LLM_BATCH_CAP` 的 `pending` **刻意不寫退路**——寫了就會進 `done` 集合，下一輪永遠不會再送 LLM。

### ③ 拆帳建議（schema ＋ 後端硬門檻）

`SUGGESTION_SCHEMA` 每筆 result 改為 `{ invoiceId, splits: [{ categoryId, amount }], confidence }`。寫入的文件同時保留 `categoryId`（＝`splits[0]`，金額最大那列），既有讀取端與既有資料同形、免遷移。

`normalizeSplits` 硬驗證，**不靠模型自律**，違反任一條退回單列（取金額最大那列）：至多 3 列、每列 `>= 總額 15%` 且 `>= 50 元`、合計差 `<= 總額 1%` 時補進最大列否則退單列、無效 `categoryId` 剔除、同分類先合併。

**這個函式放在 `autoCategory.js` 而非 `functions/index.js`**：後者有 firebase 相依、離線驗算不了。放共用檔既可測，也避免判定散成兩份（前端不呼叫它，Vite 會 tree-shake 掉）。`SPLIT_MAX_ROWS` 一併匯出供 prompt 文案引用，門檻數字只有一個來源。

### ④ 前端：多列預填、時序修正、常用分類快捷

- 抽 `splitsFromSuggestion`：依 `suggestion.splits` 產生多列；舊建議無此欄位則退回單列原行為。多列自動讓既有的 `multiRow` 成立，`SplitRows` 與「發票金額／已湊平」列**零改動生效**。
- **時序**：分類建議踩的是與帳戶建議同一個坑（`useState` initializer 只跑一次，Firestore 快取回填前建議還沒到），但分類是 state 結構、**不能在渲染期當 fallback 換掉**，只能用 `useEffect` 等它到達後補套。pristine 條件（單列、`categoryId` 為 null、`expr` 等於發票原額）保證使用者動過就永不覆蓋；補套後 `categoryId` 有值，也不會再套第二次。
- **「這家店常用」chips**：即時算 `suggestFromHistory(...).top`，一鍵套到 `activeSplit` 那列（拆帳與未拆帳共用同一條路徑）。**刻意不讀 `invoiceSuggestions`**——理由同帳戶建議：即時算才吃得到剛記的帳。這是 LLM 猜錯時的一鍵退路，與 ② 互補。
- 徽章支援多分類：1 列 `母·子`、2 列 `食物＋日用品`、3 列 `食物 +2`，`title` 補「歸帳時自動拆成 N 列」。

### 進度

lint 對改動 5 檔零輸出、`npm run build` 通過、`node --check functions/index.js` 通過；dev server 冒煙（記帳表單掛載乾淨、新增的 memo/effect 在 `initialInvoice=null` 路徑正常早退、console 全乾淨）。

引擎邏輯以 node 離線驗算 **37/37**：分歧判定 16 項（share 剛好 0.6 不算分歧、lead 差 1 票算分歧、單一分類不論幾票都不分歧、`excludeIds` 濾後只剩一類、同票取先遇到）、confidence 雙條件 6 項（含 3/14 票的關鍵對照組）、拆帳門檻 15 項（補差額／超容差退單列／碎列／超 3 列／無效 id／同分類合併／負數與零剔除）。

**已使用者測試驗收通過（2026-08-07），發布 v1.8.0。**

> **部署注意**：本輪改到 `autoCategory.js`（在 `copy-shared.mjs` 清單內）與 `functions/index.js`，上線時**必須** `firebase deploy --only functions`，否則線上跑的仍是贏者全拿的舊口徑。已於 2026-08-07 部署，五個函式皆更新成功。

## 後續調整（2026-09-16，第十批：信用卡不綁帳單的繳款＋新發票紅點）

使用者需求：「繳信用卡費可以自行輸入金額，也就是可以溢繳」「有新載具要有通知圓點」。

查證後兩個事實改變了做法：

1. **繳費面板的金額本來就能改、也沒有上限**（`PaySheet` 的金額欄位自由輸入，`canPay` 只擋 `amount > 0`）。卡住的其實是入口——「繳費」鈕只在「已出帳＋未繳＋金額 > 0」時出現，本期累計中、已繳過、金額為 0 都按不到。
2. **溢繳若要抵下期，不能用卡片餘額推算**：分期（Model B）每期會產生一筆銀行→卡轉帳，在餘額上與繳款無從區分。要做只能用繳費快照已存的 `paidAmount` 逐期推。

### 裁示（AskUserQuestion 選定）

- 溢繳語義：**只放寬入口，不抵扣**——溢繳只反映在已用／可用額度，下期應繳照樣是該期消費全額；engine 與推播口徑零改動。
- 紅點位置：導覽列「明細」＋明細頁「發票載具」分頁，**不放首頁鈴鐺**。
- 「新發票」定義：上次打開發票分頁之後爬蟲新抓到的；已讀時間**跨裝置同步**。

### ① 繳款與繳費分成兩個入口

`repo.payCreditCardStatement` 的 `period` 改為可省略，省略時只寫轉帳、不寫 `creditCardStatements` 快照。

**這是模型判斷、不是使用者指定，理由必須留著**：直接放寬原本那顆「繳費」鈕的顯示條件會寫出快照，於是本期還在累計時先預繳 → 該期提早標已繳 → `dueCardPayments` 跳過它 → **之後刷的消費永遠不再提醒繳費**。所以期別卡的「繳費」（綁帳單、標已繳）維持原顯示條件，額度摘要卡另加「繳款」（只寫轉帳、隨時可按、金額預帶已用額度）。

`PaySheet` 改吃 `request`（`{ period }` 或 `{ period: null }`），標題、預設金額、按鈕文案依模式切換；金額與應繳不同時顯示多繳／少繳提示（警告＋允許，不擋存）。

### ② 新發票紅點

- `src/lib/unseenInvoices.js`（純函式、可離線驗算）：`unseenInvoices(invoices, seenAt)`＝`inbox` ＋ 非 `manual` ＋ `createdAt` 晚於已讀時間；`nextSeenAt(unseen, now)` 取 max(現在, 未讀最晚 `createdAt`)——只寫「現在」的話，裝置時鐘比爬蟲那台慢就永遠消不掉紅點。
- `useUnseenInvoices` 三處共用（`BottomNav`／`Sidebar`／`TransactionsPage` 分頁列），settings 未載入時回空陣列，避免每次開 App 閃一下。
- 已讀時間寫 `settings.invoiceSeenAt`（docs/01 已補），只在 `InvoicePanel` 掛載且有未讀時寫。
- 爬蟲重抓既有 inbox 發票時保留原 `createdAt`（`firestore_upload.py`），故同一張不會每天重新變新；其 `_now_iso` 早已對齊前端 `toISOString`，判定仍以 `Date.parse` 比數字、不依賴兩端格式永遠一致。

### 進度

離線驗算 **15/15**（手動／已歸帳／已略過不算、時間相等不算、時區字串反例、時鐘偏差、標已讀後新抓到的仍會亮）；改動 8 檔 lint 零新增警告、`npm run build` 通過；dev server 量測紅點外框高度等於圖示本身（桌面 14px、手機 18px），版面不位移、console 乾淨。

**已使用者測試驗收通過（2026-09-16），發布 v1.9.0。**

> **部署注意**：本輪 `engine.js`／`notifications.js`／`date.js` 零改動，**不需要** `firebase deploy --only functions`。

## 保留／明確不做（本輪拍板）

- **品項級歷史學習**（品項名 token → 分類的離線投票）：不做。語料只有「單一分類的歸帳交易」才有明確標註——拆帳交易的 note 是整筆共用、對不回單列，資料成長太慢；LLM 已看得到品項與金額，這層邊際效益低。
- **歸帳當下即時呼叫 LLM**：不做。維持爬蟲同步後批次 ＋ 發票匣「重新分析」手動觸發。即時呼叫會讓開表單等 1–3 秒網路往返，且同一張發票反覆開就反覆計費。
- **Project 單值專案維度**：不做。「一個項目多個標籤」已由 Tag 涵蓋，再做一套單值分群只會重疊。
- 標籤的報表分頁／首頁專案卡／標籤詳情頁：本輪不做，需要時再議。
- 自訂起訖區間報表：批次 4 只做年視角，自訂區間保留。
- iOS 完整推播引導 Sheet：主力裝置 Android，保留為選配。
- 淨資產歷史回補：缺歷史股價，混合口徑誤導，不做。
- 照片附件、多幣別、密碼鎖、系統 Widget：維持既有決策不做。
