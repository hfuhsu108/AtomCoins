import { useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faBell,
  faChevronDown,
  faChevronUp,
  faChevronRight,
  faArrowTrendUp,
  faArrowTrendDown,
  faCheck,
  faScaleBalanced,
} from '@fortawesome/free-solid-svg-icons'
import { useCollection } from '../db/DataProvider'
import {
  accountBalances,
  netWorth,
  monthlySummary,
  loanTotals,
  pendingByAccount,
  monthlyCategoryStats,
} from '../lib/engine'
import { budgetStatus } from '../lib/budget'
import { nextOccurrencePatch, upcomingItems } from '../lib/upcoming'
import { updateRecurringRule } from '../db/repo'
import { useAsyncAction, settle } from '../hooks/useAsyncAction'
import { useNotice } from '../components/NoticeProvider'
import UpcomingCard from '../components/home/UpcomingCard'
import { dueReminders } from '../lib/recurring'
import { dueCardPayments, settlementShortfalls } from '../lib/notifications'
import { formatBalance, formatSigned, formatAmount, formatCardUsed } from '../lib/format'
import { todayStr, parseDate, monthLabel, formatMd } from '../lib/date'
import { getIcon, ACCOUNT_TYPE_ICON } from '../lib/icons'
import useNetWorth from '../hooks/useNetWorth'
import { useHiddenAmount, EyeButton } from '../components/HiddenAmountProvider'
import EmptyState from '../components/EmptyState'
import Sheet from '../components/Sheet'
import SwipeRow from '../components/SwipeRow'
import LoanCard from '../components/loan/LoanCard'
import BalanceAdjustSheet from '../components/settings/BalanceAdjustSheet'

const GROUPS = [
  { type: 'cash', label: '現金' },
  { type: 'bank', label: '銀行' },
  { type: 'credit_card', label: '信用卡' },
  { type: 'securities', label: '證券' },
]

// 上月最後一天的 'YYYY-MM-DD'，用來算「較上月」淨資產變化
function lastMonthEnd() {
  const d = parseDate(todayStr())
  d.setDate(1)
  d.setDate(0) // 退到上月最後一天
  return todayStr(d)
}

