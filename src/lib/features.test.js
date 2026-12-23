import { test } from 'node:test'
import assert from 'node:assert/strict'
import { categoryStatsRange } from './engine.js'
import { merchantStats, resolveMerchant } from './merchant.js'
import { filterTransactions, searchTotals, NO_CATEGORY } from './search.js'
import { nextOccurrencePatch, upcomingItems } from './upcoming.js'
import { budgetChanges, budgetStatus } from './budget.js'
import { buildRestoreOps, parseBackup, planRestore, withRelated } from './restore.js'

// ── 報表點進明細 ─────────────────────────────────────────────
const categories = [
  { id: 'food', name: '餐飲', kind: 'expense', parentId: null, sortOrder: 0 },
  { id: 'lunch', name: '午餐', kind: 'expense', parentId: 'food', sortOrder: 0 },
  { id: 'daily', name: '日用', kind: 'expense', parentId: null, sortOrder: 1 },
  { id: 'fin', name: '金融', kind: 'expense', parentId: null, sortOrder: 2 },
  { id: 'fee', name: '手續費', kind: 'expense', parentId: 'fin', sortOrder: 0 },
  { id: 'salary', name: '薪資', kind: 'income', parentId: null, sortOrder: 3 },
]
const flow = (id, type, splits, more = {}) => ({
  id, type, tradeDate: '2026-12-10', accountId: 'a',
  amount: splits.reduce((s, [, n]) => s + n, 0),
  splits: splits.map(([categoryId, amount]) => ({ categoryId, amount })),
  ...more,
})
const txns = [
  flow('1', 'expense', [['lunch', 100], ['daily', 50]], { merchant: '統一超商股份有限公司' }),
  flow('2', 'expense', [['food', 30]], { invoiceId: 'inv1' }),
  flow('3', 'expense', [[null, 7], ['gone', 9]]),
  flow('4', 'income', [['salary', 1000]]),
  { id: '5', type: 'transfer', tradeDate: '2026-12-11', amount: 500, fee: 15, feeCategoryId: 'fee', fromAccountId: 'a', toAccountId: 'b' },
  flow('6', 'expense', [['lunch', 999]], { tradeDate: '2026-11-30' }),
]
const invoices = [{ id: 'inv1', merchant: '統一超商股份有限公司' }]
const aliases = [{ match: '統一超商', alias: '小七' }]
const lookups = {
  cat: Object.fromEntries(categories.map((c) => [c.id, c])), cp: {}, tag: {},
  merchantOf: (tx) => resolveMerchant(tx.merchant ?? invoices.find((i) => i.id === tx.invoiceId)?.merchant, aliases),
}
const december = { dateFrom: '2026-12-01', dateTo: '2026-12-31' }

test('報表每一個分類點進明細，合計都等於報表上的數字', () => {
  for (const [kind, types] of [['expense', ['expense', 'transfer']], ['income', ['income']]]) {
    const { rows } = categoryStatsRange(txns, categories, kind, december.dateFrom, december.dateTo)
    assert.ok(rows.length > 0)
    for (const row of rows) {
      const criteria = { ...december, types, categoryId: row.id }
      const totals = searchTotals(filterTransactions(txns, criteria, lookups), criteria, lookups)
      assert.equal(totals[kind], row.amount, row.name + row.id)
    }
  }
  assert.ok(categoryStatsRange(txns, categories, 'expense').rows.some((r) => r.id === NO_CATEGORY))
})

test('報表商家點進明細：含別名與歸帳發票帶來的商家', () => {
  const [top] = merchantStats(txns, invoices, aliases, 'expense', { from: december.dateFrom, to: december.dateTo })
  const criteria = { ...december, types: ['expense'], merchant: top.merchant }
  const found = filterTransactions(txns, criteria, lookups)
  assert.equal(top.merchant, '小七')
  assert.equal(found.length, top.count)
  assert.equal(searchTotals(found, criteria, lookups).expense, top.amount)
})

test('分類與標籤一起篩時，要同一列都符合才算', () => {
  const tx = flow('7', 'expense', [['lunch', 10], ['daily', 20]])
  tx.splits[1].tagIds = ['trip']
  assert.equal(filterTransactions([tx], { categoryId: 'food', tagIds: ['trip'] }, lookups).length, 0)
  const both = { categoryId: 'daily', tagIds: ['trip'] }
  assert.equal(searchTotals(filterTransactions([tx], both, lookups), both, lookups).expense, 20)
})

// ── 接下來 7 天／跳過這期 ────────────────────────────────────
const month = { unit: 'month', interval: 1, anchorDay: 31 }

