// 讀取層基礎（docs/07 §2-1）：登入後對每個 collection 開 onSnapshot 整包訂閱進 context，
// M2 起頁面改用 useCollection(name)＋沿用既有 JS filter/聚合，取代逐條翻譯 Firestore query。
// 個人資料量（萬筆級）記憶體毫無壓力；persistentLocalCache 讓後續載入幾乎都吃本地快取。
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { collection, onSnapshot } from 'firebase/firestore'
import { firestore, quickAuth } from '../lib/firebase'
import { clearBoot, getBoot, saveBoot } from '../lib/bootCache'
import { useAuth } from '../hooks/useAuth'
import { processRecurringRules } from '../lib/recurring'
import { processAutoPayments } from '../lib/autoPay'
import { ensureSeeded, ensureBrokerSeed, SETTINGS_ID } from './seed'

export const COLLECTIONS = [
  'accounts', 'categories', 'tags', 'counterparties',
  'transactions', 'invoices', 'brokers', 'stockTransactions', 'stockPrices',
  'settings', 'creditCardStatements', 'installmentPlans', 'recurringRules',
  'netWorthSnapshots', 'templates', 'merchantAliases',
]

// 衍生資料：需要即時訂閱，但不是使用者資料本體（可隨時由 Cloud Function 重算），
// 故刻意不進 COLLECTIONS——backup.js 依 COLLECTIONS 匯出，放進去會混進備份檔。
export const DERIVED_COLLECTIONS = ['invoiceSuggestions']

const SUBSCRIBED = [...COLLECTIONS, ...DERIVED_COLLECTIONS]

const EMPTY = Object.freeze(Object.fromEntries(SUBSCRIBED.map((n) => [n, []])))

const DataContext = createContext(EMPTY)
// 已收到伺服器確認快照的 collection 名稱。空陣列分不出「真的沒資料」與「還沒到」，
// 會寫回雲端的衍生動作（每日快照）必須等這裡齊了才做，否則可能用半套資料蓋掉正確值。
const SyncedContext = createContext(new Set())
// 畫面可以顯示數字了沒（有開機快照、各 collection 都到齊、或確定未登入）
const ReadyContext = createContext(false)

const SAVE_BOOT_DELAY_MS = 1500

// 模組級防重入：StrictMode 雙掛載或 Provider 重建時，同一 uid 的登入後啟動任務只跑一次，
// 避免 processRecurringRules 並發雙跑造成重複入帳（原本在 main.jsx 啟動期只跑一次的等價保證）
let startupRanFor = null

