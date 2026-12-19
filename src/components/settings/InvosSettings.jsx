import { useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faReceipt, faRotate, faTrashCan } from '@fortawesome/free-solid-svg-icons'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../../lib/firebase'
import { addDays, formatDateTime, parseDate, todayStr } from '../../lib/date'
import { useInvosStatus } from '../../hooks/useScraperStatus'
import { useAsyncAction } from '../../hooks/useAsyncAction'
import { useConfirm } from '../ConfirmSheet'
import DateInput from '../DateInput'

// 發票存摺最長只給 180 天；預設帶最長，使用者可照 App 顯示的到期日改
const DEFAULT_KEY_DAYS = 180
const WARN_DAYS = 14

// 補品名或同步可能要抓好幾個期別，前端等待時間須略長於後端的 300 秒上限
const SYNC_TIMEOUT_MS = 310_000

function daysLeft(expiresAt) {
  return Math.round((parseDate(expiresAt) - parseDate(todayStr())) / 86_400_000)
}

function syncSummary({ created = 0, refilled = 0 } = {}) {
  const parts = []
  if (created > 0) parts.push(`新增 ${created} 張發票`)
  if (refilled > 0) parts.push(`補上 ${refilled} 張的品名`)
  return parts.length > 0 ? `同步完成：${parts.join('、')}` : '同步完成，沒有新發票'
}

// SDK 連不到後端（斷線、函式未部署）時，message 只有 'internal' 這種代碼，換成看得懂的話；
// 後端自己丟的錯誤本來就是中文，原樣顯示。
async function callInvos(name, data, timeout) {
  try {
    return await httpsCallable(functions, name, { timeout })(data)
  } catch (err) {
    if (err.message === 'internal') throw new Error('連不上雲端服務，請確認網路後再試', { cause: err })
    if (err.code === 'functions/deadline-exceeded') throw new Error('等候逾時，請稍後再試', { cause: err })
    throw err
  }
}

