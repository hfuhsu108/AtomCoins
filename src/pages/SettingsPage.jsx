import { useState, useEffect, useLayoutEffect } from 'react'
import { useNavigationType, useSearchParams } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPlus, faChevronRight, faChevronLeft, faTrashCan, faRepeat, faPercent, faFileArrowDown, faBookmark, faStore, faWallet, faCloud, faTag, faTags, faBell, faUserGroup, faMagnifyingGlass, faXmark, faCircleHalfStroke, faReceipt } from '@fortawesome/free-solid-svg-icons'
import { faGoogle } from '@fortawesome/free-brands-svg-icons'
import { httpsCallable } from 'firebase/functions'
import { useCollection, useAllCollections, useSettings } from '../db/DataProvider'
import { buildJsonBackup, buildTransactionsCsv, downloadFile } from '../lib/backup'
import { getTheme, setTheme } from '../lib/theme'
import { usePwa } from '../components/PwaProvider'
import { signInWithGoogle, signOutUser, functions } from '../lib/firebase'
import { getSubscriptionState, subscribeToPush, unsubscribeFromPush, getPushEnv } from '../lib/push'
import { useAuth } from '../hooks/useAuth'
import { accountBalances } from '../lib/engine'
import { deleteBroker, deleteMerchantAlias, setSortOrders, updateSettings } from '../db/repo'
import useCloseView from '../hooks/useCloseView'
import { useAsyncAction, settle } from '../hooks/useAsyncAction'
import { useConfirm } from '../components/ConfirmSheet'
import { formatBalance, formatAmount, formatCardUsed } from '../lib/format'
import { todayStr } from '../lib/date'
import { accountIcon } from '../lib/icons'
import { useHiddenAmount, EyeButton } from '../components/HiddenAmountProvider'
import SwipeRow from '../components/SwipeRow'
import AccountEditSheet from '../components/settings/AccountEditSheet'
import BrokerEditSheet, { brokerDeleteMessage } from '../components/settings/BrokerEditSheet'
import MerchantAliasSheet from '../components/settings/MerchantAliasSheet'
import CategoryManager, { ReorderBtns } from '../components/settings/CategoryManager'
import CounterpartyManager from '../components/settings/CounterpartyManager'
import TagManager from '../components/settings/TagManager'
import Toggle from '../components/Toggle'
import EmptyState from '../components/EmptyState'
import RecurringManager from '../components/settings/RecurringManager'
import TemplateManager from '../components/settings/TemplateManager'
import InvosSettings from '../components/settings/InvosSettings'
import RestoreBackup from '../components/settings/RestoreBackup'