export default function HomePage() {
  const navigate = useNavigate()
  const accounts = useCollection('accounts')
  const txns = useCollection('transactions')
  const rules = useCollection('recurringRules')
  const stockTxns = useCollection('stockTransactions')
  const snapshots = useCollection('netWorthSnapshots')
  const categories = useCollection('categories')

  const { opt } = useHiddenAmount()
  const [compOpen, setCompOpen] = useState(false)
  const [collapsed, setCollapsed] = useState({})
  const [remindersOpen, setRemindersOpen] = useState(false)
  const [adjustAccount, setAdjustAccount] = useState(null)

  const reminders = dueReminders(rules)

  const statements = useCollection('creditCardStatements')

  const asOf = todayStr()
  const today = parseDate(asOf)
  const year = today.getFullYear()
  const month = today.getMonth() + 1

  // 持股與淨資產（抽成 useNetWorth，與每日快照／趨勢圖同一口徑）
  const { total: nw, holdingsValue, holdings } = useNetWorth(asOf)

  // 各證券帳戶的持股市值
  const holdingsByAcct = useMemo(() => {
    const m = {}
    for (const h of holdings) {
      m[h.securitiesAccountId] = (m[h.securitiesAccountId] ?? 0) + h.marketValue
    }
    return m
  }, [holdings])

  // 現餘額／淨資產一律以「今天」為入帳截止：未來入帳日記錄（未入帳）不計入現況
  // 通知區三類：週期提醒＋卡費到期＋交割缺口（階段 7）
  const cardDues = useMemo(
    () => dueCardPayments(accounts, txns, statements, asOf),
    [accounts, txns, statements, asOf],
  )
  const shortfalls = settlementShortfalls(accounts, txns, stockTxns, asOf)
  const notifyCount = reminders.length + cardDues.length + shortfalls.length
  const upcoming = useMemo(
    () => upcomingItems({ accounts, transactions: txns, stockTransactions: stockTxns, rules, cardDues }, asOf),
    [accounts, txns, stockTxns, rules, cardDues, asOf],
  )
  const budget = useMemo(
    () => budgetStatus(categories, monthlyCategoryStats(txns, categories, 'expense', year, month).rows),
    [categories, txns, year, month],
  )

  const balances = accountBalances(accounts, txns, asOf, stockTxns)
  const pending = pendingByAccount(accounts, txns, asOf, stockTxns)
  // 「較上月」基準：優先取上月最後一天的淨資產快照，它含當時的持股市值，股價漲跌才看得出來。
  // 沒有那天的快照（快照自啟用日起累積）才退回即時計算——那條路徑只能沿用今日 holdingsValue，
  // 兩邊同值會互相抵銷，等於看不到這個月的股價變化。
  const prevEnd = lastMonthEnd()
  const prevSnapshot = snapshots.find((s) => s.date === prevEnd)
  const nwPrev = prevSnapshot
    ? prevSnapshot.total
    : netWorth(accounts, txns, { holdingsValue, asOf: prevEnd, stockTxns })
  const change = nw - nwPrev
  const { income, expense, balance } = monthlySummary(txns, year, month)

  // 淨資產組成（與 nw 同口徑：asOf=今天）
  const live = accounts.filter((a) => !a.isArchived)
  const sumType = (t) => live.filter((a) => a.type === t).reduce((s, a) => s + balances[a.id], 0)
  // 借貸合計與下方借貸卡共用同一函式，兩處數字才不會各算各的
  const loans = loanTotals(txns, asOf)
  const comp = {
    cash: sumType('cash'),
    bank: sumType('bank'),
    invest: holdingsValue,
    recv: loans.receivable,
    card: sumType('credit_card'),
    pay: loans.payable,
  }

  return (
    <div className="px-4 pt-4 pb-4 lg:px-7 lg:pt-6 max-w-3xl mx-auto">
      <header className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold">首頁</h1>
        <div className="flex items-center gap-2">
          <EyeButton />
          <button
            onClick={() => setRemindersOpen(true)}
            aria-label={notifyCount > 0 ? `通知，${notifyCount} 則` : '通知'}
            className="relative w-[38px] h-[38px] rounded-chip bg-surface border border-line text-text-secondary flex items-center justify-center"
          >
            <FontAwesomeIcon icon={faBell} />
            {notifyCount > 0 && (
              <span className="absolute top-2 right-2 w-[7px] h-[7px] bg-error rounded-full" />
            )}
          </button>
        </div>
      </header>

      <div className="flex flex-col gap-3">
        {/* 淨資產卡 */}
        <div className="bg-surface border border-line rounded-card shadow-card p-[18px]">
          <div className="text-[13px] text-text-secondary">淨資產</div>
          <div className="text-[34px] font-bold leading-tight tabular-nums mt-0.5">
            {formatBalance(nw, opt)}
          </div>
          <button
            onClick={() => setCompOpen((v) => !v)}
            className="flex items-center gap-1.5 mt-2"
          >
            <FontAwesomeIcon
              icon={change >= 0 ? faArrowTrendUp : faArrowTrendDown}
              className={`text-xs ${change >= 0 ? 'text-success' : 'text-error'}`}
            />
            <span className={`text-[13px] font-medium tabular-nums ${change >= 0 ? 'text-success' : 'text-error'}`}>
              較上月 {formatSigned(change, opt)}
            </span>
            <FontAwesomeIcon
              icon={compOpen ? faChevronUp : faChevronDown}
              className="text-text-tertiary text-[10px] ml-0.5"
            />
          </button>
          {compOpen && (
            <div className="mt-3.5 border-t border-line pt-3 grid grid-cols-1 lg:grid-cols-2 gap-2 lg:gap-x-8">
              <CompRow label="現金" value={formatBalance(comp.cash, opt)} />
              <CompRow label="銀行" value={formatBalance(comp.bank, opt)} />
              <CompRow label="投資市值" value={formatBalance(comp.invest, opt)} />
              <CompRow label="應收" value={formatSigned(comp.recv, opt)} />
              <CompRow label="信用卡未繳" value={formatBalance(comp.card, opt)} danger={comp.card < 0} />
              <CompRow label="應付" value={formatSigned(-comp.pay, opt)} danger={comp.pay > 0} />
            </div>
          )}
        </div>

        <UpcomingCard items={upcoming} opt={opt} />

        {/* 本月收支卡 */}
        <div className="bg-surface border border-line rounded-card shadow-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-[15px] font-semibold">本月收支</span>
            <span className="text-xs text-text-tertiary">{monthLabel(year, month)}</span>
          </div>
          <div className="flex mt-3.5">
            <div className="flex-1">
              <div className="text-xs text-text-secondary">收入</div>
              <div className="text-lg font-semibold text-income tabular-nums mt-0.5">
                {formatAmount(income, opt)}
              </div>
            </div>
            <div className="w-px bg-line mx-3.5" />
            <div className="flex-1">
              <div className="text-xs text-text-secondary">支出</div>
              <div className="text-lg font-semibold text-expense tabular-nums mt-0.5">
                {formatAmount(expense, opt)}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between mt-3.5 pt-3 border-t border-line">
            <span className="text-[13px] text-text-secondary">結餘</span>
            <span className={`text-[15px] font-semibold tabular-nums ${balance >= 0 ? 'text-income' : 'text-expense'}`}>
              {formatSigned(balance, opt)}
            </span>
          </div>
          {budget && (
            <button
              onClick={() => navigate('/reports')}
              className="flex items-center gap-2 w-full pt-2.5 text-[13px] text-left"
            >
              <span className="flex-1 text-text-secondary">{budget.left < 0 ? '預算已超支' : '預算剩餘可用'}</span>
              <span className={`text-[15px] font-semibold tabular-nums ${budget.left < 0 ? 'text-error' : ''}`}>
                {formatAmount(budget.left, opt)}
              </span>
              <FontAwesomeIcon icon={faChevronRight} className="text-text-tertiary text-[10px]" />
            </button>
          )}
        </div>

        {/* 帳戶列表 */}
        <div className="flex items-center justify-between px-0.5 pt-1">
          <span className="text-[15px] font-semibold">帳戶</span>
        </div>
        {/* overflow-hidden＋把 px 移到列上：左滑抽屜是方角的，padding 留在容器會讓抽屜從圓角外露出來 */}
        <div className="bg-surface border border-line rounded-card shadow-card overflow-hidden">
          {GROUPS.map((g, gi) => {
            const list = live
              .filter((a) => a.type === g.type)
              .sort((a, b) => a.sortOrder - b.sortOrder)
            if (list.length === 0) return null
            const groupTotal = g.type === 'securities'
              ? list.reduce((s, a) => s + (holdingsByAcct[a.id] ?? 0), 0)
              : list.reduce((s, a) => s + balances[a.id], 0)
            const open = !collapsed[g.type]
            return (
              <div key={g.type} className={gi > 0 ? 'border-t border-line-light' : ''}>
                <button
                  onClick={() => setCollapsed((c) => ({ ...c, [g.type]: open }))}
                  className="flex items-center gap-2 w-full px-3.5 py-3"
                >
                  <FontAwesomeIcon
                    icon={open ? faChevronDown : faChevronRight}
                    className="text-text-tertiary text-[11px] w-3"
                  />
                  <span className="text-[13px] font-semibold text-text-secondary">{g.label}</span>
                  <span className="flex-1" />
                  <span className="text-[13px] text-text-secondary tabular-nums font-medium">
                    {g.type === 'credit_card'
                      ? formatCardUsed(-groupTotal, opt)
                      : g.type === 'securities'
                        ? `市值 ${formatBalance(groupTotal, opt)}`
                        : formatBalance(groupTotal, opt)}
                  </span>
                </button>
                {open &&
                  list.map((a) => {
                    // 只有現金/銀行能調餘額（信用卡會與帳單分岔、證券不計入淨資產，見 engine.latestAnchors）
                    const canAdjust = a.type === 'cash' || a.type === 'bank'
                    return (
                    <SwipeRow
                      key={a.id}
                      disabled={!canAdjust}
                      actions={canAdjust ? [{
                        key: 'adjust',
                        label: '調整餘額',
                        icon: faScaleBalanced,
                        tone: 'brand',
                        onClick: () => setAdjustAccount(a),
                      }] : []}
                    >
                    <AccountRow
                      account={a}
                      balance={a.type === 'securities' ? (holdingsByAcct[a.id] ?? 0) : balances[a.id]}
                      pending={pending[a.id]}
                      opt={opt}
                      settlementBankName={
                        a.type === 'securities' && a.defaultSettlementBankId
                          ? accounts.find((b) => b.id === a.defaultSettlementBankId)?.name
                          : undefined
                      }
                      settlementBankBalance={
                        a.type === 'securities' && a.defaultSettlementBankId
                          ? balances[a.defaultSettlementBankId]
                          : undefined
                      }
                      onClick={
                        a.type === 'credit_card'
                          ? () => navigate(`/card/${a.id}`)
                          : a.type === 'securities'
                            ? () => navigate(`/transactions?tab=stock&accountId=${a.id}`)
                            : // 現金／銀行：進明細頁並直接篩出這個帳戶的交易
                              () => navigate(`/transactions?accountId=${a.id}`)
                      }
                    />
                    </SwipeRow>
                    )
                  })}
              </div>
            )
          })}
        </div>

        {/* 借貸卡（沒有未結清借還款時自己隱藏）*/}
        <LoanCard txns={txns} accounts={accounts} asOf={asOf} opt={opt} />
      </div>

      <BalanceAdjustSheet
        open={!!adjustAccount}
        account={adjustAccount}
        onClose={() => setAdjustAccount(null)}
      />

      <NotificationsSheet
        open={remindersOpen}
        reminders={reminders}
        cardDues={cardDues}
        shortfalls={shortfalls}
        opt={opt}
        onClose={() => setRemindersOpen(false)}
      />
    </div>
  )
}