// 發票存摺金鑰管理（docs/11）。金鑰只送到 Cloud Function 驗證與保存，存入後前端讀不回來，
// 故這裡只顯示狀態；輸入框的內容在儲存成功後立即清空，也不寫進任何本機儲存。
export default function InvosSettings() {
  const status = useInvosStatus()
  const [key, setKey] = useState('')
  const [expiresAt, setExpiresAt] = useState(() => addDays(todayStr(), DEFAULT_KEY_DAYS))
  const [replacing, setReplacing] = useState(false)
  const [notice, setNotice] = useState(null)
  const { run: runSave, busy: saving, error: saveError } = useAsyncAction()
  const { run: runSync, busy: syncing, error: syncError } = useAsyncAction()
  const { run: runRemove, busy: removing, error: removeError } = useAsyncAction()
  const { confirm, confirmElement } = useConfirm()

  if (status === undefined) return <p className="text-[13px] text-text-tertiary px-0.5">讀取中…</p>

  const configured = !!status?.configured
  const showForm = !configured || replacing
  const busy = saving || syncing || removing
  const error = saveError ?? syncError ?? removeError

  const sync = () =>
    runSync(async () => {
      setNotice(null)
      const res = await callInvos('syncInvosNow', {}, SYNC_TIMEOUT_MS)
      setNotice(syncSummary(res.data))
    })

  const save = async () => {
    let saved = false
    setNotice(null)
    await runSave(async () => {
      await callInvos('saveInvosKey', { key: key.trim(), expiresAt }, 130_000)
      saved = true
      setKey('')
      setReplacing(false)
    })
    // 存好就先抓一次，不用等到晚上才知道有沒有抓到
    if (saved) await sync()
  }

  const remove = async () => {
    const ok = await confirm({
      title: '移除金鑰',
      message: '移除後不再從發票存摺同步，已抓到的發票會保留。確定？',
      danger: true,
    })
    if (!ok) return
    runRemove(async () => {
      setNotice(null)
      await callInvos('deleteInvosKey', {}, 70_000)
    })
  }

  return (
    <>
      {configured && <StatusCard status={status} syncing={syncing} />}

      {error && <div className="mb-3 px-4 py-2.5 bg-error-bg text-error text-[13px] rounded-card">{error}</div>}
      {notice && (
        <div className="mb-3 px-4 py-2.5 bg-surface border border-line rounded-card text-[13px] text-text-secondary">
          {notice}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
          className="bg-surface border border-line rounded-card shadow-card p-3.5 flex flex-col gap-3"
        >
          <p className="text-[13px] text-text-secondary leading-relaxed">
            在發票存摺 App 開啟「個人設定 › 隱私與通知 › 我的金鑰」建立金鑰，有效期限選 180 天，再貼到這裡。
          </p>
          <label className="block">
            <span className="block text-[13px] text-text-secondary mb-1.5">金鑰</span>
            <input
              type="password"
              name="invos-key"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="inv_ 開頭的一整串"
              className="w-full h-[46px] px-3.5 bg-surface-alt rounded-modal text-[15px] outline-none placeholder:text-text-tertiary"
            />
          </label>
          <label className="block">
            <span className="block text-[13px] text-text-secondary mb-1.5">到期日（照 App 顯示的日期）</span>
            <DateInput
              value={expiresAt}
              min={todayStr()}
              onChange={(e) => e.target.value && setExpiresAt(e.target.value)}
              className="w-full h-[46px] px-3.5 bg-surface-alt rounded-modal text-[15px] outline-none"
            />
          </label>
          <button
            type="submit"
            disabled={!key.trim() || busy}
            className="w-full h-[46px] rounded-btn bg-brand text-white text-[15px] font-semibold disabled:opacity-40"
          >
            {saving ? '驗證中…' : '驗證並儲存'}
          </button>
          {replacing && (
            <button
              type="button"
              onClick={() => {
                setKey('')
                setReplacing(false)
              }}
              disabled={busy}
              className="w-full h-[42px] rounded-btn bg-surface-alt text-[14px] font-semibold disabled:opacity-40"
            >
              取消
            </button>
          )}
        </form>
      )}

      {configured && !replacing && (
        <div className="flex flex-col gap-2">
          <button
            onClick={sync}
            disabled={busy}
            className="w-full h-[46px] rounded-btn bg-brand text-white text-[15px] font-semibold disabled:opacity-40"
          >
            <FontAwesomeIcon icon={faRotate} className="text-xs mr-1.5" />
            {syncing ? '同步中…' : '立即同步'}
          </button>
          <div className="flex gap-2">
            <button
              onClick={() => {
                setExpiresAt(addDays(todayStr(), DEFAULT_KEY_DAYS))
                setReplacing(true)
              }}
              disabled={busy}
              className="flex-1 h-[42px] rounded-btn border border-line bg-surface-alt text-[14px] font-semibold disabled:opacity-40"
            >
              更換金鑰
            </button>
            <button
              onClick={remove}
              disabled={busy}
              className="flex-1 h-[42px] rounded-btn border border-line bg-surface-alt text-error text-[14px] font-semibold disabled:opacity-40"
            >
              <FontAwesomeIcon icon={faTrashCan} className="text-xs mr-1.5" />
              移除金鑰
            </button>
          </div>
        </div>
      )}

      <p className="text-xs text-text-tertiary mt-4 leading-relaxed">
        金鑰存在雲端，存入後任何裝置都看不到，也不會進備份檔。每天晚上 8 點自動同步；剛開立的發票若沒出現，先在發票存摺 App 下拉更新。
      </p>
      {confirmElement}
    </>
  )
}

function StatusCard({ status, syncing }) {
  const left = daysLeft(status.expiresAt)
  const failed = status.ok === false
  const when = formatDateTime(status.lastRunAt)
  const syncText = syncing
    ? '同步中…'
    : failed
      ? `${when ?? ''} 同步失敗：${status.error}`
      : when
        ? `上次同步 ${when}`
        : '尚未同步'
  const expiryText = left < 0 ? `金鑰已於 ${status.expiresAt} 到期` : `金鑰 ${status.expiresAt} 到期，剩 ${left} 天`

  return (
    <div className="bg-surface border border-line rounded-card shadow-card px-3.5 py-3 mb-3 flex items-center gap-3">
      <span className="w-10 h-10 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center">
        <FontAwesomeIcon icon={faReceipt} />
      </span>
      <div className="min-w-0 flex-1">
        <div className={`text-[15px] font-medium ${failed && !syncing ? 'text-error' : ''}`}>{syncText}</div>
        <div className={`text-xs mt-0.5 ${left <= WARN_DAYS ? 'text-error' : 'text-text-tertiary'}`}>{expiryText}</div>
      </div>
    </div>
  )
}