// build 時間以 ISO（UTC）注入，顯示時轉本地時區
function formatBuiltAt(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// 別名依名稱排序用：中文直接比字串是 UTF-16 碼位序（等同亂序），需 Collator 才有筆畫／注音序
const ALIAS_COLLATOR = new Intl.Collator('zh-Hant')

const THEME_OPTIONS = [
  { value: 'light', label: '淺色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟隨系統' },
]

const GROUPS = [
  { type: 'cash', label: '現金' },
  { type: 'bank', label: '銀行' },
  { type: 'credit_card', label: '信用卡' },
  { type: 'securities', label: '證券' },
]

// 設定二層選單（docs/09 需求2，仿 CoTravel）：點列進入子區塊，避免主頁越加越長。
// 分群只是視覺歸類，不多一層點擊——11 項平鋪找不到東西，多一層又要多點一次。
// 「關於與更新」刻意不進選單：它沒有可設定的東西，留在主頁底部直接展開。
const MENU_GROUPS = [
  {
    title: '主檔設定',
    items: [
      { key: 'accounts', label: '帳戶管理', sub: '新增、編輯、刪除、排序帳戶', icon: faWallet },
      { key: 'categories', label: '分類管理', sub: '大/小分類、圖示、顏色、排序', icon: faTag },
      { key: 'tags', label: '標籤管理', sub: '專案／主題標籤，改名、顏色、刪除', icon: faTags },
      { key: 'counterparties', label: '借貸對象', sub: '新增、改名、期初餘額、刪除', icon: faUserGroup },
      { key: 'brokers', label: '券商設定', sub: '手續費折數與最低手續費', icon: faPercent },
    ],
  },
  {
    title: '輸入輔助',
    items: [
      { key: 'templates', label: '範本', sub: '快速記帳範本', icon: faBookmark },
      { key: 'recurring', label: '週期性收支', sub: '自動記帳與提醒規則', icon: faRepeat },
    ],
  },
  {
    title: '偏好設定',
    items: [
      { key: 'theme', label: '外觀主題', sub: '淺色／深色／跟隨系統', icon: faCircleHalfStroke },
      { key: 'aliases', label: '商家別名', sub: '載具公司名對應店名', icon: faStore },
      { key: 'push', label: '推播通知', sub: '記帳提醒、卡費、交割、發票', icon: faBell },
    ],
  },
  {
    title: '資料同步',
    items: [
      { key: 'cloud', label: '帳號與雲端同步', sub: '登入、多裝置同步', icon: faCloud },
      { key: 'invos', label: '發票存摺', sub: '自動抓發票的金鑰、到期日、立即同步', icon: faReceipt },
      { key: 'backup', label: '備份與還原', sub: '下載 JSON／CSV，從備份救回資料', icon: faFileArrowDown },
    ],
  },
]
const TITLES = Object.fromEntries(
  MENU_GROUPS.flatMap((g) => g.items).map((m) => [m.key, m.label]),
)

export default function SettingsPage() {
  const accounts = useCollection('accounts')
  const txns = useCollection('transactions')
  const brokers = useCollection('brokers')
  const stockTxns = useCollection('stockTransactions')
  const merchantAliases = useCollection('merchantAliases')

  // 二層導覽：'menu' 或某子區塊 key
  // 以網址 ?section= 為準：每進一個子區塊多一筆瀏覽紀錄，系統返回才會回到設定選單而不是離開設定。
  // 推播通知也用它直接打開對應區塊（如金鑰到期提醒 → 發票存摺），那時沒有上一頁，返回鈕落回選單
  const [params, setParams] = useSearchParams()
  const section = TITLES[params.get('section')] ? params.get('section') : 'menu'
  const backToMenu = useCloseView('/settings')
  const navType = useNavigationType()
  // 選單捲到下面才點進去時，子區塊要從頂端開始看；返回時不動，由瀏覽器還原選單位置
  useLayoutEffect(() => {
    if (section !== 'menu' && navType !== 'POP') window.scrollTo(0, 0)
  }, [section, navType])
  // editing: undefined=關閉、null=新增、帳戶物件=編輯
  const [editing, setEditing] = useState(undefined)
  const [editingBroker, setEditingBroker] = useState(undefined)
  const [editingAlias, setEditingAlias] = useState(undefined)
  const [aliasQuery, setAliasQuery] = useState('')

  const user = useAuth()
  const { opt } = useHiddenAmount()
  const allData = useAllCollections()
  const [theme, setThemeState] = useState(getTheme)
  const pwa = usePwa()
  const [authError, setAuthError] = useState(null)
  const { run: runAlias, error: aliasError } = useAsyncAction()
  const { run: runOrder } = useAsyncAction()
  const { run: runBroker, error: brokerError } = useAsyncAction()
  const { confirm, confirmElement } = useConfirm()

  // 券商刪除：抽屜與 BrokerEditSheet 兩個入口共用同一份確認文案（brokerDeleteMessage）
  const removeBroker = async (b) => {
    const used = stockTxns.some((t) => t.brokerId === b.id)
    if (await confirm({ title: '刪除券商', message: brokerDeleteMessage(used), danger: true }))
      runBroker(async () => { await settle(deleteBroker(b.id)) })
  }

  const removeAlias = async (a) => {
    if (await confirm({ title: '刪除別名', message: `刪除別名「${a.alias}」？（不影響已記錄交易）`, danger: true }))
      runAlias(async () => { await settle(deleteMerchantAlias(a.id)) })
  }

  // 別名清單：依別名名稱排序，搜尋同時比對別名與比對字串（filter 已產生新陣列，sort 不會動到來源）
  const aliasQ = aliasQuery.trim().toLowerCase()
  const visibleAliases = merchantAliases
    .filter(
      (a) =>
        !aliasQ ||
        (a.alias ?? '').toLowerCase().includes(aliasQ) ||
        (a.match ?? '').toLowerCase().includes(aliasQ),
    )
    .sort((a, b) => ALIAS_COLLATOR.compare(a.alias ?? '', b.alias ?? ''))

  // 帳戶排序：同型別群組內與相鄰帳戶交換 sortOrder（docs/09 後續調整）
  const moveAccount = (list, index, dir) => {
    const j = index + dir
    if (j < 0 || j >= list.length) return
    const a = list[index]
    const b = list[j]
    const soA = a.sortOrder != null ? a.sortOrder : index
    const soB = b.sortOrder != null ? b.sortOrder : j
    runOrder(async () => {
      await settle(setSortOrders('accounts', [
        { id: a.id, sortOrder: soB },
        { id: b.id, sortOrder: soA },
      ]))
    })
  }

  async function handleSignIn() {
    setAuthError(null)
    try {
      await signInWithGoogle()
    } catch (e) {
      // 使用者自行關閉 popup 不算錯誤，不顯示訊息
      if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request')
        setAuthError(e.code ?? e.message)
    }
  }

  const balances = accountBalances(accounts, txns, todayStr(), stockTxns)
  const sorted = accounts.toSorted((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))

  function exportJson() {
    downloadFile(
      `原子記帳備份-${todayStr()}.json`,
      buildJsonBackup(allData, user.uid),
      'application/json;charset=utf-8',
    )
  }

  function exportCsv() {
    downloadFile(
      `原子記帳交易明細-${todayStr()}.csv`,
      buildTransactionsCsv({
        transactions: allData.transactions,
        accounts: allData.accounts,
        categories: allData.categories,
        tags: allData.tags,
        counterparties: allData.counterparties,
        stockTransactions: allData.stockTransactions,
      }),
      'text/csv;charset=utf-8',
    )
  }

  return (
    <div className="px-4 pt-4 pb-4 lg:px-7 lg:pt-6 max-w-3xl mx-auto">
      {section === 'menu' ? (
        <h1 className="text-xl font-semibold mb-4">設定</h1>
      ) : (
        <div className="flex items-center gap-2 mb-4">
          <button
            onClick={backToMenu}
            aria-label="返回設定"
            className="w-9 h-9 flex-none rounded-chip bg-surface border border-line text-text-secondary flex items-center justify-center"
          >
            <FontAwesomeIcon icon={faChevronLeft} className="text-sm" />
          </button>
          <h1 className="text-xl font-semibold">{TITLES[section]}</h1>
          {/* 只有帳戶管理列得出餘額，其餘子區塊沒有金額可遮 */}
          {section === 'accounts' && (
            <>
              <span className="flex-1" />
              <EyeButton />
            </>
          )}
        </div>
      )}

      {/* 選單（僅主頁）：每群一張卡＋群組小標題，標題樣式與下方「關於與更新」一致 */}
      {section === 'menu' &&
        MENU_GROUPS.map((g, gi) => (
          <div key={g.title}>
            <div className={`px-0.5 mb-2 text-[15px] font-semibold ${gi > 0 ? 'mt-6' : ''}`}>{g.title}</div>
            <div className="bg-surface border border-line rounded-card shadow-card px-3.5">
              {g.items.map((m, i) => (
                <button
                  key={m.key}
                  onClick={() => setParams({ section: m.key })}
                  className={`flex items-center gap-3 w-full py-3.5 text-left ${i > 0 ? 'border-t border-line-light' : ''}`}
                >
                  <span className="w-10 h-10 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center">
                    <FontAwesomeIcon icon={m.icon} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-medium">{m.label}</span>
                    <span className="block text-xs text-text-tertiary">{m.sub}</span>
                  </span>
                  <FontAwesomeIcon icon={faChevronRight} className="text-text-tertiary text-[11px]" />
                </button>
              ))}
            </div>
          </div>
        ))}

      {/* 帳戶管理 */}
      {section === 'accounts' && (<>
      <div className="flex justify-end mb-2">
        <button
          onClick={() => setEditing(null)}
          className="flex items-center gap-1.5 h-[34px] px-3 rounded-chip bg-brand text-white text-[13px] font-semibold"
        >
          <FontAwesomeIcon icon={faPlus} className="text-xs" /> 新增帳戶
        </button>
      </div>

      <div className="bg-surface border border-line rounded-card shadow-card px-3.5">
        {GROUPS.map((g, gi) => {
          const list = sorted.filter((a) => a.type === g.type)
          if (list.length === 0) return null
          return (
            <div key={g.type} className={gi > 0 ? 'border-t border-line-light' : ''}>
              <div className="text-[13px] font-semibold text-text-secondary pt-3 pb-1">{g.label}</div>
              {list.map((a, ai) => {
                const isCard = a.type === 'credit_card'
                const bal = balances[a.id] ?? 0
                return (
                  <div key={a.id} className={`flex items-center gap-2 py-2.5 ${a.isArchived ? 'opacity-50' : ''}`}>
                    <ReorderBtns
                      name={a.name}
                      onUp={() => moveAccount(list, ai, -1)}
                      onDown={() => moveAccount(list, ai, 1)}
                      first={ai === 0}
                      last={ai === list.length - 1}
                    />
                    <button onClick={() => setEditing(a)} className="flex items-center gap-3 flex-1 min-w-0 text-left">
                      {/* 窄螢幕把寬度留給名稱與金額，圖示同組多半相同，可省 */}
                      <span className="w-9 h-9 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center max-[400px]:hidden">
                        <FontAwesomeIcon icon={accountIcon(a)} />
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[15px] font-medium truncate">{a.name}</span>
                          {a.isArchived && (
                            <span className="flex-none text-[11px] text-text-tertiary bg-surface-alt rounded-chip px-1.5 py-0.5">
                              已封存
                            </span>
                          )}
                        </div>
                        {isCard && a.creditLimit > 0 && (
                          <div className="flex flex-wrap gap-x-2 text-xs text-text-tertiary tabular-nums">
                            <span className="whitespace-nowrap">額度 {formatAmount(a.creditLimit, opt)}</span>
                            <span className="whitespace-nowrap">可用 {formatBalance(a.creditLimit + bal, opt)}</span>
                          </div>
                        )}
                      </div>
                      <span className="flex-none text-[13px] text-text-secondary tabular-nums">
                        {isCard ? formatCardUsed(-bal, opt) :formatBalance(bal, opt)}
                      </span>
                      <FontAwesomeIcon icon={faChevronRight} className="text-text-tertiary text-[11px]" />
                    </button>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
      </>)}

      {/* 分類管理（docs/09 後續調整） */}
      {section === 'categories' && <CategoryManager />}

      {/* 借貸對象 */}
      {section === 'counterparties' && <CounterpartyManager />}

      {/* 標籤管理 */}
      {section === 'tags' && <TagManager />}

      {/* 券商設定 */}
      {section === 'brokers' && (<>
      <div className="flex justify-end mb-2">
        <button
          onClick={() => setEditingBroker(null)}
          className="flex items-center gap-1.5 h-[34px] px-3 rounded-chip bg-brand text-white text-[13px] font-semibold"
        >
          <FontAwesomeIcon icon={faPlus} className="text-xs" /> 新增券商
        </button>
      </div>

      {/* 容器要 overflow-hidden、左右 padding 移到列上，抽屜才貼齊圓角卡片邊緣 */}
      <div className="bg-surface border border-line rounded-card shadow-card overflow-hidden divide-y divide-line-light">
        {brokers.length === 0 ? (
          <div className="px-3.5">
            <EmptyState title="尚無券商" hint="用右上角「新增券商」建立" compact />
          </div>
        ) : (
          brokers.map((b) => (
            <SwipeRow
              key={b.id}
              actions={[
                { key: 'delete', label: '刪除', icon: faTrashCan, tone: 'danger', onClick: () => removeBroker(b) },
              ]}
            >
              <button
                onClick={() => setEditingBroker(b)}
                className="flex items-center gap-3 w-full px-3.5 py-3 text-left"
              >
                <span className="w-9 h-9 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center">
                  <FontAwesomeIcon icon={faPercent} className="text-sm" />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[15px] font-medium truncate">{b.name}</div>
                  <div className="text-xs text-text-tertiary tabular-nums">
                    {b.feeDiscount < 1
                      ? `${+(b.feeDiscount * 10).toFixed(2)} 折`
                      : '不折'}
                    {' · '}最低 NT$ {b.minFee ?? 20}
                  </div>
                </div>
                <FontAwesomeIcon icon={faChevronRight} className="text-text-tertiary text-[11px]" />
              </button>
            </SwipeRow>
          ))
        )}
      </div>
      {brokerError && <div className="text-[13px] text-error px-1 mt-2">{brokerError}</div>}
      </>)}

      {/* 週期性收支：列表、新增、編輯、暫停、刪除都在 RecurringManager 內 */}
      {section === 'recurring' && <RecurringManager />}

      {/* 範本：列表、新增、編輯內容、改名、刪除都在 TemplateManager 內 */}
      {section === 'templates' && <TemplateManager />}

      {/* 商家別名（docs/09 批次 3）：把載具冗長公司名對應到店名，影響顯示與統計 */}
      {section === 'aliases' && (<>
      <div className="flex items-center gap-2 mb-2">
        <div className="flex-1 flex items-center gap-2 h-[34px] px-3 bg-surface border border-line rounded-modal">
          <FontAwesomeIcon icon={faMagnifyingGlass} className="text-text-tertiary text-sm" />
          <input
            value={aliasQuery}
            onChange={(e) => setAliasQuery(e.target.value)}
            placeholder="搜尋別名或比對字串"
            className="flex-1 min-w-0 bg-transparent text-[15px] outline-none placeholder:text-text-tertiary"
          />
          {aliasQuery && (
            <button onClick={() => setAliasQuery('')} aria-label="清除關鍵字" className="flex-none text-text-tertiary">
              <FontAwesomeIcon icon={faXmark} className="text-sm" />
            </button>
          )}
        </div>
        <button
          onClick={() => setEditingAlias(null)}
          className="flex items-center gap-1.5 h-[34px] px-3 flex-none rounded-chip bg-brand text-white text-[13px] font-semibold"
        >
          <FontAwesomeIcon icon={faPlus} className="text-xs" /> 新增
        </button>
      </div>
      {/* 容器要 overflow-hidden、左右 padding 移到列上，抽屜才貼齊圓角卡片邊緣 */}
      <div className="bg-surface border border-line rounded-card shadow-card overflow-hidden divide-y divide-line-light">
        {merchantAliases.length === 0 ? (
          <div className="px-3.5">
            <EmptyState title="尚無別名" hint="用右上角「新增」把載具的公司全名對應到店名" compact />
          </div>
        ) : visibleAliases.length === 0 ? (
          <div className="px-3.5">
            <EmptyState title="找不到符合的別名" compact />
          </div>
        ) : (
          visibleAliases.map((a) => (
            <SwipeRow
              key={a.id}
              actions={[
                { key: 'delete', label: '刪除', icon: faTrashCan, tone: 'danger', onClick: () => removeAlias(a) },
              ]}
            >
              <button
                onClick={() => setEditingAlias(a)}
                className="flex items-center gap-3 w-full px-3.5 py-3 text-left"
              >
                <span className="w-9 h-9 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center">
                  <FontAwesomeIcon icon={faStore} className="text-sm" />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[15px] font-medium truncate">{a.alias}</div>
                  <div className="text-xs text-text-tertiary truncate">比對：{a.match}</div>
                </div>
              </button>
            </SwipeRow>
          ))
        )}
      </div>
      {aliasError && <div className="text-[13px] text-error px-1 mt-2">{aliasError}</div>}
      </>)}

      {/* 帳號與雲端同步（docs/07 M0：登入＋rules 連線驗證；資料遷移為 M1–M3） */}
      {section === 'cloud' && (<>
      <div className="bg-surface border border-line rounded-card shadow-card px-3.5 py-3">
        {user === undefined ? (
          <div className="text-sm text-text-tertiary py-1">確認登入狀態中…</div>
        ) : user === null ? (
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-text-secondary">登入後啟用多裝置同步與發票匣</span>
            <button
              onClick={handleSignIn}
              className="flex items-center gap-1.5 h-[34px] px-3 rounded-chip bg-brand text-white text-[13px] font-semibold flex-none"
            >
              <FontAwesomeIcon icon={faGoogle} className="text-xs" /> Google 登入
            </button>
          </div>
        ) : (
          <div>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[15px] font-medium truncate">{user.displayName}</div>
                <div className="text-xs text-text-tertiary truncate">{user.email}</div>
              </div>
              <button
                onClick={() => signOutUser()}
                className="text-[13px] font-medium text-text-secondary px-2 flex-none"
              >
                登出
              </button>
            </div>
          </div>
        )}
        {authError && <div className="text-xs text-error mt-2">登入失敗：{authError}</div>}
      </div>
      </>)}

      {/* 外觀主題（階段 7）：三段切換，localStorage per-device、不跟著帳號同步 */}
      {section === 'theme' && (
        <div className="bg-surface border border-line rounded-card shadow-card px-3.5 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-text-secondary">主題</span>
            <div className="flex bg-surface-alt rounded-btn p-0.5">
              {THEME_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  onClick={() => { setTheme(o.value); setThemeState(o.value) }}
                  className={`h-[30px] px-3 rounded-[8px] text-[13px] font-medium ${
                    theme === o.value ? 'bg-surface shadow-segment font-semibold' : 'text-text-secondary'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-text-tertiary mt-2">
            主題記在這台裝置上，換手機或瀏覽器要各自設定一次。
          </p>
        </div>
      )}

      {/* 關於與更新：版本顯示、檢查更新（prompt 模式手動套用）、安裝 App（沿用 CoTravel 機制）。
          刻意留在主頁底部直接展開——沒有可設定的東西，進選單只是多一次點擊 */}
      {section === 'menu' && (<>
      <div className="px-0.5 mt-6 mb-2 text-[15px] font-semibold">關於與更新</div>
      <div className="bg-surface border border-line rounded-card shadow-card px-3.5 divide-y divide-line-light">
        <div className="py-3">
          <div className="text-[15px] font-medium">原子記帳 AtomCoins</div>
          <div className="text-xs text-text-tertiary tabular-nums mt-0.5">
            版本 {pwa.version} · {formatBuiltAt(pwa.builtAt)}
          </div>
        </div>
        <button
          onClick={
            pwa.checkResult === 'available'
              ? pwa.applyUpdate
              : pwa.checkResult === 'checking'
                ? undefined
                : pwa.checkForUpdate
          }
          className="flex items-center justify-between gap-3 w-full py-3 text-left"
        >
          <div className="min-w-0">
            <div className={`text-[15px] font-medium ${pwa.checkResult === 'available' ? 'text-brand' : ''}`}>
              {pwa.checkResult === 'available' ? '有新版本可用' : '檢查更新'}
            </div>
            <div className="text-xs text-text-tertiary mt-0.5">
              {pwa.checkResult === 'checking'
                ? '檢查中…'
                : pwa.checkResult === 'available'
                  ? '點此立即更新並重新載入'
                  : pwa.checkResult === 'latest'
                    ? '已是最新版本'
                    : pwa.checkResult === 'error'
                      ? '暫時無法檢查，請稍後再試'
                      : '看看有沒有新版本'}
            </div>
          </div>
          <FontAwesomeIcon icon={faChevronRight} className="text-text-tertiary text-[11px] flex-none" />
        </button>
        <div className="py-3">
          {pwa.installed ? (
            <div className="text-sm text-text-secondary">已安裝為 App，長按圖示可使用「記一筆」「發票匣」捷徑。</div>
          ) : pwa.canInstall ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-text-secondary">安裝到主畫面，離線也能記帳</span>
              <button
                onClick={pwa.promptInstall}
                className="h-[34px] px-3 rounded-chip bg-brand text-white text-[13px] font-semibold flex-none"
              >
                安裝
              </button>
            </div>
          ) : pwa.isIOS ? (
            <div className="text-sm text-text-secondary">
              iPhone／iPad：用 Safari 開啟本頁 → 點「分享」→「加入主畫面」即可安裝。
            </div>
          ) : (
            <div className="text-sm text-text-tertiary">
              可從瀏覽器選單選「安裝／加入主畫面」。
            </div>
          )}
        </div>
      </div>

      </>)}

      {/* 備份匯出（階段 7）與從備份還原 */}
      {section === 'backup' && (<>
      <div className="bg-surface border border-line rounded-card shadow-card px-3.5 py-3">
        <div className="text-xs text-text-tertiary mb-2.5">
          交易 {allData.transactions.length} 筆・股票 {allData.stockTransactions.length} 筆・發票 {allData.invoices.length} 張
        </div>
        <div className="flex gap-2">
          <button
            onClick={exportJson}
            disabled={!user}
            className="flex-1 flex items-center justify-center gap-1.5 h-[38px] rounded-btn border border-line bg-surface-alt text-[13px] font-semibold disabled:opacity-40"
          >
            <FontAwesomeIcon icon={faFileArrowDown} className="text-xs" /> JSON 完整備份
          </button>
          <button
            onClick={exportCsv}
            disabled={!user}
            className="flex-1 flex items-center justify-center gap-1.5 h-[38px] rounded-btn border border-line bg-surface-alt text-[13px] font-semibold disabled:opacity-40"
          >
            <FontAwesomeIcon icon={faFileArrowDown} className="text-xs" /> 交易明細 CSV
          </button>
        </div>
        <p className="text-[11px] text-text-tertiary mt-2">
          JSON 為全部資料的完整備份；CSV 為交易明細（拆帳逐列展開），可用 Excel 開啟。
        </p>
      </div>
      <RestoreBackup />
      </>)}

      {section === 'push' && <PushSettings />}

      {section === 'invos' && <InvosSettings />}

      <AccountEditSheet
        open={editing !== undefined}
        account={editing ?? null}
        accounts={accounts}
        brokers={brokers}
        onClose={() => setEditing(undefined)}
      />

      <BrokerEditSheet
        open={editingBroker !== undefined}
        broker={editingBroker ?? null}
        stockTxns={stockTxns}
        onClose={() => setEditingBroker(undefined)}
      />

      <MerchantAliasSheet
        open={editingAlias !== undefined}
        alias={editingAlias ?? null}
        onClose={() => setEditingAlias(undefined)}
      />
      {confirmElement}
    </div>
  )
}

// 範本改名 Sheet
// 推播通知情境開關（批次 7）。前後端各存一份預設，須與 functions/index.js 的 DEFAULT_PREFS 一致。
const DEFAULT_PUSH_PREFS = {
  daily: true,
  invoice: true,
  card: true,
  settlement: true,
  recurring: true,
}

const PUSH_SCENARIOS = [
  { key: 'daily', label: '每日記帳提醒', desc: '晚上 9 點，當天還沒記帳時提醒' },
  { key: 'invoice', label: '新發票待歸帳', desc: '同步到新發票時、發票存摺金鑰快到期時' },
  { key: 'card', label: '信用卡繳費', desc: '繳款日前 7 天、前 1 天、逾期' },
  { key: 'settlement', label: '交割款不足', desc: '股票交割日餘額不足時（每日）' },
  { key: 'recurring', label: '週期收支提醒', desc: '待確認提醒、明日自動扣款預告' },
]

function PushSettings() {
  const settings = useSettings()
  const [env] = useState(getPushEnv) // 平台資訊初始化一次
  const [state, setState] = useState('unknown') // unknown/on/off/blocked/ios-install/unsupported
  const [busy, setBusy] = useState(false)
  const [testMsg, setTestMsg] = useState(null)
  const { run: runPref, error: prefError } = useAsyncAction()

  useEffect(() => {
    getSubscriptionState()
      .then(setState)
      .catch(() => setState('unsupported'))
  }, [])

  const prefs = { ...DEFAULT_PUSH_PREFS, ...(settings?.pushPrefs ?? {}) }
  const isToggle = state === 'on' || state === 'off'

  const SUBTITLE = {
    unknown: '檢查中…',
    on: '本裝置已開啟，提醒到期時會推播',
    off: '開啟後 App 關閉也能收到提醒',
    blocked: '通知已被瀏覽器封鎖，請到網站設定開啟',
    'ios-install': 'iOS 需 16.4+ 並先「加入主畫面」才能訂閱',
    unsupported: '此裝置／瀏覽器不支援推播',
  }

  // 訂閱／退訂必須在點擊 handler 內呼叫（權限請求需 user gesture）
  async function toggleSubscription() {
    if (busy) return
    setBusy(true)
    setTestMsg(null)
    try {
      if (state === 'on') {
        await unsubscribeFromPush()
        setState('off')
      } else {
        const ok = await subscribeToPush()
        setState(ok ? 'on' : Notification.permission === 'denied' ? 'blocked' : 'off')
      }
    } catch (e) {
      setTestMsg(`訂閱失敗：${e.message ?? e}`)
    } finally {
      setBusy(false)
    }
  }

  function setPref(key, value) {
    runPref(async () => {
      await settle(updateSettings({ pushPrefs: { ...prefs, [key]: value } }))
    })
  }

  async function sendTest() {
    setTestMsg('sending')
    try {
      const res = await httpsCallable(functions, 'sendTestPush')()
      setTestMsg(`已發送到 ${res.data?.sent ?? 0} 個裝置，請留意通知`)
    } catch (e) {
      setTestMsg(`發送失敗：${e.message ?? e}`)
    }
  }

  return (
    <>
      {/* 總開關 */}
      <div className="bg-surface border border-line rounded-card shadow-card px-3.5 py-3">
        <div className="flex items-center gap-3">
          <span className="w-10 h-10 flex-none rounded-btn bg-surface-alt text-text-secondary flex items-center justify-center">
            <FontAwesomeIcon icon={faBell} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-medium">推播通知</div>
            <div className="text-xs text-text-tertiary mt-0.5">
              {busy ? '設定中…' : SUBTITLE[state]}
            </div>
          </div>
          {isToggle && (
            <Toggle
              checked={state === 'on'}
              disabled={busy}
              onChange={toggleSubscription}
              label="推播通知開關"
            />
          )}
        </div>
      </div>

      {/* 情境開關：訂閱後才顯示 */}
      {state === 'on' && (
        <div className="bg-surface border border-line rounded-card shadow-card px-3.5 mt-4 divide-y divide-line-light">
          {PUSH_SCENARIOS.map((s) => (
            <div key={s.key} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-medium">{s.label}</div>
                <div className="text-xs text-text-tertiary mt-0.5">{s.desc}</div>
              </div>
              <Toggle checked={!!prefs[s.key]} onChange={(v) => setPref(s.key, v)} label={s.label} />
            </div>
          ))}
        </div>
      )}

      {prefError && <p className="text-[13px] text-error mt-3">偏好儲存失敗，請重試</p>}

      {/* 測試通知：驗證全鏈路 */}
      {state === 'on' && (
        <div className="mt-4">
          <button
            onClick={sendTest}
            disabled={testMsg === 'sending'}
            className="w-full h-[42px] rounded-btn border border-line bg-surface-alt text-[14px] font-semibold disabled:opacity-40"
          >
            {testMsg === 'sending' ? '發送中…' : '發送測試通知'}
          </button>
          {testMsg && testMsg !== 'sending' && (
            <p className="text-xs text-text-tertiary mt-2 text-center">{testMsg}</p>
          )}
        </div>
      )}

      {/* iOS 提示（主力裝置 Android，iOS 完整引導列為選配） */}
      {env.isIOS && !env.isStandalone && (
        <p className="text-xs text-text-tertiary mt-4 leading-relaxed">
          iPhone／iPad：需 iOS 16.4 以上，並先用 Safari「加入主畫面」以 App 形式開啟，才能開啟推播。
        </p>
      )}
    </>
  )
}
