import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  InvosError,
  createInvosClient,
  keyExpiryStage,
  normalizeInvoice,
  parseRpcReply,
  periodOf,
  periodsToFetch,
  planWrites,
  previousPeriod,
  shiftDate,
  syncInvoices,
} from './invos.js'

const raw = (over = {}) => ({
  invoice_number: 'AA00000001',
  invoice_datetime: '2026-12-17 00:10:00 +0800',
  currency: 'TWD',
  price: '95',
  local_price: '95',
  type: 'carrier',
  carrier: { type: '3J0002', name: '' },
  seller: { name: '測試商店' },
  items: [
    { name: '燉飯', quantity: '1.0000', unit_price: '99.0000', total_price: '99.0000' },
    { name: '折扣', quantity: '1.0000', unit_price: '0.0000', total_price: '-4.0000' },
  ],
  ...over,
})
const appInvoice = (over = {}) => ({
  id: 'AA00000001',
  invoiceNumber: 'AA00000001',
  invoiceDate: '2026-12-17',
  merchant: '測試商店',
  totalAmount: 95,
  status: 'inbox',
  source: 'carrier_api',
  ...over,
})

test('期別：奇數月併入下一個偶數月、跨年往前推', () => {
  assert.equal(periodOf('2026-11-01'), '11512')
  assert.equal(periodOf('2027-01-01'), '11602')
  assert.equal(previousPeriod('11602'), '11512')
  assert.equal(previousPeriod('11512'), '11510')
  assert.equal(shiftDate('2027-01-05', -14), '2026-12-22')
})

test('金鑰到期提醒：14 天、3 天、過期三階段，到期當天仍有效', () => {
  const today = '2026-12-19'
  assert.equal(keyExpiryStage('2027-01-03', today), null)
  assert.equal(keyExpiryStage('2027-01-02', today), 'd14')
  assert.equal(keyExpiryStage('2026-12-22', today), 'd3')
  assert.equal(keyExpiryStage('2026-12-19', today), 'd3')
  assert.equal(keyExpiryStage('2026-12-18', today), 'expired')
})

test('轉換：台灣日期不位移、折扣列保留負數、手機條碼沿用既有名稱', () => {
  const inv = normalizeInvoice(raw())
  assert.equal(inv.invoiceDate, '2026-12-17')
  assert.equal(inv.carrierId, '手機條碼')
  assert.deepEqual(inv.lineItems[1], { name: '折扣', qty: 1, unitPrice: 0, amount: -4 })
  assert.ok(!('originalCurrency' in inv))
})

test('轉換：外幣以台幣金額入帳並保留原幣，品項同步換算', () => {
  const inv = normalizeInvoice(
    raw({ currency: 'USD', price: '21', local_price: '630', items: [{ name: 'Plan', quantity: '1', unit_price: '20', total_price: '20' }] }),
  )
  assert.equal(inv.totalAmount, 630)
  assert.equal(inv.currency, 'TWD')
  assert.equal(inv.originalCurrency, 'USD')
  assert.equal(inv.originalAmount, 21)
  assert.equal(inv.lineItems[0].amount, 600)
})

test('轉換：紙本掃描沒有載具也能用；缺號碼或金額回 null', () => {
  assert.equal(normalizeInvoice(raw({ type: 'scanned', carrier: null })).carrierId, '紙本掃描')
  assert.equal(normalizeInvoice(raw({ invoice_number: '' })), null)
  assert.equal(normalizeInvoice(raw({ price: null })), null)
})

test('寫入：已有品名的發票完全不動', () => {
  const { creates, patches } = planWrites([normalizeInvoice(raw())], [appInvoice({ lineItems: [{ name: '原本的' }] })], '2026-12-01')
  assert.deepEqual([creates, patches], [[], []])
})

test('寫入：已歸帳只補品項，不碰金額與狀態', () => {
  const rec = normalizeInvoice(raw({ currency: 'USD', price: '95', local_price: '2850' }))
  const { patches } = planWrites([rec], [appInvoice({ status: 'recorded' })], '2026-12-01')
  assert.deepEqual(Object.keys(patches[0].data), ['lineItems'])
})

test('寫入：存摺也沒品名時不產生空的更新', () => {
  const { patches } = planWrites([normalizeInvoice(raw({ items: [] }))], [appInvoice()], '2026-12-01')
  assert.deepEqual(patches, [])
})

