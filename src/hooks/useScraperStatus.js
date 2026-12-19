import { useEffect, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { firestore } from '../lib/firebase'
import { useAuth } from './useAuth'

// 後端寫入的狀態文件：users/{uid}/meta/{name}。此文件不在 DataProvider 全域訂閱（meta 不在 COLLECTIONS，且文件無 id 欄），故獨立訂閱。
// 回傳：文件資料物件、null（未登入/尚無文件）、undefined（載入中）。
function useMetaDoc(name) {
  const user = useAuth()
  const [status, setStatus] = useState(undefined)

  useEffect(() => {
    if (!user) {
      setStatus(user === null ? null : undefined)
      return
    }
    const ref = doc(firestore, 'users', user.uid, 'meta', name)
    return onSnapshot(
      ref,
      (snap) => setStatus(snap.exists() ? snap.data() : null),
      (err) => {
        console.error(`[useMetaDoc] ${name} 訂閱失敗`, err)
        setStatus(null)
      },
    )
  }, [user, name])

  return status
}

// 發票存摺的設定與同步狀態（functions/index.js 寫入，不含金鑰本身）
export function useInvosStatus() {
  return useMetaDoc('invosStatus')
}

// 發票匣狀態條用：設了發票存摺就看它，沒設才看本機爬蟲（scraperStatus）。
// 兩者並行期間以發票存摺為準，爬蟲登入失敗不該讓使用者以為發票沒進來。
export function useInvoiceSyncStatus() {
  const invos = useMetaDoc('invosStatus')
  const scraper = useMetaDoc('scraperStatus')
  if (invos === undefined) return undefined
  return invos?.configured ? invos : scraper
}