export function DataProvider({ children }) {
  const user = useAuth()
  const [data, setData] = useState(() => ({ ...EMPTY, ...getBoot()?.data }))
  const [fromBoot, setFromBoot] = useState(() => !!getBoot())
  const [synced, setSynced] = useState(() => new Set())
  // 已收到第一份快照（不論來自本地快取或伺服器）的 collection
  const [arrived, setArrived] = useState(() => new Set())
  const allArrived = arrived.size === SUBSCRIBED.length
  const subscribeFailed = useRef(false)

  useEffect(() => {
    if (!user || startupRanFor === user.uid) return
    startupRanFor = user.uid
    // 先種子（新帳號初始化，已種過即跳過）、再補週期性收支，順序同原 main.jsx 啟動鏈
    ensureSeeded(user.uid)
      .then(() => ensureBrokerSeed(user.uid))
      .then(() => processRecurringRules())
      .then(() => processAutoPayments())
      .catch((e) => console.error('登入後初始化失敗', e))
  }, [user])

  useEffect(() => {
    // 確認登入中：維持開機快照的內容，還不能訂閱
    if (user === undefined) return
    setSynced(new Set())
    setArrived(new Set())
    subscribeFailed.current = false
    // 登出或換帳號時清空，避免殘留上一位使用者資料
    const boot = user && getBoot()?.uid === user.uid ? getBoot() : null
    if (!boot) {
      setData(EMPTY)
      setFromBoot(false)
    }
    if (!user) {
      // quickAuth 沒載入 Google 登入元件，重新載入才能換回可登入的初始化。
      // clearBoot 已清掉帳號紀錄，重載後走 getAuth，不會反覆重載
      clearBoot().then(() => {
        if (quickAuth) window.location.reload()
      })
      return
    }
    const markArrived = (name) =>
      setArrived((prev) => (prev.has(name) ? prev : new Set(prev).add(name)))
    const unsubs = SUBSCRIBED.map((name) => {
      let first = true
      return onSnapshot(
        collection(firestore, 'users', user.uid, name),
        // 伺服器資料與本地快取相同時不會再發一次快照，fromCache 會一直停在 true；
        // 要拿到「已與伺服器確認」的訊號只能訂閱 metadata 變化
        { includeMetadataChanges: true },
        (snap) => {
          // 離線且 Firestore 快取是空的：不能拿它蓋掉開機快照，否則又變回 0 元
          if (first && snap.metadata.fromCache && snap.empty && boot?.data[name]?.length) return
          // 純 metadata 變化（寫入確認、快取轉線上）不換陣列，免得每次都觸發全站 useMemo 重算
          if (first || snap.docChanges().length > 0) {
            setData((prev) => ({ ...prev, [name]: snap.docs.map((d) => d.data()) }))
          }
          first = false
          markArrived(name)
          if (!snap.metadata.fromCache) {
            setSynced((prev) => (prev.has(name) ? prev : new Set(prev).add(name)))
          }
        },
        // 訂閱錯誤（rules 拒絕、斷線逾時）浮現到 console，不吞錯；M2 切換後再視需要接 UI
        (err) => {
          console.error(`[DataProvider] ${name} 訂閱失敗`, err)
          subscribeFailed.current = true
          markArrived(name) // 一個 collection 失敗不該讓整個畫面停在載入中
        },
      )
    })
    return () => unsubs.forEach((u) => u())
  }, [user])

  // 更新開機快照。到齊才存，免得把半套資料留給下次開啟；
  // 切到背景時立刻存，因為手機隨時會直接關掉背景的 App
  useEffect(() => {
    if (!user || !allArrived || subscribeFailed.current) return
    // settings 每個帳號必有；沒有代表離線又無快取，這份空資料不能存成快照
    if (data.settings.length === 0) return
    let saved = false
    const save = () => {
      if (saved) return
      saved = true
      saveBoot(user.uid, data)
    }
    const onHide = () => {
      if (document.visibilityState === 'hidden') save()
    }
    const timer = setTimeout(save, SAVE_BOOT_DELAY_MS)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [user, data, allArrived])

  return (
    <DataContext.Provider value={data}>
      <SyncedContext.Provider value={synced}>
        <ReadyContext.Provider value={fromBoot || allArrived || user === null}>
          {children}
        </ReadyContext.Provider>
      </SyncedContext.Provider>
    </DataContext.Provider>
  )
}

export function useDataReady() {
  return useContext(ReadyContext)
}

// 給定的 collection 是否都已收到伺服器確認的快照（離線時一直為 false）
export function useSynced(names) {
  const synced = useContext(SyncedContext)
  return names.every((n) => synced.has(n))
}

export function useCollection(name) {
  const data = useContext(DataContext)
  if (!(name in data)) throw new Error(`未知的 collection：${name}`)
  return data[name]
}

// 整包資料（備份匯出用）：一次拿全部 collections，避免呼叫端逐一 useCollection
export function useAllCollections() {
  return useContext(DataContext)
}

// settings 單例（docId=SETTINGS_ID）；未載入/未登入回 undefined，語義同原 db.settings.get()
export function useSettings() {
  return useCollection('settings').find((s) => s.id === SETTINGS_ID)
}
