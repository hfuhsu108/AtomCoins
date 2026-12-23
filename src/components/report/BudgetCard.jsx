import { useMemo, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faChevronRight, faGaugeHigh } from '@fortawesome/free-solid-svg-icons'
import { useCollection } from '../../db/DataProvider'
import { setCategoryBudgets } from '../../db/repo'
import { useAsyncAction, settle } from '../../hooks/useAsyncAction'
import { budgetCategories, budgetChanges, budgetStatus } from '../../lib/budget'
import { categoryStatsRange } from '../../lib/engine'
import { addMonth, monthPrefix } from '../../lib/date'
import { formatAmount } from '../../lib/format'
import { getIcon } from '../../lib/icons'
import Sheet from '../Sheet'

const AVERAGE_MONTHS = 3

// 分類月預算：剩餘可用與各分類使用狀況。
// daysLeft：本月還剩幾天（含今天）；看過去的月份時傳 null，不顯示每日可用
export default function BudgetCard({ ym, statRows, daysLeft, hidden, onOpenCategory }) {
  const categories = useCollection('categories')
  const [editing, setEditing] = useState(false)
  const status = useMemo(() => budgetStatus(categories, statRows), [categories, statRows])
  const opt = { hidden }

  return (
    <>
      {status ? (
        <div className="bg-surface border border-line rounded-card shadow-card p-4 mb-3">
          <div className="flex items-center justify-between">
            <span className="text-[15px] font-semibold">分類預算</span>
            <button onClick={() => setEditing(true)} className="h-9 -my-2 px-1 text-[13px] font-medium text-brand">
              調整預算
            </button>
          </div>
          <div className="flex items-baseline justify-between gap-2 mt-2">
            <span className="text-[13px] text-text-secondary">{status.left < 0 ? '已超支' : '剩餘可用'}</span>
            <span className={`text-lg font-semibold tabular-nums ${status.left < 0 ? 'text-error' : ''}`}>
              {formatAmount(status.left, opt)}
            </span>
          </div>
          <div className="flex justify-between gap-2 text-xs text-text-tertiary tabular-nums mt-0.5">
            <span>預算 {formatAmount(status.budget, opt)}・已用 {formatAmount(status.spent, opt)}</span>
            {daysLeft != null && status.left > 0 && (
              <span className="flex-none">平均每天 {formatAmount(Math.floor(status.left / daysLeft), opt)}</span>
            )}
          </div>
          <div className="mt-2.5 border-t border-line-light">
            {status.rows.map((r) => (
              <BudgetRow key={r.id} row={r} opt={opt} onClick={() => onOpenCategory(r.id)} />
            ))}
          </div>
        </div>
      ) : daysLeft != null && (
        <button
          onClick={() => setEditing(true)}
          className="flex items-center gap-3 w-full px-4 py-3 mb-3 bg-surface border border-line rounded-card shadow-card text-left"
        >
          <FontAwesomeIcon icon={faGaugeHigh} className="text-text-tertiary" />
          <span className="flex-1 text-[14px]">設定分類預算，看每月還能花多少</span>
          <FontAwesomeIcon icon={faChevronRight} className="text-text-tertiary text-[11px]" />
        </button>
      )}
      <Sheet open={editing} onClose={() => setEditing(false)} title="分類月預算" bodyClassName="flex flex-col">
        <BudgetForm categories={categories} ym={ym} hidden={hidden} onClose={() => setEditing(false)} />
      </Sheet>
    </>
  )
}

function BudgetRow({ row, opt, onClick }) {
  const over = row.left < 0
  // 隱藏金額時長條等寬淡色，不洩漏使用比例
  const width = opt.hidden ? 100 : Math.min(100, (row.spent / row.budget) * 100)
  return (
    <button onClick={onClick} className="block w-full pt-2.5 text-left">
      <span className="flex items-baseline justify-between gap-2 text-[13px]">
        <span className="font-medium truncate">{row.name}</span>
        <span className={`flex-none tabular-nums ${over ? 'text-error font-semibold' : 'text-text-secondary'}`}>
          {over ? '超支' : '剩'} {formatAmount(row.left, opt)}
        </span>
      </span>
      <span className="block h-1.5 mt-1.5 bg-surface-alt rounded-pill overflow-hidden">
        <span
          className="block h-full rounded-pill"
          style={{
            width: `${width}%`,
            background: opt.hidden ? 'var(--color-surface-alt)' : over ? 'var(--color-error)' : 'var(--color-brand)',
          }}
        />
      </span>
    </button>
  )
}

// Sheet 關閉時不渲染內容，所以每次打開都會以目前的預算重新帶入
function BudgetForm({ categories, ym, hidden, onClose }) {
  const txns = useCollection('transactions')
  const { run, busy, error } = useAsyncAction()
  const list = budgetCategories(categories)
  const [drafts, setDrafts] = useState(() =>
    Object.fromEntries(list.map((c) => [c.id, c.monthlyBudget ? String(c.monthlyBudget) : ''])),
  )
  // 前幾個月的平均花費，讓人知道該填多少
  const averages = useMemo(() => {
    const first = addMonth(ym, -AVERAGE_MONTHS)
    const last = addMonth(ym, -1)
    const { rows } = categoryStatsRange(
      txns, categories, 'expense',
      `${monthPrefix(first.year, first.month)}-01`, `${monthPrefix(last.year, last.month)}-31`,
    )
    return new Map(rows.map((r) => [r.id, Math.round(r.amount / AVERAGE_MONTHS)]))
  }, [txns, categories, ym])

  const total = Object.values(drafts).reduce((s, v) => s + (Number(v) || 0), 0)
  const save = () =>
    run(async () => {
      const changes = budgetChanges(categories, drafts)
      if (changes.length > 0) await settle(setCategoryBudgets(changes))
      onClose()
    })

  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto px-[18px] divide-y divide-line-light">
        <p className="py-3 text-[13px] text-text-secondary">每月金額，留空就是不設預算。每個月都用同一組。</p>
        {list.map((c) => (
          <label key={c.id} className="flex items-center gap-3 py-2.5">
            <span className="w-8 h-8 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center text-[13px]">
              <FontAwesomeIcon icon={getIcon(c.icon)} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[14px] font-medium truncate">{c.name}</span>
              <span className="block text-xs text-text-tertiary tabular-nums">
                前 {AVERAGE_MONTHS} 個月平均 {formatAmount(averages.get(c.id) ?? 0, { hidden })}
              </span>
            </span>
            <input
              inputMode="numeric"
              value={drafts[c.id] ?? ''}
              onChange={(e) => setDrafts({ ...drafts, [c.id]: e.target.value.replace(/\D/g, '').slice(0, 9) })}
              placeholder="不設"
              aria-label={`${c.name}每月預算`}
              className="flex-none w-28 h-11 px-3 bg-surface-alt rounded-btn text-right text-[15px] tabular-nums outline-none placeholder:text-text-tertiary"
            />
          </label>
        ))}
      </div>
      <div className="flex-none px-[18px] pt-3 pb-[calc(env(safe-area-inset-bottom)+14px)] border-t border-line">
        {error && <div className="mb-2 text-[13px] text-error">{error}</div>}
        <div className="flex items-center gap-3">
          <span className="flex-1 text-[13px] text-text-secondary tabular-nums">合計 {formatAmount(total)}</span>
          <button
            onClick={save}
            disabled={busy}
            className="h-11 px-6 rounded-btn bg-brand text-white text-[14px] font-semibold disabled:opacity-40"
          >
            儲存
          </button>
        </div>
      </div>
    </>
  )
}
