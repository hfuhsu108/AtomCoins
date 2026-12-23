// 首頁「接下來 7 天」與週期規則的排程推算。皆為純函式。
import { stockPostings } from './engine.js'
import { ruleAccountMissing } from './accountDelete.js'
import { addDays, advanceDate } from './date.js'

export const UPCOMING_DAYS = 7
const MAX_PER_RULE = 10 // 7 天內最多 7 期，多留一點只為擋住壞資料造成的無窮迴圈

// 規則推進一期要寫回的欄位。「記一筆」與「跳過這期」共用，兩者的下次日期才會一致
export function nextOccurrencePatch(rule) {
  const nextDate = advanceDate(rule.nextDate, rule.frequency)
  return rule.endDate && nextDate > rule.endDate ? { nextDate, isActive: false } : { nextDate }
}

// 規則在 limit（含）以前還會發生的日期
function ruleDates(rule, limit) {
  const dates = []
  try {
    let date = rule.nextDate
    while (date && date <= limit && dates.length < MAX_PER_RULE) {
      if (rule.endDate && date > rule.endDate) break
      dates.push(date)
      date = advanceDate(date, rule.frequency)
    }
  } catch {
    // 頻率欄位損壞的規則不會入帳（recurring.js 也會跳過並記錄），這裡只是不列出
    return []
  }
  return dates
}

// 對自己的錢是進（正）還是出（負）；轉帳只是換口袋，回 0
function flowAmount(tx) {
  const amount = tx?.amount ?? 0
  if (tx?.type === 'income' || tx?.type === 'payable') return amount
  if (tx?.type === 'expense' || tx?.type === 'receivable') return -amount
  return 0
}

const SIDE_LABEL = { buy: '買進', sell: '賣出', dividend: '配息' }

// 接下來 days 天（含今天）的卡費、週期收支與股票交割，依日期排序。
// cardDues 由呼叫端傳入 dueCardPayments 的結果，與首頁鈴鐺共用同一份判定。
// 回傳 [{ key, kind, date, title, sub, amount, overdue, to }]，amount 正為進帳、負為支出、0 為轉帳
export function upcomingItems(
  { accounts, transactions, stockTransactions, rules, cardDues },
  asOf,
  days = UPCOMING_DAYS,
) {
  const limit = addDays(asOf, days - 1)
  const accountIds = new Set(accounts.map((a) => a.id))
  const items = []

  for (const d of cardDues) {
    if (d.dueDate > limit) continue
    items.push({
      key: `card|${d.account.id}|${d.periodEnd}`,
      kind: 'card',
      date: d.dueDate,
      title: d.account.name,
      sub: d.autoPay ? '卡費自動扣款' : '卡費',
      amount: -d.amount,
      overdue: d.overdue,
      to: `/card/${d.account.id}?period=${d.periodEnd}`,
    })
  }

  for (const rule of rules) {
    if (!rule.isActive) continue
    const isReminder = rule.postingMode === 'reminder'
    // 帳戶已刪的規則不會自動入帳，列出來會讓人以為錢會動
    if (!isReminder && ruleAccountMissing(rule, accountIds)) continue
    ruleDates(rule, limit).forEach((date, i) => {
      items.push({
        key: `rule|${rule.id}|${date}`,
        kind: 'recurring',
        date,
        title: rule.name ?? '週期項目',
        sub: isReminder ? '待你確認' : '自動入帳',
        amount: flowAmount(rule.payload),
        overdue: isReminder && date < asOf,
        // 只有最早一期能記：記帳頁一次處理一期，記完才輪到下一期
        to: isReminder && i === 0 ? `/add?ruleId=${encodeURIComponent(rule.id)}` : '/settings?section=recurring',
      })
    })
  }

  // 「提前產生」的規則早已建好未來的交易，不會再出現在 nextDate 裡，改從交易找
  const ruleName = new Map(rules.map((r) => [r.id, r.name]))
  for (const tx of transactions) {
    const date = tx.postingDate || tx.tradeDate
    if (!tx.recurringRuleId || date <= asOf || date > limit) continue
    items.push({
      key: `tx|${tx.id}`,
      kind: 'recurring',
      date,
      title: ruleName.get(tx.recurringRuleId) ?? tx.merchant ?? tx.note ?? '週期項目',
      sub: '已排定入帳',
      amount: flowAmount(tx),
      overdue: false,
      to: `/add?id=${tx.id}`,
    })
  }

  for (const stx of stockTransactions) {
    for (const p of stockPostings(stx)) {
      if (p.date < asOf || p.date > limit) continue
      items.push({
        key: `stock|${stx.id}`,
        kind: 'settlement',
        date: p.date,
        title: `${stx.name ?? stx.symbol} ${SIDE_LABEL[stx.side] ?? ''}`.trim(),
        sub: stx.side === 'dividend' ? '配息入帳' : '股票交割',
        amount: p.amount,
        overdue: false,
        to: '/transactions?tab=stock',
      })
    }
  }

  return items.sort((a, b) => (a.date === b.date ? (a.key < b.key ? -1 : 1) : a.date < b.date ? -1 : 1))
}