function NotifySection({ title, children }) {
  return (
    <div>
      <div className="text-[13px] font-semibold text-text-secondary px-0.5 mb-1.5">{title}</div>
      <div className="flex flex-col gap-2">{children}</div>
    </div>
  )
}

// 通知區（階段 7 擴充）：卡費到期／交割缺口／週期提醒 三節，空節不顯示
function NotificationsSheet({ open, reminders, cardDues, shortfalls, opt, onClose }) {
  const navigate = useNavigate()
  const notify = useNotice()
  const { run, busy, error } = useAsyncAction()
  const total = reminders.length + cardDues.length + shortfalls.length
  const go = (to) => {
    onClose()
    navigate(to)
  }
  // 這期不記帳，直接排到下一期。面板要關掉，否則會蓋住「復原」提示
  const skip = (rule) =>
    run(async () => {
      await settle(updateRecurringRule(rule.id, nextOccurrencePatch(rule)))
      onClose()
      notify(`已跳過 ${formatMd(rule.nextDate)} 的「${rule.name ?? '週期項目'}」`, () =>
        updateRecurringRule(rule.id, { nextDate: rule.nextDate, isActive: true }),
      )
    })
  return (
    <Sheet open={open} onClose={onClose} title="通知" bodyClassName="overflow-y-auto p-3">
      {total === 0 ? (
        <EmptyState title="尚無通知" compact />
      ) : (
        <div className="flex flex-col gap-4">
          {cardDues.length > 0 && (
            <NotifySection title="信用卡繳費">
              {cardDues.map((d) => (
                <div
                  key={`${d.account.id}|${d.periodEnd}`}
                  className="flex items-center gap-3 p-3 bg-surface border border-line rounded-modal"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[15px] font-medium truncate">{d.account.name}</span>
                      {d.overdue && (
                        <span className="flex-none text-[11px] text-error bg-error-bg rounded-chip px-1.5 py-0.5">已逾期</span>
                      )}
                    </div>
                    <div className="text-xs text-text-tertiary tabular-nums">
                      {d.autoPay
                        ? `${formatMd(d.dueDate)} 自動扣款 ${formatAmount(d.amount, opt)}・確認${d.debitAccount?.name ?? '扣繳帳戶'}餘額`
                        : `應繳 ${formatAmount(d.amount, opt)}・截止 ${formatMd(d.dueDate)}`}
                    </div>
                  </div>
                  <button
                    onClick={() => go(`/card/${d.account.id}?period=${d.periodEnd}`)}
                    className="h-[34px] px-3 rounded-btn bg-brand text-white text-[13px] font-semibold flex-none"
                  >
                    查看
                  </button>
                </div>
              ))}
            </NotifySection>
          )}
          {shortfalls.length > 0 && (
            <NotifySection title="交割餘額不足">
              {shortfalls.map((s) => (
                <div
                  key={`${s.bank?.id}|${s.date}`}
                  className="flex items-center gap-3 p-3 bg-surface border border-line rounded-modal"
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-[15px] font-medium truncate">{s.bank?.name ?? '交割銀行'}</div>
                    <div className="text-xs text-text-tertiary tabular-nums">
                      {formatMd(s.date)} 交割前需補 {formatAmount(s.shortfall, opt)}
                    </div>
                  </div>
                  <button
                    onClick={() => go('/transactions?tab=stock')}
                    className="h-[34px] px-3 rounded-btn bg-brand text-white text-[13px] font-semibold flex-none"
                  >
                    查看
                  </button>
                </div>
              ))}
            </NotifySection>
          )}
          {reminders.length > 0 && (
            <NotifySection title="週期性提醒">
              {reminders.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center gap-3 p-3 bg-surface border border-line rounded-modal"
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-[15px] font-medium truncate">{r.name ?? '週期項目'}</div>
                    <div className="text-xs text-text-tertiary tabular-nums">到期 {formatMd(r.nextDate)}</div>
                  </div>
                  <button
                    onClick={() => skip(r)}
                    disabled={busy}
                    className="h-[34px] px-2.5 rounded-btn border border-line text-[13px] font-semibold text-text-secondary flex-none disabled:opacity-40"
                  >
                    跳過這期
                  </button>
                  <button
                    onClick={() => go(`/add?ruleId=${encodeURIComponent(r.id)}`)}
                    className="flex items-center gap-1.5 h-[34px] px-3 rounded-btn bg-brand text-white text-[13px] font-semibold flex-none"
                  >
                    <FontAwesomeIcon icon={faCheck} className="text-xs" /> 記一筆
                  </button>
                </div>
              ))}
              {error && <div className="text-[13px] text-error">{error}</div>}
            </NotifySection>
          )}
        </div>
      )}
    </Sheet>
  )
}

