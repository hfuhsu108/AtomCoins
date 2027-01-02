import { useState, useMemo, useEffect, useRef } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faXmark,
  faCheck,
  faChevronDown,
  faChevronUp,
  faScissors,
  faHandHoldingDollar,
  faHandHoldingHand,
  faSliders,
  faCalendarDays,
  faArrowDown,
  faTrashCan,
  faPlus,
  faTrash,
  faBookmark,
  faRotateLeft,
} from '@fortawesome/free-solid-svg-icons'
import { useCollection, useSettings } from '../../db/DataProvider'
import {
  createTransaction,
  createLinkedTransactions,
  updateTransaction,
  replaceTransactionGroup,
  createInstallmentPlan,
  createRecurringRule,
  updateRecurringRule,
  createStockTransaction,
  updateStockTransaction,
  recordInvoice,
  createTemplate,
  updateTemplate,
  deleteTransaction,
  deleteTransactionGroup,
  deleteInstallmentPlan,
  deleteStockTransaction,
  deleteRecurringRule,
  unrecordInvoice,
} from '../../db/repo'
import { useAsyncAction, settle } from '../../hooks/useAsyncAction'
import useBackClose from '../../hooks/useBackClose'
import { useConfirm } from '../ConfirmSheet'
import { useNotice, NOTICE_MS } from '../NoticeProvider'
import { useHiddenAmount } from '../HiddenAmountProvider'
import Sheet from '../Sheet'
import {
  FEE_CATEGORY_ID,
  UNCATEGORIZED_EXPENSE_ID,
  UNCATEGORIZED_INCOME_ID,
} from '../../db/seed'
import { newId } from '../../lib/id'
import { settlementStatus } from '../../lib/engine'
import { resolveMerchant, merchantSuggestions } from '../../lib/merchant'
import { suggestAccountFromHistory, suggestFromHistory } from '../../lib/autoCategory'
import { todayStr, formatMd, advanceDate, addDays, dayOfMonth, parseDate, WEEKDAYS } from '../../lib/date'
import { processRecurringRules, fireReminder } from '../../lib/recurring'
import { formatNumber } from '../../lib/format'
import { invoiceItemsSummary, invoiceAmountDiff } from '../../lib/invoiceRecord'
import { getIcon, ACCOUNT_TYPE_ICON } from '../../lib/icons'
import { splitProblem, splitsForType, recurringFrequency, formChanged, frequentCategories } from '../../lib/txForm'
import { readDraft, writeDraft, clearDraft } from '../../lib/draft'
import { availableShares } from '../../lib/stock'
import { toAmount,hasOperator, prettyExpr, applyKey } from '../../lib/calc'
import NumberPad from './NumberPad'
import CategoryPicker from './CategoryPicker'
import AccountPicker from './AccountPicker'
import CounterpartyPicker from './CounterpartyPicker'
import TagPicker from './TagPicker'
import TagChip from '../TagChip'
import Toggle from '../Toggle'
import MerchantAliasSheet from '../settings/MerchantAliasSheet'
import { STATUS } from './TransactionRow'
import StockFields, { initStockState, stockCanSave, buildStockRecord } from './StockFields'
import DateInput from '../DateInput'

const TYPES = [
  { id: 'expense', label: '支出', sign: '−', color: 'text-expense' },
  { id: 'income', label: '收入', sign: '+', color: 'text-income' },
  { id: 'transfer', label: '轉帳', sign: '', color: 'text-text-primary' },
  { id: 'receivable', label: '應收', sign: '+', color: 'text-income' },
  { id: 'payable', label: '應付', sign: '−', color: 'text-expense' },
  { id: 'stock', label: '股票', sign: '', color: 'text-text-primary' },
]

const emptySplit = () => ({ key: newId(), categoryId: null, expr: '', advanceCounterpartyId: null, tagIds: [] })

// 從既有交易回填表單狀態（編輯用，階段4 接入）
function stateFromTx(tx) {
  const base = {
    type: tx.type,
    tradeDate: tx.tradeDate,
    // null = 入帳日跟隨記錄日；僅在實際延後（postingDate≠tradeDate）時保留明確值
    postingDate: tx.postingDate && tx.postingDate !== tx.tradeDate ? tx.postingDate : null,
    note: tx.note ?? '',
    merchant: tx.merchant ?? '',
    splits: [emptySplit()],
    activeSplit: 0,
    amountExpr: '',
    accountId: tx.accountId ?? null,
    fromAccountId: tx.fromAccountId ?? null,
    toAccountId: tx.toAccountId ?? null,
    feeExpr: tx.fee ? String(tx.fee) : '',
    counterpartyId: tx.counterpartyId ?? null,
    installment: null, // 編輯既有交易不重新設定分期/週期/代墊
    recurring: null,
    advancedBy: null,
  }
  if (tx.type === 'expense' || tx.type === 'income') {
    base.splits = (tx.splits ?? []).map((s) => ({
      key: newId(),
      categoryId: s.categoryId,
      expr: String(s.amount),
      advanceCounterpartyId: null,
      tagIds: s.tagIds ?? [],
    }))
    if (base.splits.length === 0) base.splits = [emptySplit()]
  } else {
    base.amountExpr = tx.amount ? String(tx.amount) : ''
  }
  return base
}

// 自動分類建議 → 拆帳列。建議可能有多列（全聯這種一次買生鮮＋日用品的，後端會依品項金額拆），
// 合計已由後端保證等於發票原額。舊建議沒有 splits 欄位，退回「單列帶總額」的原行為。
function splitsFromSuggestion(invoice, suggestion) {
  const rows = suggestion?.splits?.length
    ? suggestion.splits.map((s) => ({ categoryId: s.categoryId ?? null, expr: String(s.amount ?? '') }))
    : [{ categoryId: suggestion?.categoryId ?? null, expr: String(invoice.totalAmount ?? '') }]
  return rows.map((r) => ({ ...r, key: newId(), advanceCounterpartyId: null, tagIds: [] }))
}

// 從發票歸帳預填：一律支出、記錄日=發票日、商家=別名解析後名稱（原始名永遠保留在 invoice.merchant）、
// 備註=品項明細摘要、拆帳列帶入總額。分類若有自動分類建議就預填（仍需使用者按儲存才成立）。
function stateFromInvoice(invoice, aliases, suggestion = null) {
  return {
    type: 'expense',
    tradeDate: invoice.invoiceDate,
    postingDate: null,
    note: invoiceItemsSummary(invoice),
    merchant: resolveMerchant(invoice.merchant, aliases) ?? '',
    splits: splitsFromSuggestion(invoice, suggestion),
    activeSplit: 0,
    amountExpr: '',
    accountId: null,
    fromAccountId: null,
    toAccountId: null,
    feeExpr: '',
    counterpartyId: null,
    installment: null,
    recurring: null,
    advancedBy: null,
  }
}

// 從範本重建表單狀態（docs/09 批次 2）：日期預設今天（套用時由 applyTemplate 換成表單上的日期）、不帶對帳；金額空值代表不預填。
// payload 為交易欄位子集（type／帳戶／splits／amount／fee／note／counterpartyId），寫法仿 stateFromTx。
function stateFromTemplate(template) {
  const p = template.payload ?? {}
  const base = {
    type: p.type ?? 'expense',
    tradeDate: todayStr(),
    postingDate: null,
    note: p.note ?? '',
    splits: [emptySplit()],
    activeSplit: 0,
    amountExpr: '',
    accountId: p.accountId ?? null,
    fromAccountId: p.fromAccountId ?? null,
    toAccountId: p.toAccountId ?? null,
    feeExpr: p.fee ? String(p.fee) : '',
    counterpartyId: p.counterpartyId ?? null,
    merchant: p.merchant ?? '',
    installment: null,
    recurring: null,
    advancedBy: null,
  }
  if (p.type === 'expense' || p.type === 'income') {
    // 範本刻意不記標籤（長期重複的範本帶著短期專案標籤只會誤記），套用時一律留空
    const splits = (p.splits ?? []).map((s) => ({
      key: newId(),
      categoryId: s.categoryId ?? null,
      expr: s.amount ? String(s.amount) : '',
      advanceCounterpartyId: null,
      tagIds: [],
    }))
    base.splits = splits.length ? splits : [emptySplit()]
  } else if (p.type !== 'transfer') {
    base.amountExpr = p.amount ? String(p.amount) : ''
  }
  return base
}

// 從既有週期規則回填表單（設定頁「週期性收支」編輯用）。payload 就是一筆交易的形狀，
// 直接沿用 stateFromTx，再把日期換成規則的下次發生日、frequency/postingMode 還原成表單狀態。
function stateFromRule(rule) {
  const p = rule.payload ?? {}
  return {
    ...stateFromTx({ ...p, tradeDate: rule.nextDate, postingDate: null }),
    recurring: {
      unit: rule.frequency?.unit ?? 'month',
      interval: rule.frequency?.interval ?? 1,
      mode: rule.postingMode ?? 'immediate',
    },
  }
}

// 選了「每月幾號」「每週星期幾」之後，把首次發生日跳到最近一個符合的日子（含今天）。
// 只用來給預設值，使用者仍可在日期欄手動改成任何一天。
function nextDateOfMonthDay(day, from = todayStr()) {
  const d = parseDate(from)
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  const inThisMonth = dayOfMonth(y, m, day)
  if (inThisMonth >= from) return inThisMonth
  return dayOfMonth(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, day)
}

function nextDateOfWeekday(weekday, from = todayStr()) {
  return addDays(from, (weekday - parseDate(from).getDay() + 7) % 7)
}

// 編輯既有範本：payload 是交易欄位子集，用 stateFromTx 完整回填（含金額）。
// 與 stateFromTemplate 的差別是那個為「套用範本去記一筆」而刻意清空金額，這裡是要改範本本身。
function stateFromTemplateEdit(template) {
  return stateFromTx({ ...(template.payload ?? {}), tradeDate: todayStr(), postingDate: null })
}

// 新增用的空白表單；「存檔並再記一筆」重設時也用它，只把型別、日期、帳戶帶過去
function blankState(overrides = {}) {
  return {
    type: 'expense',
    tradeDate: todayStr(),
    postingDate: null, // null = 跟隨記錄日
    note: '',
    merchant: '',
    splits: [emptySplit()],
    activeSplit: 0,
    amountExpr: '',
    accountId: null,
    fromAccountId: null,
    toAccountId: null,
    feeExpr: '',
    counterpartyId: null,
    installment: null, // { periods, startDate, fundingAccountId }
    recurring: null, // { unit, interval, mode }
    advancedBy: null, // 由他人代墊：對象 id
    ...overrides,
  }
}

