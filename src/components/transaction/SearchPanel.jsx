import { useMemo, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faMagnifyingGlass, faXmark, faChevronRight, faChevronDown, faChevronUp, faFilter } from '@fortawesome/free-solid-svg-icons'
import { filterTransactions, searchTotals } from '../../lib/search'
import { formatAmount } from '../../lib/format'
import { todayStr, parseDate, monthPrefix, addMonth, formatMd, weekday } from '../../lib/date'
import EmptyState from '../EmptyState'
import TransactionRow from './TransactionRow'
import CategoryPicker from './CategoryPicker'
import AccountPicker from './AccountPicker'
import TagPicker from './TagPicker'
import DateInput from '../DateInput'
import useKeptState from '../../hooks/useKeptState'
import { useCollection } from '../../db/DataProvider'

const TYPE_OPTIONS = [
  { id: 'expense', label: '支出' },
  { id: 'income', label: '收入' },
  { id: 'transfer', label: '轉帳' },
  { id: 'receivable', label: '應收' },
  { id: 'payable', label: '應付' },
  { id: 'adjust', label: '餘額調整' },
]

const RANGE_OPTIONS = [
  { id: 'all', label: '全部' },
  { id: 'month', label: '本月' },
  { id: '3m', label: '近 3 月' },
  { id: 'year', label: '今年' },
]

const CAP = 200

// 快捷區間 → { from, to }
function rangeDates(id) {
  const today = todayStr()
  const d = parseDate(today)
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  if (id === 'month') return { from: `${monthPrefix(y, m)}-01`, to: today }
  if (id === '3m') {
    const start = addMonth({ year: y, month: m }, -2)
    return { from: `${monthPrefix(start.year, start.month)}-01`, to: today }
  }
  if (id === 'year') return { from: `${y}-01-01`, to: today }
  return { from: '', to: '' }
}

// 新到舊：tradeDate desc，同日 createdAt desc
function byNewest(a, b) {
  if (a.tradeDate !== b.tradeDate) return a.tradeDate < b.tradeDate ? 1 : -1
  return (a.createdAt ?? '') < (b.createdAt ?? '') ? 1 : -1
}

function groupByDate(list) {
  const map = new Map()
  for (const t of list) {
    if (!map.has(t.tradeDate)) map.set(t.tradeDate, [])
    map.get(t.tradeDate).push(t)
  }
  return [...map.entries()].map(([date, items]) => ({ date, items }))
}

const NO_INITIAL = {}

