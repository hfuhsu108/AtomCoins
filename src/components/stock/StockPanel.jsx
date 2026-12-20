import { useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPen, faArrowsRotate, faTriangleExclamation, faXmark, faTrash, faTag } from '@fortawesome/free-solid-svg-icons'
import { useCollection } from '../../db/DataProvider'
import { computeHoldings, holdingsMarketValue } from '../../lib/stock'
import { dividendNetAmount } from '../../lib/engine'
import { upsertStockPrice } from '../../db/repo'
import { useAsyncAction, settle } from '../../hooks/useAsyncAction'
import useSyncPrices from '../../hooks/useSyncPrices'
import useKeptState from '../../hooks/useKeptState'
import { filterStockTxns, filterBySymbol } from '../../lib/search'
import { formatNumber, formatBalance, formatSigned, MASK, MASK_SHORT } from '../../lib/format'
import { todayStr, formatMd, formatDateTime } from '../../lib/date'
import useDeleteTransaction from '../../hooks/useDeleteTransaction'
import Sheet from '../Sheet'
import DateInput from '../DateInput'
import EmptyState from '../EmptyState'
import SwipeRow from '../SwipeRow'
import StockPreview from './StockPreview'

const SUB_TABS = [
  { id: 'holdings', label: '持股' },
  { id: 'history', label: '交易紀錄' },
  { id: 'realized', label: '已實現損益' },
]

// 損益上色：台股慣例，正=紅(買)、負=綠(賣)
function pnlClass(n) {
  return n >= 0 ? 'text-[var(--color-stock-buy)]' : 'text-[var(--color-stock-sell)]'
}

