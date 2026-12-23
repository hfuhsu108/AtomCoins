import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitProblem, splitsForType, recurringFrequency, formChanged, frequentCategories } from './txForm.js'
import { planAccountDelete, accountDeleteMessage, ruleAccountMissing } from './accountDelete.js'
import { advanceDate } from './date.js'
import { availableShares, sharesBeforeExDate } from './stock.js'
import { accountBalances, outstandingAsOf } from './engine.js'
import { formatCardUsed } from './format.js'

const rows = (...exprs) => exprs.map((expr) => ({ expr }))

test('拆帳：負數列與算不出來的列都要指出是第幾列', () => {
  assert.match(splitProblem(rows('160', '-15')), /第 2 列是負數/)
  assert.match(splitProblem(rows('100', '50/0')), /第 2 列的算式無法計算/)
  assert.match(splitProblem(rows('50/0')), /算式無法計算/)
})

test('拆帳：正常金額、還沒填的列、打到一半的算式都不算問題', () => {
  assert.equal(splitProblem(rows('160', '15')), null)
  assert.equal(splitProblem(rows('160', '')), null)
  assert.equal(splitProblem(rows('100+', '20*3')), null)
})

test('切換收支型別：只清掉不屬於新型別的分類', () => {
  const cats = { food: { kind: 'expense' }, salary: { kind: 'income' } }
  const splits = [{ categoryId: 'food', expr: '1' }, { categoryId: 'salary', expr: '2' }, { categoryId: null, expr: '3' }]
  assert.deepEqual(splitsForType(splits, 'income', cats).map((s) => s.categoryId), [null, 'salary', null])
  assert.deepEqual(splitsForType(splits, 'expense', cats).map((s) => s.categoryId), ['food', null, null])
  assert.equal(splitsForType(splits, 'transfer', cats), splits)
})

test('未存提醒：只看內容有沒有變，列的隨機 key 與游標位置不算', () => {
  const base = { type: 'expense', activeSplit: 0, note: '', splits: [{ key: 'a', expr: '' }] }
  assert.equal(formChanged({ ...base, activeSplit: 1, splits: [{ key: 'b', expr: '' }] }, base), false)
  assert.equal(formChanged({ ...base, type: 'income' }, base, ['type']), false)
  assert.equal(formChanged({ ...base, type: 'income' }, base), true)
  assert.equal(formChanged({ ...base, splits: [{ key: 'a', expr: '5' }] }, base, ['type']), true)
})

test('常用分類：依次數、同次數取最近，過舊與不可用的不算', () => {
  const tx = (type, tradeDate, ...ids) => ({ type, tradeDate, splits: ids.map((categoryId) => ({ categoryId })) })
  const list = [
    tx('expense', '2026-12-01', 'lunch', 'drink'), tx('expense', '2026-12-02', 'lunch'),
    tx('expense', '2026-12-03', 'bus'), tx('expense', '2026-12-04', 'gone', 'gone', 'gone'),
    tx('expense', '2026-01-01', 'old', 'old', 'old'), tx('income', '2026-12-05', 'salary'),
    { type: 'transfer', tradeDate: '2026-12-05' },
  ]
  const opt = { from: '2026-09-01', isUsable: (id) => id !== 'gone' }
  assert.deepEqual(frequentCategories(list, 'expense', opt), ['lunch', 'bus', 'drink'])
  assert.deepEqual(frequentCategories(list, 'expense', { ...opt, limit: 1 }), ['lunch'])
  assert.deepEqual(frequentCategories(list, 'income', opt), ['salary'])
})

