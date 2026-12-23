import { useMemo, useRef, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faChevronDown, faChevronRight, faFileArrowUp } from '@fortawesome/free-solid-svg-icons'
import { COLLECTIONS, useAllCollections, useSynced } from '../../db/DataProvider'
import { applyRestoreOps } from '../../db/repo'
import { useAuth } from '../../hooks/useAuth'
import { useAsyncAction, settle } from '../../hooks/useAsyncAction'
import { useConfirm } from '../ConfirmSheet'
import { useNotice } from '../NoticeProvider'
import { useHiddenAmount } from '../HiddenAmountProvider'
import { formatDateTime } from '../../lib/date'
import { formatAmount } from '../../lib/format'
import { RESTORE_LABELS, buildRestoreOps, describeRecord, parseBackup, planRestore, withRelated } from '../../lib/restore'

const MAX_ROWS = 100

// 從 JSON 備份還原。流程：選檔 → 比對出「少了的」與「內容不同的」→ 自己勾 → 確認後才寫入
export default function RestoreBackup() {
  const user = useAuth()
  const data = useAllCollections()
  // 資料還沒到齊就比對，會把所有東西都當成「少了的」
  const ready = useSynced(COLLECTIONS)
  const { opt } = useHiddenAmount()
  const { run, busy, error } = useAsyncAction()
  const { confirm, confirmElement } = useConfirm()
  const notify = useNotice()
  const fileRef = useRef(null)
  const [backup, setBackup] = useState(null)
  const [picked, setPicked] = useState(() => new Set())

  const plan = useMemo(() => (backup && ready ? planRestore(backup, data) : null), [backup, ready, data])
  const effective = useMemo(() => (plan ? withRelated(plan, picked) : new Set()), [plan, picked])
  const names = useMemo(() => {
    const map = new Map()
    for (const col of ['accounts', 'categories', 'counterparties']) {
      for (const r of [...(backup?.collections[col] ?? []), ...data[col]]) map.set(r.id, r.name)
    }
    return map
  }, [backup, data])

  const loadFile = (e) => {
    const file = e.target.files[0]
    // 清掉才能再選同一個檔案
    e.target.value = ''
    if (!file) return
    setBackup(null)
    setPicked(new Set())
    run(async () => setBackup(parseBackup(await file.text())))
  }
  const close = () => {
    setBackup(null)
    setPicked(new Set())
  }
  const toggle = (keys, on) => {
    const next = new Set(picked)
    for (const k of keys) {
      if (on) next.add(k)
      else next.delete(k)
    }
    setPicked(next)
  }

  const apply = async () => {
    const { ops, undo } = buildRestoreOps(plan, effective, data.invoices, new Date().toISOString())
    const added = plan.missing.filter((i) => effective.has(i.key))
    const replaced = effective.size - added.length
    const lines = [
      added.length > 0 && `補回 ${added.length} 筆少了的資料`,
      replaced > 0 && `把 ${replaced} 筆改回備份時的內容`,
    ].filter(Boolean)
    const notes = [
      backup.uid && backup.uid !== user.uid && '注意：這份備份來自另一個帳號。',
      added.some((i) => i.col === 'recurringRules') && '補回的週期規則會先暫停，要到「週期性收支」啟用。',
      '不會刪除任何現有資料。',
    ].filter(Boolean)
    const ok = await confirm({
      title: '套用還原',
      message: `將${lines.join('，並')}。\n${notes.join('\n')}`,
      confirmLabel: '套用',
    })
    if (!ok) return
    run(async () => {
      await settle(applyRestoreOps(ops))
      close()
      notify(`已還原 ${effective.size} 筆`, () => applyRestoreOps(undo))
    })
  }

  return (
    <div className="bg-surface border border-line rounded-card shadow-card px-3.5 py-3 mt-3">
      <div className="text-[15px] font-semibold">從備份還原</div>
      <p className="text-[13px] text-text-secondary mt-1">
        選一份 JSON 備份，先看它和現在差在哪，再勾選要救回的資料。
      </p>
      <input ref={fileRef} type="file" accept=".json,application/json" onChange={loadFile} className="hidden" aria-label="備份檔" />
      <button
        onClick={() => fileRef.current.click()}
        disabled={!user || !ready || busy}
        className="w-full flex items-center justify-center gap-1.5 h-11 mt-3 rounded-btn border border-line bg-surface-alt text-[13px] font-semibold disabled:opacity-40"
      >
        <FontAwesomeIcon icon={faFileArrowUp} className="text-xs" /> {backup ? '換一份備份' : '選擇備份檔'}
      </button>
      {user && !ready && <p className="text-xs text-text-tertiary mt-2">要連上網路並完成同步後才能比對。</p>}
      {error && <div className="mt-2 text-[13px] text-error">{error}</div>}

      {plan && (
        <div className="mt-3 pt-3 border-t border-line">
          <div className="text-[13px] text-text-secondary tabular-nums">
            備份時間 {formatDateTime(backup.exportedAt) ?? '不明'}・相同 {plan.same} 筆
          </div>
          {plan.missing.length + plan.changed.length === 0 ? (
            <p className="py-3 text-[14px]">現在的資料已包含這份備份的全部內容，不需要還原。</p>
          ) : (
            <>
              <Section title="現在少了的" items={plan.missing} {...{ picked, effective, toggle, names, opt }} />
              <Section title="內容不同的" items={plan.changed} {...{ picked, effective, toggle, names, opt }} />
              <div className="flex gap-2 mt-3">
                <button onClick={close} className="flex-1 h-11 rounded-btn border border-line text-[13px] font-semibold text-text-secondary">
                  取消
                </button>
                <button
                  onClick={apply}
                  disabled={effective.size === 0 || busy}
                  className="flex-[2] h-11 rounded-btn bg-brand text-white text-[13px] font-semibold disabled:opacity-40"
                >
                  {effective.size === 0 ? '先勾選要還原的資料' : `還原 ${effective.size} 筆`}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {confirmElement}
    </div>
  )
}

function Section({ title, items, ...rest }) {
  if (items.length === 0) return null
  return (
    <div className="mt-3">
      <div className="text-[13px] font-semibold mb-1">{title}・{items.length} 筆</div>
      <div className="border border-line rounded-modal overflow-hidden divide-y divide-line-light">
        {Object.keys(RESTORE_LABELS).map((col) => {
          const list = items.filter((i) => i.col === col)
          return list.length > 0 && <Group key={col} label={RESTORE_LABELS[col]} items={list} {...rest} />
        })}
      </div>
    </div>
  )
}

function Group({ label, items, picked, effective, toggle, names, opt }) {
  const [open, setOpen] = useState(false)
  const keys = items.map((i) => i.key)
  const count = keys.filter((k) => effective.has(k)).length
  // 新的在前：要救的多半是最近誤刪的
  const rows = open
    ? items.toSorted((a, b) => ((a.record.tradeDate ?? a.record.invoiceDate ?? '') < (b.record.tradeDate ?? b.record.invoiceDate ?? '') ? 1 : -1))
    : []
  return (
    <div>
      <div className="flex items-center gap-2 pr-3">
        <label className="flex-none w-11 h-11 flex items-center justify-center">
          <input
            type="checkbox"
            checked={count === items.length}
            onChange={(e) => toggle(keys, e.target.checked)}
            aria-label={`全選${label}`}
            className="w-[18px] h-[18px] accent-brand"
          />
        </label>
        <button onClick={() => setOpen(!open)} className="flex-1 flex items-center gap-2 h-11 text-left">
          <span className="flex-1 text-[14px] font-medium">{label}</span>
          <span className="text-xs text-text-tertiary tabular-nums">
            {count > 0 ? `已選 ${count}／` : ''}{items.length} 筆
          </span>
          <FontAwesomeIcon icon={open ? faChevronDown : faChevronRight} className="text-text-tertiary text-[11px]" />
        </button>
      </div>
      {rows.slice(0, MAX_ROWS).map((item) => (
        <Row
          key={item.key}
          item={item}
          checked={effective.has(item.key)}
          related={effective.has(item.key) && !picked.has(item.key)}
          onChange={(on) => toggle([item.key], on)}
          names={names}
          opt={opt}
        />
      ))}
      {rows.length > MAX_ROWS && (
        <div className="px-3 py-2 text-xs text-text-tertiary">只列出最新 {MAX_ROWS} 筆，其餘可用上方的全選一起還原。</div>
      )}
    </div>
  )
}

function Row({ item, checked, related, onChange, names, opt }) {
  const target = describeRecord(item.col, item.record, names)
  const current = item.current && describeRecord(item.col, item.current, names)
  const text = (d) => [d.title, d.sub, d.amount != null && formatAmount(d.amount, opt)].filter(Boolean).join('・')
  return (
    <label className="flex items-start pr-3 pb-2.5">
      <span className="flex-none w-11 pt-0.5 flex justify-center">
        <input
          type="checkbox"
          checked={checked}
          // 因關聯而帶上的項目少了就會壞帳，不能單獨取消
          disabled={related}
          onChange={(e) => onChange(e.target.checked)}
          aria-label={target.title}
          className="w-[18px] h-[18px] accent-brand"
        />
      </span>
      <span className="flex-1 min-w-0">
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-[14px] truncate">{target.title}</span>
          {target.amount != null && (
            <span className="flex-none text-[13px] font-medium tabular-nums">{formatAmount(target.amount, opt)}</span>
          )}
        </span>
        <span className="block text-xs text-text-tertiary tabular-nums break-words">{target.sub}</span>
        {current && (
          <span className="block text-xs text-text-secondary tabular-nums break-words">
            {text(current) === text(target) ? '現在：其他欄位不同' : `現在：${text(current)}`}
          </span>
        )}
        {related && <span className="block text-xs text-brand">相關資料，一併還原</span>}
      </span>
    </label>
  )
}
