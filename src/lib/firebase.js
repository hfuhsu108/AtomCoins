// Firebase 初始化（docs/07 §2、§3）。web config 屬公開值、刻意寫死於原始碼——
// 防線在 Firestore security rules（firestore.rules），同 GAS 股價 proxy URL 寫死之先例。
// 真機密（service account JSON 等）一律不進 repo，見 docs/07 §3 分層表。
import { initializeApp } from 'firebase/app'
import {
  getAuth, initializeAuth, onAuthStateChanged,
  indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence,
  browserPopupRedirectResolver, GoogleAuthProvider, signInWithPopup, signOut,
} from 'firebase/auth'
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore'
import { getFunctions } from 'firebase/functions'
import { rememberedUid } from './bootCache'

const firebaseConfig = {
  apiKey: 'AIzaSyC1Y7fbkvZtHylQ6wT_tmE34eIbiNNVgI8',
  authDomain: 'project-f5f328a9-c43d-4887-bd3.firebaseapp.com',
  projectId: 'project-f5f328a9-c43d-4887-bd3',
  storageBucket: 'project-f5f328a9-c43d-4887-bd3.firebasestorage.app',
  messagingSenderId: '881497798441',
  appId: '1:881497798441:web:91729b593f082ddd692938',
  measurementId: 'G-K53BQP02J5',
}

export const app = initializeApp(firebaseConfig)

// getAuth 在手機上會先載入 Google 登入元件，才肯回報「已登入」，每次開啟都白等。
// 上次登入過的裝置改用不含該元件的初始化（persistence 順序同 getAuth，沿用既有登入）。
// 沒登入過的仍走 getAuth：元件要先載好，按下登入時彈窗才不會被手機瀏覽器擋掉。
export const quickAuth = !!rememberedUid()
export const auth = quickAuth
  ? initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
    })
  : getAuth(app)

// 登入失效時 DataProvider 會重新整理頁面，提示只能留到重整後再顯示。
// sessionStorage 被停用時會 throw；少一則提示不該讓 App 開不起來
const EXPIRED_KEY = 'atomcoins-login-expired'
function takeLoginExpired() {
  try {
    const expired = sessionStorage.getItem(EXPIRED_KEY) !== null
    sessionStorage.removeItem(EXPIRED_KEY)
    return expired
  } catch (e) {
    console.error('[firebase] 讀取登入失效記號失敗', e)
    return false
  }
}
function markLoginExpired() {
  try {
    sessionStorage.setItem(EXPIRED_KEY, '1')
  } catch (e) {
    console.error('[firebase] 寫入登入失效記號失敗', e)
  }
}

// 這次開啟是不是「登入失效而重新整理」來的
export const loginExpired = takeLoginExpired()

let authSettled = false
onAuthStateChanged(auth, (user) => {
  // 上次登入過、這次第一個回報卻是未登入＝登入已失效；之後才變成未登入的是使用者自己登出
  if (!authSettled && !user && quickAuth) markLoginExpired()
  authSettled = true
})

// 登入確認完成前先用上次的帳號：Firestore 會把讀寫排隊到確認完才執行，
// 所以畫面一出來就能存檔，不會因為「還沒確認」而報錯。
// 代價是登入其實已失效時，這段時間記的帳存不進去，靠上面的 loginExpired 告知使用者。
export function currentUid() {
  return auth.currentUser?.uid ?? (authSettled ? null : rememberedUid())
}

// persistentLocalCache：離線可讀寫、復網自動同步；multipleTab 讓多分頁共用快取（docs/07 §2-4）
export const firestore = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
})

// Cloud Functions（批次 7 Web Push 的 callable）；region 對齊 functions 部署的 asia-east1
export const functions = getFunctions(app, 'asia-east1')

const googleProvider = new GoogleAuthProvider()

export function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider, browserPopupRedirectResolver)
}

export function signOutUser() {
  return signOut(auth)
}
