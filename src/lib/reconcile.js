// 信用卡自動對帳：銀行帳單逐筆明細 vs App 該期消費，逐筆配對（docs/10 §3）。
// 只比總額分不開「延後」與「漏記」兩股相反的差異，所以必須逐筆；
// 配對看銀行的「消費日」而非請款日——各店家請款延遲不同，但消費日與記帳日相近。
// 純函式、不 import 任何有 firebase 相依的檔，供 node:test 直接跑。

export const DEFAULT_WINDOW_DAYS = 3

const DAY_MS = 86400000
function dayNum(str) {
  const [y, m, d] = str.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / DAY_MS
}

export const signedAmount = (tx) => (tx.type === 'expense' ? tx.amount : -tx.amount)

// 去掉空白與常見分隔符後比字元二元組重疊；銀行描述常是「全聯福利中心－澎湖馬公」
// 而 App 只記「全聯」，所以分母取較短的一方
function normalize(s) {
  return (s ?? '').toLowerCase().replace(/[\s\-－_*＊()（）.,，。/／]/g, '')
}
export function nameSimilarity(a, b) {
  const x = normalize(a)
  const y = normalize(b)
  if (!x || !y) return 0
  if (x.includes(y) || y.includes(x)) return 1
  const grams = (s) => {
    const out = new Set()
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
    if (s.length === 1) out.add(s)
    return out
  }
  const gx = grams(x)
  const gy = grams(y)
  let hit = 0
  for (const g of gx) if (gy.has(g)) hit++
  return hit / Math.min(gx.size, gy.size)
}

// App 側候選：入帳日落在該期的消費，加上消費日在結帳日以前、但入帳日已被挪到結帳日之後的
// （銀行這期可能已經收了，例如上次延後得太保守）。
export function reconcileCandidates(account, txns, period) {
  return txns.filter((tx) => {
    if (tx.accountId !== account.id) return false
    if (tx.type !== 'expense' && tx.type !== 'income') return false
    const postedOn = tx.postingDate || tx.tradeDate
    if (postedOn >= period.periodStart && postedOn <= period.periodEnd) return true
    return postedOn > period.periodEnd && tx.tradeDate <= period.periodEnd
  })
}

// bankLines：[{ txDate, postDate?, amount, desc }]，amount 有號（消費正、退款負）
// appCharges：交易陣列（reconcileCandidates 的結果）
// labelOf：取 App 交易的名稱（商家／備註），用於同金額多筆時的平手判定
// 回傳 { pairs: [{ bankIndex, txId }], appOnly: txId[], bankOnly: bankIndex[] }
export function reconcile(appCharges, bankLines, { windowDays = DEFAULT_WINDOW_DAYS, labelOf = () => '' } = {}) {
  const candidates = []
  bankLines.forEach((line, bankIndex) => {
    const lineDay = dayNum(line.txDate || line.postDate)
    for (const tx of appCharges) {
      if (signedAmount(tx) !== line.amount) continue
      const gap = Math.abs(dayNum(tx.tradeDate) - lineDay)
      if (gap > windowDays) continue
      candidates.push({ bankIndex, txId: tx.id, gap, sim: nameSimilarity(line.desc, labelOf(tx)) })
    }
  })
  // 先配最有把握的：日期差小者優先，同差距比名稱相似度。同金額多筆時不會被先到的一筆搶走較合適的對象
  candidates.sort((a, b) => a.gap - b.gap || b.sim - a.sim)

  const usedBank = new Set()
  const usedTx = new Set()
  const pairs = []
  for (const c of candidates) {
    if (usedBank.has(c.bankIndex) || usedTx.has(c.txId)) continue
    usedBank.add(c.bankIndex)
    usedTx.add(c.txId)
    pairs.push({ bankIndex: c.bankIndex, txId: c.txId })
  }
  pairs.sort((a, b) => a.bankIndex - b.bankIndex)
  return {
    pairs,
    appOnly: appCharges.filter((t) => !usedTx.has(t.id)).map((t) => t.id),
    bankOnly: bankLines.map((_, i) => i).filter((i) => !usedBank.has(i)),
  }
}

// 套用配對結果要寫的入帳日。
//   對上、但目前入帳日在該期之外（先前延後過）→ 拉回該期：max(消費日, 期初)
//   只有 App 有、目前在該期內 → 延後到結帳日隔天
//   其他（對上且已在期內、只有 App 有且早已延後）→ 不動
export function postingUpdates(appCharges, result, period, nextDay) {
  const byId = new Map(appCharges.map((t) => [t.id, t]))
  const inPeriod = (t) => {
    const p = t.postingDate || t.tradeDate
    return p >= period.periodStart && p <= period.periodEnd
  }
  const out = []
  for (const { txId } of result.pairs) {
    const t = byId.get(txId)
    if (t && !inPeriod(t)) {
      out.push({ id: t.id, postingDate: t.tradeDate > period.periodStart ? t.tradeDate : period.periodStart })
    }
  }
  for (const txId of result.appOnly) {
    const t = byId.get(txId)
    if (t && inPeriod(t)) out.push({ id: t.id, postingDate: nextDay })
  }
  return out
}
