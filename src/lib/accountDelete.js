// 刪除帳戶時哪些資料要刪、哪些要改。純函式：確認框的筆數與實際寫入共用這一份，兩邊才不會對不上。

const usesAccount = (t, id) => t.accountId === id || t.fromAccountId === id || t.toAccountId === id

// 規則指向的帳戶已不存在。沒填帳戶的不算，那不是刪帳戶造成的。
export function ruleAccountMissing(rule, accountIds) {
  const id = rule.payload?.accountId
  return id != null && !accountIds.has(id)
}

// 回傳 { deletes: [{ col, id }], updates: [{ col, id, data }] }
export function planAccountDelete(accountId, {
  transactions = [], stockTransactions = [], creditCardStatements = [],
  installmentPlans = [], accounts = [], recurringRules = [], invoices = [],
}) {
  const deletes = []
  const updates = []
  const del = (col, id) => deletes.push({ col, id })

  for (const t of transactions) {
    if (usesAccount(t, accountId)) del('transactions', t.id)
    else if ((t.repayments ?? []).some((r) => r.accountId === accountId)) {
      // 借貸本金在別的帳戶，只是還款用過這個帳戶：整筆刪掉會讓欠款紀錄消失，
      // 也會改動本金那個帳戶的餘額，所以保留借貸，只把還款的帳戶清空。
      updates.push({
        col: 'transactions',
        id: t.id,
        data: { repayments: t.repayments.map((r) => (r.accountId === accountId ? { ...r, accountId: null } : r)) },
      })
    }
  }
  // 發票退回未歸帳（與單筆刪除同一做法），否則會一直指向已刪除的交易、無法重新歸帳
  const deletedTxIds = new Set(deletes.map((d) => d.id))
  for (const inv of invoices) {
    if (inv.transactionId && deletedTxIds.has(inv.transactionId)) {
      updates.push({ col: 'invoices', id: inv.id, data: { status: 'inbox', transactionId: null } })
    }
  }
  for (const t of stockTransactions) {
    if (t.securitiesAccountId === accountId || t.settlementBankId === accountId) del('stockTransactions', t.id)
  }
  for (const s of creditCardStatements) if (s.accountId === accountId) del('creditCardStatements', s.id)
  for (const p of installmentPlans) {
    if (p.accountId === accountId || p.fundingAccountId === accountId) del('installmentPlans', p.id)
  }
  // 其他帳戶把它當自動扣繳／交割銀行的，清成 null
  for (const a of accounts) {
    if (a.id === accountId) continue
    const data = {}
    if (a.linkedDebitAccountId === accountId) data.linkedDebitAccountId = null
    if (a.defaultSettlementBankId === accountId) data.defaultSettlementBankId = null
    if (Object.keys(data).length) updates.push({ col: 'accounts', id: a.id, data })
  }
  // 週期規則暫停而不刪：金額、分類、頻率都還有用，改選帳戶後就能再啟用
  for (const r of recurringRules) {
    if (r.payload?.accountId === accountId && r.isActive) {
      updates.push({ col: 'recurringRules', id: r.id, data: { isActive: false } })
    }
  }
  del('accounts', accountId)
  return { deletes, updates }
}

// 刪除前的確認文字：把會刪掉、會保留但改動的都講清楚
export function accountDeleteMessage({ deletes, updates }) {
  const count = (list, col) => list.filter((x) => x.col === col).length
  const removed = deletes.length - count(deletes, 'accounts')
  const loans = count(updates, 'transactions')
  const rules = count(updates, 'recurringRules')
  const invoices = count(updates, 'invoices')
  return [
    removed > 0
      ? `此帳戶有 ${removed} 筆關聯記錄（交易／股票／帳單／分期），會一併刪除。`
      : '',
    loans > 0 ? `${loans} 筆借貸曾用此帳戶還款，借貸與還款金額會保留，只清空還款帳戶。` : '',
    rules > 0 ? `${rules} 條週期規則會暫停，改選帳戶後可再啟用。` : '',
    invoices > 0 ? `${invoices} 張發票會退回未歸帳。` : '',
    '刪除後無法復原，確定刪除？',
  ].join('')
}