test('寫入：未歸帳的外幣被當台幣 → 修正金額', () => {
  const rec = normalizeInvoice(raw({ currency: 'USD', price: '21', local_price: '630' }))
  const { patches } = planWrites([rec], [appInvoice({ totalAmount: 21 })], '2026-12-01')
  assert.equal(patches[0].data.totalAmount, 630)
  assert.equal(patches[0].amountFixed, true)
})

test('寫入：起始日之前的舊發票不匯入', () => {
  assert.equal(planWrites([normalizeInvoice(raw())], [], '2026-12-18').creates.length, 0)
  assert.equal(planWrites([normalizeInvoice(raw())], [], '2026-12-17').creates.length, 1)
})

test('店名：漏掉的「○」依既有店名還原，對應不唯一就不猜', () => {
  const rec = normalizeInvoice(raw({ invoice_number: 'BB1', seller: { name: '全家第一一分公司' } }))
  const a = appInvoice({ merchant: '全家第一○一分公司' })
  const b = appInvoice({ id: 'x', invoiceNumber: 'x', merchant: '全家第一一分公司' })
  assert.equal(planWrites([rec], [a], '2026-12-01').creates[0].merchant, '全家第一○一分公司')
  assert.equal(planWrites([rec], [a, b], '2026-12-01').creates[0].merchant, '全家第一一分公司')
})

test('要查的期別：本期、上期，加上缺品名的期別；手動新增的不算', () => {
  const list = [
    appInvoice({ invoiceDate: '2026-07-01' }),
    appInvoice({ invoiceDate: '2026-05-01', source: 'manual' }),
    appInvoice({ invoiceDate: '2026-03-01', lineItems: [{ name: '有' }] }),
  ]
  assert.deepEqual(periodsToFetch(list, '2026-12-19'), ['11512', '11510', '11508'])
})

// ── 客戶端 ──
const reply = (status, body = '', headers = {}) =>
  new Response(body, { status, headers: { 'content-type': 'application/json', ...headers } })

// 依 JSON-RPC method 回應的假伺服器
function fakeServer(tool, log = []) {
  return async (url, init) => {
    const msg = JSON.parse(init.body)
    log.push({ msg, init })
    if (msg.id == null) return reply(202)
    const result =
      msg.method === 'initialize'
        ? { protocolVersion: '2025-06-18' }
        : { content: [{ type: 'text', text: JSON.stringify(tool(msg.params)) }] }
    return reply(200, JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }), { 'mcp-session-id': 's1' })
  }
}

test('客戶端：抓完所有分頁，帶 session 且不跟隨轉址', async () => {
  const log = []
  const fetchImpl = fakeServer(
    ({ arguments: a }) => ({ invoices: [raw({ invoice_number: `P${a.page}` })], paging: { total_pages: 3 } }),
    log,
  )
  const list = await createInvosClient('inv_x', { fetchImpl }).listInvoices('11512')
  assert.deepEqual(list.map((r) => r.invoice_number), ['P1', 'P2', 'P3'])
  assert.equal(log.at(-1).init.redirect, 'manual')
  assert.equal(log.at(-1).init.headers['Mcp-Session-Id'], 's1')
})

test('客戶端：讀不到分頁資訊就失敗，不把部分結果當成功', async () => {
  const fetchImpl = fakeServer(() => ({ invoices: [raw()] }))
  await assert.rejects(createInvosClient('inv_x', { fetchImpl }).listInvoices('11512'), /格式有變/)
})

test('客戶端：401 立刻回報金鑰問題、不重試；訊息不含金鑰', async () => {
  let calls = 0
  const fetchImpl = async () => ((calls += 1), reply(401))
  await assert.rejects(createInvosClient('inv_secret', { fetchImpl }).verify(), (e) => {
    assert.ok(e instanceof InvosError)
    assert.equal(e.code, 'auth')
    assert.ok(!e.message.includes('inv_secret'))
    return true
  })
  assert.equal(calls, 1)
})

test('客戶端：斷線與 5xx 會重試，恢復後成功；一直失敗則報錯', async () => {
  const ok = fakeServer(() => ({ period: '11512' }))
  let n = 0
  const flaky = async (...a) => {
    n += 1
    if (n === 1) throw new Error('socket')
    if (n === 2) return reply(503)
    return ok(...a)
  }
  const sleep = async () => {}
  await createInvosClient('inv_x', { fetchImpl: flaky, sleep }).verify()
  await assert.rejects(
    createInvosClient('inv_x', { fetchImpl: async () => reply(503), sleep }).verify(),
    (e) => e.code === 'service' && /503/.test(e.message),
  )
})

