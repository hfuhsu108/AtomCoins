import { useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faChevronDown, faChevronLeft, faChevronRight } from '@fortawesome/free-solid-svg-icons'
import { monthLabel, parseDate, todayStr } from '../lib/date'
import Sheet from './Sheet'

// 月份標題：點了可直接選年月，不必一個月一個月翻。未來月份不能選（與左右箭頭同一口徑）
export default function MonthPicker({ value, onChange }) {
  const [open, setOpen] = useState(false)
  const [year, setYear] = useState(value.year)
  const now = parseDate(todayStr())
  const thisYear = now.getFullYear()
  const thisMonth = now.getMonth() + 1

  const pick = (y, month) => {
    onChange({ year: y, month })
    setOpen(false)
  }

  return (
    <>
      <button
        onClick={() => { setYear(value.year); setOpen(true) }}
        className="flex items-center justify-center gap-1.5 h-10 px-2 text-[15px] font-semibold tabular-nums"
      >
        {monthLabel(value.year, value.month)}
        <FontAwesomeIcon icon={faChevronDown} className="text-text-tertiary text-[10px]" />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="選擇月份" bodyClassName="p-[18px]">
        <div className="flex items-center justify-between mb-3">
          <YearButton icon={faChevronLeft} label="前一年" onClick={() => setYear(year - 1)} />
          <span className="text-[15px] font-semibold tabular-nums">{year} 年</span>
          <YearButton icon={faChevronRight} label="後一年" disabled={year >= thisYear} onClick={() => setYear(year + 1)} />
        </div>
        <div className="grid grid-cols-4 gap-2">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((month) => {
            const active = year === value.year && month === value.month
            return (
              <button
                key={month}
                disabled={year === thisYear && month > thisMonth}
                onClick={() => pick(year, month)}
                className={`h-11 rounded-btn text-[14px] font-medium tabular-nums disabled:opacity-30 ${
                  active ? 'bg-brand text-white' : 'bg-surface-alt text-text-primary'
                }`}
              >
                {month} 月
              </button>
            )
          })}
        </div>
        <button
          onClick={() => pick(thisYear, thisMonth)}
          className="w-full h-11 mt-3 rounded-btn border border-line text-[13px] font-semibold text-text-secondary"
        >
          回到本月
        </button>
      </Sheet>
    </>
  )
}

function YearButton({ icon, label, ...props }) {
  return (
    <button
      aria-label={label}
      className="w-11 h-11 rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center text-xs disabled:opacity-40"
      {...props}
    >
      <FontAwesomeIcon icon={icon} />
    </button>
  )
}
