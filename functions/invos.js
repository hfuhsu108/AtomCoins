// 發票存摺（invos）串接：唯讀查詢客戶端＋轉換與寫入規則（docs/11）。
// 本檔不 import firebase，db 一律由呼叫端傳入——測試（invos.test.js）才能在沒有模擬器的電腦上跑。

const INVOS_URL = 'https://mdata-mcp.invos.com.tw/invoice/mcp'
const REQUEST_TIMEOUT_MS = 30_000
const RETRY_DELAYS_MS = [1_000, 3_000]
// 分頁數的安全上限：每頁 150 張，超過代表回應異常，不要無限抓下去
const MAX_PAGES = 50
// 補品名時一次最多回頭查幾個期別（一期兩個月）
const MAX_BACKFILL_PERIODS = 6
const WRITE_CHUNK = 50
const DAY_MS = 86_400_000

// 第一次填金鑰時，往前這麼多天內的發票會入匣；更早的不匯入，避免跟手動記過的帳重複
export const IMPORT_LOOKBACK_DAYS = 14
export const KEY_PATTERN = /^inv_[\x21-\x7e]{8,300}$/

// code：'auth' 金鑰失效（重試沒用，要換金鑰）、'service' 對方服務或網路問題
export class InvosError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'InvosError'
    this.code = code
  }
}

// ── 日期與期別 ───────────────────────────────────────────────
const toUtcMs = (dateStr) => Date.parse(`${dateStr}T00:00:00Z`)

export function shiftDate(dateStr, days) {
  return new Date(toUtcMs(dateStr) + days * DAY_MS).toISOString().slice(0, 10)
}

export function daysUntil(dateStr, today) {
  return Math.round((toUtcMs(dateStr) - toUtcMs(today)) / DAY_MS)
}

// '2026-12-19' → '11512'：民國年＋雙月期的偶數月（奇數月對方會拒絕）
export function periodOf(dateStr) {
  const [y, m] = dateStr.split('-').map(Number)
  return `${y - 1911}${String(m + (m % 2)).padStart(2, '0')}`
}

export function previousPeriod(period) {
  const year = Number(period.slice(0, -2))
  const month = Number(period.slice(-2))
  return month === 2 ? `${year - 1}12` : `${year}${String(month - 2).padStart(2, '0')}`
}

// 金鑰到期提醒階段：14 天前、3 天前、已到期各一次。用區間而非剛好等於，排程漏跑一天也補得到。
export function keyExpiryStage(expiresAt, today) {
  if (!expiresAt) return null
  const left = daysUntil(expiresAt, today)
  if (left < 0) return 'expired'
  if (left <= 3) return 'd3'
  if (left <= 14) return 'd14'
  return null
}

// ── 查詢客戶端（MCP streamable HTTP）─────────────────────────
// 回應可能是 JSON 或 SSE，兩種都取出對應 id 的那則訊息
export function parseRpcReply(contentType, text, id) {
  let messages
  try {
    messages = contentType.includes('text/event-stream')
      ? text
          .replace(/\r\n/g, '\n')
          .split('\n\n')
          .map((event) =>
            event
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).replace(/^ /, ''))
              .join('\n'),
          )
          .filter(Boolean)
          .map((d) => JSON.parse(d))
      : [JSON.parse(text)]
  } catch {
    throw new InvosError('service', '發票存摺回應的格式無法辨識')
  }
  const msg = messages.find((m) => m.id === id)
  if (!msg) throw new InvosError('service', '發票存摺沒有回傳結果')
  if (msg.error) throw new InvosError('service', `發票存摺回報錯誤：${msg.error.message ?? msg.error.code}`)
  return msg.result
}

