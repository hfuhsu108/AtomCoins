// 從 JSON 備份還原：讀檔驗證 → 與現有資料比對 → 依使用者勾選產生要寫入的內容。皆為純函式。
// 原則：只補回或改回勾選的項目，絕不刪除現有資料。

export const RESTORE_LABELS = {
  transactions: '交易',
  stockTransactions: '股票交易',
  accounts: '帳戶',
  categories: '分類',
  tags: '標籤',
  counterparties: '借貸對象',
  recurringRules: '週期規則',
  templates: '範本',
  installmentPlans: '分期方案',
  creditCardStatements: '帳單繳款紀錄',
  invoices: '發票',
  brokers: '券商',
  merchantAliases: '商家別名',
  netWorthSnapshots: '淨資產快照',
}
// 不在上表的不還原：settings 是裝置偏好與同步時間、stockPrices 每天重抓，拿舊值蓋回去沒有好處
const NAMES = Object.keys(RESTORE_LABELS)

// 發票的歸帳狀態必須和交易一致，單獨改回舊值會讓同一張發票能再歸帳一次，所以只補缺的
const NO_OVERWRITE = new Set(['invoices'])
// id 是日期，會和其他資料的日期欄位撞在一起，不能拿來認關聯
const NOT_LINKABLE = new Set(['netWorthSnapshots'])

export const itemKey = (col, id) => `${col}/${id}`

function validId(id) {
  return typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && !id.includes('/') && !/^__.*__$/.test(id)
}

// 讀備份檔。不合格就丟出可直接給使用者看的訊息
export function parseBackup(text) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('這不是有效的 JSON 檔，可能下載不完整')
  }
  if (raw?.app !== 'AtomCoins' || !raw.collections || typeof raw.collections !== 'object') {
    throw new Error('這不是原子記帳的 JSON 備份檔')
  }
  if (raw.version !== 1) throw new Error('這份備份的格式較新，請先更新 App')
  const collections = {}
  for (const name of NAMES) {
    const list = raw.collections[name] ?? []
    if (!Array.isArray(list) || list.some((r) => !validId(r?.id))) {
      throw new Error(`備份檔的「${RESTORE_LABELS[name]}」資料損壞，無法還原`)
    }
    collections[name] = list
  }
  if (collections.transactions.some((t) => !/^\d{4}-\d{2}-\d{2}$/.test(t.tradeDate ?? ''))) {
    throw new Error('備份檔的「交易」有缺少日期的記錄，無法還原')
  }
  return { exportedAt: raw.exportedAt ?? null, uid: raw.uid ?? null, collections }
}

// 內容比對用：欄位順序不同、null 與沒有這個欄位、只有時間戳不同，都視為相同
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .filter((k) => value[k] != null && k !== 'updatedAt' && k !== 'createdAt')
        .sort()
        .map((k) => [k, normalize(value[k])]),
    )
  }
  return value
}

// 週期規則的進度一律保留現在的。改回舊的 nextDate，下次開 App 會把中間每一期再記一次
function overwriteRecord(col, backup, current) {
  if (col === 'recurringRules') {
    return { ...backup, nextDate: current.nextDate, isActive: current.isActive, lastRunAt: current.lastRunAt ?? null }
  }
  if (col === 'transactions') return { ...backup, invoiceId: current.invoiceId ?? null }
  return backup
}

// 比對結果：missing＝備份有、現在沒有；changed＝兩邊都有但內容不同
export function planRestore(backup, current) {
  const missing = []
  const changed = []
  let same = 0
  for (const col of NAMES) {
    const now = new Map((current[col] ?? []).map((r) => [r.id, r]))
    for (const rec of backup.collections[col]) {
      const cur = now.get(rec.id)
      const item = { key: itemKey(col, rec.id), col, id: rec.id }
      if (!cur) {
        missing.push({ ...item, record: rec })
        continue
      }
      const target = NO_OVERWRITE.has(col) ? cur : overwriteRecord(col, rec, cur)
      if (JSON.stringify(normalize(target)) === JSON.stringify(normalize(cur))) same++
      else changed.push({ ...item, record: target, current: cur })
    }
  }
  return { missing, changed, same }
}

function collectStrings(value, out) {
  if (typeof value === 'string') out.add(value)
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out)
}