// initial：由首頁點帳戶、或報表點分類／商家進來時預填的條件（僅作初值，之後由使用者自由改）
export default function SearchPanel({ txns, categories, accounts, lookups, hidden, initial = NO_INITIAL, onClose, onRowClick, rowActions }) {
  const tags = useCollection('tags')

  // 條件在編輯完返回時保留；按「取消」由 TransactionsPage 以 'search.' 前綴清掉
  const [keyword, setKeyword] = useKeptState('search.keyword', '')
  const [types, setTypes] = useKeptState('search.types', initial.types ?? [])
  const [categoryId, setCategoryId] = useKeptState('search.categoryId', initial.categoryId ?? null)
  const [accountId, setAccountId] = useKeptState('search.accountId', initial.accountId ?? null)
  const [merchant, setMerchant] = useKeptState('search.merchant', initial.merchant ?? null)
  const [tagIds, setTagIds] = useKeptState('search.tagIds', [])
  const [rangeKey, setRangeKey] = useKeptState('search.rangeKey', initial.dateFrom ? 'custom' : 'all')
  const [dateFrom, setDateFrom] = useKeptState('search.dateFrom', initial.dateFrom ?? '')
  const [dateTo, setDateTo] = useKeptState('search.dateTo', initial.dateTo ?? '')
  const [amountMin, setAmountMin] = useKeptState('search.amountMin', '')
  const [amountMax, setAmountMax] = useKeptState('search.amountMax', '')
  // 掛載當下已有任何條件＝返回看結果（或首頁帶帳戶進來），不要彈出鍵盤蓋住清單
  const [focusOnOpen] = useState(
    () => !(keyword || types.length || categoryId || accountId || merchant || tagIds.length || dateFrom || dateTo || amountMin || amountMax),
  )
  const [filtersOpen, setFiltersOpen] = useKeptState('search.filtersOpen', false)
  const [tagOpen, setTagOpen] = useState(false)
  const [catOpen, setCatOpen] = useState(false)
  const [accOpen, setAccOpen] = useState(false)

  const opt = { hidden }

  const pickRange = (id) => {
    setRangeKey(id)
    const { from, to } = rangeDates(id)
    setDateFrom(from)
    setDateTo(to)
  }
  const editDate = (setter) => (e) => {
    setRangeKey('custom')
    setter(e.target.value)
  }

  const toggleType = (id) =>
    setTypes((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]))
  const toggleTag = (id) =>
    setTagIds((prev) => (prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]))

  const filtered = useMemo(
    () =>
      filterTransactions(
        txns,
        { keyword, types, categoryId, accountId, merchant, tagIds, dateFrom, dateTo, amountMin, amountMax },
        lookups,
      ),
    [txns, keyword, types, categoryId, accountId, merchant, tagIds, dateFrom, dateTo, amountMin, amountMax, lookups],
  )

  // 合計要帶 criteria：有分類或標籤條件時只加總命中的拆帳列（見 search.js）
  const totals = useMemo(
    () => searchTotals(filtered, { categoryId, tagIds }, lookups),
    [filtered, categoryId, tagIds, lookups],
  )
  const sorted = useMemo(() => filtered.toSorted(byNewest), [filtered])
  const days = useMemo(() => groupByDate(sorted.slice(0, CAP)), [sorted])

  // 查不到的分類（報表的「未分類」）也要有名字，否則看起來像沒有篩選
  const selectedCat = categoryId ? categories.find((c) => c.id === categoryId) ?? { name: '未分類' } : null
  const selectedAcc = accountId ? accounts.find((a) => a.id === accountId) : null
  // 標籤顯示值：第一個名稱＋餘數（多選時避免把整列擠爆）
  const tagLabel = tagIds.length > 0
    ? (tags.find((t) => t.id === tagIds[0])?.name ?? '已選') + (tagIds.length > 1 ? ` +${tagIds.length - 1}` : '')
    : null

  // 篩選收起時仍要看得出下了哪些條件（從報表或首頁帶條件進來時尤其需要）
  const conditions = [
    ...TYPE_OPTIONS.filter((t) => types.includes(t.id)).map((t) => t.label),
    selectedCat?.name,
    accountId && (selectedAcc?.name ?? '帳戶'),
    merchant,
    tagLabel,
    rangeKey === 'custom'
      ? (dateFrom || dateTo) && `${dateFrom && formatMd(dateFrom)}～${dateTo && formatMd(dateTo)}`
      : rangeKey !== 'all' && RANGE_OPTIONS.find((r) => r.id === rangeKey)?.label,
    (amountMin || amountMax) && `NT$ ${amountMin}～${amountMax}`,
  ].filter(Boolean)
  // 沒下條件時不列出全部交易：那等於把明細整個重複一遍
  const hasCriteria = keyword.trim() !== '' || conditions.length > 0

  return (
    <div>
      {/* 搜尋列 */}
      <div className="flex items-center gap-2 mb-3">
        <div className="flex-1 flex items-center gap-2 h-[42px] px-3 bg-surface border border-line rounded-modal">
          <FontAwesomeIcon icon={faMagnifyingGlass} className="text-text-tertiary text-sm" />
          <input
            autoFocus={focusOnOpen}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜尋備註、分類、對象、金額"
            className="flex-1 min-w-0 bg-transparent text-[15px] outline-none placeholder:text-text-tertiary"
          />
          {keyword && (
            <button onClick={() => setKeyword('')} aria-label="清除關鍵字" className="w-10 h-10 -mr-3 flex-none text-text-tertiary">
              <FontAwesomeIcon icon={faXmark} />
            </button>
          )}
        </div>
        <button
          onClick={onClose}
          className="h-[42px] px-3 rounded-modal bg-surface border border-line text-[13px] font-semibold text-text-secondary flex-none"
        >
          取消
        </button>
      </div>

      {/* 篩選：預設收起，把畫面留給結果 */}
      <button
        onClick={() => setFiltersOpen(!filtersOpen)}
        aria-expanded={filtersOpen}
        className="w-full flex items-center gap-2 h-11 px-3.5 mb-3 bg-surface border border-line rounded-modal text-left"
      >
        <FontAwesomeIcon icon={faFilter} className="text-text-tertiary text-xs" />
        <span className="flex-none text-[13px] font-semibold">篩選</span>
        <span className="flex-1 min-w-0 truncate text-[13px] text-brand">{conditions.join('・')}</span>
        <FontAwesomeIcon icon={filtersOpen ? faChevronUp : faChevronDown} className="text-text-tertiary text-[11px]" />
      </button>
      {filtersOpen && (
      <div className="bg-surface border border-line rounded-card shadow-card p-3.5 mb-3 flex flex-col gap-3">
        {/* 類型 */}
        <div className="flex flex-wrap gap-1.5">
          {TYPE_OPTIONS.map((t) => {
            const on = types.includes(t.id)
            return (
              <button
                key={t.id}
                onClick={() => toggleType(t.id)}
                className={`px-3 py-1.5 rounded-chip text-[13px] font-medium border ${
                  on ? 'bg-brand text-white border-brand' : 'bg-surface text-text-secondary border-line'
                }`}
              >
                {t.label}
              </button>
            )
          })}
        </div>

        {/* 分類／帳戶 */}
        <div className="grid grid-cols-2 gap-2">
          <FilterRow label="分類" value={selectedCat?.name} onClick={() => setCatOpen(true)} onClear={categoryId ? () => setCategoryId(null) : null} />
          <FilterRow label="帳戶" value={selectedAcc?.name} onClick={() => setAccOpen(true)} onClear={accountId ? () => setAccountId(null) : null} />
        </div>

        {/* 商家只能從報表帶進來，這裡提供清除；自己找商家用上方關鍵字 */}
        {merchant && (
          <div className="flex items-center gap-2 h-9 pl-3 bg-surface-alt rounded-btn">
            <span className="text-[13px] text-text-secondary flex-none">商家</span>
            <span className="flex-1 min-w-0 truncate text-right text-[13px] font-medium">{merchant}</span>
            <button
              onClick={() => setMerchant(null)}
              aria-label="清除商家條件"
              className="flex-none w-9 h-9 text-text-tertiary"
            >
              <FontAwesomeIcon icon={faXmark} className="text-xs" />
            </button>
          </div>
        )}

        {/* 標籤：跨月專案的主要入口，可多選（任一命中）。合計只算掛標籤的拆帳列 */}
        <FilterRow
          label="標籤"
          value={tagLabel}
          onClick={() => setTagOpen(true)}
          onClear={tagIds.length > 0 ? () => setTagIds([]) : null}
        />

        {/* 日期區間 */}
        <div>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {RANGE_OPTIONS.map((r) => (
              <button
                key={r.id}
                onClick={() => pickRange(r.id)}
                className={`px-3 py-1.5 rounded-chip text-[13px] font-medium border ${
                  rangeKey === r.id ? 'bg-brand text-white border-brand' : 'bg-surface text-text-secondary border-line'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <DateInput
              value={dateFrom}
              onChange={editDate(setDateFrom)}
              className="flex-1 min-w-0 h-9 px-2 bg-surface-alt rounded-btn text-[13px] tabular-nums outline-none"
            />
            <span className="text-text-tertiary text-xs">至</span>
            <DateInput
              value={dateTo}
              onChange={editDate(setDateTo)}
              className="flex-1 min-w-0 h-9 px-2 bg-surface-alt rounded-btn text-[13px] tabular-nums outline-none"
            />
          </div>
        </div>

        {/* 金額範圍 */}
        <div className="flex items-center gap-2">
          <input
            inputMode="numeric"
            value={amountMin}
            onChange={(e) => setAmountMin(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="最低金額"
            className="flex-1 min-w-0 h-9 px-2.5 bg-surface-alt rounded-btn text-[13px] tabular-nums outline-none placeholder:text-text-tertiary"
          />
          <span className="text-text-tertiary text-xs">~</span>
          <input
            inputMode="numeric"
            value={amountMax}
            onChange={(e) => setAmountMax(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="最高金額"
            className="flex-1 min-w-0 h-9 px-2.5 bg-surface-alt rounded-btn text-[13px] tabular-nums outline-none placeholder:text-text-tertiary"
          />
        </div>
      </div>
      )}

      {/* 合計 */}
      {hasCriteria && (
      <div className="flex items-center gap-3 px-1 mb-2 text-[13px] tabular-nums">
        <span className="font-semibold">{totals.count} 筆</span>
        {totals.expense > 0 && <span className="text-expense">支出 {formatAmount(totals.expense, opt)}</span>}
        {totals.income > 0 && <span className="text-income">收入 {formatAmount(totals.income, opt)}</span>}
      </div>
      )}

      {/* 結果 */}
      {!hasCriteria ? (
        <EmptyState title="輸入關鍵字，或用「篩選」設定條件" />
      ) : totals.count === 0 ? (
        <EmptyState title="找不到符合的記錄" hint="試著放寬關鍵字或日期區間" />
      ) : (
        <>
          {filtered.length > CAP && (
            <div className="text-center text-xs text-text-tertiary mb-2">
              共 {filtered.length} 筆，僅顯示最新 {CAP} 筆，請縮小條件
            </div>
          )}
          {days.map((d) => (
            <div key={d.date} className="mb-2">
              <div className="flex items-baseline gap-2 px-1 py-2">
                <span className="text-[15px] font-semibold">{formatMd(d.date)}</span>
                <span className="text-[13px] text-text-tertiary">{weekday(d.date)}</span>
              </div>
              <div className="bg-surface border border-line rounded-card shadow-card overflow-hidden divide-y divide-line-light">
                {d.items.map((t) => (
                  <TransactionRow
                    key={t.id}
                    tx={t}
                    lookups={lookups}
                    onClick={() => onRowClick(t)}
                    actions={rowActions?.(t)}
                  />
                ))}
              </div>
            </div>
          ))}
        </>
      )}

      {/* 篩選要能跨收支挑分類，故不像記帳表單那樣先依 kind 過濾，改請 picker 分兩段顯示 */}
      <CategoryPicker
        open={catOpen}
        onClose={() => setCatOpen(false)}
        categories={categories}
        value={categoryId}
        onSelect={setCategoryId}
        groupByKind
      />
      <AccountPicker
        open={accOpen}
        onClose={() => setAccOpen(false)}
        accounts={accounts}
        value={accountId}
        onSelect={setAccountId}
      />
      {/* manage=false：篩選情境只選取，不在這裡建標籤或改名 */}
      <TagPicker
        open={tagOpen}
        onClose={() => setTagOpen(false)}
        tags={tags}
        value={tagIds}
        onToggle={toggleTag}
        manage={false}
      />
    </div>
  )
}

function FilterRow({ label, value, onClick, onClear }) {
  return (
    <div className="flex items-center h-9 px-3 bg-surface-alt rounded-btn">
      <span className="text-[13px] text-text-secondary flex-none">{label}</span>
      <button onClick={onClick} className="flex-1 min-w-0 flex items-center justify-end gap-1.5">
        <span className={`text-[13px] truncate ${value ? 'font-medium text-text-primary' : 'text-text-tertiary'}`}>
          {value ?? '全部'}
        </span>
        {onClear ? (
          <span
            role="button"
            aria-label={`清除${label}條件`}
            onClick={(e) => { e.stopPropagation(); onClear() }}
            className="text-text-tertiary flex-none"
          >
            <FontAwesomeIcon icon={faXmark} className="text-xs" />
          </span>
        ) : (
          <FontAwesomeIcon icon={faChevronRight} className="text-text-tertiary text-[10px] flex-none" />
        )}
      </button>
    </div>
  )
}
