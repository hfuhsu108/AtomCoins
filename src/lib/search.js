// 明細全域搜尋的純函式（docs/09 批次 1）。跨月、純 client-side filter；
// DataProvider 已整包在記憶體，個人資料量無壓力。所有條件 AND 組合。
import { resolveMerchant } from './merchant.js'

// 交易總額：收支取拆帳列合計，其餘型別取 amount
function txTotal(tx) {
  if (tx.type === 'expense' || tx.type === 'income') {
    return (tx.splits ?? []).reduce((s, sp) => s + sp.amount, 0)
  }
  return tx.amount ?? 0
}

// 報表把「沒有分類」的拆帳列歸在這個 id（engine.categoryStatsRange），點進明細時沿用
export const NO_CATEGORY = '__uncat'

// 選母分類含其子分類（與報表併入母分類的口徑一致）
function sameCategory(id, wanted, lookups) {
  if (id == null) return wanted === NO_CATEGORY
  return id === wanted || lookups.cat[id]?.parentId === wanted
}

// 標籤取用口徑：拆帳列有自己的標籤就用它、沒有才繼承交易層。與 backup.js 的 CSV 匯出同一條規則，
// 兩邊漂移會讓搜尋合計與匯出檔對不上。標籤的唯一真值在 splits[].tagIds，交易層只有代墊拆出的應收在用。
function tagIdsOf(tx, sp) {
  return sp?.tagIds?.length ? sp.tagIds : tx.tagIds ?? []
}

// 多標籤為 OR（任一命中），與交易型別多選一致
function hitAny(ids, wanted) {
  return ids.some((id) => wanted.includes(id))
}

// 某拆帳列是否同時符合分類與標籤條件（沒設的條件視為符合）
function rowMatches(tx, sp, { categoryId, tagIds = [] }, lookups) {
  if (categoryId && !sameCategory(sp.categoryId, categoryId, lookups)) return false
  return tagIds.length === 0 || hitAny(tagIdsOf(tx, sp), tagIds)
}

// 收支逐拆帳列比對。轉帳的分類只在手續費上，報表也把它算進支出，所以同樣要找得到。
// 其餘型別沒有分類；標籤則比對交易層——代墊拆出的應收沒有 splits，標籤存在交易層。
function rowsMatch(tx, criteria, lookups) {
  const { categoryId, tagIds = [] } = criteria
  if (!categoryId && tagIds.length === 0) return true
  if (tx.type === 'expense' || tx.type === 'income') {
    return (tx.splits ?? []).some((sp) => rowMatches(tx, sp, criteria, lookups))
  }
  if (categoryId && !(tx.type === 'transfer' && tx.fee > 0 && sameCategory(tx.feeCategoryId, categoryId, lookups))) return false
  return tagIds.length === 0 || hitAny(tx.tagIds ?? [], tagIds)
}

// 關鍵字比對 note／merchant／拆帳列分類名／標籤名／counterparty 名；純數字時另比對交易總額精確相等
function matchKeyword(tx, kw, kwNum, total, lookups) {
  const hay = []
  if (tx.note) hay.push(tx.note)
  if (tx.merchant) hay.push(tx.merchant)
  for (const sp of tx.splits ?? []) {
    if (sp.note) hay.push(sp.note)
    const cat = lookups.cat[sp.categoryId]
    if (cat) {
      hay.push(cat.name)
      const parent = cat.parentId ? lookups.cat[cat.parentId] : null
      if (parent) hay.push(parent.name)
    }
  }
  // 標籤名也可直接打字搜到，不必先選條件
  for (const id of new Set([...(tx.tagIds ?? []), ...(tx.splits ?? []).flatMap((sp) => sp.tagIds ?? [])])) {
    const tag = lookups.tag?.[id]
    if (tag?.name) hay.push(tag.name)
  }
  const cp = lookups.cp[tx.counterpartyId]
  if (cp?.name) hay.push(cp.name)
  if (hay.join(' ').toLowerCase().includes(kw)) return true
  if (kwNum != null && total === kwNum) return true
  return false
}