test('跳過這期：31 號的規則過了 2 月仍回到 31 號，超過結束日就停用', () => {
  const feb = nextOccurrencePatch({ nextDate: '2027-01-31', frequency: month })
  assert.deepEqual(feb, { nextDate: '2027-02-28' })
  assert.deepEqual(nextOccurrencePatch({ ...feb, frequency: month }), { nextDate: '2027-03-31' })
  assert.equal(nextOccurrencePatch({ nextDate: '2026-12-31', frequency: month, endDate: '2027-01-15' }).isActive, false)
})

test('接下來 7 天：含今天到第 7 天，依日期排，不列暫停與帳戶已刪的規則', () => {
  const week = { unit: 'week', interval: 1 }
  const rule = (id, nextDate, more = {}) => ({
    id, name: id, nextDate, isActive: true, postingMode: 'immediate', frequency: week,
    payload: { type: 'expense', amount: 100, accountId: 'a' }, ...more,
  })
  const items = upcomingItems({
    accounts: [{ id: 'a' }],
    transactions: [
      { id: 'd1', type: 'income', amount: 9, tradeDate: '2026-12-20', postingDate: '2026-12-20', recurringRuleId: 'deferred' },
      { id: 'd2', type: 'income', amount: 9, tradeDate: '2026-12-18', postingDate: '2026-12-18', recurringRuleId: 'deferred' },
      { id: 'manual', type: 'expense', amount: 9, tradeDate: '2026-12-20', postingDate: '2026-12-20' },
    ],
    stockTransactions: [
      { id: 's1', side: 'buy', shares: 10, price: 100, fee: 20, name: '台積電', settlementDate: '2026-12-22', settlementBankId: 'a' },
      { id: 's2', side: 'sell', shares: 10, price: 100, fee: 20, tax: 3, name: '台積電', settlementDate: '2026-12-25', settlementBankId: 'a' },
    ],
    rules: [
      rule('last', '2026-12-24'), rule('out', '2026-12-25'), rule('paused', '2026-12-19', { isActive: false }),
      rule('noacct', '2026-12-19', { payload: { type: 'expense', amount: 1, accountId: 'x' } }),
      rule('broken', '2026-12-19', { frequency: { unit: 'day' } }),
      rule('late', '2026-12-15', { postingMode: 'reminder' }),
    ],
    cardDues: [
      { account: { id: 'card', name: '卡' }, periodEnd: '2026-12-12', dueDate: '2026-12-22', amount: 500 },
      { account: { id: 'card2', name: '卡二' }, periodEnd: '2026-12-12', dueDate: '2026-12-25', amount: 500 },
    ],
  }, '2026-12-18')
  assert.deepEqual(items.map((i) => [i.date, i.title, i.amount, i.overdue]), [
    ['2026-12-15', 'late', -100, true],
    ['2026-12-20', '週期項目', 9, false],
    ['2026-12-22', '卡', -500, undefined],
    ['2026-12-22', 'late', -100, false],
    ['2026-12-22', '台積電 買進', -1020, false],
    ['2026-12-24', 'last', -100, false],
  ])
  assert.equal(items[0].to, '/add?ruleId=late')
  assert.equal(items[3].to, '/settings?section=recurring')
})

// ── 分類預算 ────────────────────────────────────────────────
test('分類預算：剩餘＝預算減該分類支出（含子分類），超支為負', () => {
  const list = categories.map((c) => ({ ...c, monthlyBudget: { food: 100, daily: 200 }[c.id] ?? null }))
  const { rows } = categoryStatsRange(txns, list, 'expense', december.dateFrom, december.dateTo)
  const status = budgetStatus(list, rows)
  assert.deepEqual(status.rows.map((r) => [r.id, r.spent, r.left]), [['food', 130, -30], ['daily', 50, 150]])
  assert.equal(status.left, 120)
  assert.equal(budgetStatus(categories, rows), null)
})

test('預算編輯只送出有變的，清空或 0 視為取消', () => {
  const list = [{ ...categories[0], monthlyBudget: 100 }, { ...categories[2], monthlyBudget: 200 }, categories[3]]
  assert.deepEqual(budgetChanges(list, { food: '100', daily: '', fin: '0' }), [{ id: 'daily', monthlyBudget: null }])
  assert.deepEqual(budgetChanges(list, { food: '150' }), [{ id: 'food', monthlyBudget: 150 }])
})

// ── 備份還原 ────────────────────────────────────────────────
const file = (collections) => JSON.stringify({ app: 'AtomCoins', version: 1, uid: 'u', exportedAt: '2026-12-01', collections })
const restore = (backup, current, pick) => {
  const plan = planRestore(parseBackup(file(backup)), current)
  const keys = withRelated(plan, new Set(pick ?? [...plan.missing, ...plan.changed].map((i) => i.key)))
  return { plan, keys, ...buildRestoreOps(plan, keys, current.invoices ?? [], 'TS') }
}