export default function TransactionForm({ initialTx = null, initialStock = null, initialInvoice = null, fireRule = null, initialDate = null, ruleMode = false, initialRule = null, templateMode = false, initialTemplate = null, onClose, onSaved, onDelete, deleteBusy = false, deleteError = null }) {
  const settings = useSettings()
  const accounts = useCollection('accounts')
  const categories = useCollection('categories')
  const counterparties = useCollection('counterparties')
  const brokers = useCollection('brokers')
  const templates = useCollection('templates')
  const merchantAliases = useCollection('merchantAliases')
  const tags = useCollection('tags')
  const txns = useCollection('transactions')
  const stockTxns = useCollection('stockTransactions')
  const invoices =useCollection('invoices')
  const invoiceSuggestions = useCollection('invoiceSuggestions')

  const [stockState, setStockState] = useState(() => initStockState(initialStock, accounts))

  const [state, setState] = useState(() =>
    initialRule
      ? stateFromRule(initialRule)
      : initialTemplate
      ? stateFromTemplateEdit(initialTemplate)
      : initialTx
      ? stateFromTx(initialTx)
      : initialInvoice
        ? stateFromInvoice(
          initialInvoice,
          merchantAliases,
          invoiceSuggestions.find((s) => s.invoiceId === initialInvoice.id) ?? null,
        )
        : fireRule
          // 提醒型規則：帶入範本內容與本期日期，使用者可先改金額再存（如電費每期不同）
          ? stateFromTx({ ...(fireRule.payload ?? {}), tradeDate: fireRule.nextDate, postingDate: null })
          : blankState({
            type: initialStock ? 'stock' : 'expense',
            tradeDate: initialDate ?? todayStr(),
            // 事先設定規則時 RecurringBox 常駐且沒有開關，故一進來就要有值
            recurring: ruleMode ? { unit: 'month', interval: 1, mode: 'immediate' } : null,
          }),
  )
  // 表單剛打開時的內容，用來判斷有沒有還沒儲存的東西
  const [baseline, setBaseline] = useState(() => ({ state, stockState }))
  // 「存檔並再記一筆」成功後的短暫提示 { text, undo }（表單不關，使用者要知道上一筆確實記下了）
  const [savedFlash, setSavedFlash] = useState(null)
  useEffect(() => {
    if (!savedFlash) return
    const t = setTimeout(() => setSavedFlash(null), NOTICE_MS)
    return () => clearTimeout(t)
  }, [savedFlash])
  const notify = useNotice()
  const { hidden } = useHiddenAmount()
  // 開啟中的選擇器：{ kind:'category'|'account'|'counterparty', target }
  const [picker, setPicker] = useState(null)
  // 歸帳時預設展開進階區，讓帶入的商家（別名解析後）與「設別名」快捷可見
  const [advOpen, setAdvOpen] = useState(!!initialInvoice)
  const [editingFee, setEditingFee] = useState(false)
  const [tplNameOpen, setTplNameOpen] = useState(false)
  const [aliasSheetOpen, setAliasSheetOpen] = useState(false)

  const merchantSugg = useMemo(
    () => merchantSuggestions(state.merchant, txns, merchantAliases),
    [state.merchant, txns, merchantAliases],
  )

  const set = (patch) => setState((s) => ({ ...s, ...patch }))

  // 記錄日往後改時，原本設的入帳日可能變成早於記錄日，那就回到「與記錄日相同」
  const setTradeDate = (tradeDate) =>
    setState((s) => ({ ...s, tradeDate, postingDate: s.postingDate > tradeDate ? s.postingDate : null }))

  // 切換型別時清掉新型別用不到的設定：分期只有支出能設、週期只有收支能設，
  // 留著的話畫面上看不到、存檔卻仍會照做
  const switchType = (type) =>
    setState((s) => ({
      ...s,
      type,
      splits: splitsForType(s.splits, type, lookups.cat),
      installment: type === 'expense' ? s.installment : null,
      recurring: type === 'expense' || type === 'income' ? s.recurring : null,
    }))

  // 歸帳時依商家比對歷史，猜這家店平常用哪個帳戶付（發票本身沒有付款欄位可查）。
  // 走 useMemo 而不是塞進 stateFromInvoice 的初始值：useState 的 initializer 只跑一次，
  // Firestore 快取回填前算不出建議；當成 fallback 就沒有時序問題。
  const accountSugg = useMemo(
    () => (initialInvoice
      ? suggestAccountFromHistory(initialInvoice, { transactions: txns, invoices, aliases: merchantAliases })
      : null),
    [initialInvoice, txns, invoices, merchantAliases],
  )

  // 分類建議踩同一個時序坑，但分類是 state 結構、不能在渲染期當 fallback 換掉，只能等它到達後補套。
  const invoiceSugg = useMemo(
    () => (initialInvoice ? invoiceSuggestions.find((s) => s.invoiceId === initialInvoice.id) ?? null : null),
    [initialInvoice, invoiceSuggestions],
  )
  useEffect(() => {
    const rows = initialInvoice && invoiceSugg ? splitsFromSuggestion(initialInvoice, invoiceSugg) : null
    if (!rows?.some((r) => r.categoryId)) return
    // 系統補上的分類不是使用者填的，不算「還沒儲存的內容」
    setBaseline((b) => ({ ...b, state: { ...b.state, splits: rows } }))
    setState((s) => {
      // 只在使用者完全沒動過分類與金額時補套；動過就永不覆蓋（補套後 categoryId 有值，也不會再套第二次）
      const pristine =
        s.splits.length === 1 &&
        !s.splits[0].categoryId &&
        s.splits[0].expr === String(initialInvoice.totalAmount ?? '')
      return pristine ? { ...s, splits: rows, activeSplit: 0 } : s
    })
  }, [initialInvoice, invoiceSugg])

  // 「這家店常用」快捷：即時算歷史前幾名分類。刻意不讀 invoiceSuggestions——即時算才吃得到
  // 使用者剛記的帳（同帳戶建議的理由）。全聯這種商家 AI 也可能猜錯，這是一鍵改掉的退路。
  const merchantTopCats = useMemo(() => {
    if (!initialInvoice) return []
    const hit = suggestFromHistory(initialInvoice, {
      transactions: txns,
      invoices,
      aliases: merchantAliases,
      excludeIds: [UNCATEGORIZED_EXPENSE_ID],
    })
    return hit?.top ?? []
  }, [initialInvoice, txns, invoices, merchantAliases])

  // 預設主帳戶尚未填入時，先用歷史建議、再退回 settings.defaultAccountId。
  // state.accountId 一旦有值（使用者自己選過）就永遠優先，建議不會蓋掉。
  const defaultAccountId = settings?.defaultAccountId ?? null
  const accountId = state.accountId ?? accountSugg?.accountId ?? defaultAccountId
  const fromAccountId = state.fromAccountId ?? defaultAccountId

  // 只產出 payload、不實際記一筆的兩種模式（週期規則、範本）共用同一批「關掉不相干區塊」的判斷：
  // 入帳日、已對帳、分期、代墊應收都是「那一筆交易」才有的概念，存進 payload 沒有意義或會被丟掉
  const payloadOnly = ruleMode || templateMode

  const { type } = state
  const typeMeta = TYPES.find((t) => t.id === type)
  const isExpenseLike = type === 'expense' || type === 'income'
  const isTransfer = type === 'transfer'
  const isLoanLike = type === 'receivable' || type === 'payable'
  const isStock = type === 'stock'

  // 編輯既有借還款且型別未變：儲存時完全不寫 repayments（見 buildList）。
  // 應收↔應付互換也算型別改變——還款的現金流方向會反轉，不能沿用。
  const editingSameLoanType = !!initialTx && isLoanLike && initialTx.type === type
  // 借還款狀態唯讀顯示：還款只在借貸明細登錄，本表單不編輯它
  const loanRepaid = editingSameLoanType
    ? (initialTx.repayments ?? []).reduce((sum, r) => sum + r.amount, 0)
    : 0
  const loanStatus = STATUS[editingSameLoanType ? settlementStatus(initialTx) : 'unpaid']

  // 是否以多列拆帳呈現：有多列或任一列標記代墊
  const hasAdvance = state.splits.some((s) => s.advanceCounterpartyId)
  const multiRow = state.splits.length > 1 || hasAdvance
  // 「應付（由他人代墊）」可用的情境：僅支出、僅新增，且與分期／週期互斥。
  // 切換型別不會清掉 state.advancedBy，所以按鈕與資訊框都要看這個旗標，
  // 否則切到收入後框還在、buildList 卻不會產生那筆應付（顯示與行為不一致）。
  const canAdvancedBy = type === 'expense' && !initialTx && !state.installment && !state.recurring

  // 數字鍵正在改手續費（點了手續費那一列）；否則改的是本金
  const feeActive = isTransfer && editingFee
  // 鍵盤打得出負號，手續費不允許為負
  const feeAmount = Math.max(0, toAmount(state.feeExpr) ?? 0)

  // 目前鍵盤編輯的運算式
  const activeExpr = isExpenseLike
    ? state.splits[state.activeSplit]?.expr ?? ''
    : feeActive ? state.feeExpr : state.amountExpr

  // 金額總計
  const total = isExpenseLike
    ? state.splits.reduce((sum, s) => sum + (toAmount(s.expr) ?? 0), 0)
    : toAmount(state.amountExpr) ?? 0

  const lookups = useMemo(() => {
    const cat = {}
    for (const c of categories) cat[c.id] = c
    const acc = {}
    for (const a of accounts) acc[a.id] = a
    const cp = {}
    for (const c of counterparties) cp[c.id] = c
    const tag = {}
    for (const t of tags) tag[t.id] = t
    return { cat, acc, cp, tag }
  }, [categories, accounts, counterparties, tags])

  // 快捷 chips 的顯示清單：已被刪除的分類直接濾掉，濾完沒剩就整行不渲染
  const topCats = merchantTopCats.filter((t) => lookups.cat[t.categoryId])
  // 一般記帳沒有商家可比對，改列自己近 90 天最常用的分類，省掉開選單再找的步驟
  const frequentCats = useMemo(() => {
    if (initialTx || initialInvoice || !isExpenseLike) return []
    return frequentCategories(txns, type, {
      from: addDays(todayStr(), -90),
      isUsable: (id) =>
        lookups.cat[id]?.kind === type && id !== UNCATEGORIZED_EXPENSE_ID && id !== UNCATEGORIZED_INCOME_ID,
    }).map((categoryId) => ({ categoryId }))
  }, [initialTx, initialInvoice, isExpenseLike, type, txns, lookups])
  const quickCats = initialInvoice ? topCats : frequentCats

  // 套用到目前作用中的那一列，故拆帳與未拆帳走同一條路徑
  const applyTopCat = (categoryId) => {
    setState((s) => {
      const splits = s.splits.slice()
      const idx = Math.min(s.activeSplit, splits.length - 1)
      splits[idx] = { ...splits[idx], categoryId }
      return { ...s, splits }
    })
  }

  const onPress = (key) => {
    if (isExpenseLike) {
      setState((s) => {
        const splits = s.splits.slice()
        const idx = s.activeSplit
        splits[idx] = { ...splits[idx], expr: applyKey(splits[idx].expr, key) }
        return { ...s, splits }
      })
    } else {
      const field = feeActive ? 'feeExpr' : 'amountExpr'
      setState((s) => ({ ...s, [field]: applyKey(s[field], key) }))
    }
  }

  // ── 拆帳 / 代墊 操作 ───────────────────────────────────────
  const addSplit = () => {
    setState((s) => {
      // 歸帳時新列自動帶入剩餘未分配金額，讓拆帳合計自動湊回發票原金額（一般記帳無原金額，維持空白）
      const target = initialInvoice?.totalAmount ?? 0
      const assigned = s.splits.reduce((sum, sp) => sum + (toAmount(sp.expr) ?? 0), 0)
      const remaining = target - assigned
      const expr = target > 0 && remaining > 0 ? String(remaining) : ''
      return {
        ...s,
        // 新列繼承第一列的標籤：拆帳多半是同一次消費的細分，標籤本該相同（不要的可在該列移除）
        splits: [...s.splits, { ...emptySplit(), expr, tagIds: s.splits[0]?.tagIds ?? [] }],
        activeSplit: s.splits.length,
      }
    })
  }
  const removeSplit = (idx) => {
    const removed = state.splits[idx]
    // 剛存的那筆還能復原時不換掉提示：那是撤回已入帳交易的機會，比找回一列還沒存的拆帳重要
    const canUndoSaved = savedFlash?.saved && savedFlash.undo
    if (!canUndoSaved && removed && state.splits.length > 1 && (removed.expr || removed.categoryId || removed.advanceCounterpartyId)) {
      setSavedFlash({
        text: '已刪除一列拆帳',
        // 只把那一列放回去，不還原整張表單：這幾秒內改過的其他欄位要留著
        undo: async () => setState((s) => ({
          ...s,
          splits: s.splits.toSpliced(idx, 0, ...splitsForType([removed], s.type, lookups.cat)),
          activeSplit: idx,
        })),
      })
    }
    setState((s) => {
      if (s.splits.length <= 1) return s
      const splits = s.splits.filter((_, i) => i !== idx)
      return { ...s, splits, activeSplit: Math.min(s.activeSplit, splits.length - 1) }
    })
  }
  const markAdvance = (idx) => {
    // 標記某列代墊 → 開對象選擇器；選完才真正設定
    setPicker({ kind: 'counterparty', target: idx })
  }
  // 標籤切換：target 為 'main'（未拆帳時操作唯一那列）或拆帳列 index。
  // 標籤一律存在拆帳列上，交易層不用（唯一例外是代墊拆出的應收，見 buildList）
  const toggleTag = (target, tagId) => {
    setState((s) => {
      const idx = target === 'main' ? 0 : target
      if (!s.splits[idx]) return s
      const splits = s.splits.slice()
      const cur = splits[idx].tagIds ?? []
      splits[idx] = {
        ...splits[idx],
        tagIds: cur.includes(tagId) ? cur.filter((id) => id !== tagId) : [...cur, tagId],
      }
      return { ...s, splits }
    })
  }
  const clearAdvance = (idx) => {
    setState((s) => {
      const splits = s.splits.slice()
      splits[idx] = { ...splits[idx], advanceCounterpartyId: null }
      return { ...s, splits }
    })
  }
  // 由他人代墊：開啟＝直接選對象（選完才設值），因此不會出現「開著但沒選人」的半殘狀態
  const toggleAdvancedBy = () => {
    if (state.advancedBy) set({ advancedBy: null })
    else setPicker({ kind: 'counterparty', target: 'advancedBy' })
  }

  // ── 分期 / 週期 切換 ───────────────────────────────────────
  const toggleInstallment = () => {
    setState((s) => {
      if (s.installment) return { ...s, installment: null }
      const card = lookups.acc[s.accountId ?? defaultAccountId]
      return {
        ...s,
        recurring: null, // 分期與週期互斥
        installment: {
          periods: 3,
          startDate: advanceDate(s.tradeDate, { unit: 'month', interval: 1 }),
          fundingAccountId: card?.linkedDebitAccountId ?? defaultAccountId,
        },
      }
    })
  }
  const setInstallment = (patch) =>
    setState((s) => ({ ...s, installment: { ...s.installment, ...patch } }))

  const toggleRecurring = () => {
    setState((s) => ({
      ...s,
      recurring: s.recurring ? null : { unit: 'month', interval: 1, mode: 'immediate' },
    }))
  }
  const setRecurring = (patch) =>
    setState((s) => ({ ...s, recurring: { ...s.recurring, ...patch } }))

  // ── 選擇器回填 ─────────────────────────────────────────────
  const handlePick = (id) => {
    const p = picker
    if (!p) return
    if (p.kind === 'category') {
      setState((s) => {
        const splits = s.splits.slice()
        splits[p.target] = { ...splits[p.target], categoryId: id }
        // 數字鍵要跟著改到剛選好的這一列，否則接著輸入的金額會落到別列
        return { ...s, splits, activeSplit: p.target }
      })
    } else if (p.kind === 'account') {
      // 分期只對信用卡成立：換成其他帳戶時開關會被鎖住，不在這裡清掉就再也關不掉
      if (p.target === 'main')
        set({ accountId: id, ...(lookups.acc[id]?.type === 'credit_card' ? {} : { installment: null }) })
      else if (p.target === 'from') set({ fromAccountId: id })
      else if (p.target === 'to') set({ toAccountId: id })
      else if (p.target === 'funding')
        setState((s) => ({ ...s, installment: { ...s.installment, fundingAccountId: id } }))
    } else if (p.kind === 'counterparty') {
      if (p.target === 'main') {
        set({ counterpartyId: id })
      } else if (p.target === 'advancedBy') {
        set({ advancedBy: id })
      } else {
        // 代墊：把該拆帳列綁對象
        setState((s) => {
          const splits = s.splits.slice()
          splits[p.target] = { ...splits[p.target], advanceCounterpartyId: id }
          return { ...s, splits, activeSplit: p.target }
        })
      }
    }
  }

  // ── 儲存 ───────────────────────────────────────────────────
  const isCardAccount = lookups.acc[accountId]?.type === 'credit_card'

  // 金額算不出來或拆帳列有負數：存下來會和畫面上的合計不同，所以擋下並說明
  const amountProblem = isStock
    ? null
    : isExpenseLike
      ? splitProblem(state.splits)
      : splitProblem([{ expr: state.amountExpr }]) ??
        (isTransfer && toAmount(state.feeExpr) === null ? '手續費的算式無法計算，請修正' : null)

  // 帳戶可能已被刪除（預設帳戶、範本、週期規則都存著帳戶 id），存下去這筆錢不會進任何帳戶。
  // 期初借貸本來就沒有帳戶，不檢查。
  const accountMissing = isTransfer
    ? !lookups.acc[fromAccountId] || !lookups.acc[state.toAccountId]
    : !isStock && !initialTx?.isOpening && !lookups.acc[accountId]

  const formProblem = amountProblem ?? (total > 0 && accountMissing && !templateMode ? '請先選擇帳戶' : null)

  const canSave = (() => {
    if (isStock) return stockCanSave(stockState)
    if (total <= 0 || amountProblem || accountMissing) return false
    if (isExpenseLike) {
      if (state.installment)
        return isCardAccount && !multiRow && !!lookups.acc[state.installment.fundingAccountId] &&state.installment.periods >= 2
      return true
    }
    if (isTransfer) return fromAccountId && state.toAccountId && fromAccountId !== state.toAccountId
    if (isLoanLike) return !!state.counterpartyId
    return false
  })()

  const buildList = () => {
    const tradeDate = state.tradeDate
    const postingDate = state.postingDate || tradeDate // 未指定延後則入帳日=記錄日
    const note = state.note.trim() || null

    if (isExpenseLike) {
      const evaluated = state.splits
        .map((s) => ({
          categoryId: s.categoryId,
          amount: toAmount(s.expr) ?? 0,
          advance: s.advanceCounterpartyId,
          tagIds: s.tagIds ?? [],
        }))
        .filter((s) => s.amount > 0)
      const fallback = type === 'expense' ? UNCATEGORIZED_EXPENSE_ID : UNCATEGORIZED_INCOME_ID
      // 代墊只對支出成立；非支出時忽略 advance 標記，否則該列會兩邊都不入而金額憑空消失
      const normal = type === 'expense' ? evaluated.filter((s) => !s.advance) : evaluated
      const advances = type === 'expense' ? evaluated.filter((s) => s.advance) : []

      const merchant = state.merchant.trim() || null
      const list = []
      if (normal.length) {
        list.push({
          type,
          accountId,
          amount: normal.reduce((a, s) => a + s.amount, 0),
          tradeDate,
          postingDate,
          note,
          merchant,
          tagIds: [],
          // 標籤的唯一真值在拆帳列上；交易層的 tagIds 留空（見上方）
          splits: normal.map((s) => ({
            categoryId: s.categoryId || fallback,
            amount: s.amount,
            note: null,
            tagIds: s.tagIds,
          })),
        })
      }
      for (const adv of advances) {
        list.push({
          type: 'receivable',
          accountId,
          amount: adv.amount,
          counterpartyId: adv.advance,
          tradeDate,
          postingDate,
          note,
          // 這列被拆成獨立的應收（沒有 splits），標籤只能存在交易層，否則使用者打的標籤會靜默消失。
          // 應收本金不進收支統計，所以不會影響專案花費合計。
          tagIds: adv.tagIds,
          repayments: [],
        })
      }
      // 由他人代墊：同額同帳戶的應付與這筆支出相抵 → 現金淨變動 0，但支出照算、欠款掛著。
      // 金額取主筆而非 total：與代墊拆帳列互斥時兩者相等，寫成主筆日後放寬互斥也不會算錯。
      if (type === 'expense' && state.advancedBy && list.length > 0) {
        list.push({
          type: 'payable',
          accountId,
          amount: list[0].amount,
          counterpartyId: state.advancedBy,
          tradeDate,
          postingDate,
          note,
          tagIds: [],
          repayments: [],
        })
      }
      return list
    }

    if (isTransfer) {
      return [
        {
          type: 'transfer',
          fromAccountId,
          toAccountId: state.toAccountId,
          amount: total,
          fee: feeAmount,
          feeCategoryId: FEE_CATEGORY_ID,
          tradeDate,
          postingDate,
          note,
          tagIds: [],
        },
      ]
    }

    // receivable / payable
    return [
      {
        type,
        // 期初借貸的本金不屬於任何帳戶，accountId 為 null 是刻意的（engine 對 isOpening
        // 跳過本金 posting）。這裡若讓它退回 defaultAccountId，從借貸明細「編輯這筆」
        // 存一次就會悄悄把 null 換成預設帳戶，破壞那個不變式。
        accountId: initialTx?.isOpening ? null : accountId,
        amount: total,
        counterpartyId: state.counterpartyId,
        tradeDate,
        postingDate,
        note,
        tagIds: [],
        // 編輯既有借還款時給 undefined：stripUndefined 會剝掉這個 key，而 updateTransaction
        // 走 updateDoc（patch 語義）→ 已登錄的還款原樣保留。刻意不從表單 state 讀回再寫回，
        // 否則表單開著時他裝置新增的還款會被這份陳舊快照覆寫。
        repayments: editingSameLoanType ? undefined : [],
      },
    ]
  }

  const { run, busy, error } = useAsyncAction()
  const { confirm, confirmElement } = useConfirm()

  // 規則清單的顯示名稱：備註 → 第一個有分類的分類名 → 型別。少了退路整排都會叫「支出」
  const ruleName = () => {
    const note = state.note.trim()
    if (note) return note
    const catId = state.splits.find((s) => s.categoryId)?.categoryId
    return lookups.cat[catId]?.name || typeMeta?.label || '週期項目'
  }

  // 「存檔並再記一筆」只給純新增：編輯、歸帳、規則、範本、提醒入帳、股票都是一次一筆的情境
  const isPlainNew = !initialTx && !initialInvoice && !initialStock && !payloadOnly && !fireRule
  const canSaveAgain = isPlainNew && !isStock

  // ── 未儲存的內容 ────────────────────────────────────────────
  // 新增時只切換型別不算填過東西；編輯既有資料時改型別就是改內容
  const ignored = initialTx || initialRule || initialTemplate ? [] : ['type']
  const txDirty = formChanged(state, baseline.state, ignored)
  const dirty = txDirty || formChanged(stockState, baseline.stockState)

  // 上次離開時沒存的一筆（草稿的用途見 lib/draft）。股票有自己的表單，不存草稿
  const [draft, setDraft] = useState(() => (isPlainNew ? readDraft() : null))
  const draftWritten = useRef(false)
  useEffect(() => {
    if (!isPlainNew) return
    if (txDirty) {
      writeDraft(state)
      draftWritten.current = true
    } else if (draftWritten.current) {
      clearDraft()
      draftWritten.current = false
    }
  }, [isPlainNew, txDirty, state])
  const dropDraft = () => {
    if (!isPlainNew) return
    clearDraft()
    setDraft(null)
  }

  const requestClose = async () => {
    if (busy) return // 寫入中：存完會自己關，這時再關一次會多退一頁
    if (dirty) {
      const leave = await confirm({
        title: '還沒儲存',
        message: '離開後，剛才填的內容不會保留。',
        confirmLabel: '不儲存，離開',
        cancelLabel: '繼續填',
        danger: true,
      })
      if (!leave) return
      dropDraft()
    }
    onClose?.()
  }
  useBackClose(true, requestClose)

  // 連記幾筆通常是同一天、同一個付款帳戶，這兩樣與型別保留，其他清空
  const resetForAnother = () => {
    const next = blankState({
      type: state.type,
      tradeDate: state.tradeDate,
      accountId: state.accountId,
      fromAccountId: state.fromAccountId,
    })
    setState(next)
    setBaseline({ state: next, stockState })
    setAdvOpen(false)
    setEditingFee(false)
  }

  // 存檔成功後的收尾。undo 只給新增：id 都在寫入前先產好，離線時也能復原
  const finish = (text, undo = null, again = false) => {
    dropDraft()
    if (again) {
      resetForAnother()
      setSavedFlash({ text, undo, saved: true })
    } else {
      notify(text, undo)
      onSaved?.()
    }
  }
  const undoSaved = () => {
    const { undo } = savedFlash
    setSavedFlash(null)
    run(async () => {
      await settle(undo())
      setSavedFlash({ text: '已復原' })
    })
  }

  const save = (again = false) => {
    // 範本可以只有分類沒有金額（套用時再填），故換一套可存判準
    if (templateMode ? !canSaveTemplate : !canSave) return
    // 提示會留在首頁等處，遮金額時不能把數字露出來
    const savedText = `已記下${typeMeta.label}${hidden ? '' : ` NT$ ${formatNumber(total)}`}`

    run(async () => {
      if (isStock) {
        const record = buildStockRecord(stockState, brokers)
        if (record.side === 'sell') {
          const available = availableShares(stockTxns, { ...record, excludeId: initialStock?.id })
          if (
            record.shares > available &&
            !(await confirm({
              title: '賣出超過持股',
              message: `${record.symbol} 可賣 ${formatNumber(available)} 股，這筆賣出 ${formatNumber(record.shares)} 股。存檔後持股與損益會算錯，通常是漏記了買進。仍要儲存？`,
              confirmLabel: '仍要儲存',
              danger: true,
            }))
          ) return
        }
        if (initialStock) {
          await settle(updateStockTransaction(initialStock.id, record))
          finish('已儲存修改')
        } else {
          const id = newId()
          await settle(createStockTransaction({ ...record, id }))
          finish(`已記下 ${record.name || record.symbol}`, () => deleteStockTransaction(id))
        }
        return
      }

      // 事先設定週期規則：不記任何交易，只寫規則。payload 用 buildList 的主筆（欄位與一般交易
      // 完全相同，觸發時由 processRecurringRules 覆寫日期）。與「記一筆順便設週期」最大的差別是
      // nextDate 直接採用使用者指定的首次發生日，不再往後推一期。
      if (ruleMode) {
        const list = buildList()
        if (list.length === 0) return
        const r = state.recurring
        const data = {
          name: ruleName(),
          payload: { ...list[0] },
          frequency: recurringFrequency(r, state.tradeDate),
          postingMode: r.mode,
          nextDate: state.tradeDate,
        }
        // 編輯時刻意不寫 isActive：patch 語義下不帶這個 key，才不會把使用者按過的「暫停」打開
        await settle(initialRule ? updateRecurringRule(initialRule.id, data) : createRecurringRule(data))
        // 首次發生日就是今天且為自動入帳時，讓它當場生效，而不是等下次開 app
        await settle(processRecurringRules())
        finish('已儲存週期規則')
        return
      }

      // 範本：同樣只存 payload、不記交易。新增要先取名（沿用既有的「存為範本」流程），
      // 編輯則直接覆蓋 payload，名稱另由清單的「改名」處理。
      if (templateMode) {
        if (initialTemplate) {
          await settle(updateTemplate(initialTemplate.id, { payload: buildTemplatePayload() }))
          finish('已儲存範本')
        } else {
          setTplNameOpen(true)
        }
        return
      }

      // 發票歸帳：buildList 產出交易，交由 recordInvoice 原子寫入並回寫雙向 ref（docs/07 §6C）。
      // 歸帳表單不顯示分期/週期，故此處不處理；切成 stock 已由上方 isStock 分支攔截（不綁發票）。
      if (initialInvoice && !initialTx) {
        const list = buildList()
        if (list.length === 0) return
        const diff = invoiceAmountDiff(initialInvoice, total)
        if (
          diff !== 0 &&
          !(await confirm({
            title: '金額與發票不符',
            message: `發票是 NT$ ${formatNumber(initialInvoice.totalAmount)}，這筆記了 NT$ ${formatNumber(total)}，${diff > 0 ? '多' : '少'} NT$ ${formatNumber(Math.abs(diff))}。仍要歸帳？`,
            confirmLabel: '仍要歸帳',
          }))
        ) return
        const transactionId = newId()
        await settle(recordInvoice(initialInvoice.id, [{ ...list[0], id: transactionId }, ...list.slice(1)]))
        finish(savedText, () => unrecordInvoice({ id: initialInvoice.id, transactionId }))
        return
      }

      // 分期付款（Model B）：刷卡全額 expense 記在卡 ＋ N 筆銀行→卡還款轉帳。
      // 僅新增、僅支出＋信用卡帳戶；忽略拆帳/代墊，以總額單一分類建立。
      if (!initialTx && isExpenseLike && type === 'expense' && state.installment) {
        const fallback = UNCATEGORIZED_EXPENSE_ID
        // 分期忽略拆帳，取第一個有分類的列；標籤跟著同一列走
        const src = state.splits.find((s) => s.categoryId) ?? state.splits[0]
        const categoryId = src?.categoryId || fallback
        const tradeDate = state.tradeDate
        const expense = {
          type: 'expense',
          accountId,
          amount: total,
          tradeDate,
          postingDate: tradeDate,
          note: state.note.trim() || null,
          tagIds: [],
          splits: [{ categoryId, amount: total, note: null, tagIds: src?.tagIds ?? [] }],
        }
        const planId = newId()
        await settle(createInstallmentPlan({
          expense,
          periods: state.installment.periods,
          startDate: state.installment.startDate,
          fundingAccountId: state.installment.fundingAccountId,
          planId,
        }))
        finish(savedText, () => deleteInstallmentPlan(planId), again)
        return
      }

      const list = buildList()
      if (list.length === 0) return

      // 週期提醒入帳：交易與規則推進同批寫入（見 fireReminder），不走下面一般新增的路徑
      if (fireRule) {
        await settle(fireReminder(fireRule, list))
        // 不給復原：規則的下次日期已一起往後推，只刪交易會讓這一期憑空消失
        finish(savedText)
        return
      }

      if (initialTx) {
        // 改掉借還款的型別（含應收↔應付互換）會讓已登錄的還款失去意義而被清除，先明示筆數
        const oldRepayments = initialTx.repayments ?? []
        if (
          oldRepayments.length > 0 && !editingSameLoanType &&
          !(await confirm({
            title: '清除還款記錄',
            message: `這筆已登錄 ${oldRepayments.length} 筆還款。改變交易型別會一併刪除這些還款記錄，且無法復原。繼續？`,
            danger: true,
          }))
        ) return
        // 編輯：單筆直接更新；變多筆則原子重建整組（發票 ref 跟著移到新主筆）。
        // 群組成員的編輯不做連動（語義複雜，單人 app 用刪除重建較安全，docs/08 批次 1-3），
        // 只警告＋允許讓使用者知情。
        if (list.length === 1) {
          if (
            (initialTx.linkGroupId || initialTx.installmentPlanId) &&
            !(await confirm({ title: '群組交易', message: '此筆屬於代墊／分期群組：儲存只會更新本筆，群組其他筆不會連動修改，金額或日期改動會造成兩邊不一致。建議刪除整組後重新建立。仍要儲存？' }))
          ) return
          await settle(updateTransaction(initialTx.id, list[0]))
        } else {
          if (initialTx.installmentPlanId) {
            await confirm({ title: '無法儲存', message: '分期交易不支援改為多筆，請刪除整組後重建', alert: true, confirmLabel: '知道了' })
            return
          }
          if (
            initialTx.linkGroupId &&
            !(await confirm({ title: '重建群組', message: '將重建整組關聯交易，關聯應收／應付筆上已記錄的還款會被清除。繼續？', danger: true }))
          ) return
          await settle(replaceTransactionGroup(initialTx, list))
        }
        finish('已儲存修改')
        return
      }

      const createdId = newId()
      const isGroup = list.length > 1
      await settle(isGroup
        ? createLinkedTransactions(list, createdId)
        : createTransaction({ ...list[0], id: createdId }))

      // 週期性：記下本筆後另建規則，nextDate=本筆記錄日後推一個週期（payload 用主筆範本，
      // 不含 id/時間戳，tradeDate/postingDate 於觸發時以當期日期覆寫）
      const ruleId = state.recurring ? newId() : null
      if (ruleId) {
        const freq = recurringFrequency(state.recurring, state.tradeDate)
        await settle(createRecurringRule({
          id: ruleId,
          name: list[0].note ?? typeMeta?.label ?? '週期',
          payload: { ...list[0] },
          frequency: freq,
          postingMode: state.recurring.mode,
          nextDate: advanceDate(state.tradeDate, freq),
        }))
      }

      // 兩個刪除同時送出而不是一個等一個：離線時前一個等不到回應，後一個就永遠不會執行
      const undo = () => Promise.all([
        isGroup ? deleteTransactionGroup(createdId) : deleteTransaction(createdId),
        ruleId && deleteRecurringRule(ruleId),
      ])
      finish(savedText, undo, again && canSaveAgain)
    })
  }

  // ── 範本（docs/09 批次 2）───────────────────────────────────
  // 顯示範本 chips：純新增（非編輯／歸帳／股票）且有範本
  const showTemplateChips = !initialTx && !initialInvoice && !payloadOnly && !fireRule && !isStock && templates.length > 0
  const applyTemplate = (t) => {
    setEditingFee(false)
    // 範本不含日期：沿用表單上的日期，從日曆補登時才不會被改成今天
    setState({ ...stateFromTemplate(t), tradeDate: state.tradeDate })
    // 只有真的蓋掉填過的內容才提示；日期會保留，不算
    if (formChanged(state, baseline.state, ['type', 'tradeDate'])) {
      const before = state
      setSavedFlash({ text: `已改用範本「${t.name}」`, undo: async () => setState(before) })
    } else {
      // 上一筆的「復原」是刪掉那筆交易，留著會被誤認成復原套範本
      setSavedFlash(null)
    }
  }

  // 存為範本可用性：股票／分期／週期／代墊（雙向）不可存；且需有實質內容
  // 代墊類的 payload 只描述得了主筆，存了會靜默丟失關聯的應收／應付
  const templateHasContent = isExpenseLike
    ? state.splits.some((s) => s.categoryId || (toAmount(s.expr) ?? 0) > 0)
    : isTransfer
      ? !!(fromAccountId && state.toAccountId && fromAccountId !== state.toAccountId)
      : isLoanLike
        ? !!state.counterpartyId
        : false
  const templateBlocked = isStock || !!state.installment || !!state.recurring || hasAdvance || !!state.advancedBy
  const canSaveTemplate = !templateBlocked && templateHasContent && !amountProblem

  // 以目前表單狀態組 payload（不含 id／日期／戳記，剝殼仿 recurring occurrenceFromRule）
  const buildTemplatePayload = () => {
    const note = state.note.trim() || null
    if (isExpenseLike) {
      return {
        type,
        accountId: state.accountId ?? null,
        note,
        merchant: state.merchant.trim() || null,
        splits: state.splits
          .filter((s) => !s.advanceCounterpartyId)
          .map((s) => ({ categoryId: s.categoryId ?? null, amount: toAmount(s.expr) ?? 0 })),
      }
    }
    if (isTransfer) {
      return {
        type,
        fromAccountId: state.fromAccountId ?? null,
        toAccountId: state.toAccountId ?? null,
        fee: feeAmount,
        note,
      }
    }
    return {
      type,
      accountId: state.accountId ?? null,
      counterpartyId: state.counterpartyId ?? null,
      amount: toAmount(state.amountExpr) ?? 0,
      note,
    }
  }
  const saveAsTemplate = (name) => {
    run(async () => {
      await settle(createTemplate({ name, payload: buildTemplatePayload(), sortOrder: Date.now() }))
      setTplNameOpen(false)
      // 從設定頁「新增範本」進來的，存完就把整張表單收掉
      if (templateMode) finish('已儲存範本')
      else setSavedFlash({ text: '已存為範本，這筆還沒記下' })
    })
  }

  // ── 衍生顯示 ───────────────────────────────────────────────
  const amountStr = typeMeta.sign + 'NT$ ' + formatNumber(Math.abs(total))
  const accountObj = lookups.acc[accountId]
  const fromObj = lookups.acc[fromAccountId]
  const toObj = lookups.acc[state.toAccountId]
  const counterpartyObj = lookups.cp[state.counterpartyId]

  const saveDisabled = (templateMode ? !canSaveTemplate : !canSave) || busy

  const chipBase =
    'flex items-center gap-2 h-[34px] px-3 rounded-chip bg-surface-alt text-[13px] font-medium text-text-primary'

  return (
    <div className="flex flex-col h-full bg-app-bg">
      {/* header */}
      <header className="flex items-center justify-between px-3.5 pt-3 pb-2 bg-surface border-b border-line flex-none">
        <button
          onClick={requestClose}
          aria-label="關閉"
          className="w-[38px] h-[38px] rounded-chip bg-surface-alt text-text-secondary flex items-center justify-center text-[17px]"
        >
          <FontAwesomeIcon icon={faXmark} />
        </button>
        <span className="text-base font-semibold">
          {ruleMode
            ? initialRule ? '編輯週期規則' : '新增週期規則'
            : templateMode
              ? initialTemplate ? '編輯範本' : '新增範本'
              : initialTx ? '編輯記錄' : initialInvoice ? '歸帳' : fireRule ? (fireRule.name ?? '週期項目') : '記帳'}
        </span>
        <div className="flex items-center gap-2">
          {onDelete && (
            <button
              onClick={onDelete}
              disabled={deleteBusy}
              aria-label="刪除"
              className="w-[38px] h-[38px] rounded-chip bg-error-bg text-error flex items-center justify-center disabled:opacity-40"
            >
              <FontAwesomeIcon icon={faTrash} className="text-sm" />
            </button>
          )}
          {canSaveAgain && (
            <button
              onClick={() => save(true)}
              disabled={!canSave || busy}
              className="flex items-center gap-1.5 h-[38px] px-3 rounded-btn bg-surface-alt text-text-primary text-[13px] font-semibold disabled:opacity-40"
            >
              <FontAwesomeIcon icon={faPlus} className="text-xs" /> 再記一筆
            </button>
          )}
          <button
            onClick={() => save()}
            disabled={saveDisabled}
            className="flex items-center gap-1.5 h-[38px] px-4 rounded-btn bg-brand text-white text-[13px] font-semibold disabled:opacity-40"
          >
            <FontAwesomeIcon icon={faCheck} className="text-xs" /> 儲存
          </button>
        </div>
      </header>

      {/* 寫入失敗回饋（儲存或刪除），成功則表單已關閉 */}
      {(error || deleteError) && (
        <div className="px-3.5 py-2 bg-error-bg text-error text-[13px] flex-none">{error || deleteError}</div>
      )}
      {savedFlash && !error && (
        <div className="px-3.5 min-h-9 bg-success-bg text-success text-[13px] flex-none flex items-center gap-1.5">
          <FontAwesomeIcon icon={faCheck} className="text-xs" />
          <span className="flex-1 min-w-0 truncate">{savedFlash.text}</span>
          {savedFlash.undo && (
            <button onClick={undoSaved} className="flex-none flex items-center gap-1.5 h-9 px-2 text-brand font-semibold">
              <FontAwesomeIcon icon={faRotateLeft} className="text-xs" /> 復原
            </button>
          )}
        </div>
      )}
      {draft && !dirty && (
        <div className="px-3.5 min-h-11 bg-surface-alt text-[13px] flex-none flex items-center gap-1">
          <span className="flex-1 min-w-0 truncate">
            上次有一筆{TYPES.find((t) => t.id === draft.type)?.label}沒存
          </span>
          <button onClick={dropDraft} className="flex-none h-11 px-3 text-text-secondary">不用了</button>
          <button
            onClick={() => setState({ ...blankState(), ...draft })}
            className="flex-none h-11 px-3 text-brand font-semibold"
          >
            接著填
          </button>
        </div>
      )}

      {/* type pills */}
      <div className="flex gap-1.5 px-3.5 py-2 bg-surface border-b border-line flex-none">
        {TYPES
          .filter((t) => t.id !== 'stock' || isStock || !initialTx)
          // 週期規則只支援收支（與原本「記一筆順便設週期」的能力一致）；範本另外支援轉帳與借還款，只排除股票
          // 提醒入帳沿用規則的收支型別，不讓它變成股票（股票不走 buildList，存不進規則這期）
          .filter((t) => !(ruleMode || fireRule) || t.id === 'expense' || t.id === 'income')
          .filter((t) => !templateMode || t.id !== 'stock')
          .map((t) => {
            const active = t.id === type
            return (
              <button
                key={t.id}
                onClick={() => {
                  setEditingFee(false)
                  switchType(t.id)
                }}
                className={`flex-1 min-w-0 h-10 rounded-pill text-sm font-semibold whitespace-nowrap border ${
                  active
                    ? t.id === 'stock'
                      ? 'bg-[var(--color-stock-buy)] text-white border-[var(--color-stock-buy)]'
                      : 'bg-brand text-white border-brand'
                    : 'bg-surface text-text-secondary border-line'
                }`}
              >
                {t.label}
              </button>
            )
          })}
      </div>

      {/* 金額固定在捲動區外：往下填備註、拆帳時按數字鍵，仍看得到改成多少。股票有自己的欄位，不顯示 */}
      {!isStock && (
        <div className="flex-none flex items-center justify-between gap-3 px-[18px] py-2.5 bg-surface border-b border-line">
          <div className="flex-none">
            <div className="text-[13px] text-text-secondary">{feeActive ? '手續費' : `${typeMeta.label} 金額`}</div>
            {feeActive && (
              <button onClick={() => setEditingFee(false)} className="py-1 text-[13px] font-semibold text-brand tabular-nums">
                改回金額 {amountStr}
              </button>
            )}
          </div>
          <div className="min-w-0 text-right tabular-nums">
            <div className={`text-3xl font-bold leading-tight ${typeMeta.color}`}>
              {feeActive ? `NT$ ${formatNumber(feeAmount)}` : amountStr}
            </div>
            {hasOperator(activeExpr) && (
              <div className="text-[15px] text-text-tertiary break-words">{prettyExpr(activeExpr)}</div>
            )}
          </div>
        </div>
      )}

      {/* 儲存鈕不能按的原因，緊貼金額顯示 */}
      {formProblem && (
        <div className="px-[18px] py-2 bg-warning-bg text-warning-text text-[13px] flex-none">{formProblem}</div>
      )}

      {/* scroll body（min-h-0：flex item 預設 min-height:auto 會被長內容撐開，導致底部與 NumberPad 被擠出視窗）*/}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {/* 範本 chips（純新增模式）：點擊以 payload 重建表單。跟著內容捲動，不長期佔住表單高度 */}
        {showTemplateChips && (
          <div className="flex gap-2 px-3.5 py-2 bg-surface border-b border-line overflow-x-auto flex-none">
            {templates
              .toSorted((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
              .map((t) => (
                <button
                  key={t.id}
                  onClick={() => applyTemplate(t)}
                  className="flex-none flex items-center gap-1.5 px-3 h-8 rounded-pill bg-surface-alt text-[13px] font-medium text-text-secondary whitespace-nowrap"
                >
                  <FontAwesomeIcon icon={faBookmark} className="text-[11px] text-text-tertiary" />
                  {t.name}
                </button>
              ))}
          </div>
        )}
        {/* stock type: dedicated body, no amount header or NumberPad */}
        {isStock ? (
          <StockFields state={stockState} setState={setStockState} editingId={initialStock?.id} />
        ) : (
        <>
        {/* account + date row（轉帳自有轉出/入，這列只放日期；轉帳範本兩樣都沒有，整列不顯示）*/}
        {!(isTransfer && templateMode) && (
          <div className="px-[18px] py-3 bg-surface border-b border-line">
            <div className="flex gap-2">
              {!isTransfer && (
                <button className={chipBase} onClick={() => setPicker({ kind: 'account', target: 'main' })}>
                  <FontAwesomeIcon
                    icon={getIcon(accountObj?.icon ?? ACCOUNT_TYPE_ICON[accountObj?.type] ?? 'wallet')}
                    className="text-text-secondary text-xs"
                  />
                  {accountObj?.name ?? '選擇帳戶'}
                </button>
              )}
              {/* 範本不記日期（套用時沿用表單上的日期），故不顯示這一格 */}
              {!templateMode && (
                <label className={`${chipBase} relative cursor-pointer`}>
                  <FontAwesomeIcon icon={faCalendarDays} className="text-text-secondary text-xs" />
                  {ruleMode
                    ? `首次 ${formatMd(state.tradeDate)}`
                    : state.tradeDate === todayStr()
                      ? `今天 ${formatMd(state.tradeDate)}`
                      : formatMd(state.tradeDate)}
                  <DateInput
                    value={state.tradeDate}
                    aria-label="記錄日"
                    onChange={(e) => e.target.value && setTradeDate(e.target.value)}
                    className="absolute inset-0 opacity-0 cursor-pointer"
                  />
                </label>
              )}
            </div>
            {/* 帳戶是猜的就要說清楚憑什麼猜——猜錯時使用者才知道該改。手動選過就不再顯示 */}
            {accountSugg && !isTransfer && state.accountId == null && (
              <p className="text-[11px] text-text-tertiary mt-1.5 px-0.5">
                依「{accountSugg.merchant}」過去 {accountSugg.count} 筆紀錄自動選填帳戶
              </p>
            )}
          </div>
        )}

        {/* type-specific body */}
        {isExpenseLike && (
          <div className="p-3.5">
            {/* 外幣發票的台幣是概算匯率，與信用卡實際請款會有落差，要提醒使用者改 */}
            {initialInvoice?.originalCurrency && (
              <p className="mb-3 px-3.5 py-2 text-[13px] text-warning-text bg-warning-bg rounded-modal">
                原幣 {initialInvoice.originalCurrency} {initialInvoice.originalAmount}，台幣為概算，請以信用卡帳單為準
              </p>
            )}
            {/* 歸帳時列出發票明細，供手動拆帳對照（唯讀，docs/01：明細僅供參考）*/}
            {initialInvoice?.lineItems?.length > 0 && (
              <div className="mb-3 bg-surface border border-line rounded-modal overflow-hidden">
                <div className="px-3.5 py-2 text-[13px] font-semibold text-text-secondary bg-surface-alt">
                  發票明細 · 供拆帳對照
                </div>
                {initialInvoice.lineItems.map((it, i) => (
                  <div key={i} className="flex items-center justify-between px-3.5 py-2 text-[13px] border-t border-line-light">
                    <span className="truncate text-text-secondary">
                      {it.name || '（未命名）'}
                      {it.qty > 1 ? ` ×${it.qty}` : ''}
                    </span>
                    <span className="tabular-nums flex-none ml-2">{formatNumber(it.amount ?? 0)}</span>
                  </div>
                ))}
              </div>
            )}
            {!multiRow ? (
              // 單一分類：大 chip
              <SingleCategoryChip
                split={state.splits[0]}
                lookups={lookups}
                onOpen={() => setPicker({ kind: 'category', target: 0 })}
              />
            ) : (
              <SplitRows
                splits={state.splits}
                activeSplit={state.activeSplit}
                lookups={lookups}
                onActivate={(i) => set({ activeSplit: i })}
                onOpenCat={(i) => setPicker({ kind: 'category', target: i })}
                onClearAdvance={clearAdvance}
                onRemove={removeSplit}
                onMarkAdvance={markAdvance}
                onOpenTags={(i) => setPicker({ kind: 'tag', target: i })}
                canAdvance={type === 'expense' && !state.advancedBy && !state.recurring}
                onAddSplit={addSplit}
                total={total}
                targetTotal={initialInvoice?.totalAmount ?? 0}
              />
            )}

            {/* 常用分類，一鍵套到作用中那一列。歸帳時列這家店記過的，一般記帳列自己最常用的 */}
            {quickCats.length > 0 && (
              <div className="flex items-center flex-wrap gap-1.5 mt-2 px-0.5">
                <span className="text-[11px] text-text-tertiary flex-none">{initialInvoice ? '這家店常用' : '常用'}</span>
                {quickCats.map((t) => {
                  const cat = lookups.cat[t.categoryId]
                  const parent = cat.parentId ? lookups.cat[cat.parentId] : cat
                  const color = parent?.color ?? null
                  return (
                    <button
                      key={t.categoryId}
                      onClick={() => applyTopCat(t.categoryId)}
                      className={`flex items-center gap-1.5 h-9 text-[13px] rounded-pill px-3 ${
                        color ? '' : 'bg-surface-alt text-text-secondary'
                      }`}
                      style={
                        color
                          ? { background: `color-mix(in srgb, ${color} 15%, transparent)`, color }
                          : undefined
                      }
                    >
                      <FontAwesomeIcon icon={getIcon(cat.icon ?? parent?.icon)} className="text-[11px]" />
                      {cat.parentId ? `${parent?.name ?? ''}·${cat.name}` : cat.name}
                      {t.count && <span className="opacity-60 tabular-nums">{t.count}</span>}
                    </button>
                  )
                })}
              </div>
            )}

            {/* 動作列：拆帳／應收（我墊別人）／應付（別人墊我）／進階。
                應收與應付互斥，各自 active 時的高亮是移除 toggle 後唯一的開關狀態指示。*/}
            <div className="flex gap-1.5 mt-3">
              {/* 分期只會建立一筆單一分類的支出，拆帳與代墊都存不進去 */}
              <ActionBtn icon={faScissors} label="拆帳" disabled={!!state.installment} onClick={addSplit} />
              {/* 週期規則只存得下主筆：代墊會拆出獨立的應收，每期都會靜默丟掉那一筆，故不提供。
                  一般拆帳不受影響（仍是同一筆交易的多個拆帳列）。*/}
              {type === 'expense' && !payloadOnly && (
                <ActionBtn
                  icon={faHandHoldingDollar}
                  label="應收"
                  active={hasAdvance}
                  disabled={!!state.advancedBy || !!state.installment || !!state.recurring}
                  onClick={() => markAdvance(state.activeSplit)}
                />
              )}
              {canAdvancedBy && (
                <ActionBtn
                  icon={faHandHoldingHand}
                  label="應付"
                  active={!!state.advancedBy}
                  disabled={hasAdvance}
                  onClick={toggleAdvancedBy}
                />
              )}
              <ActionBtn
                icon={faSliders}
                label="進階"
                trailing={advOpen ? faChevronUp : faChevronDown}
                onClick={() => setAdvOpen((v) => !v)}
              />
            </div>

            {/* 應付資訊框：選定代墊者後才出現（未選時「應付」鈕本身就是入口）*/}
            {canAdvancedBy && state.advancedBy && (
              <div className="mt-2.5">
                <AdvancedByBox
                  counterparty={lookups.cp[state.advancedBy]}
                  total={total}
                  onPick={() => setPicker({ kind: 'counterparty', target: 'advancedBy' })}
                />
              </div>
            )}

            {/* 事先設定規則時，週期設定是主角：常駐在備註上方，不摺進進階區 */}
            {ruleMode && (
              <div className="mt-2.5">
                <RecurringBox
                  recurring={state.recurring}
                  onSet={setRecurring}
                  hideToggle
                  firstDate={state.tradeDate}
                  onFirstDate={(v) => set({ tradeDate: v })}
                />
              </div>
            )}

            {/* 備註常駐可見（不再摺進進階），入帳日等其餘設定維持在進階 */}
            <div className="mt-2.5">
              <NoteRow note={state.note} onChange={(v) => set({ note: v })} />
            </div>

            {/* 標籤：未拆帳時在這裡設（實際寫入唯一那個拆帳列）；拆帳時改由每列各自標 */}
            {!multiRow && (
              <div className="mt-2.5">
                <TagRow
                  tagIds={state.splits[0]?.tagIds}
                  lookups={lookups}
                  onOpen={() => setPicker({ kind: 'tag', target: 'main' })}
                />
              </div>
            )}

            {advOpen && (
              <div className="mt-2.5 flex flex-col gap-2.5">
                <MerchantRow
                  value={state.merchant}
                  onChange={(v) => set({ merchant: v })}
                  suggestions={merchantSugg}
                  onSetAlias={initialInvoice ? () => setAliasSheetOpen(true) : null}
                />
                {/* 規則本身沒有「入帳日」，那是每期實際產生交易時才有的概念 */}
                {!state.installment && !payloadOnly && (
                  <PostingDateRow
                    tradeDate={state.tradeDate}
                    postingDate={state.postingDate}
                    onChange={(v) => set({ postingDate: v })}
                  />
                )}

                {/* 分期付款（僅支出＋信用卡帳戶；新增時可設定；歸帳不提供）
                    與「由他人代墊」互斥：分期只寫 expense＋N 筆轉帳，會靜默丟掉應付那筆 */}
                {type === 'expense' && !initialTx && !initialInvoice && !fireRule && !state.advancedBy && !payloadOnly && (
                  <InstallmentBox
                    blockedReason={!isCardAccount ? '僅信用卡帳戶可分期' : multiRow ? '有拆帳或代墊時不能分期' : null}
                    installment={state.installment}
                    total={total}
                    fundingObj={lookups.acc[state.installment?.fundingAccountId]}
                    onToggle={toggleInstallment}
                    onSet={setInstallment}
                    onPickFunding={() => setPicker({ kind: 'account', target: 'funding' })}
                  />
                )}

                {/* 週期性收支（新增、非分期時可設定；歸帳不提供）
                    與「由他人代墊」互斥：規則 payload 只留主筆，每期都會漏記應付 */}
                {/* ruleMode 時這一區改為常駐在備註上方（規則設定是主角，不該摺在進階裡）*/}
                {!initialTx && !initialInvoice && !fireRule && !state.installment && !state.advancedBy && !payloadOnly && (
                  <RecurringBox
                    recurring={state.recurring}
                    blockedReason={type === 'expense' && hasAdvance ? '有代墊時不能設為週期' : null}
                    onToggle={toggleRecurring}
                    onSet={setRecurring}
                  />
                )}
              </div>
            )}
          </div>
        )}

        {isTransfer && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <RowButton label="轉出" value={fromObj?.name ?? '選擇帳戶'} onClick={() => setPicker({ kind: 'account', target: 'from' })} />
            <div className="flex justify-center -my-1">
              <FontAwesomeIcon icon={faArrowDown} className="text-text-tertiary text-[13px]" />
            </div>
            <RowButton label="轉入" value={toObj?.name ?? '選擇帳戶'} onClick={() => setPicker({ kind: 'account', target: 'to' })} />
            <FeeRow
              // 編輯中顯示算式，離開後顯示算好的結果（與實際存檔的數字一致）
              value={feeActive ? state.feeExpr : feeAmount > 0 ? String(feeAmount) : ''}
              active={feeActive}
              onActivate={() => setEditingFee(true)}
              onChange={(v) => set({ feeExpr: v })}
            />
            {fromAccountId && state.toAccountId && fromAccountId === state.toAccountId && (
              <p className="text-xs text-warning-text px-1">轉出與轉入帳戶不可相同</p>
            )}
            <PostingDateRow
              tradeDate={state.tradeDate}
              postingDate={state.postingDate}
              onChange={(v) => set({ postingDate: v })}
            />
            <NoteRow note={state.note} onChange={(v) => set({ note: v })} />
          </div>
        )}

        {isLoanLike && (
          <div className="p-3.5 flex flex-col gap-2.5">
            <RowButton
              label="對象"
              value={counterpartyObj?.name ?? '選擇對象'}
              onClick={() => setPicker({ kind: 'counterparty', target: 'main' })}
            />
            <div className="flex items-center gap-2 px-1">
              <span className="text-xs text-text-tertiary">狀態</span>
              <span className={`text-xs font-semibold rounded-pill px-2.5 py-1 ${loanStatus.cls}`}>
                {loanStatus.label}
              </span>
              {/* 還款只能在借貸明細登錄；這裡唯讀顯示，避免使用者以為改金額會連動還款 */}
              {loanRepaid > 0 && (
                <span className="text-xs text-text-tertiary tabular-nums">
                  已還 NT$ {formatNumber(loanRepaid)}
                </span>
              )}
            </div>
            <PostingDateRow
              tradeDate={state.tradeDate}
              postingDate={state.postingDate}
              onChange={(v) => set({ postingDate: v })}
            />
            <NoteRow note={state.note} onChange={(v) => set({ note: v })} />
          </div>
        )}

        {/* 存為範本（純新增模式；股票／分期／週期／代墊拆帳不可存）*/}
        {!initialTx && !initialInvoice && !payloadOnly && !fireRule && (
          <div className="px-3.5 pb-4">
            <button
              onClick={() => setTplNameOpen(true)}
              disabled={!canSaveTemplate}
              className="w-full flex items-center justify-center gap-1.5 h-[42px] rounded-btn bg-surface border border-line text-[13px] font-medium text-text-secondary disabled:opacity-40"
            >
              <FontAwesomeIcon icon={faBookmark} className="text-xs" /> 存為範本
            </button>
            {templateBlocked && (
              <p className="text-[11px] text-text-tertiary text-center mt-1.5">
                股票／分期／週期／代墊不可存範本
              </p>
            )}
          </div>
        )}
        </>
        )}
      </div>

      {/* number pad — stock mode 不需要 */}
      {!isStock && (
        <NumberPad
          onPress={onPress}
          onSave={initialTx || payloadOnly ? undefined : () => save()}
          saveDisabled={saveDisabled}
        />
      )}

      {/* pickers */}
      <CategoryPicker
        open={picker?.kind === 'category'}
        onClose={() => setPicker(null)}
        categories={categories.filter((c) => c.kind === type)}
        value={picker?.kind === 'category' ? state.splits[picker.target]?.categoryId : null}
        onSelect={handlePick}
      />
      <AccountPicker
        open={picker?.kind === 'account'}
        onClose={() => setPicker(null)}
        accounts={
          picker?.target === 'funding'
            ? accounts.filter((a) => a.type === 'cash' || a.type === 'bank')
            : accounts
        }
        value={
          picker?.target === 'from'
            ? fromAccountId
            : picker?.target === 'to'
              ? state.toAccountId
              : picker?.target === 'funding'
                ? state.installment?.fundingAccountId
                : accountId
        }
        disabledId={
          picker?.target === 'from'
            ? state.toAccountId
            : picker?.target === 'to'
              ? fromAccountId
              : null
        }
        title={
          picker?.target === 'from'
            ? '轉出帳戶'
            : picker?.target === 'to'
              ? '轉入帳戶'
              : picker?.target === 'funding'
                ? '扣款銀行'
                : '選擇帳戶'
        }
        onSelect={handlePick}
      />
      <CounterpartyPicker
        open={picker?.kind === 'counterparty'}
        onClose={() => setPicker(null)}
        counterparties={counterparties}
        value={picker?.target === 'main' ? state.counterpartyId : null}
        onSelect={handlePick}
      />
      <TagPicker
        open={picker?.kind === 'tag'}
        onClose={() => setPicker(null)}
        tags={tags}
        value={
          picker?.kind === 'tag'
            ? state.splits[picker.target === 'main' ? 0 : picker.target]?.tagIds ?? []
            : []
        }
        onToggle={(tagId) => toggleTag(picker.target, tagId)}
      />
      <TemplateNameSheet open={tplNameOpen} busy={busy} onClose={() => setTplNameOpen(false)} onSave={saveAsTemplate} />
      <MerchantAliasSheet
        open={aliasSheetOpen}
        presetMatch={initialInvoice?.merchant ?? ''}
        onClose={() => setAliasSheetOpen(false)}
        onSaved={(aliasName) => set({ merchant: aliasName })}
      />
      {confirmElement}
    </div>
  )
}

// 商家列（docs/09 批次 3）：文字輸入＋建議下拉（既有交易 merchant 去重＋別名）；
// 歸帳時另提供「設別名」快捷（開別名 Sheet，match 預填發票原始商家名）
function MerchantRow({ value, onChange, suggestions, onSetAlias }) {
  const [focused, setFocused] = useState(false)
  const list = focused ? suggestions.filter((s) => s !== value) : []
  return (
    <div className="relative">
      <div className="flex items-center gap-3 px-4 py-3 bg-surface border border-line rounded-modal">
        <span className="text-sm text-text-secondary flex-none">商家</span>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          placeholder="選填，如 7-11、全聯"
          className="flex-1 min-w-0 text-right text-[15px] outline-none bg-transparent placeholder:text-text-tertiary"
        />
        {onSetAlias && (
          <button onClick={onSetAlias} className="flex-none text-[13px] font-medium text-brand">
            設別名
          </button>
        )}
      </div>
      {list.length > 0 && (
        <div className="absolute z-10 left-0 right-0 mt-1 bg-surface border border-line rounded-modal shadow-card overflow-hidden max-h-56 overflow-y-auto">
          {list.map((s) => (
            <button
              key={s}
              onMouseDown={(e) => {
                e.preventDefault()
                onChange(s)
                setFocused(false)
              }}
              className="block w-full text-left px-4 py-2.5 text-sm border-t border-line-light first:border-t-0"
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// 存為範本的名稱輸入 Sheet
function TemplateNameSheet({ open, busy, onClose, onSave }) {
  const [name, setName] = useState('')
  useEffect(() => {
    if (open) setName('')
  }, [open])
  const trimmed = name.trim()
  return (
    <Sheet open={open} onClose={onClose} title="存為範本" bodyClassName="p-4">
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="範本名稱（如：早餐、捷運）"
        className="w-full h-[46px] px-3.5 bg-surface-alt rounded-modal text-[15px] outline-none placeholder:text-text-tertiary mb-3"
      />
      <button
        onClick={() => trimmed && onSave(trimmed)}
        disabled={!trimmed || busy}
        className="w-full h-[46px] rounded-btn bg-brand text-white text-[15px] font-semibold disabled:opacity-40"
      >
        儲存範本
      </button>
    </Sheet>
  )
}

// ── 子元件 ───────────────────────────────────────────────────
// 交易層的標籤列（僅未拆帳時顯示，實際寫在唯一那個拆帳列上）。
// 常駐可見而不摺進進階區：專案期間每筆都要用，藏起來每次都得多點一下。
function TagRow({ tagIds, lookups, onOpen }) {
  const list = (tagIds ?? []).map((id) => lookups.tag[id]).filter(Boolean)
  return (
    <button
      onClick={onOpen}
      className="w-full flex items-center gap-3 px-4 py-3 bg-surface border border-line rounded-modal text-left"
    >
      <span className="text-sm text-text-secondary flex-none">標籤</span>
      <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5 overflow-x-auto">
        {list.length === 0
          ? <span className="text-[15px] text-text-tertiary">未設定</span>
          : list.map((t) => <TagChip key={t.id} tag={t} />)}
      </div>
      <FontAwesomeIcon icon={faChevronDown} className="text-text-tertiary text-[13px] flex-none" />
    </button>
  )
}

function SingleCategoryChip({ split, lookups, onOpen }) {
  const cat = lookups.cat[split.categoryId]
  const parent = cat?.parentId ? lookups.cat[cat.parentId] : cat
  const hasCat = !!cat
  // 顏色一律取母分類（同 TransactionRow 慣例，讓同群組交易維持一致識別色）。
  // color:null＝中性色，不比照 icon 的「沿用母」——兩者語義相反（docs/01 §3.2）
  const color = parent?.color ?? null
  return (
    <>
      <div className="text-[13px] font-semibold text-text-secondary mb-3 px-1">分類</div>
      <button
        onClick={onOpen}
        className="w-full flex items-center gap-3 p-3.5 bg-surface border border-line rounded-modal text-left"
      >
        <span
          className={`w-10 h-10 flex-none rounded-btn flex items-center justify-center text-base ${
            color ? '' : hasCat ? 'bg-brand text-white' : 'bg-surface-alt text-text-tertiary'
          }`}
          // 有設色就吃分類色（實心，同 CategoryPicker 選中態）；沒設色才退回品牌藍，
          // 否則 seed 分類（color 全為 null）會與「未選分類」的中性底無從分辨
          style={color ? { background: color, color: '#fff' } : undefined}
        >
          <FontAwesomeIcon icon={getIcon(cat?.icon ?? parent?.icon)} />
        </span>
        <span className="flex-1 min-w-0">
          <span className={`block text-[15px] font-semibold ${hasCat ? 'text-text-primary' : 'text-text-tertiary'}`}>
            {parent ? parent.name : '選擇分類'}
          </span>
          {cat && cat.parentId && (
            <span className="block text-xs text-text-tertiary mt-0.5">{cat.name}</span>
          )}
        </span>
        <FontAwesomeIcon icon={faChevronDown} className="text-text-tertiary text-[13px]" />
      </button>
    </>
  )
}

const splitActionClass = 'h-10 px-3 rounded-chip bg-surface-alt text-[13px] text-text-secondary'

function SplitRows({
  splits,
  activeSplit,
  lookups,
  onActivate,
  onOpenCat,
  onClearAdvance,
  onRemove,
  onMarkAdvance,
  onOpenTags,
  onAddSplit,
  total,
  targetTotal = 0,
  canAdvance = false,
}) {
  const diff = targetTotal - total
  return (
    <div className="bg-surface border border-line rounded-modal overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-line-light">
        <span className="text-[13px] font-semibold text-text-secondary">拆帳明細</span>
        <span className="text-[13px] text-text-tertiary tabular-nums">合計 NT$ {formatNumber(total)}</span>
      </div>
      {/* 歸帳拆帳時顯示與發票原金額的差額，協助湊平 */}
      {targetTotal > 0 && (
        <div className="flex items-center justify-between px-4 py-1.5 bg-surface-alt border-b border-line-light text-[12px]">
          <span className="text-text-tertiary tabular-nums">發票金額 NT$ {formatNumber(targetTotal)}</span>
          {diff === 0 ? (
            <span className="text-success font-semibold">已湊平</span>
          ) : diff > 0 ? (
            <span className="text-warning-text font-semibold tabular-nums">剩餘 NT$ {formatNumber(diff)}</span>
          ) : (
            <span className="text-expense font-semibold tabular-nums">超出 NT$ {formatNumber(-diff)}</span>
          )}
        </div>
      )}
      {splits.map((s, i) => {
        const active = i === activeSplit
        const cat = lookups.cat[s.categoryId]
        const parent = cat?.parentId ? lookups.cat[cat.parentId] : cat
        const advance = s.advanceCounterpartyId
        const cp = lookups.cp[advance]
        const amount = toAmount(s.expr) ?? 0
        // 代墊列的 icon 表示的是代墊、不是分類，所以維持中性色
        const color = advance ? null : (parent?.color ?? null)
        return (
          <div
            key={s.key}
            onClick={() => onActivate(i)}
            className={`flex items-center gap-2.5 px-3.5 py-2 border-b border-line-light cursor-pointer ${
              active ? 'bg-brand-light/50' : ''
            }`}
          >
            <span
              className={`w-9 h-9 flex-none rounded-btn flex items-center justify-center ${
                color ? '' : 'bg-surface-alt text-text-secondary'
              }`}
              style={color ? { background: `color-mix(in srgb, ${color} 15%, transparent)`, color } : undefined}
            >
              <FontAwesomeIcon icon={getIcon(advance ? 'money-bill-transfer' : (cat?.icon ?? parent?.icon))} />
            </span>
            <div className="flex-1 min-w-0">
              {advance ? (
                <div className="flex items-center gap-2">
                  <span className="text-[15px] font-medium">代墊</span>
                  {/* 對象名稱是標籤不是收入，用品牌色而非 income 色 */}
                  <span className="text-xs font-semibold text-brand bg-brand-light rounded-pill px-2 py-0.5">
                    {cp?.name ?? '未指定'}
                  </span>
                </div>
              ) : (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenCat(i)
                  }}
                  className="min-h-10 text-[15px] font-medium text-left"
                >
                  {parent ? (cat.parentId ? `${parent.name}·${cat.name}` : parent.name) : '選擇分類'}
                  <FontAwesomeIcon icon={faChevronDown} className="text-text-tertiary text-[10px] ml-1.5" />
                </button>
              )}
              {/* 次要動作列：代墊切換（只對支出成立；已標記的仍可取消，清掉切換型別留下的舊值）
                  ＋該列標籤。標籤與型別無關，所以這一行一律渲染。*/}
              <div className="flex items-center flex-wrap gap-2">
                {advance ? (
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      onClearAdvance(i)
                    }}
                    className={splitActionClass}
                  >
                    取消代墊
                  </button>
                ) : canAdvance ? (
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      onMarkAdvance(i)
                    }}
                    className={splitActionClass}
                  >
                    標記代墊
                  </button>
                ) : null}
                {(s.tagIds ?? []).map((id) => lookups.tag[id]).filter(Boolean).map((t) => (
                  <TagChip key={t.id} tag={t} />
                ))}
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenTags(i)
                  }}
                  className={splitActionClass}
                >
                  {s.tagIds?.length ? '編輯標籤' : '＋標籤'}
                </button>
              </div>
            </div>
            <span className={`text-[15px] font-semibold tabular-nums ${active ? 'text-brand' : ''}`}>
              {formatNumber(amount)}
            </span>
            {splits.length > 1 && (
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  onRemove(i)
                }}
                aria-label="刪除這列拆帳"
                className="w-10 h-10 -mr-2 flex-none flex items-center justify-center text-text-tertiary"
              >
                <FontAwesomeIcon icon={faTrashCan} className="text-xs" />
              </button>
            )}
          </div>
        )
      })}
      <button
        onClick={onAddSplit}
        className="flex items-center gap-2 w-full px-3.5 py-3 text-[13px] font-medium text-brand"
      >
        <FontAwesomeIcon icon={faPlus} className="text-xs" /> 新增拆帳列
      </button>
    </div>
  )
}

