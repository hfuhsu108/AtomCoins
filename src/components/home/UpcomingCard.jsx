import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowRightArrowLeft, faChevronRight, faCreditCard, faRepeat } from '@fortawesome/free-solid-svg-icons'
import { addDays, formatMd, todayStr, weekday } from '../../lib/date'
import { formatSigned } from '../../lib/format'
import { UPCOMING_DAYS } from '../../lib/upcoming'

const ICON = { card: faCreditCard, recurring: faRepeat, settlement: faArrowRightArrowLeft }
const COLLAPSED_COUNT = 4

function dayLabel(date, today) {
  if (date === today) return '今天'
  if (date === addDays(today, 1)) return '明天'
  return `${formatMd(date)} ${weekday(date)}`
}

// 接下來 7 天的卡費、週期收支與股票交割。沒有項目時整張不顯示，不佔首頁空間
export default function UpcomingCard({ items, opt }) {
  const navigate = useNavigate()
  const [expanded, setExpanded] = useState(false)
  const today = todayStr()
  if (items.length === 0) return null
  const shown = expanded ? items : items.slice(0, COLLAPSED_COUNT)

  return (
    <div className="bg-surface border border-line rounded-card shadow-card overflow-hidden">
      <div className="flex items-center justify-between px-4 pt-3.5 pb-1.5">
        <span className="text-[15px] font-semibold">接下來 {UPCOMING_DAYS} 天</span>
        <span className="text-xs text-text-tertiary tabular-nums">{items.length} 項</span>
      </div>
      {shown.map((item) => (
        <button
          key={item.key}
          onClick={() => navigate(item.to)}
          className="flex items-center gap-3 w-full px-4 py-2.5 text-left"
        >
          <span className="w-8 h-8 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center text-[13px]">
            <FontAwesomeIcon icon={ICON[item.kind]} />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-[14px] font-medium truncate">{item.title}</span>
            <span className="block text-xs text-text-tertiary tabular-nums">
              <span className={item.overdue ? 'text-error' : ''}>
                {dayLabel(item.date, today)}{item.overdue ? ' 已逾期' : ''}
              </span>
              ・{item.sub}
            </span>
          </span>
          {item.amount !== 0 && (
            <span className="flex-none text-[14px] font-semibold tabular-nums">{formatSigned(item.amount, opt)}</span>
          )}
          <FontAwesomeIcon icon={faChevronRight} className="flex-none text-text-tertiary text-[10px]" />
        </button>
      ))}
      {items.length > COLLAPSED_COUNT && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="w-full h-11 border-t border-line-light text-[13px] font-medium text-brand"
        >
          {expanded ? '收合' : `顯示其餘 ${items.length - COLLAPSED_COUNT} 項`}
        </button>
      )}
    </div>
  )
}