export function createInvosClient(key, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const headers = {
    Authorization: `Bearer ${key}`,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  }
  let nextId = 0
  let ready = false

  async function post(body) {
    for (let attempt = 0; ; attempt += 1) {
      let res = null
      let text = ''
      try {
        // 不跟隨轉址：避免金鑰被帶到別的網址
        res = await fetchImpl(INVOS_URL, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          redirect: 'manual',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        text = await res.text()
      } catch {
        res = null // 連線中斷或逾時，走下方重試；原始錯誤不往外帶，以免夾帶請求標頭
      }
      if (res?.status === 401 || res?.status === 403) {
        throw new InvosError('auth', '金鑰無效、已過期或已刪除')
      }
      if (res?.ok) return { res, text }
      const retryable = !res || res.status === 429 || res.status >= 500
      if (!retryable || attempt >= RETRY_DELAYS_MS.length) {
        throw new InvosError('service', res ? `發票存摺暫時無法使用（HTTP ${res.status}）` : '連不上發票存摺')
      }
      await sleep(RETRY_DELAYS_MS[attempt])
    }
  }

  async function rpc(method, params) {
    nextId += 1
    const id = nextId
    const { res, text } = await post({ jsonrpc: '2.0', id, method, params })
    const session = res.headers.get('mcp-session-id')
    if (session) headers['Mcp-Session-Id'] = session
    return parseRpcReply(res.headers.get('content-type') ?? '', text, id)
  }

  async function connect() {
    if (ready) return
    const init = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'personal-ledger', version: '1.0' },
    })
    headers['MCP-Protocol-Version'] = init.protocolVersion
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    ready = true
  }

  async function callTool(name, args) {
    await connect()
    const result = await rpc('tools/call', { name, arguments: args })
    if (result.isError) throw new InvosError('service', '發票存摺查詢失敗')
    if (result.structuredContent) return result.structuredContent
    try {
      return JSON.parse((result.content ?? []).map((c) => c.text ?? '').join(''))
    } catch {
      throw new InvosError('service', '發票存摺回應的格式無法辨識')
    }
  }

  return {
    // 驗證金鑰用：能查到目前期別就代表金鑰有效
    async verify() {
      const { period } = await callTool('get_current_invoice_period', {})
      if (!period) throw new InvosError('service', '發票存摺沒有回傳目前期別')
    },
    async listInvoices(period) {
      const all = []
      let total = 1
      for (let page = 1; page <= total; page += 1) {
        const data = await callTool('list_invoices', { period, page })
        total = Number(data.paging?.total_pages)
        // 頁數讀不到就當失敗：只抓到一部分卻回報成功，正是舊爬蟲品名消失的原因
        if (!Array.isArray(data.invoices) || !Number.isInteger(total) || total > MAX_PAGES) {
          throw new InvosError('service', '發票存摺的清單格式有變，需要更新程式')
        }
        all.push(...data.invoices)
      }
      return all
    },
  }
}

// ── 轉換 ─────────────────────────────────────────────────────
const toNumber = (v) => (v == null || v === '' ? NaN : Number(v))

function carrierLabel(raw) {
  if (raw.type === 'scanned') return '紙本掃描'
  return raw.carrier?.name || (raw.carrier?.type === '3J0002' ? '手機條碼' : null)
}

// 回 App 的發票欄位；資料不全（沒號碼、日期或金額）回 null
export function normalizeInvoice(raw) {
  const number = raw?.invoice_number
  const date = String(raw?.invoice_datetime ?? '').slice(0, 10)
  const price = toNumber(raw?.price)
  if (!number || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(price)) return null

  const foreign = !!raw.currency && raw.currency !== 'TWD'
  const local = foreign ? toNumber(raw.local_price) : price
  if (!Number.isFinite(local)) return null
  // 外幣發票的品項也換成台幣，分類拆帳才湊得回總額
  const rate = foreign && price !== 0 ? local / price : 1

  const lineItems = (raw.items ?? [])
    .filter((it) => String(it?.name ?? '').trim())
    .map((it) => {
      const item = { name: String(it.name).trim() }
      const qty = toNumber(it.quantity)
      const unitPrice = toNumber(it.unit_price) * rate
      const amount = toNumber(it.total_price) * rate
      if (Number.isFinite(qty)) item.qty = Math.round(qty)
      if (Number.isFinite(unitPrice)) item.unitPrice = Math.round(unitPrice)
      if (Number.isFinite(amount)) item.amount = Math.round(amount)
      return item
    })

  const carrierId = carrierLabel(raw)
  return {
    id: number,
    invoiceNumber: number,
    invoiceDate: date,
    merchant: raw.seller?.name || raw.seller?.parent_name || '未知商家',
    totalAmount: Math.round(local),
    ...(carrierId ? { carrierId } : {}),
    status: 'inbox',
    source: 'carrier_api',
    currency: 'TWD',
    ...(foreign ? { originalCurrency: raw.currency, originalAmount: price } : {}),
    ...(lineItems.length > 0 ? { lineItems } : {}),
  }
}

export function hasItemNames(invoice) {
  return (invoice.lineItems ?? []).some((it) => String(it?.name ?? '').trim())
}

// 發票存摺的店名會漏掉「○」（第一○一分公司 → 第一一分公司）。拿 App 既有的店名還原，
// 同一家店才不會變成兩家（歷史分類與帳戶建議都靠店名比對）。對應不唯一就不猜。
function merchantRestorer(existing) {
  const known = new Map()
  for (const { merchant } of existing) {
    if (!merchant) continue
    const bare = merchant.replaceAll('○', '')
    if (!known.has(bare)) known.set(bare, new Set())
    known.get(bare).add(merchant)
  }
  return (name) => {
    const hits = known.get(name)
    return hits?.size === 1 ? [...hits][0] : name
  }
}

