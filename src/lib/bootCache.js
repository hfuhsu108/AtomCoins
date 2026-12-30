// 開機快照：把最近一次的整包資料存在本機，下次開啟不等登入確認就能先畫出上次的內容。
// Firestore 自己的離線快取做不到這件事——它的佇列要等 Firebase Auth 連網確認完帳號才開始跑。
const UID_KEY = 'atomcoins-uid'
const DB_NAME = 'atomcoins-boot'
const STORE = 'snapshot'
const RECORD_KEY = 'latest'
// IndexedDB 偶有卡住不回應的情況；逾時就當作沒有快照，不能讓畫面永遠空白
const LOAD_TIMEOUT_MS = 1000

let boot = null

// localStorage 被瀏覽器停用時會 throw；退回「沒有快照」，App 照原本流程載入
export function rememberedUid() {
  try {
    return localStorage.getItem(UID_KEY)
  } catch {
    return null
  }
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withStore(mode, action) {
  const db = await openDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = action(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

// 快照必須屬於這台裝置上次登入的帳號，否則不可顯示
export function usableSnapshot(record, uid) {
  return uid && record?.uid === uid && record.data ? record : null
}

// 首次 render 前呼叫一次
export async function loadBoot() {
  const uid = rememberedUid()
  if (!uid) return
  try {
    const record = await Promise.race([
      withStore('readonly', (s) => s.get(RECORD_KEY)),
      new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS)),
    ])
    boot = usableSnapshot(record, uid)
  } catch (e) {
    console.error('[bootCache] 讀取開機快照失敗', e)
  }
}

export function getBoot() {
  return boot
}

export async function saveBoot(uid, data) {
  try {
    await withStore('readwrite', (s) => s.put({ uid, data }, RECORD_KEY))
    localStorage.setItem(UID_KEY, uid)
  } catch (e) {
    console.error('[bootCache] 寫入開機快照失敗', e)
  }
}

export async function clearBoot() {
  boot = null
  try {
    localStorage.removeItem(UID_KEY)
    await withStore('readwrite', (s) => s.delete(RECORD_KEY))
  } catch (e) {
    console.error('[bootCache] 清除開機快照失敗', e)
  }
}