test('不是備份檔或內容損壞時說明原因，不會進到比對', () => {
  assert.throws(() => parseBackup('{'), /不是有效的 JSON/)
  assert.throws(() => parseBackup('{"a":1}'), /不是原子記帳/)
  assert.throws(() => parseBackup(JSON.stringify({ app: 'AtomCoins', version: 2, collections: {} })), /較新/)
  assert.throws(() => parseBackup(file({ accounts: [{ id: 'a/b' }] })), /帳戶.*損壞/)
  assert.throws(() => parseBackup(file({ transactions: [{ id: 't' }] })), /缺少日期/)
})

test('比對：只有時間戳、欄位順序或空值不同視為相同；備份沒有的現有資料不會被動到', () => {
  const plan = planRestore(
    parseBackup(file({ tags: [{ id: '1', name: 'A', color: null, updatedAt: 'x' }, { id: '2', name: 'B' }, { id: '3', name: 'C' }] })),
    { tags: [{ name: 'A', id: '1', updatedAt: 'y' }, { id: '2', name: '改過' }, { id: '9', name: '新的' }] },
  )
  assert.deepEqual([plan.missing.map((i) => i.id), plan.changed.map((i) => i.id), plan.same], [['3'], ['2'], 1])
})

test('補回一筆代墊交易時，同組的另一筆、已刪的對象與繳款紀錄一起回來', () => {
  const t = (id, more) => ({ id, type: 'expense', tradeDate: '2026-12-01', amount: 1, ...more })
  const { keys } = restore(
    {
      transactions: [t('t1', { linkGroupId: 'g' }), t('t2', { linkGroupId: 'g', counterpartyId: 'cp' }), t('t3')],
      counterparties: [{ id: 'cp', name: '小晴' }],
      creditCardStatements: [{ id: 'st', paymentTransactionId: 't1' }],
      netWorthSnapshots: [{ id: '2026-12-01', date: '2026-12-01' }],
    },
    {}, ['transactions/t1'],
  )
  assert.deepEqual([...keys].sort(), ['counterparties/cp', 'creditCardStatements/st', 'transactions/t1', 'transactions/t2'])
})

test('補回帳戶或分期時，一起刪掉的交易也回來', () => {
  const backup = {
    accounts: [{ id: 'a' }],
    transactions: [{ id: 't1', tradeDate: '2026-12-01', accountId: 'a' }, { id: 't2', tradeDate: '2026-12-01', accountId: 'b', installmentPlanId: 'p' }],
    installmentPlans: [{ id: 'p', accountId: 'b' }],
  }
  assert.deepEqual([...restore(backup, {}, ['accounts/a']).keys].sort(), ['accounts/a', 'transactions/t1'])
  assert.deepEqual([...restore(backup, {}, ['installmentPlans/p']).keys].sort(), ['installmentPlans/p', 'transactions/t2'])
})

test('補回的週期規則先暫停；改回內容時保留現在的進度，不會重複入帳', () => {
  const rule = { id: 'r1', name: '房租', nextDate: '2026-06-05', isActive: true }
  assert.equal(restore({ recurringRules: [rule] }, {}).ops[0].data.isActive, false)
  const { ops } = restore({ recurringRules: [rule] }, { recurringRules: [{ ...rule, name: '改名', nextDate: '2027-01-05' }] })
  assert.deepEqual([ops[0].data.name, ops[0].data.nextDate], ['房租', '2027-01-05'])
  // 只有進度不同＝正常往前走，不算「內容不同」
  assert.equal(restore({ recurringRules: [rule] }, { recurringRules: [{ ...rule, nextDate: '2027-01-05' }] }).plan.same, 1)
})

test('補回歸帳交易時發票一起改回已歸帳；已重新歸帳過的就不搶', () => {
  const backup = { transactions: [{ id: 't1', tradeDate: '2026-12-01', invoiceId: 'i' }], invoices: [{ id: 'i', status: 'recorded', transactionId: 't1' }] }
  const inbox = { id: 'i', status: 'inbox', transactionId: null }
  const back = restore(backup, { invoices: [inbox] })
  assert.deepEqual(back.plan.changed, [])
  assert.deepEqual(back.ops[0].data, { id: 'i', status: 'recorded', transactionId: 't1', updatedAt: 'TS' })
  assert.deepEqual(back.undo, [{ col: 'invoices', id: 'i', data: inbox }, { col: 'transactions', id: 't1', data: null }])
  const taken = restore(backup, { invoices: [{ id: 'i', status: 'recorded', transactionId: 't9' }] })
  assert.equal(taken.ops.length, 1)
  assert.equal(taken.ops[0].data.invoiceId, null)
})