// ── 寫入規則 ─────────────────────────────────────────────────
// App 沒有的 → 新增（只收 importFrom 之後的）。
// App 已有的 → 只補缺漏，永遠不整份覆寫：
//   缺品名 → 補 lineItems（已歸帳也補，帳目不動）
//   外幣被當成台幣（舊爬蟲不分幣別）→ 只修還沒歸帳、金額仍等於外幣數字的
export function planWrites(records, existing, importFrom) {
  const byNumber = new Map(existing.map((inv) => [inv.invoiceNumber ?? inv.id, inv]))
  const restore = merchantRestorer(existing)
  const creates = new Map()
  const patches = new Map()

  for (const rec of records) {
    const cur = byNumber.get(rec.invoiceNumber)
    if (!cur) {
      if (rec.invoiceDate >= importFrom) creates.set(rec.id, { ...rec, merchant: restore(rec.merchant) })
      continue
    }
    const data = {}
    if (!hasItemNames(cur) && hasItemNames(rec)) data.lineItems = rec.lineItems
    const amountFixed =
      !!rec.originalCurrency &&
      !cur.originalCurrency &&
      cur.status === 'inbox' &&
      cur.totalAmount === Math.round(rec.originalAmount)
    if (amountFixed) {
      data.totalAmount = rec.totalAmount
      data.originalCurrency = rec.originalCurrency
      data.originalAmount = rec.originalAmount
    }
    if (Object.keys(data).length > 0) {
      patches.set(cur.id, { id: cur.id, data, status: cur.status, refilled: !!data.lineItems, amountFixed })
    }
  }
  return { creates: [...creates.values()], patches: [...patches.values()] }
}

// 要查哪些期別：本期＋上期（發票可能晚幾天才上傳），再加上 App 裡還缺品名的期別
export function periodsToFetch(existing, today) {
  const current = periodOf(today)
  const lacking = new Set(
    existing
      .filter((inv) => inv.source !== 'manual' && inv.invoiceDate && !hasItemNames(inv))
      .map((inv) => periodOf(inv.invoiceDate)),
  )
  const recent = [...lacking].sort().reverse().slice(0, MAX_BACKFILL_PERIODS)
  return [...new Set([current, previousPeriod(current), ...recent])]
}

// ── 同步 ─────────────────────────────────────────────────────
// 回 { fetched, created, refilled, reclassify }；抓取失敗會 throw，此時尚未寫入任何資料。
export async function syncInvoices({ db, uid, client, today, importFrom, nowIso }) {
  const user = db.collection('users').doc(uid)
  const invoicesCol = user.collection('invoices')
  const snap = await invoicesCol.get()
  const updateTimes = new Map(snap.docs.map((d) => [d.id, d.updateTime]))
  const existing = snap.docs.map((d) => ({ ...d.data(), id: d.id }))

  const raw = []
  for (const period of periodsToFetch(existing, today)) raw.push(...(await client.listInvoices(period)))
  const records = raw.map(normalizeInvoice).filter(Boolean)
  // 有抓到卻全部看不懂＝對方改了格式，不能當成「沒有新發票」
  if (raw.length > 0 && records.length === 0) {
    throw new InvosError('service', '發票存摺的發票格式有變，需要更新程式')
  }

  const { creates, patches } = planWrites(records, existing, importFrom)
  const result = { fetched: records.length, created: 0, refilled: 0, reclassify: 0 }

  const tasks = [
    ...creates.map((rec) => async () => {
      // create 而非 set：舊爬蟲若剛好同時寫入同一張，不要蓋掉它
      const ok = await ignoreConflict(() =>
        invoicesCol.doc(rec.id).create({ ...rec, createdAt: nowIso, updatedAt: nowIso }),
      )
      if (ok) result.created += 1
    }),
    ...patches.map((p) => async () => {
      // 讀取後使用者剛好歸帳或修改了這張 → 這次放過，下次同步再補
      const ok = await ignoreConflict(() =>
        invoicesCol.doc(p.id).update({ ...p.data, updatedAt: nowIso }, { lastUpdateTime: updateTimes.get(p.id) }),
      )
      if (!ok) return
      if (p.refilled) result.refilled += 1
      if (p.status !== 'inbox') return
      // 沒有品名時 AI 是猜的；補上品名或改了金額後，舊建議作廢重新分析
      const suggestion = user.collection('invoiceSuggestions').doc(p.id)
      const old = await suggestion.get()
      if (old.exists && (p.amountFixed || old.data().source === 'ai')) {
        await suggestion.delete()
        result.reclassify += 1
      }
    }),
  ]
  for (let i = 0; i < tasks.length; i += WRITE_CHUNK) {
    await Promise.all(tasks.slice(i, i + WRITE_CHUNK).map((t) => t()))
  }
  return result
}

// gRPC：5 NOT_FOUND、6 ALREADY_EXISTS、9 FAILED_PRECONDITION 都代表「資料在這期間變了」
async function ignoreConflict(write) {
  try {
    await write()
    return true
  } catch (err) {
    if ([5, 6, 9].includes(err?.code)) return false
    throw err
  }
}