function CompRow({ label, value, danger }) {
  return (
    <div className="flex justify-between text-[13px]">
      <span className="text-text-secondary">{label}</span>
      <span className={`tabular-nums ${danger ? 'text-error' : ''}`}>{value}</span>
    </div>
  )
}

function AccountRow({ account, balance, pending = 0, opt, onClick, settlementBankName, settlementBankBalance }) {
  const isCard = account.type === 'credit_card'
  const isSecurities = account.type === 'securities'
  const used = -balance
  const limit = account.creditLimit ?? 0
  const pct = limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0
  return (
    <div
      onClick={onClick}
      className={`flex items-start gap-3 px-3.5 py-2 bg-surface ${onClick ? 'cursor-pointer' : ''}`}
    >
      <span className="w-9 h-9 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center text-[15px]">
        <FontAwesomeIcon icon={getIcon(account.icon ?? ACCOUNT_TYPE_ICON[account.type])} />
      </span>
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline justify-between">
          <span className="text-[15px] font-medium truncate">{account.name}</span>
          <span className="text-[15px] font-semibold tabular-nums">
            {isCard ? formatCardUsed(used, opt) :formatBalance(balance, opt)}
          </span>
        </div>
        {isSecurities && settlementBankName && (
          <div className="text-xs text-text-tertiary tabular-nums mt-0.5">
            交割銀行 {settlementBankName} {settlementBankBalance != null ? formatBalance(settlementBankBalance, opt) : ''}
          </div>
        )}
        {pending !== 0 && (
          <div className="text-xs text-text-tertiary tabular-nums mt-0.5">
            {isSecurities ? '未交割' : '未入帳'} {formatSigned(pending, opt)}
          </div>
        )}
        {isCard && limit > 0 && (
          <>
            {/* 隱藏金額時進度條固定等寬淡色，不洩漏使用率比例 */}
            <div className="h-1.5 bg-surface-alt rounded-pill my-2 overflow-hidden">
              <div
                className="h-full rounded-pill"
                style={{ width: opt?.hidden ? '40%' : `${pct}%`, background: opt?.hidden ? 'var(--color-line)' : 'var(--color-brand)' }}
              />
            </div>
            <div className="flex justify-between text-xs text-text-tertiary tabular-nums">
              <span>可用 {formatBalance(limit + balance, opt)}</span>
              <span>額度 {formatAmount(limit, opt)}</span>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
