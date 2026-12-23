// 記帳表單的存檔檢查與換算。皆為純函式，從 TransactionForm 抽出來才測得到。
import { toAmount } from './calc.js'

// 拆帳列的金額問題，沒問題回 null。
// 存檔時只留金額大於 0 的列，所以無效或負數的列若放行，存下來的合計會和畫面不同。
export function splitProblem(splits) {
  const many = splits.length > 1
  for (let i = 0; i < splits.length; i++) {
    const amount = toAmount(splits[i].expr)
    if (amount === null) return many ? `第 ${i + 1} 列的算式無法計算，請修正` : '金額的算式無法計算，請修正'
    if (many && amount < 0) return `第 ${i + 1} 列是負數，折扣請直接從那一項的金額扣除`
  }
  return null
}

// 收入與支出的分類各自獨立，切換型別時清掉不屬於新型別的分類，否則會混進另一邊的報表
export function splitsForType(splits, type, catById) {
  if (type !== 'expense' && type !== 'income') return splits
  return splits.map((s) => {
    const cat = catById[s.categoryId]
    return cat && cat.kind !== type ? { ...s, categoryId: null } : s
  })
}

// 表單內容是否和原本不同（ignore 列出不算數的欄位）。拆帳列的 key 是畫面用的隨機值，不比
export function formChanged(current, baseline, ignore = []) {
  const plain = (s) =>
    JSON.stringify(s, (k, v) => (k === 'key' || k === 'activeSplit' || ignore.includes(k) ? undefined : v))
  return plain(current) !== plain(baseline)
}

// 某型別（支出／收入）從 from 起最常用的分類 id。次數相同時，最近用過的排前面
export function frequentCategories(transactions, type, { from, isUsable, limit = 6 }) {
  const stats = new Map()
  for (const t of transactions) {
    if (t.type !== type || t.tradeDate < from) continue
    for (const { categoryId } of t.splits ?? []) {
      if (!isUsable(categoryId)) continue
      const s = stats.get(categoryId) ?? { count: 0, last: '' }
      stats.set(categoryId, { count: s.count + 1, last: t.tradeDate > s.last ? t.tradeDate : s.last })
    }
  }
  return [...stats]
    .sort(([, a], [, b]) => b.count - a.count || (a.last < b.last ? 1 : -1))
    .slice(0, limit)
    .map(([id]) => id)
}

// 週期規則的頻率。錨定「幾號」，否則 31 號的規則被 2 月夾成 28 之後就再也回不到 31（見 date.js advanceDate）
export function recurringFrequency({ unit, interval }, dateStr) {
  return {
    unit,
    interval: interval ?? 1,
    ...(unit === 'week' ? {} : { anchorDay: Number(dateStr.slice(8, 10)) }),
  }
}