function ActionBtn({ icon, label, trailing, onClick, disabled = false, active = false }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex-1 flex items-center justify-center gap-1.5 h-[42px] rounded-btn border text-[13px] font-medium disabled:opacity-40 ${
        active ? 'bg-brand-light border-brand text-brand' : 'bg-surface border-line'
      }`}
    >
      <FontAwesomeIcon icon={icon} className={`text-xs ${active ? '' : 'text-text-secondary'}`} /> {label}
      {trailing && <FontAwesomeIcon icon={trailing} className="text-text-tertiary text-[9px]" />}
    </button>
  )
}

function RowButton({ label, value, onClick }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center justify-between px-4 py-3.5 bg-surface border border-line rounded-modal"
    >
      <span className="text-sm text-text-secondary">{label}</span>
      <span className="flex items-center gap-2 text-[15px] font-semibold">
        {value}
        <FontAwesomeIcon icon={faChevronDown} className="text-text-tertiary text-[11px]" />
      </span>
    </button>
  )
}

// 點這一列後，畫面下方的數字鍵改輸入手續費。inputMode="none"：手機不要再疊一層系統鍵盤，
// 但保留 input 讓電腦可以直接用實體鍵盤打。
function FeeRow({ value, active, onActivate, onChange }) {
  return (
    <label
      className={`flex items-center justify-between px-4 py-3 bg-surface border rounded-modal ${
        active ? 'border-brand' : 'border-line'
      }`}
    >
      <span className="text-sm text-text-secondary">手續費</span>
      <div className="flex items-center gap-1 text-[15px] font-semibold tabular-nums">
        <span className="text-text-tertiary text-sm">NT$</span>
        <input
          inputMode="none"
          value={value}
          onFocus={onActivate}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.+\-*/%]/g, ''))}
          placeholder="0"
          className="w-20 text-right outline-none bg-transparent"
        />
      </div>
    </label>
  )
}

function NoteRow({ note, onChange }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3 bg-surface border border-line rounded-modal">
      <input
        value={note}
        onChange={(e) => onChange(e.target.value)}
        placeholder="新增備註…"
        className="flex-1 text-sm outline-none bg-transparent placeholder:text-text-tertiary"
      />
    </div>
  )
}

// 入帳日（postingDate）：null=跟隨記錄日；設成晚於記錄日即為「延後入帳」。
// 選回記錄日當天則清回 null，避免存下無意義的明確值。
function PostingDateRow({ tradeDate, postingDate, onChange }) {
  const effective = postingDate || tradeDate
  const deferred = effective > tradeDate
  return (
    <div className="flex items-center justify-between px-4 py-3 bg-surface border border-line rounded-modal">
      <span className="text-sm text-text-secondary">入帳日</span>
      <div className="flex items-center gap-2">
        {deferred && (
          <span className="text-[11px] font-semibold text-warning-text bg-warning-bg rounded-pill px-2 py-0.5">
            未入帳
          </span>
        )}
        <label className="relative flex items-center gap-1.5 text-[15px] font-semibold cursor-pointer">
          <FontAwesomeIcon icon={faCalendarDays} className="text-text-secondary text-xs" />
          {postingDate ? formatMd(effective) : '與記錄日相同'}
          <DateInput
            value={effective}
            min={tradeDate}
            onChange={(e) =>
              e.target.value && onChange(e.target.value === tradeDate ? null : e.target.value)
            }
            className="absolute inset-0 opacity-0 cursor-pointer"
          />
        </label>
        {postingDate && (
          <button onClick={() => onChange(null)} className="text-[11px] text-text-tertiary">
            清除
          </button>
        )}
      </div>
    </div>
  )
}

function Chip({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      className={`flex-1 py-1.5 rounded-btn text-[13px] font-semibold border ${
        active ? 'bg-brand text-white border-brand' : 'bg-surface text-text-secondary border-line'
      }`}
    >
      {children}
    </button>
  )
}

// 應付／由他人代墊（docs/03 §F 反向）：別人幫我付掉這筆消費。
// 儲存時另記一筆同額同帳戶的應付 → 現金淨變動 0、支出照算、欠款進借貸卡。
// 與「應收（代墊拆帳列，我墊別人）」互斥：兩者同時成立會變成 expense＋receivable＋payable
// 三筆同群組，而應付該記全額還是只記我自己那份沒有唯一正解，寧可拆成兩次記。
// 開關由動作列的「應付」鈕負責（含互斥時的 disabled），本框只在選定對象後顯示。
function AdvancedByBox({ counterparty, total, onPick }) {
  if (!counterparty) return null
  return (
    <div className="bg-surface border border-line rounded-modal p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between text-[13px]">
        <span className="text-text-secondary">由他人代墊</span>
        <button onClick={onPick} className="font-semibold flex items-center gap-1.5">
          {counterparty.name}
          <FontAwesomeIcon icon={faChevronDown} className="text-text-tertiary text-[10px]" />
        </button>
      </div>
      <div className="text-[11px] text-text-tertiary tabular-nums border-t border-line-light pt-2">
        另記一筆應付 NT$ {formatNumber(total)}（同帳戶，現金不變動）
      </div>
    </div>
  )
}

function InstallmentBox({ blockedReason, installment, total, fundingObj, onToggle, onSet, onPickFunding }) {
  const on = !!installment
  const periods = installment?.periods ?? 0
  const per = on && periods ? Math.floor(total / periods) : 0
  const last = on && periods ? total - per * (periods - 1) : 0
  return (
    <div className="bg-surface border border-line rounded-modal p-3 flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div>
          <span className="text-sm text-text-secondary">分期付款</span>
          {blockedReason && <span className="block text-[11px] text-text-tertiary mt-0.5">{blockedReason}</span>}
        </div>
        <Toggle checked={on} disabled={!!blockedReason} onChange={onToggle} label="分期付款" />
      </div>
      {on && (
        <>
          <div className="flex gap-1.5">
            {[3, 6, 12, 24].map((n) => (
              <Chip key={n} active={periods === n} onClick={() => onSet({ periods: n })}>
                {n} 期
              </Chip>
            ))}
          </div>
          <div className="flex items-center justify-between text-[13px]">
            <span className="text-text-secondary">首期扣款日</span>
            <label className="relative font-semibold cursor-pointer flex items-center gap-1.5">
              <FontAwesomeIcon icon={faCalendarDays} className="text-text-secondary text-xs" />
              {formatMd(installment.startDate)}
              <DateInput
                value={installment.startDate}
                onChange={(e) => e.target.value && onSet({ startDate: e.target.value })}
                className="absolute inset-0 opacity-0 cursor-pointer"
              />
            </label>
          </div>
          <div className="flex items-center justify-between text-[13px]">
            <span className="text-text-secondary">扣款銀行</span>
            <button onClick={onPickFunding} className="font-semibold flex items-center gap-1.5">
              {fundingObj?.name ?? '選擇'}
              <FontAwesomeIcon icon={faChevronDown} className="text-text-tertiary text-[10px]" />
            </button>
          </div>
          <div className="text-[11px] text-text-tertiary tabular-nums border-t border-line-light pt-2">
            每期約 NT$ {formatNumber(per)}
            {last !== per ? `（末期 NT$ ${formatNumber(last)}）` : ''} · 全額 NT$ {formatNumber(total)} 記入卡帳
          </div>
        </>
      )}
    </div>
  )
}

const MODE_HINT = {
  immediate: '到期自動記一筆',
  deferred: '提前產生未入帳交易，到日自動入帳',
  reminder: '到期在通知區提醒，手動確認才記',
}

const UNIT_NOUN = { week: '週', month: '個月', year: '年' }

// hideToggle / firstDate / onFirstDate 只有「事先設定規則」那條路徑會給：
// 從記帳表單順手設週期時，首期日是由記錄日往後推算的，沒有獨立的「首次發生日」可調，
// 那條路徑也就沒有「幾號／星期幾」可選（它一定跟著那筆交易的日期走）。
function RecurringBox({ recurring, blockedReason = null, onToggle, onSet, hideToggle = false, firstDate = null, onFirstDate = null }) {
  const on = !!recurring
  const UNITS = [
    ['week', '每週'],
    ['month', '每月'],
    ['year', '每年'],
  ]
  const MODES = [
    ['immediate', '自動入帳'],
    ['deferred', '提前產生'],
    ['reminder', '僅提醒'],
  ]
  const unit = recurring?.unit ?? 'month'
  const interval = recurring?.interval ?? 1
  const editable = !!onFirstDate && !!firstDate
  const anchorDay = editable ? Number(firstDate.slice(8, 10)) : null
  const anchorWeekday = editable ? parseDate(firstDate).getDay() : null

  return (
    <div className="bg-surface border border-line rounded-modal p-3 flex flex-col gap-3">
      {!hideToggle && (
        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-text-secondary">設為週期性</span>
            {blockedReason && <span className="block text-[11px] text-text-tertiary mt-0.5">{blockedReason}</span>}
          </div>
          <Toggle checked={on} disabled={!!blockedReason} onChange={onToggle} label="設為週期性" />
        </div>
      )}
      {on && (
        <>
          <div>
            <div className="text-[11px] text-text-tertiary mb-1.5">頻率</div>
            <div className="flex gap-1.5">
              {UNITS.map(([u, l]) => (
                <Chip key={u} active={unit === u} onClick={() => onSet({ unit: u })}>
                  {l}
                </Chip>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between text-[13px]">
            <span className="text-text-secondary">間隔</span>
            <span className="flex items-center gap-1.5 font-semibold">
              每
              <input
                type="number"
                min="1"
                max="99"
                value={interval}
                onChange={(e) => onSet({ interval: Math.min(99, Math.max(1, Number(e.target.value) || 1)) })}
                className="w-14 h-8 px-2 text-center bg-surface-alt border border-line rounded-btn tabular-nums outline-none"
              />
              {UNIT_NOUN[unit]}
            </span>
          </div>

          {editable && unit === 'week' && (
            <div>
              <div className="text-[11px] text-text-tertiary mb-1.5">星期幾</div>
              <div className="grid grid-cols-7 gap-1">
                {WEEKDAYS.map((w, i) => (
                  <Chip key={w} active={anchorWeekday === i} onClick={() => onFirstDate(nextDateOfWeekday(i))}>
                    {w}
                  </Chip>
                ))}
              </div>
            </div>
          )}

          {editable && unit !== 'week' && (
            <div>
              <div className="text-[11px] text-text-tertiary mb-1.5">
                {unit === 'year' ? '幾號（月份看首次發生日）' : '每月幾號'}
              </div>
              <div className="grid grid-cols-7 gap-1">
                {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                  <Chip key={d} active={anchorDay === d} onClick={() => onFirstDate(nextDateOfMonthDay(d))}>
                    {d}
                  </Chip>
                ))}
              </div>
              {anchorDay > 28 && (
                <p className="text-[11px] text-text-tertiary mt-1.5">
                  沒有 {anchorDay} 號的月份會落在該月最後一天，之後仍回到 {anchorDay} 號
                </p>
              )}
            </div>
          )}

          {editable && (
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-text-secondary">首次發生日</span>
              <label className="relative font-semibold cursor-pointer flex items-center gap-1.5">
                <FontAwesomeIcon icon={faCalendarDays} className="text-text-secondary text-xs" />
                {formatMd(firstDate)}
                <DateInput
                  value={firstDate}
                  onChange={(e) => e.target.value && onFirstDate(e.target.value)}
                  className="absolute inset-0 opacity-0 cursor-pointer"
                />
              </label>
            </div>
          )}

          <div>
            <div className="text-[11px] text-text-tertiary mb-1.5">入帳方式</div>
            <div className="flex gap-1.5">
              {MODES.map(([m, l]) => (
                <Chip key={m} active={recurring.mode === m} onClick={() => onSet({ mode: m })}>
                  {l}
                </Chip>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-text-tertiary">{MODE_HINT[recurring.mode]}</p>
        </>
      )}
    </div>
  )
}