test('回應解析：SSE 取對應 id，服務錯誤往外拋', () => {
  const sse = 'event: message\r\ndata: {"id":1,"result":{"a":1}}\r\n\r\nevent: message\r\ndata: {"id":2,"result":{"a":2}}\r\n\r\n'
  assert.deepEqual(parseRpcReply('text/event-stream', sse, 2), { a: 2 })
  assert.throws(() => parseRpcReply('application/json', '{"id":1,"error":{"message":"bad"}}', 1), /bad/)
  assert.throws(() => parseRpcReply('text/html', '<html>', 1), /格式/)
})

// ── 同步（記憶體假資料庫，模擬 create／前置條件的衝突行為）──
function fakeDb(seed) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, { data: v, updateTime: 1 }]))
  const fail = (code) => Object.assign(new Error(`code ${code}`), { code })
  const docRef = (path) => ({
    collection: (name) => colRef(`${path}/${name}`),
    get: async () => ({ exists: store.has(path), data: () => store.get(path)?.data }),
    create: async (data) => {
      if (store.has(path)) throw fail(6)
      store.set(path, { data, updateTime: 1 })
    },
    update: async (data, { lastUpdateTime }) => {
      const cur = store.get(path)
      if (!cur) throw fail(5)
      if (cur.updateTime !== lastUpdateTime) throw fail(9)
      store.set(path, { data: { ...cur.data, ...data }, updateTime: cur.updateTime + 1 })
    },
    delete: async () => void store.delete(path),
  })
  const colRef = (path) => ({
    doc: (id) => docRef(`${path}/${id}`),
    get: async () => ({
      docs: [...store]
        .filter(([k]) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'))
        .map(([k, v]) => ({ id: k.slice(path.length + 1), data: () => v.data, updateTime: v.updateTime })),
    }),
  })
  return { store, collection: colRef }
}
const INV = 'users/u/invoices/'
const SUG = 'users/u/invoiceSuggestions/'
const opts = { uid: 'u', today: '2026-12-19', importFrom: '2026-12-05', nowIso: 'now' }
const clientOf = (rows, hook) => ({ listInvoices: async (p) => (await hook?.(), p === '11512' ? rows : []) })

test('同步：新增、補品名、作廢 AI 舊建議；重跑一次不再變動', async () => {
  const db = fakeDb({
    [`${INV}AA00000001`]: appInvoice(),
    [`${INV}AA00000002`]: appInvoice({ id: 'AA00000002', invoiceNumber: 'AA00000002', status: 'recorded', transactionId: 't' }),
    [`${SUG}AA00000001`]: { source: 'ai' },
  })
  const client = clientOf([raw(), raw({ invoice_number: 'AA00000002' }), raw({ invoice_number: 'AA00000003' })])
  assert.deepEqual(await syncInvoices({ db, client, ...opts }), { fetched: 3, created: 1, refilled: 2, reclassify: 1 })
  const recorded = db.store.get(`${INV}AA00000002`).data
  assert.equal(recorded.status, 'recorded')
  assert.equal(recorded.transactionId, 't')
  assert.equal(recorded.lineItems.length, 2)
  assert.ok(!db.store.has(`${SUG}AA00000001`))
  assert.deepEqual(await syncInvoices({ db, client, ...opts }), { fetched: 3, created: 0, refilled: 0, reclassify: 0 })
})

test('同步：歷史比對的建議與品名無關，保留', async () => {
  const db = fakeDb({ [`${INV}AA00000001`]: appInvoice(), [`${SUG}AA00000001`]: { source: 'history' } })
  await syncInvoices({ db, client: clientOf([raw()]), ...opts })
  assert.ok(db.store.has(`${SUG}AA00000001`))
})

test('同步：抓取期間使用者剛好歸帳 → 不覆寫，留待下次', async () => {
  const db = fakeDb({ [`${INV}AA00000001`]: appInvoice() })
  const recordNow = () => db.store.set(`${INV}AA00000001`, { data: appInvoice({ status: 'recorded' }), updateTime: 9 })
  const r = await syncInvoices({ db, client: clientOf([raw()], recordNow), ...opts })
  assert.equal(r.refilled, 0)
  assert.deepEqual(db.store.get(`${INV}AA00000001`).data, appInvoice({ status: 'recorded' }))
})

test('同步：對方改格式時報錯，不當成沒有新發票', async () => {
  const db = fakeDb({})
  await assert.rejects(syncInvoices({ db, client: clientOf([{ number: 'x' }]), ...opts }), /格式有變/)
  assert.equal(db.store.size, 0)
})
