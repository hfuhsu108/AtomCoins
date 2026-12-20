import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faArrowDown, faBolt, faReceipt } from '@fortawesome/free-solid-svg-icons'
import { formatAmount } from '../../lib/format'
import { formatMd } from '../../lib/date'
import { resolveMerchant } from '../../lib/merchant'
import { getIcon } from '../../lib/icons'

// 單張發票列。第一行店名＋金額，第二行日期／分類＋一顆動作鈕：按鈕不跟店名搶寬度，
// 手機上長店名才讀得到。其餘動作（修改後歸帳／略過／編輯／取消歸帳／復原／查看記帳）
// 收進左滑抽屜，由 InvoicePanel 依 status 組好用 actions 傳入。
// 單擊＝開預覽（品項明細、發票號碼都在裡面，故列上不再做展開）。
// 顯示名稱套用商家別名（原始名 invoice.merchant 永不改寫）。
// suggestion＝自動分類建議 { label, icon, color, source, splitCount, detail }，僅未歸帳列顯示，
// 點歸帳時會預填（splitCount > 1 代表歸帳表單會直接開好多列拆帳）。
// quickAccountName 有值＝可「直接歸帳」到該帳戶（判定在 InvoicePanel 的 quickRecordPlan），
// 此時取代「歸帳」；要先改內容的走預覽或左滑的「修改後歸帳」。
export default function InvoiceRow({ invoice, aliases, suggestion = null, hidden, onRecord, onPreview, quickAccountName = null, onQuickRecord, busy = false }) {
  const displayName = resolveMerchant(invoice.merchant, aliases)
  const items = invoice.lineItems ?? []
  const status = invoice.status

  return (
    // 點擊掛在外層，整列（含第二行）都能開預覽；第一行的 button 沒有自己的 onClick，
    // 鍵盤觸發的 click 會冒泡上來，同一次點擊不會開兩次
    <div onClick={onPreview} className="flex items-center gap-3 px-4 py-2.5 cursor-pointer">
      <span className="w-9 h-9 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center">
        <FontAwesomeIcon icon={faReceipt} />
      </span>
      <div className="flex-1 min-w-0">
        <button type="button" className="w-full flex items-center gap-1.5 text-left">
          <span className="min-w-0 text-[15px] font-medium truncate">{displayName || '未知商家'}</span>
          {items.length > 0 && (
            <span className="flex-none text-[11px] text-text-tertiary bg-surface-alt rounded-pill px-1.5 py-0.5">
              {items.length} 品項
            </span>
          )}
          <span className="ml-auto pl-1.5 flex-none text-[15px] font-semibold tabular-nums whitespace-nowrap text-text-primary">
            {formatAmount(invoice.totalAmount, { hidden })}
          </span>
        </button>

        <div className="flex items-center gap-2 mt-0.5">
          <div className="flex-1 flex items-center gap-2 text-xs text-text-tertiary min-w-0 overflow-hidden">
            <span className="flex-none">{formatMd(invoice.invoiceDate)}</span>
            {suggestion && (
              <span
                className={`min-w-0 flex items-center gap-1 px-1.5 py-0.5 rounded-pill text-[11px] ${
                  suggestion.color ? '' : 'bg-surface-alt text-text-secondary'
                }`}
                style={
                  suggestion.color
                    ? { background: `color-mix(in srgb, ${suggestion.color} 15%, transparent)`, color: suggestion.color }
                    : undefined
                }
                title={`${suggestion.source === 'ai' ? 'AI 建議' : '依你的歷史記錄建議'}：${suggestion.detail ?? suggestion.label}${
                  suggestion.splitCount > 1 ? `（歸帳時自動拆成 ${suggestion.splitCount} 列）` : ''
                }，歸帳時可改`}
              >
                <FontAwesomeIcon icon={getIcon(suggestion.icon)} className="flex-none" />
                <span className="truncate">{suggestion.label}</span>
                <span className="flex-none opacity-60">{suggestion.source === 'ai' ? 'AI' : '歷史'}</span>
              </span>
            )}
            {invoice.originalCurrency && (
              <span className="flex-none tabular-nums">
                {hidden ? invoice.originalCurrency : `${invoice.originalCurrency} ${invoice.originalAmount}`}
              </span>
            )}
            {/* 載具最不重要：超大的縮小係數讓它先讓出寬度，分類標籤才不會被它擠掉 */}
            {invoice.carrierId && <span className="min-w-0 shrink-[9999] truncate">{invoice.carrierId}</span>}
          </div>

          {/* 動作鈕的點擊不可冒泡到外層，否則歸帳的同時會打開預覽 */}
          {status === 'inbox' && (
            <div className="flex-none" onClick={(e) => e.stopPropagation()}>
              {quickAccountName ? (
                <button
                  onClick={onQuickRecord}
                  disabled={busy}
                  title={`直接記到「${quickAccountName}」，記完可復原`}
                  className="flex items-center gap-1 h-8 px-3 rounded-chip bg-brand text-white text-[13px] font-semibold disabled:opacity-40"
                >
                  <FontAwesomeIcon icon={faBolt} className="text-xs" /> 直接歸帳
                </button>
              ) : (
                <button
                  onClick={onRecord}
                  className="flex items-center gap-1 h-8 px-3 rounded-chip bg-brand text-white text-[13px] font-semibold"
                >
                  <FontAwesomeIcon icon={faArrowDown} className="text-xs" /> 歸帳
                </button>
              )}
            </div>
          )}
          {/* 完成態一律用 success 綠，與「已結清」「已繳」同一套語彙 */}
          {status === 'recorded' && (
            <span className="flex-none text-[11px] font-semibold text-success bg-success-bg rounded-pill px-2 py-1">
              已歸帳
            </span>
          )}
          {status === 'ignored' && (
            <span className="flex-none text-[11px] font-semibold text-text-tertiary bg-surface-alt rounded-pill px-2 py-1">
              已略過
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