export default function StockPanel({
  hidden = false,
  keyword = '',
  accountId = null,
  accountName = null,
  onClearAccount,
}) {
  const navigate = useNavigate()
  const stockTxns = useCollection('stockTransactions')
  const prices = useCollection('stockPrices')
  const accounts = useCollection('accounts')
  const brokers = useCollection('brokers')

  const [subTab, setSubTab] = useKeptState('stock.subTab', 'holdings')
  const [editingPrice, setEditingPrice] = useState(null)
  const [preview, setPreview] = useState(null) // 單擊預覽：{ kind, item }
  const { requestDelete, confirmElement, busy: deleteBusy } = useDeleteTransaction()

  const { sync, syncing, result, lastSyncAt } = useSyncPrices()
  const lastSync = formatDateTime(lastSyncAt)

  const asOf = todayStr()
  const opt = { hidden }
  // 列上的次要數字（股數、費用、成本）。股數也要遮：現價是公開資訊，股數 × 現價就能還原市值
  const subText = (n) => (hidden ? MASK_SHORT : formatNumber(n))

  const { holdings, realized, dividends } = useMemo(
    () => computeHoldings(stockTxns, prices, { asOf }),
    [stockTxns, prices, asOf],
  )

  // 帳戶篩選（首頁點證券帳戶進來）連統計一起收斂——那是「只看這個帳戶」的情境。
  // 關鍵字則只濾清單、不動統計，否則打字過程中總市值會跟著跳動。
  const scopedHoldings = useMemo(
    () => (accountId ? holdings.filter((h) => h.securitiesAccountId === accountId) : holdings),
    [holdings, accountId],
  )
  const scopedRealized = useMemo(
    () => (accountId ? realized.filter((r) => r.securitiesAccountId === accountId) : realized),
    [realized, accountId],
  )
  const scopedTxns = useMemo(
    () => (accountId ? stockTxns.filter((t) => t.securitiesAccountId === accountId) : stockTxns),
    [stockTxns, accountId],
  )

  const scopedDividends = useMemo(
    () => (accountId ? dividends.filter((d) => d.securitiesAccountId === accountId) : dividends),
    [dividends, accountId],
  )
  const totalDividend = scopedDividends.reduce((s, d) => s + d.cash, 0)

  const totalMarketValue = holdingsMarketValue(scopedHoldings)
  const totalCost = scopedHoldings.reduce((s, h) => s + h.costBasis, 0)
  const totalUnrealized = scopedHoldings.reduce((s, h) => s + (h.unrealizedPnl ?? 0), 0)
  const totalRealized = scopedRealized.reduce((s, r) => s + r.pnl, 0)
  const totalReturnPct = totalCost > 0 ? ((totalMarketValue - totalCost) / totalCost) * 100 : 0

  const accMap = useMemo(() => {
    const m = {}
    for (const a of accounts) m[a.id] = a
    return m
  }, [accounts])

  const brokerMap = useMemo(() => {
    const m = {}
    for (const b of brokers) m[b.id] = b
    return m
  }, [brokers])

  // 交易紀錄依 tradeDate 新到舊（再套關鍵字：代號／股名／備註／券商名）
  const sortedTxns = useMemo(
    () => filterStockTxns(
      scopedTxns.toSorted((a, b) => {
        if (a.tradeDate !== b.tradeDate) return a.tradeDate < b.tradeDate ? 1 : -1
        return (a.createdAt ?? '') < (b.createdAt ?? '') ? 1 : -1
      }),
      keyword,
      brokerMap,
    ),
    [scopedTxns, keyword, brokerMap],
  )

  // 已實現依賣出日新到舊
  const sortedRealized = useMemo(
    () => filterBySymbol(scopedRealized.toSorted((a, b) => (a.date < b.date ? 1 : -1)), keyword),
    [scopedRealized, keyword],
  )

  // 持股依證券帳戶分組
  const holdingGroups = useMemo(() => {
    const map = new Map()
    for (const h of filterBySymbol(scopedHoldings, keyword)) {
      const key = h.securitiesAccountId
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(h)
    }
    return [...map.entries()]
  }, [scopedHoldings, keyword])

  const searching = !!keyword.trim()

  return (
    <div>
      {/* 帳戶篩選（首頁點證券帳戶進來）：可隨時清除回到全部帳戶 */}
      {accountId && (
        <div className="flex items-center mb-3">
          <span className="flex items-center gap-2 h-8 px-3 rounded-chip bg-brand-light text-brand text-[13px] font-semibold">
            僅顯示 {accountName ?? '此帳戶'}
            <button onClick={onClearAccount} aria-label="清除帳戶篩選">
              <FontAwesomeIcon icon={faXmark} className="text-xs" />
            </button>
          </span>
        </div>
      )}

      {/* 投資總覽 */}
      <div className="bg-surface border border-line rounded-card shadow-card p-4 mb-3">
        <div className="flex items-center justify-between">
          <div className="text-[13px] text-text-secondary">投資總覽</div>
          <button
            onClick={sync}
            disabled={syncing}
            className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-chip bg-surface-alt text-text-secondary text-[11px] font-semibold disabled:opacity-40"
          >
            <FontAwesomeIcon icon={faArrowsRotate} className="text-[10px]" spin={syncing} />
            {syncing ? '同步中' : '同步股價'}
          </button>
        </div>
        <div className="text-[28px] font-bold leading-tight tabular-nums mt-0.5">
          {formatBalance(totalMarketValue, opt)}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 mt-2 text-[13px] tabular-nums">
          <span className={pnlClass(totalUnrealized)}>
            未實現 {formatSigned(totalUnrealized, opt)}
            {totalCost > 0 && ` (${totalReturnPct >= 0 ? '+' : ''}${totalReturnPct.toFixed(2)}%)`}
          </span>
          <span className={pnlClass(totalRealized)}>
            已實現 {formatSigned(totalRealized, opt)}
          </span>
          {/* 配息不是損益、不套紅綠，用品牌色與前兩者區隔 */}
          {totalDividend > 0 && (
            <span className="text-brand">配息 {formatSigned(totalDividend, opt)}</span>
          )}
        </div>
        {(lastSync || (result && !result.ok)) && (
          <div className="text-[11px] text-text-tertiary tabular-nums mt-1.5">
            {lastSync && `現價更新於 ${lastSync}`}
            {result && !result.ok && (
              <span className="text-error ml-1.5">
                <FontAwesomeIcon icon={faTriangleExclamation} className="text-[10px]" /> 同步失敗：{result.error}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 次分頁 */}
      <div className="flex gap-1.5 p-1 mb-3 bg-surface-alt rounded-modal">
        {SUB_TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id)}
            className={`flex-1 py-2 rounded-btn text-[13px] font-semibold ${
              subTab === t.id ? 'bg-surface text-text-primary shadow-segment' : 'text-text-secondary'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* 持股 */}
      {subTab === 'holdings' && (
        holdingGroups.length === 0 ? (
          <Empty>{searching ? '找不到符合的持股' : '尚無持股'}</Empty>
        ) : (
          holdingGroups.map(([acctId, items]) => (
            <div key={acctId} className="mb-3">
              <div className="text-[13px] font-semibold text-text-secondary px-1 mb-1.5">
                {accMap[acctId]?.name ?? '未知帳戶'}
              </div>
              {/* overflow-hidden：左滑抽屜是方角的，不裁切會從卡片圓角外露出來 */}
              <div className="bg-surface border border-line rounded-card shadow-card overflow-hidden divide-y divide-line-light">
                {items.map((h) => (
                  // 持股是由交易推導出來的聚合，不能刪；抽屜只放「改現價」
                  <SwipeRow
                    key={`${h.securitiesAccountId}-${h.symbol}`}
                    actions={[
                      { key: 'price', label: '改現價', icon: faTag, tone: 'brand', onClick: () => setEditingPrice(h) },
                    ]}
                  >
                  <button
                    onClick={() => setPreview({ kind: 'holding', item: h })}
                    className="flex items-center gap-3 w-full px-4 py-3 text-left"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[15px] font-semibold">{h.symbol}</span>
                        <span className="text-[13px] text-text-secondary truncate">{h.name}</span>
                      </div>
                      <div className="text-xs text-text-tertiary tabular-nums mt-0.5">
                        {subText(h.shares)} 股 · 均價 {formatNumber(h.avgCost, 2)}
                        {h.hasPrice
                          ? ` · 現價 ${formatNumber(h.price, 2)}${h.priceDate ? `（${formatMd(h.priceDate)}）` : ''}`
                          : ' · 未設定現價'}
                      </div>
                    </div>
                    <div className="text-right flex-none">
                      <div className="text-[15px] font-semibold tabular-nums">
                        {formatBalance(h.marketValue, opt)}
                      </div>
                      {h.unrealizedPnl != null && (
                        <div className={`text-xs font-semibold tabular-nums mt-0.5 ${
                          h.unrealizedPnl >= 0 ? 'text-[var(--color-stock-buy)]' : 'text-[var(--color-stock-sell)]'
                        }`}>
                          {formatSigned(h.unrealizedPnl, opt)}
                          {h.returnPct != null && ` (${h.returnPct >= 0 ? '+' : ''}${h.returnPct.toFixed(2)}%)`}
                        </div>
                      )}
                    </div>
                  </button>
                  </SwipeRow>
                ))}
              </div>
            </div>
          ))
        )
      )}

      {/* 交易紀錄 */}
      {subTab === 'history' && (
        sortedTxns.length === 0 ? (
          <Empty>{searching ? '找不到符合的交易' : '尚無交易紀錄'}</Empty>
        ) : (
          <div className="bg-surface border border-line rounded-card shadow-card overflow-hidden divide-y divide-line-light">
            {sortedTxns.map((t) => {
              const isDiv = t.side === 'dividend'
              const isBuy = t.side === 'buy'
              const gross = Math.round(t.shares * t.price)
              const cash = isDiv
                ? dividendNetAmount(t)
                : isBuy ? gross + (t.fee ?? 0) : gross - (t.fee ?? 0) - (t.tax ?? 0)
              // 配息的 settlementDate 是「發放日」，未到就是股利還沒進帳
              const unsettled = t.settlementDate > asOf
              const broker = brokerMap[t.brokerId]
              // 純配股（沒有現金股利）顯示股數比顯示 NT$0 有意義
              const sharesOnly = isDiv && cash === 0 && t.shares > 0
              return (
                <SwipeRow
                  key={t.id}
                  actions={[
                    { key: 'edit', label: '編輯', icon: faPen, tone: 'brand', onClick: () => navigate(`/add?stxId=${t.id}`) },
                    { key: 'delete', label: '刪除', icon: faTrash, tone: 'danger', disabled: deleteBusy, onClick: () => requestDelete(t, 'stock') },
                  ]}
                >
                <button
                  onClick={() => setPreview({ kind: 'txn', item: t })}
                  className="flex items-center gap-3 w-full px-4 py-3 text-left"
                >
                  <span className={`flex-none text-[11px] font-bold rounded-pill px-2.5 py-1 text-white ${
                    isDiv
                      ? 'bg-brand'
                      : isBuy
                        ? 'bg-[var(--color-stock-buy)]'
                        : 'bg-[var(--color-stock-sell)]'
                  }`}>
                    {isDiv ? '息' : isBuy ? '買' : '賣'}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-medium">{t.symbol}</span>
                      {unsettled && (
                        <span className="text-[11px] font-medium text-warning-text bg-warning-bg rounded-pill px-2 py-0.5">
                          {isDiv ? '未發放' : '未交割'} {formatMd(t.settlementDate)}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-text-tertiary tabular-nums mt-0.5">
                      {isDiv ? (
                        <>
                          {formatMd(t.tradeDate)} 除息
                          {t.cashPerShare ? ` · 每股 ${formatNumber(t.cashPerShare, 2)}` : ''}
                          {t.shares > 0 ? ` · 配股 ${subText(t.shares)} 股` : ''}
                        </>
                      ) : (
                        <>
                          {formatMd(t.tradeDate)} · {subText(t.shares)} 股 @ {formatNumber(t.price, 2)}
                          {broker ? ` · ${broker.name}` : ''}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="text-right flex-none">
                    <div className={`text-[15px] font-semibold tabular-nums ${
                      isDiv
                        ? 'text-brand'
                        : isBuy ? 'text-[var(--color-stock-buy)]' : 'text-[var(--color-stock-sell)]'
                    }`}>
                      {hidden
                        ? MASK
                        : sharesOnly
                          ? `+${formatNumber(t.shares)} 股`
                          : `${isBuy ? '−' : '+'}NT$ ${formatNumber(cash)}`}
                    </div>
                    <div className="text-[11px] text-text-tertiary tabular-nums mt-0.5">
                      {isDiv
                        ? `匯費 ${subText(t.fee ?? 0)}${t.tax ? ` · 補充保費 ${subText(t.tax)}` : ''}`
                        : `手續費 ${subText(t.fee ?? 0)}${!isBuy ? ` · 稅 ${subText(t.tax ?? 0)}` : ''}`}
                    </div>
                  </div>
                </button>
                </SwipeRow>
              )
            })}
          </div>
        )
      )}

      {/* 已實現損益 */}
      {subTab === 'realized' && (
        sortedRealized.length === 0 ? (
          <Empty>{searching ? '找不到符合的損益紀錄' : '尚無已實現損益'}</Empty>
        ) : (
          <>
            <div className="flex items-center justify-between px-1 mb-2">
              <span className="text-[13px] text-text-secondary">累計已實現損益</span>
              <span className={`text-[15px] font-bold tabular-nums ${
                totalRealized >= 0 ? 'text-[var(--color-stock-buy)]' : 'text-[var(--color-stock-sell)]'
              }`}>
                {formatSigned(totalRealized, opt)}
              </span>
            </div>
            <div className="bg-surface border border-line rounded-card shadow-card divide-y divide-line-light">
              {/* 已實現損益是賣出時算出來的衍生資料，不可編不可刪，故不掛 SwipeRow */}
              {sortedRealized.map((r) => (
                <button
                  key={r.stxId}
                  onClick={() => setPreview({ kind: 'realized', item: r })}
                  className="flex items-center gap-3 w-full px-4 py-3 text-left"
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-[15px] font-medium">{r.symbol}</div>
                    <div className="text-xs text-text-tertiary tabular-nums mt-0.5">
                      {formatMd(r.date)} · {subText(r.shares)} 股 · 淨收入 {subText(r.proceeds)} · 成本 {subText(r.cost)}
                    </div>
                  </div>
                  <span className={`text-[15px] font-bold tabular-nums ${
                    r.pnl >= 0 ? 'text-[var(--color-stock-buy)]' : 'text-[var(--color-stock-sell)]'
                  }`}>
                    {formatSigned(r.pnl, opt)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )
      )}

      {/* 手動現價 Sheet */}
      <PriceSheet
        holding={editingPrice}
        prices={prices}
        onClose={() => setEditingPrice(null)}
      />

      <StockPreview
        item={preview?.item ?? null}
        kind={preview?.kind}
        accMap={accMap}
        brokerMap={brokerMap}
        hidden={hidden}
        onClose={() => setPreview(null)}
        onOpen={() => {
          const id = preview?.item?.id
          setPreview(null)
          if (id) navigate(`/add?stxId=${id}`)
        }}
      />
      {confirmElement}
    </div>
  )
}

function Empty({ children }) {
  return <EmptyState title={children} />
}

function PriceSheet({ holding, prices, onClose }) {
  const open = !!holding
  const existing = prices.find((p) => p.symbol === holding?.symbol)
  const [priceStr, setPriceStr] = useState('')
  const [dateStr, setDateStr] = useState(todayStr())

  const key = holding?.symbol ?? 'none'
  const [lastKey, setLastKey] = useState(key)
  if (lastKey !== key) {
    setLastKey(key)
    setPriceStr(existing?.closePrice != null ? String(existing.closePrice) : '')
    setDateStr(existing?.priceDate ?? todayStr())
  }

  const { run, busy, error } = useAsyncAction()

  const save = () => {
    const p = parseFloat(priceStr)
    if (!holding || !Number.isFinite(p) || p <= 0) return
    run(async () => {
      await settle(upsertStockPrice({ symbol: holding.symbol, closePrice: p, priceDate: dateStr }))
      onClose()
    })
  }

  return (
    <Sheet open={open} onClose={onClose} title={holding ? `${holding.symbol} 現價` : '現價'} bodyClassName="overflow-y-auto">
      <div className="p-[18px] flex flex-col gap-3.5">
        <div>
          <div className="text-[13px] text-text-secondary mb-1.5">收盤價</div>
          <div className="px-3.5 py-2.5 bg-surface border border-line rounded-modal flex items-center gap-1 text-[15px] tabular-nums">
            <span className="text-text-tertiary text-sm">NT$</span>
            <input
              inputMode="decimal"
              value={priceStr}
              onChange={(e) => setPriceStr(e.target.value.replace(/[^0-9.]/g, ''))}
              placeholder={existing?.closePrice != null ? String(existing.closePrice) : '輸入現價'}
              className="w-full outline-none bg-transparent placeholder:text-text-tertiary"
            />
          </div>
        </div>
        <div>
          <div className="text-[13px] text-text-secondary mb-1.5">報價日期</div>
          <DateInput
            value={dateStr}
            onChange={(e) => e.target.value && setDateStr(e.target.value)}
            className="w-full px-3.5 py-2.5 bg-surface border border-line rounded-modal text-[15px] outline-none"
          />
        </div>
        {error && <div className="text-[13px] text-error px-1">{error}</div>}
        <button
          onClick={save}
          disabled={!priceStr || !(parseFloat(priceStr) > 0) || busy}
          className="flex items-center justify-center gap-1.5 h-[42px] rounded-btn bg-brand text-white text-[13px] font-semibold disabled:opacity-40"
        >
          儲存現價
        </button>
      </div>
    </Sheet>
  )
}
