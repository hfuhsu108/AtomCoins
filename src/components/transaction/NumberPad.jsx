import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faDeleteLeft } from '@fortawesome/free-solid-svg-icons'

// 計算機鍵盤。純呈現，按鍵事件交給 onPress(key)；求值邏輯在 lib/calc.js。
const KEYS = [
  { k: 'AC', label: 'AC', kind: 'fn' },
  { k: '%', label: '%', kind: 'fn' },
  { k: '/', label: '÷', kind: 'op' },
  { k: 'back', label: '', kind: 'fn', back: true },
  { k: '7', label: '7', kind: 'digit' },
  { k: '8', label: '8', kind: 'digit' },
  { k: '9', label: '9', kind: 'digit' },
  { k: '*', label: '×', kind: 'op' },
  { k: '4', label: '4', kind: 'digit' },
  { k: '5', label: '5', kind: 'digit' },
  { k: '6', label: '6', kind: 'digit' },
  { k: '-', label: '−', kind: 'op' },
  { k: '1', label: '1', kind: 'digit' },
  { k: '2', label: '2', kind: 'digit' },
  { k: '3', label: '3', kind: 'digit' },
  { k: '+', label: '+', kind: 'op' },
]
const LAST_ROW_WITH_SAVE = [
  { k: '0', label: '0', kind: 'digit' },
  { k: '.', label: '.', kind: 'digit' },
  { k: '=', label: '=', kind: 'op' },
]
const LAST_ROW = [
  { k: '0', label: '0', kind: 'digit', span: true },
  { k: '.', label: '.', kind: 'digit' },
  { k: '=', label: '=', kind: 'eq' },
]

const KIND_CLASS = {
  digit: 'bg-app-bg text-text-primary',
  fn: 'bg-surface-alt text-text-secondary',
  op: 'bg-brand-light text-brand font-bold',
  eq: 'bg-brand text-white font-bold',
}

// 螢幕較矮時縮一點，把高度讓給上面的表單
const KEY_CLASS = 'h-[52px] [@media(max-height:800px)]:h-11 rounded-key flex items-center justify-center'

// 有給 onSave 才把儲存放在拇指最好按的右下角；右上角那顆保留，鍵盤被文字輸入蓋住時用得到。
// 沒給就維持「=」在右下角：編輯既有資料時存檔會直接蓋掉原內容且不能復原，不該按慣「=」就誤存
export default function NumberPad({ onPress, onSave, saveDisabled }) {
  return (
    <div className="flex-none bg-surface border-t border-line px-3 pt-2.5 pb-[max(env(safe-area-inset-bottom),18px)]">
      <div className="grid grid-cols-4 gap-2">
        {[...KEYS, ...(onSave ? LAST_ROW_WITH_SAVE : LAST_ROW)].map((key) => (
          <button
            key={key.k}
            onClick={() => onPress(key.k)}
            aria-label={key.back ? '退格' : undefined}
            className={`${KEY_CLASS} text-xl font-semibold tabular-nums ${KIND_CLASS[key.kind]} ${key.span ? 'col-span-2' : ''}`}
          >
            {key.back ? (
              <FontAwesomeIcon icon={faDeleteLeft} className="text-lg" />
            ) : (
              key.label
            )}
          </button>
        ))}
        {onSave && (
          <button
            onClick={onSave}
            disabled={saveDisabled}
            className={`${KEY_CLASS} text-[15px] font-semibold bg-brand text-white disabled:opacity-40`}
          >
            儲存
          </button>
        )}
      </div>
    </div>
  )
}
