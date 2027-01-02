import { useState, useRef } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCheck, faImage, faLink, faLinkSlash, faChevronDown, faChevronUp } from '@fortawesome/free-solid-svg-icons'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../../lib/firebase'
import { reconcile, reconcileCandidates, postingUpdates, signedAmount } from '../../lib/reconcile'
import { compressImage } from '../../lib/imageCompress'
import { setPostingDates, createTransaction } from '../../db/repo'
import { UNCATEGORIZED_EXPENSE_ID, UNCATEGORIZED_INCOME_ID } from '../../db/seed'
import { useAsyncAction, settle } from '../../hooks/useAsyncAction'
import { formatBalance } from '../../lib/format'
import { formatMd, addDays } from '../../lib/date'
import Sheet from '../Sheet'

// 與 functions/index.js 的 MAX_STATEMENT_IMAGES 同值（切段後的張數）
const MAX_SLICES = 12

// 信用卡自動對帳（docs/10）：上傳銀行 App 帳單截圖 → 雲端辨識逐筆明細 → 與 App 逐筆配對，
// 分成「對上／只有 App 有（延後）／只有銀行有（漏記）」三組，使用者確認後才套用。
export default function ReconcileSheet({ open, onClose, card, txns, period, paid, lookups }) {
  // 每次開啟（或換一期）重置；關閉時 key 回到 'closed'
  const key = open && period ? period.periodEnd : 'closed'
  const [lastKey, setLastKey] = useState(key)
  const [files, setFiles] = useState([])
  const [bankLines, setBankLines] = useState(null) // null＝尚未辨識
  const [rawPairs, setPairs] = useState([]) // [{ bankIndex, txId }]
  const [skipDefer, setSkipDefer] = useState(() => new Set()) // 取消勾選的「只有 App 有」txId
  const [skipAdd, setSkipAdd] = useState(() => new Set()) // 取消勾選的「只有銀行有」bankIndex
  const [pairingTxId, setPairingTxId] = useState(null) // 手動配對中：先選 App 那筆
  const [showMatched, setShowMatched] = useState(false)
  const [done, setDone] = useState(null)
  const extract = useAsyncAction()
  const apply = useAsyncAction()
  const inputRef = useRef(null)
  if (lastKey !== key) {
    setLastKey(key)
    setFiles([])
    setBankLines(null)
    setPairs([])
    setSkipDefer(new Set())
    setSkipAdd(new Set())
    setPairingTxId(null)
    setShowMatched(false)
    setDone(null)
  }
  if (!open || !period) return null

  const candidates = reconcileCandidates(card, txns, period)
  const byId = new Map(candidates.map((t) => [t.id, t]))
  const txLabel = (t) => t.merchant || lookups.cat[t.splits?.[0]?.categoryId]?.name || t.note || '未分類'
  const inPeriod = (t) => {
    const p = t.postingDate || t.tradeDate
    return p >= period.periodStart && p <= period.periodEnd
  }
  const nextDay = addDays(period.periodEnd, 1)
  // 對帳途中另一台裝置刪掉已配對的那筆時，配對自動失效（該銀行列回到「只有銀行有」）
  const pairs = rawPairs.filter((p) => byId.has(p.txId))

  const pairedTx = new Set(pairs.map((p) => p.txId))
  const pairedBank = new Set(pairs.map((p) => p.bankIndex))
  const appOnly = bankLines ? candidates.filter((t) => !pairedTx.has(t.id)) : []
  const bankOnly = bankLines ? bankLines.map((l, i) => ({ ...l, index: i })).filter((l) => !pairedBank.has(l.index)) : []
  // 只有 App 有、但早已延後到期外的：不必再動，只列出讓使用者知道
  const toDefer = appOnly.filter((t) => inPeriod(t))
  const alreadyOut = appOnly.filter((t) => !inPeriod(t))

  const onPick = (e) => {
    setFiles([...e.target.files])
    e.target.value = ''
  }

  const runExtract = () =>
    extract.run(async () => {
      const slices = (await Promise.all(files.map(compressImage))).flat()
      if (slices.length > MAX_SLICES) {
        throw new Error(`截圖太長（切段後 ${slices.length} 段，上限 ${MAX_SLICES}），請分兩次對帳或少選幾張`)
      }
      const res = await httpsCallable(functions, 'extractCardStatement', { timeout: 130000 })({
        images: slices,
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
      })
      const lines = res.data?.lines ?? []
      if (lines.length === 0) throw new Error('截圖裡沒有辨識到任何消費明細，請確認截的是帳單明細畫面')
      setBankLines(lines)
      setPairs(reconcile(candidates, lines, { labelOf: txLabel }).pairs)
    })

  const unpair = (bankIndex) => setPairs((prev) => prev.filter((p) => p.bankIndex !== bankIndex))
  const pairWith = (bankIndex) => {
    if (!pairingTxId) return
    setPairs((prev) => [...prev, { bankIndex, txId: pairingTxId }])
    setPairingTxId(null)
  }
  const toggleIn = (setter, id) =>
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const deferIds = new Set(toDefer.filter((t) => !skipDefer.has(t.id)).map((t) => t.id))
  const addLines = bankOnly.filter((l) => !skipAdd.has(l.index))
  // 入帳日寫回：配對到的已延後項拉回本期、勾選的「只有 App 有」延後
  const updates = postingUpdates(candidates, { pairs, appOnly: [...deferIds] }, period, nextDay)
  const bankTotal = bankLines ? bankLines.reduce((s, l) => s + l.amount, 0) : 0
  const afterTotal =
    pairs.reduce((s, p) => s + signedAmount(byId.get(p.txId)), 0) +
    toDefer.filter((t) => !deferIds.has(t.id)).reduce((s, t) => s + signedAmount(t), 0) +
    addLines.reduce((s, l) => s + l.amount, 0)

  // 補記的入帳日必須落在這一期：銀行入帳日在期內就用它，否則取 max(消費日, 期初)
  const postingFor = (l) => {
    if (l.postDate && l.postDate >= period.periodStart && l.postDate <= period.periodEnd) return l.postDate
    const d = l.txDate > period.periodStart ? l.txDate : period.periodStart
    return d > period.periodEnd ? period.periodEnd : d
  }

  const confirm = () =>
    apply.run(async () => {
      if (updates.length > 0) await settle(setPostingDates(updates))
      for (const l of addLines) {
        const isRefund = l.amount < 0
        const amount = Math.abs(l.amount)
        await settle(
          createTransaction({
            type: isRefund ? 'income' : 'expense',
            accountId: card.id,
            amount,
            tradeDate: l.txDate,
            postingDate: postingFor(l),
            note: '對帳補記',
            merchant: l.desc || null,
            tagIds: [],
            splits: [
              {
                categoryId: isRefund ? UNCATEGORIZED_INCOME_ID : UNCATEGORIZED_EXPENSE_ID,
                amount,
                note: null,
                tagIds: [],
              },
            ],
          }),
        )
      }
      setDone({
        deferred: updates.filter((u) => u.postingDate === nextDay).length,
        pulled: updates.filter((u) => u.postingDate !== nextDay).length,
        added: addLines.length,
      })
    })

  const lineText = (l) => (
    <>
      <div className="text-[14px] font-medium truncate">{l.desc || '（無說明）'}</div>
      <div className="text-[11px] text-text-tertiary tabular-nums">
        消費 {formatMd(l.txDate)}
        {l.postDate ? ` · 入帳 ${formatMd(l.postDate)}` : ''}
      </div>
    </>
  )
  const txText = (t) => (
    <>
      <div className="text-[14px] font-medium truncate">{txLabel(t)}</div>
      <div className="text-[11px] text-text-tertiary tabular-nums">
        記帳 {formatMd(t.tradeDate)}
        {!inPeriod(t) ? ` · 已延後至 ${formatMd(t.postingDate)}` : ''}
      </div>
    </>
  )
  const amountText = (n) => <span className="text-[14px] font-semibold tabular-nums flex-none">{formatBalance(n)}</span>
  const check = (on) => (
    <span
      className={`w-[18px] h-[18px] flex-none rounded-[5px] border flex items-center justify-center ${
        on ? 'bg-brand border-brand text-white' : 'border-line'
      }`}
    >
      {on && <FontAwesomeIcon icon={faCheck} className="text-[10px]" />}
    </span>
  )
  const sectionTitle = (text, extra) => (
    <div className="text-[13px] text-text-secondary mb-1.5 px-1 flex items-center justify-between">
      <span>{text}</span>
      {extra}
    </div>
  )
  const box = 'bg-surface border border-line rounded-modal divide-y divide-line-light'

  return (
    <Sheet open onClose={onClose} title="自動對帳" bodyClassName="overflow-y-auto">
      <div className="p-[18px] flex flex-col gap-3.5">
        {done ? (
          <>
            <p className="text-[14px]">
              已套用：延後 {done.deferred} 筆、拉回本期 {done.pulled} 筆、補記 {done.added} 筆。
            </p>
            {done.added > 0 && (
              <p className="text-[12px] text-text-tertiary">補記的消費分類是「未分類」，備註「對帳補記」，可在明細裡點開補上分類。</p>
            )}
            <button onClick={onClose} className="h-[42px] rounded-btn bg-brand text-white text-[13px] font-semibold">
              完成
            </button>
          </>
        ) : !bankLines ? (
          <>
            <p className="text-[13px] text-text-secondary">
              上傳銀行 App 裡這期帳單（或未出帳消費）的明細截圖，可多張、可長截圖。會逐筆比對：銀行沒收的延後到下期，銀行有但沒記的幫你補記。
            </p>
            {paid && (
              <p className="text-[12px] text-warning-text bg-warning-bg rounded-modal px-3 py-2">
                這期帳單已繳費。對帳後帳單金額可能與當初的繳款金額不符。
              </p>
            )}
            <input ref={inputRef} type="file" accept="image/*" multiple onChange={onPick} className="hidden" />
            <button
              onClick={() => inputRef.current?.click()}
              className="flex items-center justify-center gap-2 h-[56px] rounded-modal border border-dashed border-line text-[14px] text-text-secondary"
            >
              <FontAwesomeIcon icon={faImage} />
              {files.length === 0 ? '選擇截圖' : `已選 ${files.length} 張，點此重選`}
            </button>
            {extract.error && <div className="text-[13px] text-error px-1">{extract.error}</div>}
            <button
              onClick={runExtract}
              disabled={files.length === 0 || extract.busy}
              className="h-[42px] rounded-btn bg-brand text-white text-[13px] font-semibold disabled:opacity-40"
            >
              {extract.busy ? '辨識中，約 20–60 秒…' : '開始對帳'}
            </button>
          </>
        ) : (
          <>
            <div className="text-[12px] text-text-tertiary px-1 tabular-nums">
              截圖辨識 {bankLines.length} 筆，合計 {formatBalance(bankTotal)}；對上 {pairs.length} 筆。
            </div>

            {pairingTxId && (
              <p className="text-[12px] text-brand bg-brand-light rounded-modal px-3 py-2">
                手動配對：在「只有銀行有」裡點要配給「{txLabel(byId.get(pairingTxId))}」的那一筆。
                <button onClick={() => setPairingTxId(null)} className="ml-2 underline">取消</button>
              </p>
            )}

            <div>
              {sectionTitle(`只有 App 有：勾選的延後到下期（${deferIds.size}/${toDefer.length}）`)}
              {toDefer.length === 0 ? (
                <p className="text-[12px] text-text-tertiary px-1">沒有。</p>
              ) : (
                <div className={box}>
                  {toDefer.map((t) => (
                    <div key={t.id} className={`flex items-center gap-2.5 px-3.5 py-2.5 ${pairingTxId === t.id ? 'bg-brand-light' : ''}`}>
                      <button onClick={() => toggleIn(setSkipDefer, t.id)} className="flex items-center gap-2.5 flex-1 min-w-0 text-left">
                        {check(deferIds.has(t.id))}
                        <div className="flex-1 min-w-0">{txText(t)}</div>
                      </button>
                      {amountText(signedAmount(t))}
                      {bankOnly.length > 0 && (
                        <button
                          onClick={() => setPairingTxId(pairingTxId === t.id ? null : t.id)}
                          className="w-10 h-10 flex-none rounded-chip bg-surface-alt text-text-secondary flex items-center justify-center"
                          aria-label="手動配對"
                        >
                          <FontAwesomeIcon icon={faLink} className="text-[11px]" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {alreadyOut.length > 0 && (
                <p className="text-[11px] text-text-tertiary mt-1.5 px-1">
                  另有 {alreadyOut.length} 筆先前已延後、這期銀行也沒收，維持延後不動。
                </p>
              )}
            </div>

            <div>
              {sectionTitle(`只有銀行有：勾選的補記（${addLines.length}/${bankOnly.length}）`)}
              {bankOnly.length === 0 ? (
                <p className="text-[12px] text-text-tertiary px-1">沒有，沒有漏記。</p>
              ) : (
                <div className={box}>
                  {bankOnly.map((l) => (
                    <button
                      key={l.index}
                      onClick={() => (pairingTxId ? pairWith(l.index) : toggleIn(setSkipAdd, l.index))}
                      className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 text-left ${pairingTxId ? 'bg-brand-light' : ''}`}
                    >
                      {pairingTxId ? (
                        <FontAwesomeIcon icon={faLink} className="text-[12px] text-brand w-[18px]" />
                      ) : (
                        check(!skipAdd.has(l.index))
                      )}
                      <div className="flex-1 min-w-0">{lineText(l)}</div>
                      {amountText(l.amount)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <button onClick={() => setShowMatched((v) => !v)} className="w-full">
                {sectionTitle(
                  `對上 ${pairs.length} 筆`,
                  <FontAwesomeIcon icon={showMatched ? faChevronUp : faChevronDown} className="text-[11px]" />,
                )}
              </button>
              {showMatched && pairs.length > 0 && (
                <div className={box}>
                  {pairs.map((p) => {
                    const t = byId.get(p.txId)
                    const l = bankLines[p.bankIndex]
                    return (
                      <div key={p.bankIndex} className="flex items-center gap-2.5 px-3.5 py-2.5">
                        <div className="flex-1 min-w-0">
                          {txText(t)}
                          <div className="text-[11px] text-text-tertiary truncate">銀行：{l.desc} · {formatMd(l.txDate)}</div>
                        </div>
                        {amountText(l.amount)}
                        <button
                          onClick={() => unpair(p.bankIndex)}
                          className="w-10 h-10 flex-none rounded-chip bg-surface-alt text-text-secondary flex items-center justify-center"
                          aria-label="拆開配對"
                        >
                          <FontAwesomeIcon icon={faLinkSlash} className="text-[11px]" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <p className={`text-[12px] px-1 tabular-nums ${afterTotal === bankTotal ? 'text-success' : 'text-warning-text'}`}>
              套用後這期 App 金額 {formatBalance(afterTotal)}，截圖明細合計 {formatBalance(bankTotal)}
              {afterTotal === bankTotal ? '，對上了。' : '。差額可能是截圖沒截完整或辨識錯，可展開「對上」檢查。'}
            </p>
            {apply.error && <div className="text-[13px] text-error px-1">{apply.error}</div>}
            <button
              onClick={confirm}
              disabled={apply.busy || (updates.length === 0 && addLines.length === 0)}
              className="flex items-center justify-center gap-1.5 h-[42px] rounded-btn bg-brand text-white text-[13px] font-semibold disabled:opacity-40"
            >
              <FontAwesomeIcon icon={faCheck} className="text-xs" />
              {updates.length === 0 && addLines.length === 0 ? '不需要調整' : '確認套用'}
            </button>
          </>
        )}
      </div>
    </Sheet>
  )
}