// criteria: { keyword, types:[], categoryId, accountId, merchant, tagIds:[], dateFrom, dateTo, amountMin, amountMax }
// lookups: { cat, acc, cp, tag, merchantOf }（id → entity，同 TransactionsPage；merchantOf(tx) 回別名後的商家名）
export function filterTransactions(txns, criteria, lookups) {
  const {
    keyword, types = [], accountId, merchant,
    dateFrom, dateTo, amountMin, amountMax,
  } = criteria
  const kw = keyword?.trim().toLowerCase()
  const kwNum = kw && /^\d+$/.test(kw) ? Number(kw) : null
  const min = amountMin != null && amountMin !== '' ? Number(amountMin) : null
  const max = amountMax != null && amountMax !== '' ? Number(amountMax) : null

  return txns.filter((tx) => {
    if (types.length > 0 && !types.includes(tx.type)) return false
    if (accountId && ![tx.accountId, tx.fromAccountId, tx.toAccountId].includes(accountId)) return false
    if (merchant && lookups.merchantOf(tx) !== merchant) return false
    if (!rowsMatch(tx, criteria, lookups)) return false
    if (dateFrom && (tx.tradeDate ?? '') < dateFrom) return false
    if (dateTo && (tx.tradeDate ?? '') > dateTo) return false
    const total = txTotal(tx)
    if (min != null && total < min) return false
    if (max != null && total > max) return false
    if (kw && !matchKeyword(tx, kw, kwNum, total, lookups)) return false
    return true
  })
}

// ── 分頁感知搜尋（明細頁的股票／發票分頁）────────────────────────────
// 帳本分頁條件多，走上方的 filterTransactions ＋ 專屬 SearchPanel；
// 這兩個分頁只需要關鍵字過濾「當前正在看的那份清單」，故各自一個薄函式。

function normalizeKw(keyword) {
  return keyword?.trim().toLowerCase() ?? ''
}

// 任一欄位含關鍵字即命中（大小寫不敏感、略過空值）
function hitAnyField(fields, kw) {
  return fields.some((f) => f && String(f).toLowerCase().includes(kw))
}

// 股票交易紀錄：代號／股名／備註／券商名
export function filterStockTxns(list, keyword, brokerMap = {}) {
  const kw = normalizeKw(keyword)
  if (!kw) return list
  return list.filter((t) => hitAnyField([t.symbol, t.name, t.note, brokerMap[t.brokerId]?.name], kw))
}

// 持股與已實現損益：兩者都是 computeHoldings 的聚合結果，
// 只帶得出代號與股名（沒有 note／brokerId 可比對）
export function filterBySymbol(list, keyword) {
  const kw = normalizeKw(keyword)
  if (!kw) return list
  return list.filter((h) => hitAnyField([h.symbol, h.name], kw))
}

// 發票：商家原始名與別名解析後的顯示名都比對——使用者記得的通常是別名後的店名，
// 但清單上顯示的也是別名，只比對其中一邊都會出現「看得到卻搜不到」。
export function filterInvoices(list, keyword, aliases = []) {
  const kw = normalizeKw(keyword)
  if (!kw) return list
  return list.filter((inv) =>
    hitAnyField(
      [
        inv.merchant,
        resolveMerchant(inv.merchant, aliases),
        inv.invoiceNumber,
        inv.carrierId,
        inv.note,
        ...(inv.lineItems ?? []).map((it) => it.name),
      ],
      kw,
    ),
  )
}

// 結果合計：筆數＋支出／收入總額（拆帳列口徑，轉帳手續費算支出，與月摘要一致）。
// 有分類或標籤條件時只加總命中的拆帳列：一筆 1000 元裡只有 300 元那列是餐飲，
// 餐飲花費就是 300——整筆加總會高估，也會和報表對不上。
export function searchTotals(txns, criteria = {}, lookups = { cat: {} }) {
  let expense = 0
  let income = 0
  for (const tx of txns) {
    if (tx.type === 'transfer') expense += tx.fee ?? 0
    if (tx.type !== 'expense' && tx.type !== 'income') continue
    const amount = (tx.splits ?? []).reduce(
      (sum, sp) => sum + (rowMatches(tx, sp, criteria, lookups) ? sp.amount : 0),
      0,
    )
    if (tx.type === 'expense') expense += amount
    else income += amount
  }
  return { count: txns.length, expense, income }
}
