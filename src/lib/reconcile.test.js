import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reconcile, reconcileCandidates, postingUpdates, nameSimilarity } from './reconcile.js'

const card = { id: 'card' }
const period = { periodStart: '2026-11-16', periodEnd: '2026-12-15' }
const exp = (id, tradeDate, amount, merchant, postingDate) => ({
  id, type: 'expense', accountId: 'card', tradeDate, postingDate: postingDate ?? tradeDate, amount, merchant,
})
const line = (txDate, amount, desc) => ({ txDate, amount, desc })
const labelOf = (t) => t.merchant ?? ''

test('全部對上：無延後、無漏記', () => {
  const app = [exp('a', '2026-11-20', 120, '全聯'), exp('b', '2026-12-01', 450, '中油')]
  const bank = [line('2026-11-20', 120, '全聯福利中心'), line('2026-12-01', 450, '台灣中油')]
  const r = reconcile(app, bank, { labelOf })
  assert.deepEqual(r.pairs, [{ bankIndex: 0, txId: 'a' }, { bankIndex: 1, txId: 'b' }])
  assert.deepEqual(r.appOnly, [])
  assert.deepEqual(r.bankOnly, [])
})

test('漏記：銀行有、App 沒有', () => {
  const app = [exp('a', '2026-11-20', 120, '全聯')]
  const bank = [line('2026-11-20', 120, '全聯'), line('2026-11-25', 999, 'NETFLIX')]
  const r = reconcile(app, bank, { labelOf })
  assert.deepEqual(r.bankOnly, [1])
  assert.deepEqual(r.appOnly, [])
})

test('延後與漏記同時發生、金額相同：總額相同也分得出來', () => {
  // 舊做法：App 總額 = 銀行總額 → 判定「不需延後」，兩件事都漏掉
  const app = [exp('a', '2026-11-20', 120, '全聯'), exp('late', '2026-12-14', 300, '王品')]
  const bank = [line('2026-11-20', 120, '全聯'), line('2026-11-28', 300, '誠品')]
  const r = reconcile(app, bank, { labelOf })
  assert.deepEqual(r.appOnly, ['late'])
  assert.deepEqual(r.bankOnly, [1])
})

test('記帳日與銀行消費日差幾天仍配得上，超過容忍天數則不配', () => {
  const app = [exp('a', '2026-11-20', 120, '全聯'), exp('b', '2026-11-01', 80, '7-11')]
  const bank = [line('2026-11-22', 120, '全聯'), line('2026-11-10', 80, '統一超商')]
  const r = reconcile(app, bank, { labelOf })
  assert.deepEqual(r.pairs, [{ bankIndex: 0, txId: 'a' }])
  assert.deepEqual(r.appOnly, ['b'])
  assert.deepEqual(r.bankOnly, [1])
})

test('同金額多筆：依日期最近配對，不被先出現的一筆搶走', () => {
  const app = [exp('x', '2026-11-20', 50, '咖啡'), exp('y', '2026-11-22', 50, '咖啡')]
  const bank = [line('2026-11-22', 50, '咖啡'), line('2026-11-20', 50, '咖啡')]
  const r = reconcile(app, bank, { labelOf })
  assert.deepEqual(r.pairs, [{ bankIndex: 0, txId: 'y' }, { bankIndex: 1, txId: 'x' }])
})

test('同金額同日：以商家名稱相似度決定', () => {
  const app = [exp('m', '2026-11-20', 100, '麥當勞'), exp('s', '2026-11-20', 100, '星巴克')]
  const bank = [line('2026-11-20', 100, '星巴克咖啡馬公店'), line('2026-11-20', 100, '麥當勞澎湖')]
  const r = reconcile(app, bank, { labelOf })
  assert.deepEqual(r.pairs, [{ bankIndex: 0, txId: 's' }, { bankIndex: 1, txId: 'm' }])
})

test('退款：App 收入列對銀行負數', () => {
  const app = [{ id: 'r', type: 'income', accountId: 'card', tradeDate: '2026-11-30', amount: 200 }]
  const r = reconcile(app, [line('2026-11-30', -200, '退貨')], { labelOf })
  assert.deepEqual(r.pairs, [{ bankIndex: 0, txId: 'r' }])
})

test('候選含已延後但消費日在結帳日前的；被銀行收走時拉回本期', () => {
  const txns = [
    exp('in', '2026-12-01', 100, 'A'),
    exp('deferred', '2026-12-14', 300, 'B', '2026-12-16'),
    exp('nextPeriod', '2026-12-20', 50, 'C'),
    exp('other', '2026-12-01', 100, 'A'),
  ]
  txns[3].accountId = 'other-card'
  const cands = reconcileCandidates(card, txns, period)
  assert.deepEqual(cands.map((t) => t.id), ['in', 'deferred'])

  const r = reconcile(cands, [line('2026-12-14', 300, 'B')], { labelOf })
  const updates = postingUpdates(cands, r, period, '2026-12-16')
  assert.deepEqual(updates, [
    { id: 'deferred', postingDate: '2026-12-14' },
    { id: 'in', postingDate: '2026-12-16' },
  ])
})

test('從更早期延後過來、被這期收走：入帳日拉到期初而非消費日', () => {
  const cands = [exp('old', '2026-11-10', 300, 'B', '2026-12-20')]
  const r = reconcile(cands, [line('2026-11-12', 300, 'B')], { labelOf })
  assert.deepEqual(postingUpdates(cands, r, period, '2026-12-16'), [{ id: 'old', postingDate: '2026-11-16' }])
})

test('只有 App 有但早已延後：不重複寫', () => {
  const cands = [exp('d', '2026-12-14', 300, 'B', '2026-12-16')]
  const r = reconcile(cands, [], { labelOf })
  assert.deepEqual(postingUpdates(cands, r, period, '2026-12-16'), [])
})

test('名稱相似度：包含關係為 1，無交集為 0', () => {
  assert.equal(nameSimilarity('全聯', '全聯福利中心'), 1)
  assert.equal(nameSimilarity('麥當勞', '星巴克'), 0)
  assert.equal(nameSimilarity('', '星巴克'), 0)
})