test('每月 31 號的週期：過了 2 月要回到 31 號', () => {
  const f = recurringFrequency({ unit: 'month' }, '2026-12-31')
  const dates = ['2026-12-31']
  for (let i = 0; i < 5; i++) dates.push(advanceDate(dates.at(-1), f))
  assert.deepEqual(dates, ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
  assert.deepEqual(recurringFrequency({ unit: 'week', interval: 2 }, '2026-12-31'), { unit: 'week', interval: 2 })
})

const stx = (id, side, shares, tradeDate, more = {}) => ({
  id, side, shares, tradeDate, securitiesAccountId: 'sec', symbol: '2330', price: 100, ...more,
})
const at = { securitiesAccountId: 'sec', symbol: '2330' }

test('可賣股數：只算同帳戶同代號，且扣掉同日與之後已記的賣出', () => {
  const list = [
    stx('a', 'buy', 1000, '2026-01-02'),
    stx('b', 'buy', 9999, '2026-01-02', { symbol: '0050' }),
    stx('c', 'buy', 9999, '2026-01-02', { securitiesAccountId: 'other' }),
    stx('d', 'dividend', 100, '2026-03-02'),
    stx('e', 'sell', 300, '2026-05-02'),
  ]
  assert.equal(availableShares(list, { ...at, tradeDate: '2026-06-01' }), 800)
  // 補登 5/2 之前的賣出，也不能把後面已賣掉的再賣一次
  assert.equal(availableShares(list, { ...at, tradeDate: '2026-04-01' }), 800)
  assert.equal(availableShares(list, { ...at, tradeDate: '2026-02-01' }), 800)
  assert.equal(availableShares(list, { ...at, tradeDate: '2025-12-31' }), 0)
})

test('可賣股數：編輯既有賣出時不把自己算進去，之後買進的也不能先賣', () => {
  const list = [stx('a', 'buy', 1000, '2026-01-02'), stx('s', 'sell', 1000, '2026-02-02'), stx('b', 'buy', 500, '2026-03-02')]
  assert.equal(availableShares(list, { ...at, tradeDate: '2026-02-02' }), 0)
  assert.equal(availableShares(list, { ...at, tradeDate: '2026-02-02', excludeId: 's' }), 1000)
})

test('配息股數：除息日當天的買賣都不影響', () => {
  const buy = stx('a', 'buy', 1000, '2026-01-02')
  const of = (...more) => sharesBeforeExDate([buy, ...more], { ...at, exDate: '2026-07-16' })?.shares
  assert.equal(of(stx('b', 'buy', 500, '2026-07-16')), 1000)
  assert.equal(of(stx('c', 'sell', 400, '2026-07-16')), 1000)
  assert.equal(of(stx('d', 'sell', 400, '2026-07-15')), 600)
})

test('信用卡溢繳要說是溢繳，不能看起來像欠款', () => {
  assert.equal(formatCardUsed(6584), '已用 NT$ 6,584')
  assert.equal(formatCardUsed(-3000), '溢繳 NT$ 3,000')
  // 隱藏金額時也不能從字面看出是溢繳
  assert.equal(formatCardUsed(-3000, { hidden: true }), formatCardUsed(6584, { hidden: true }))
})

test('刪除帳戶：只有還款用過它的借貸要留下，欠款與其他帳戶餘額不變', () => {
  const accounts = [
    { id: 'old', type: 'bank', openingBalance: 0 },
    { id: 'main', type: 'bank', openingBalance: 10000, linkedDebitAccountId: 'old' },
  ]
  const loan = {
    id: 'loan', type: 'receivable', accountId: 'main', amount: 1000, tradeDate: '2026-01-01', postingDate: '2026-01-01',
    repayments: [{ date: '2026-02-01', amount: 300, accountId: 'old' }, { date: '2026-03-01', amount: 200, accountId: 'main' }],
  }
  const own = { id: 'own', type: 'expense', accountId: 'old', amount: 50, tradeDate: '2026-01-01', postingDate: '2026-01-01' }
  const plan = planAccountDelete('old', { transactions: [loan, own], accounts })
  assert.deepEqual(plan.deletes, [{ col: 'transactions', id: 'own' }, { col: 'accounts', id: 'old' }])

  const kept = { ...loan, ...plan.updates.find((u) => u.id === 'loan').data }
  const before = accountBalances(accounts, [loan, own], '2026-12-31').main
  assert.equal(accountBalances([accounts[1]], [kept], '2026-12-31').main, before)
  assert.equal(outstandingAsOf(kept, '2026-12-31'), 500)
  assert.deepEqual(plan.updates.find((u) => u.id === 'main').data, { linkedDebitAccountId: null })
})

test('刪除帳戶：交易被刪的發票要退回未歸帳，確認文字要講清楚範圍', () => {
  const plan = planAccountDelete('old', {
    transactions: [
      { id: 't1', type: 'expense', accountId: 'old', amount: 1 },
      { id: 't2', type: 'expense', accountId: 'main', amount: 1 },
      { id: 't3', type: 'payable', accountId: 'main', amount: 9, repayments: [{ amount: 1, accountId: 'old' }] },
    ],
    invoices: [{ id: 'i1', transactionId: 't1' }, { id: 'i2', transactionId: 't2' }, { id: 'i3', transactionId: null }],
  })
  assert.deepEqual(
    plan.updates.filter((u) => u.col === 'invoices'),
    [{ col: 'invoices', id: 'i1', data: { status: 'inbox', transactionId: null } }],
  )
  const msg = accountDeleteMessage(plan)
  assert.match(msg, /此帳戶有 1 筆關聯記錄/)
  assert.match(msg, /1 筆借貸曾用此帳戶還款/)
  assert.match(msg, /1 張發票會退回未歸帳/)
  assert.doesNotMatch(msg, /週期規則/)
})

test('刪除帳戶：用到它的週期規則要暫停，其他規則不動', () => {
  const recurringRules = [
    { id: 'r1', isActive: true, payload: { accountId: 'old' } },
    { id: 'r2', isActive: true, payload: { accountId: 'main' } },
  ]
  const plan = planAccountDelete('old', { recurringRules })
  assert.deepEqual(plan.updates, [{ col: 'recurringRules', id: 'r1', data: { isActive: false } }])
  assert.equal(ruleAccountMissing(recurringRules[0], new Set(['main'])), true)
  assert.equal(ruleAccountMissing(recurringRules[1], new Set(['main'])), false)
})