// 勾選的項目連同「少了就會壞掉」的相關資料，一起補回。回傳 key 的 Set
export function withRelated(plan, selected) {
  const byKey = new Map([...plan.missing, ...plan.changed].map((i) => [i.key, i]))
  const missingById = new Map(plan.missing.filter((i) => !NOT_LINKABLE.has(i.col)).map((i) => [i.id, i]))
  // 反向關聯：交易補回時，同一組代墊、同一個分期、該筆繳費的帳單紀錄要跟著回來；
  // 帳戶補回時，刪帳戶一起刪掉的交易也要回來，否則餘額是錯的
  const dependents = new Map()
  const link = (from, item) => {
    if (!from) return
    if (!dependents.has(from)) dependents.set(from, [])
    dependents.get(from).push(item)
  }
  const groupsOf = (r) => [r.linkGroupId, r.installmentPlanId].filter(Boolean)
  const accountsOf = (r) =>
    [r.accountId, r.fromAccountId, r.toAccountId, r.securitiesAccountId, r.settlementBankId].filter(Boolean)
  for (const item of plan.missing) {
    if (item.col === 'transactions') groupsOf(item.record).forEach((g) => link(`group/${g}`, item))
    if (item.col === 'creditCardStatements') link(itemKey('transactions', item.record.paymentTransactionId), item)
    if (['transactions', 'stockTransactions', 'creditCardStatements', 'installmentPlans'].includes(item.col)) {
      new Set(accountsOf(item.record)).forEach((a) => link(itemKey('accounts', a), item))
    }
  }

  const result = new Set()
  const queue = [...selected].map((k) => byKey.get(k)).filter(Boolean)
  while (queue.length > 0) {
    const item = queue.pop()
    if (result.has(item.key)) continue
    result.add(item.key)
    const refs = new Set()
    collectStrings(item.record, refs)
    for (const id of refs) if (missingById.has(id)) queue.push(missingById.get(id))
    queue.push(...(dependents.get(item.key) ?? []))
    // 分期方案本身的 id 就是組別
    const groups = item.col === 'installmentPlans' ? [item.id] : groupsOf(item.record)
    for (const g of groups) queue.push(...(dependents.get(`group/${g}`) ?? []))
  }
  return result
}

// 產生寫入內容與復原內容，格式 [{ col, id, data }]，data 為 null 代表刪除（只出現在復原內容）
export function buildRestoreOps(plan, keys, currentInvoices, ts) {
  const ops = []
  const undo = []
  const push = (col, id, data, before) => {
    ops.push({ col, id, data })
    undo.push({ col, id, data: before })
  }
  const invoiceById = new Map(currentInvoices.map((i) => [i.id, i]))
  for (const item of plan.missing) {
    if (!keys.has(item.key)) continue
    let data = item.record
    // 補回的規則先暫停：它的下次日期停在備份當時，啟用著會把之後每一期都補記一次
    if (item.col === 'recurringRules') data = { ...data, isActive: false }
    if (item.col === 'transactions' && data.invoiceId) {
      const inv = invoiceById.get(data.invoiceId)
      if (inv && inv.transactionId && inv.transactionId !== data.id) {
        // 發票在刪除後已重新歸到別筆交易，一張發票只能對一筆
        data = { ...data, invoiceId: null }
      } else if (inv && inv.transactionId !== data.id) {
        push('invoices', inv.id, { ...inv, status: 'recorded', transactionId: data.id, updatedAt: ts }, inv)
      }
    }
    push(item.col, item.id, data, null)
  }
  for (const item of plan.changed) {
    if (keys.has(item.key)) push(item.col, item.id, { ...item.record, updatedAt: ts }, item.current)
  }
  return { ops, undo }
}

const TYPE_LABEL = { expense: '支出', income: '收入', transfer: '轉帳', receivable: '應收', payable: '應付', adjust: '餘額調整' }
const SIDE_LABEL = { buy: '買進', sell: '賣出', dividend: '配息' }

// 預覽用的一行描述。names：id → 名稱（備份與現有資料合併），刪掉的分類也叫得出名字
// 回傳 { title, sub, amount }；amount 可能為 null
export function describeRecord(col, r, names) {
  const nameOf = (id) => names.get(id) ?? null
  if (col === 'transactions') {
    const cats = [...new Set((r.splits ?? []).map((s) => nameOf(s.categoryId)).filter(Boolean))].join('、')
    const accounts = r.type === 'transfer' ? [r.fromAccountId, r.toAccountId] : [r.accountId]
    return {
      title: r.merchant || r.note || cats || nameOf(r.counterpartyId) || TYPE_LABEL[r.type] || '交易',
      sub: [r.tradeDate, TYPE_LABEL[r.type], cats, accounts.map(nameOf).filter(Boolean).join(' → ')].filter(Boolean).join('・'),
      amount: r.type === 'adjust' ? r.targetBalance ?? 0 : r.amount ?? 0,
    }
  }
  if (col === 'stockTransactions') {
    return {
      title: `${r.name ?? r.symbol} ${r.isOpening ? '期初持股' : SIDE_LABEL[r.side] ?? ''}`.trim(),
      sub: `${r.tradeDate}・${r.shares ?? 0} 股`,
      amount: null,
    }
  }
  if (col === 'invoices') return { title: r.merchant ?? '發票', sub: `${r.invoiceDate}・${r.invoiceNumber}`, amount: r.totalAmount ?? null }
  if (col === 'creditCardStatements') return { title: nameOf(r.accountId) ?? '信用卡', sub: `${r.periodEnd ?? ''} 結帳`, amount: null }
  if (col === 'installmentPlans') return { title: r.name ?? r.note ?? '分期', sub: nameOf(r.accountId) ?? '', amount: r.totalAmount ?? null }
  if (col === 'recurringRules') return { title: r.name ?? '週期項目', sub: `下次 ${r.nextDate ?? '未設定'}`, amount: r.payload?.amount ?? null }
  if (col === 'merchantAliases') return { title: r.alias ?? '', sub: r.match ?? '', amount: null }
  if (col === 'netWorthSnapshots') return { title: r.date ?? r.id, sub: '', amount: r.total ?? null }
  if (col === 'categories') return { title: r.name ?? '', sub: nameOf(r.parentId) ?? '', amount: null }
  return { title: r.name ?? '', sub: '', amount: null }
}
