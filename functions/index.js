// AtomCoins Web Push 推播後端（Cloud Functions v2，VAPID web-push，非 FCM）。docs/09 批次 7。
//
// 三支進入點：
//   morningDigest  排程 09:00 Asia/Taipei — 情境 C 信用卡繳費、D 交割缺口、E 週期提醒、
//                  F 週期扣款預告、G 爬蟲停擺（選配）
//   eveningNudge   排程 21:00 Asia/Taipei — 情境 A「今天還沒記帳」
//   onScraperStatus Firestore trigger — 情境 B「N 張新發票待歸帳」（爬蟲寫入 newCount>0 即時推）
//   sendTestPush   callable — 設定頁「發送測試通知」，驗證全鏈路
//   invosDaily     排程 20:00 Asia/Taipei — 從發票存摺抓發票（docs/11）
//   saveInvosKey／syncInvosNow／deleteInvosKey  callable — 設定頁「發票存摺」
//
// 情境判定一律重用 shared/ 的純函式（predeploy 由 copy-shared.mjs 從 src/lib 複製，禁止手抄第二份），
// 與 App 首頁鈴鐺完全同口徑。
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { onCall, HttpsError } from 'firebase-functions/v2/https'
import { setGlobalOptions } from 'firebase-functions/v2'
import { defineSecret } from 'firebase-functions/params'
import * as logger from 'firebase-functions/logger'
import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import webpush from 'web-push'
import OpenAI from 'openai'

import {
  dueCardPayments,
  settlementShortfalls,
  dueReminders,
  dueRecurringPostings,
} from './shared/notifications.js'
import { addDays } from './shared/date.js'
import { suggestFromHistory, normalizeSplits, SPLIT_MAX_ROWS } from './shared/autoCategory.js'
import {
  IMPORT_LOOKBACK_DAYS,
  InvosError,
  KEY_PATTERN,
  createInvosClient,
  keyExpiryStage,
  shiftDate,
  syncInvoices,
} from './invos.js'

// VAPID 公鑰＝公開值，同前端 src/lib/push.js 寫死（CLAUDE.md 機密分層，同 GAS proxy 先例）。
// 換金鑰時須與 src/lib/push.js 的同名常數同步（成對產生，不配對會 403）。
// 私鑰只進 Secret Manager（下方 defineSecret），絕不寫進原始碼。
const VAPID_PUBLIC_KEY = 'BAbj7oqk3xprNUmk9kRYilYY6TFEFxcF6EK7V3HFgOsvCG7N3BetSsiNWhyuLkAwkMkX0WQ-4KSKiB3EwblZNwc'
const VAPID_PRIVATE_KEY = defineSecret('VAPID_PRIVATE_KEY')
const VAPID_SUBJECT = 'mailto:hfuhsu108@gmail.com'

// 單人自用：callable 不經過 firestore.rules，必須自己擋，否則任何 Google 帳號登入後都能
// 呼叫分類函式用掉 OpenAI 額度。只看登入 token，不需額外 IAM 權限。信箱須與 firestore.rules 的 isOwner() 一致。
const OWNER_EMAIL = 'hfuhsu108@gmail.com'

// 發票自動分類第二層用（第一層歷史比對不需金鑰）。設定方式：firebase functions:secrets:set OPENAI_API_KEY
const OPENAI_API_KEY = defineSecret('OPENAI_API_KEY')
// 分類是輕量任務，用 nano 級即可；換 model 只改這一行
const OPENAI_MODEL = 'gpt-6-luna'
// 與 src/db/seed.js 的 UNCATEGORIZED_EXPENSE_ID 同值（seed.js 有 firebase 相依，不能進 shared/）
const UNCATEGORIZED_EXPENSE_ID = 'sys-exp-uncategorized'
// 單次送 LLM 的發票上限，避免異常情況下爆量呼叫
const LLM_BATCH_CAP = 30

initializeApp()
const db = getFirestore()
// 台灣就近區域；單人用量極低，限制併發降成本
setGlobalOptions({ region: 'asia-east1', maxInstances: 3 })

// 各情境預設開關（settings.pushPrefs 缺欄時的 fallback）：前五開、爬蟲健康預設關。
const DEFAULT_PREFS = {
  daily: true,
  invoice: true,
  card: true,
  settlement: true,
  recurring: true,
}

// ── 共用工具 ────────────────────────────────────────────────

// Cloud Functions runtime 時區為 UTC；純函式的 todayStr() 會取到 UTC 日期而非台灣日期，
// 故一律用此函式明確取 Asia/Taipei 當日 'YYYY-MM-DD' 餵給 asOf，避免跨日錯位。
function taipeiToday() {
  // en-CA locale 的日期格式即 YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function fmt(n) {
  return Math.round(n).toLocaleString('en-US')
}

function userCol(uid, name) {
  return db.collection('users').doc(uid).collection(name)
}

async function readCol(uid, name) {
  const snap = await userCol(uid, name).get()
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

// 列出所有 users/{uid}（單人使用＝1 個，仍寫成通用迴圈）。users 文件多半只有 subcollection、
// 本身無欄位，故用 listDocuments()（get() 會漏掉沒有欄位的 parent doc）。
// 不另過濾擁有者：rules 已擋他人寫入，別人的路徑沒有訂閱也沒有資料，跑過去不會發送也不會呼叫 LLM。
async function listUserIds() {
  const docs = await db.collection('users').listDocuments()
  return docs.map((d) => d.id)
}

function isOwnerAuth(auth) {
  return auth?.token?.email === OWNER_EMAIL && auth.token.email_verified === true
}

function requireOwner(request, action) {
  if (!request.auth) throw new HttpsError('unauthenticated', `需登入才能${action}`)
  if (!isOwnerAuth(request.auth)) throw new HttpsError('permission-denied', '此帳號沒有使用權限')
  return request.auth.uid
}

async function getPrefs(uid) {
  const snap = await userCol(uid, 'settings').doc('singleton').get()
  const prefs = snap.exists ? (snap.data().pushPrefs ?? {}) : {}
  return { ...DEFAULT_PREFS, ...prefs }
}

// 去重紀錄：meta/pushLog 單文件 map { dedupeKey: sentAtISO }。
async function getPushLog(uid) {
  const snap = await userCol(uid, 'meta').doc('pushLog').get()
  return snap.exists ? (snap.data() ?? {}) : {}
}

// minGapHours=null → 一次性（已發過就不再發）；給數字 → 間隔滿才可再發（情境 G 3 天一次）。
function canSend(log, key, minGapHours = null) {
  const last = log[key]
  if (!last) return true
  if (minGapHours == null) return false
  return (Date.now() - Date.parse(last)) / 3.6e6 >= minGapHours
}

function configureWebpush() {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.value())
}

// 對某 uid 的所有推播訂閱發送同一則 payload。410/404＝訂閱失效 → 刪除該 doc；
// 其他錯誤記 error log（不吞），但不 rethrow，避免單一壞訂閱擋掉整批發送。
async function sendToUser(uid, payload) {
  const subs = await readCol(uid, 'pushSubscriptions')
  if (subs.length === 0) return 0
  const body = JSON.stringify(payload)
  let ok = 0
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, body)
        ok += 1
      } catch (err) {
        const code = err?.statusCode
        if (code === 404 || code === 410) {
          await userCol(uid, 'pushSubscriptions').doc(sub.id).delete()
          logger.info(`[push] 清除失效訂閱 ${uid}/${sub.id}（${code}）`)
        } else {
          logger.error(`[push] 發送失敗 ${uid}/${sub.id}`, err)
        }
      }
    }),
  )
  return ok
}

// ── 排程 A：晚間記帳提醒（21:00）────────────────────────────
export const eveningNudge = onSchedule(
  { schedule: '0 21 * * *', timeZone: 'Asia/Taipei', secrets: [VAPID_PRIVATE_KEY] },
  async () => {
    configureWebpush()
    const today = taipeiToday()
    for (const uid of await listUserIds()) {
      const prefs = await getPrefs(uid)
      if (!prefs.daily) continue
      const txns = await readCol(uid, 'transactions')
      // 當日 tradeDate 有任何交易就不打擾
      if (txns.some((t) => t.tradeDate === today)) continue
      await sendToUser(uid, {
        title: '今天還沒記帳',
        body: '花一分鐘記錄今天的收支吧',
        url: '#/add',
        tag: 'daily-nudge',
      })
    }
  },
)

// ── 排程 C+D+E+F+G：晨間彙總（09:00）───────────────────────
export const morningDigest = onSchedule(
  { schedule: '0 9 * * *', timeZone: 'Asia/Taipei', secrets: [VAPID_PRIVATE_KEY] },
  async () => {
    configureWebpush()
    const today = taipeiToday()
    for (const uid of await listUserIds()) {
      await runMorning(uid, today)
    }
  },
)

async function runMorning(uid, today) {
  const prefs = await getPrefs(uid)
  const [accounts, txns, statements, stockTxns, rules] = await Promise.all([
    readCol(uid, 'accounts'),
    readCol(uid, 'transactions'),
    readCol(uid, 'creditCardStatements'),
    readCol(uid, 'stockTransactions'),
    readCol(uid, 'recurringRules'),
  ])
  const log = await getPushLog(uid)
  const sentKeys = {} // 本次發出的去重 key → sentAtISO
  const nowIso = new Date().toISOString()

  // 每則通知彙總後逐則發送；有 dedupeKey 者先查 pushLog、發後回寫，無 key 者天然日一次不記錄。
  const queue = [] // { payload, key?, minGapHours? }

  // C 信用卡繳費：D-7 / D-1 / 逾期日各一次（dedup card|acct|periodEnd|stage）
  if (prefs.card) {
    const d7 = addDays(today, 7)
    const d1 = addDays(today, 1)
    for (const due of dueCardPayments(accounts, txns, statements, today)) {
      let stage = null
      if (due.dueDate === d7) stage = 'd7'
      else if (due.dueDate === d1) stage = 'd1'
      else if (due.overdue) stage = 'overdue'
      if (!stage) continue
      // 自動扣款期 overdue 恆為 false，只會在 D-7／D-1 提醒扣款帳戶餘額
      const debitName = due.debitAccount?.name ?? '扣繳帳戶'
      queue.push({
        key: `card|${due.account.id}|${due.periodEnd}|${stage}`,
        payload: {
          title: due.autoPay ? '信用卡自動扣款預告' : '信用卡繳費提醒',
          body: due.autoPay
            ? `${due.account.name} ${due.dueDate} 將自動扣款 NT$${fmt(due.amount)}，請確認${debitName}餘額足夠`
            : stage === 'overdue'
              ? `${due.account.name} 已逾期，應繳 NT$${fmt(due.amount)}`
              : `${due.account.name} ${due.dueDate} 到期，應繳 NT$${fmt(due.amount)}`,
          url: `#/card/${due.account.id}?period=${due.periodEnd}`,
          tag: `card-${due.account.id}-${due.periodEnd}`,
        },
      })
    }
  }

  // D 交割缺口：有缺口每日推（天然日一次，不記 pushLog）。高嚴重度。
  if (prefs.settlement) {
    for (const s of settlementShortfalls(accounts, txns, stockTxns, today)) {
      queue.push({
        payload: {
          title: '⚠ 交割款不足',
          body: `${s.bank.name} ${s.date} 交割還差 NT$${fmt(s.shortfall)}`,
          url: '#/',
          tag: `settle-${s.bank.id}-${s.date}`,
        },
      })
    }
  }

  // E 週期提醒待確認：合併成一則（天然日一次）
  if (prefs.recurring) {
    const reminders = dueReminders(rules, today)
    if (reminders.length > 0) {
      const first = reminders[0].payload?.note ?? '週期項目'
      queue.push({
        payload: {
          title: '週期提醒待確認',
          body:
            reminders.length === 1
              ? `「${first}」待確認記帳`
              : `「${first}」等 ${reminders.length} 筆週期提醒待確認`,
          url: '#/',
          tag: 'due-reminders',
        },
      })
    }
    // F 週期自動扣款預告：明天入帳（dedup recur|ruleId|nextDate）
    for (const r of dueRecurringPostings(rules, today)) {
      const note = r.payload?.note ?? '週期項目'
      const amt = r.payload?.amount
      queue.push({
        key: `recur|${r.id}|${r.nextDate}`,
        payload: {
          title: '明天將自動入帳',
          body: amt != null ? `明天自動記一筆「${note}」NT$${fmt(amt)}` : `明天將自動入帳「${note}」`,
          url: '#/',
          tag: `recur-${r.id}`,
        },
      })
    }
  }


  // G 發票存摺金鑰到期：14 天前、3 天前、過期各一次。key 帶到期日，換新金鑰後自然重新計算
  if (prefs.invoice) {
    const invos = (await invosStatusRef(uid).get()).data()
    const stage = invos?.configured ? keyExpiryStage(invos.expiresAt, today) : null
    if (stage) {
      queue.push({
        key: `invos|${invos.expiresAt}|${stage}`,
        payload: {
          title: stage === 'expired' ? '發票存摺金鑰已到期' : '發票存摺金鑰快到期',
          body:
            stage === 'expired'
              ? '發票已停止同步，請到 App 產生新金鑰並更新'
              : `${invos.expiresAt} 到期，請到發票存摺產生新金鑰並更新`,
          url: INVOS_SETTINGS_URL,
          tag: 'invos-key',
        },
      })
    }
  }

  // 逐則發送（套去重）
  for (const item of queue) {
    if (item.key && !canSend(log, item.key, item.minGapHours ?? null)) continue
    await sendToUser(uid, item.payload)
    if (item.key) sentKeys[item.key] = nowIso
  }

  if (Object.keys(sentKeys).length > 0) {
    await userCol(uid, 'meta').doc('pushLog').set(sentKeys, { merge: true })
  }
}

// ── 情境 B：新發票待歸帳（Firestore trigger）──────────────
// 爬蟲每次同步都完整覆寫 scraperStatus；本次 newCount>0 即代表有全新入匣發票 → 即時推。
// 以「每次寫入」為去重基準（爬蟲日一次跑），不另記 pushLog。
export const onScraperStatus = onDocumentWritten(
  { document: 'users/{uid}/meta/scraperStatus', secrets: [VAPID_PRIVATE_KEY, OPENAI_API_KEY] },
  async (event) => {
    const after = event.data?.after?.data()
    if (!after) return // 刪除事件，忽略
    const newCount = after.newCount ?? 0
    if (newCount <= 0) return
    await classifyAfterSync(event.params.uid)
    await pushNewInvoices(event.params.uid, newCount)
  },
)

// 爬蟲與發票存摺兩個來源共用：失敗只記 log，不影響同步結果與推播。
// rounds：一輪最多送 LLM_BATCH_CAP 張，第一次補品名會超過，發票存摺那邊多跑幾輪消化完
async function classifyAfterSync(uid, rounds = 1) {
  try {
    for (let i = 0; i < rounds; i += 1) {
      const r = await classifyInbox(uid)
      logger.info(`[autoCategory] ${uid}：歷史 ${r.history} 筆、AI ${r.ai} 筆、待下輪 ${r.pending} 筆`)
      // 沒有進展就停，避免同一批答不出來的發票反覆計費
      if (r.pending === 0 || r.ai + r.history === 0) break
    }
  } catch (err) {
    logger.error('[autoCategory] 同步後自動分類失敗', err)
  }
}

async function pushNewInvoices(uid, newCount) {
  const prefs = await getPrefs(uid)
  if (!prefs.invoice) return
  configureWebpush()
  await sendToUser(uid, {
    title: '新發票待歸帳',
    body: `同步到 ${newCount} 張新發票，點此歸帳`,
    url: '#/transactions?tab=invoice',
    tag: 'new-invoices',
  })
}

// ── 發票存摺同步（docs/11）────────────────────────────────
// 金鑰放 serverSecrets/{uid}：不在 users/{uid} 底下，firestore.rules 沒有放行就是一律拒絕，
// 前端（含擁有者本人）讀不回來；也因此不會進備份匯出。金鑰絕不寫進 log 或回傳給前端。
// 狀態放 users/{uid}/meta/invosStatus 供設定頁與發票匣顯示，與爬蟲的 scraperStatus 分開，並行時才不互相蓋掉。
const INVOS_SETTINGS_URL = '#/settings?section=invos'
const INVOS_CLASSIFY_ROUNDS = 4

function invosSecretRef(uid) {
  return db.collection('serverSecrets').doc(uid)
}

function invosStatusRef(uid) {
  return userCol(uid, 'meta').doc('invosStatus')
}

// 回同步結果，或 null（沒設定金鑰）。失敗會把原因寫進狀態再往外拋。
async function runInvosSync(uid) {
  const secret = (await invosSecretRef(uid).get()).data()
  if (!secret?.key) return null
  const nowIso = new Date().toISOString()
  try {
    const result = await syncInvoices({
      db,
      uid,
      client: createInvosClient(secret.key),
      today: taipeiToday(),
      importFrom: secret.importFrom,
      nowIso,
    })
    await invosStatusRef(uid).set(
      { ok: true, error: null, errorCode: null, lastRunAt: nowIso, lastOkAt: nowIso, ...result },
      { merge: true },
    )
    logger.info(`[invos] ${uid} 同步完成`, result)
    return result
  } catch (err) {
    const known = err instanceof InvosError
    await invosStatusRef(uid).set(
      {
        ok: false,
        error: known ? err.message : '同步時發生錯誤，稍後會再試',
        errorCode: known ? err.code : 'internal',
        lastRunAt: nowIso,
      },
      { merge: true },
    )
    throw err
  }
}

export const invosDaily = onSchedule(
  {
    schedule: '0 20 * * *',
    timeZone: 'Asia/Taipei',
    secrets: [VAPID_PRIVATE_KEY, OPENAI_API_KEY],
    timeoutSeconds: 300,
  },
  async () => {
    for (const uid of await listUserIds()) {
      try {
        const r = await runInvosSync(uid)
        if (!r) continue
        if (r.created + r.reclassify > 0) await classifyAfterSync(uid, INVOS_CLASSIFY_ROUNDS)
        if (r.created > 0) await pushNewInvoices(uid, r.created)
      } catch (err) {
        logger.error(`[invos] ${uid} 排程同步失敗`, err)
        if (err instanceof InvosError && err.code === 'auth') await pushInvosKeyInvalid(uid)
      }
    }
  },
)

// 金鑰失效（到期日填錯或在 App 裡刪掉）要主動講，否則只會默默停止同步；3 天提醒一次
async function pushInvosKeyInvalid(uid) {
  const prefs = await getPrefs(uid)
  const key = 'invos|invalid'
  if (!prefs.invoice || !canSend(await getPushLog(uid), key, 72)) return
  configureWebpush()
  await sendToUser(uid, {
    title: '發票存摺金鑰失效',
    body: '發票已停止同步，請到設定更新金鑰',
    url: INVOS_SETTINGS_URL,
    tag: 'invos-key',
  })
  await userCol(uid, 'meta').doc('pushLog').set({ [key]: new Date().toISOString() }, { merge: true })
}

function invosHttpsError(err, fallback) {
  if (err instanceof InvosError) {
    return new HttpsError(err.code === 'auth' ? 'failed-precondition' : 'unavailable', err.message)
  }
  logger.error(`[invos] ${fallback}`, err)
  return new HttpsError('internal', fallback)
}

// 先向發票存摺驗證，通過才存；驗證失敗時原本能用的金鑰維持不動
export const saveInvosKey = onCall({ timeoutSeconds: 120 }, async (request) => {
  const uid = requireOwner(request, '設定發票存摺')
  const key = typeof request.data?.key === 'string' ? request.data.key.trim() : ''
  const expiresAt = request.data?.expiresAt
  const today = taipeiToday()
  if (!KEY_PATTERN.test(key)) throw new HttpsError('invalid-argument', '金鑰格式不對，應為 inv_ 開頭的一整串')
  if (!DATE_RE.test(expiresAt ?? '') || expiresAt < today) {
    throw new HttpsError('invalid-argument', '到期日不能早於今天')
  }
  try {
    await createInvosClient(key).verify()
    const nowIso = new Date().toISOString()
    const old = (await invosSecretRef(uid).get()).data()
    const batch = db.batch()
    // 換金鑰時沿用最初的起始日，停用期間的發票才補得回來
    batch.set(invosSecretRef(uid), {
      key,
      importFrom: old?.importFrom ?? shiftDate(today, -IMPORT_LOOKBACK_DAYS),
      savedAt: nowIso,
    })
    batch.set(
      invosStatusRef(uid),
      { configured: true, expiresAt, savedAt: nowIso, ok: true, error: null, errorCode: null },
      { merge: true },
    )
    await batch.commit()
    return { ok: true }
  } catch (err) {
    throw invosHttpsError(err, '儲存金鑰失敗')
  }
})

export const syncInvosNow = onCall(
  { secrets: [OPENAI_API_KEY], timeoutSeconds: 300 },
  async (request) => {
    const uid = requireOwner(request, '同步發票')
    let r
    try {
      r = await runInvosSync(uid)
    } catch (err) {
      throw invosHttpsError(err, '同步時發生錯誤')
    }
    if (!r) throw new HttpsError('failed-precondition', '尚未設定發票存摺金鑰')
    // 使用者正看著畫面，不另外推播
    if (r.created + r.reclassify > 0) await classifyAfterSync(uid, INVOS_CLASSIFY_ROUNDS)
    return r
  },
)

export const deleteInvosKey = onCall(async (request) => {
  const uid = requireOwner(request, '移除金鑰')
  const batch = db.batch()
  batch.delete(invosSecretRef(uid))
  batch.delete(invosStatusRef(uid))
  await batch.commit()
  return { ok: true }
})

// ── 測試推播（callable）：設定頁「發送測試通知」按鈕呼叫 ────
export const sendTestPush = onCall(
  { secrets: [VAPID_PRIVATE_KEY] },
  async (request) => {
    const uid = requireOwner(request, '發送測試通知')
    const subs = await readCol(uid, 'pushSubscriptions')
    if (subs.length === 0) {
      throw new HttpsError('failed-precondition', '這個裝置尚未訂閱推播')
    }
    configureWebpush()
    const ok = await sendToUser(uid, {
      title: '測試通知 ✓',
      body: '推播全鏈路正常，提醒到期時你會在這裡收到通知',
      url: '#/',
      tag: 'test-push',
    })
    return { sent: ok }
  },
)

// ── 發票自動分類：歷史比對（免費）→ 沒命中才問 LLM ──────────
//
// 建議寫進獨立的 invoiceSuggestions collection，不寫回 invoice 文件——爬蟲的
// firestore_upload.py 對 status='inbox' 的發票是整份覆寫（set 無 merge），
// 任何掛在 invoice 上的欄位隔天同步就會被洗掉。（2026-12-19 起爬蟲改為只補缺漏，獨立存放仍沿用。）

// strict 模式要求每層都有 additionalProperties:false，且每個 property 都列進 required
const SUGGESTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['invoiceId', 'splits', 'confidence'],
        properties: {
          invoiceId: { type: 'string' },
          // 品項明顯分屬不同分類時可回多列；無法明確分群就回單列
          splits: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['categoryId', 'amount'],
              properties: {
                categoryId: { type: 'string' },
                amount: { type: 'integer' },
              },
            },
          },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
      },
    },
  },
}

// 送進 prompt 的品項數上限。單張發票品項通常遠少於此，設上限只為擋異常資料
const MAX_ITEMS = 20

// 分類樹攤平成「id | 母·子」，讓模型只能從既有 id 挑
function categoryLines(categories) {
  const byId = new Map(categories.map((c) => [c.id, c]))
  return categories
    .filter((c) => c.kind === 'expense' && !c.isArchived)
    .map((c) => {
      const parent = c.parentId ? byId.get(c.parentId) : null
      return `${c.id} | ${parent ? `${parent.name}·${c.name}` : c.name}`
    })
}

// 品項帶上數量與金額——「衛生紙 =265」才有辦法讓模型把它拆成獨立一列，只給名稱做不到。
// hint 是該商家分歧的歷史分布（不分歧的發票根本不會走到 LLM），用分類名稱讓模型好讀。
function invoiceLine(inv, hint, catName) {
  const items = (inv.lineItems ?? [])
    .slice(0, MAX_ITEMS)
    .map((it) => {
      if (!it.name) return null
      const qty = it.qty > 1 ? ` ×${it.qty}` : ''
      const amount = Number.isFinite(it.amount) ? ` =${it.amount}` : ''
      return `${it.name}${qty}${amount}`
    })
    .filter(Boolean)
    .join('、')
  const history = hint?.top?.length
    ? ` | 此商家歷史分類：${hint.top.map((t) => `${catName(t.categoryId)} ${t.count} 次`).join('、')}`
    : ''
  return `${inv.id} | 商家：${inv.merchant ?? '（未知）'} | 金額：${inv.totalAmount ?? 0} | 品項：${items || '（無明細）'}${history}`
}

// targets: [{ inv, hint }]，hint 可為 null（全新商家）
async function askLlm(targets, categories) {
  const openai = new OpenAI({ apiKey: OPENAI_API_KEY.value() })
  const nameById = new Map(categories.map((c) => [c.id, c.name]))
  const catName = (id) => nameById.get(id) ?? id
  const prompt = [
    '可用分類（格式：id | 名稱），categoryId 只能從這份清單挑：',
    ...categoryLines(categories),
    '',
    '待分類發票（格式：id | 商家 | 金額 | 品項 | 此商家歷史分類）：',
    ...targets.map((t) => invoiceLine(t.inv, t.hint, catName)),
  ].join('\n')

  const completion = await openai.chat.completions.create({
    model: OPENAI_MODEL,
    messages: [
      {
        role: 'system',
        content:
          '你是台灣個人記帳的分類助理。依商家名稱與發票品項，為每張發票從使用者的分類清單挑分類。' +
          '每張發票都要回一筆；categoryId 必須原樣取自清單中出現過的 id，不可自創。判斷把握不大時 confidence 給 low。\n' +
          'splits 預設只回一列，amount 等於發票金額。只有當品項明顯分屬不同分類、且每一群的金額都達到「發票金額的 15% 以上且至少 50 元」時，' +
          `才拆成多列（最多 ${SPLIT_MAX_ROWS} 列），各列 amount 由該群品項金額加總、合計必須等於發票金額。\n` +
          '有附「此商家歷史分類」代表這家店過去被記成多種分類，請以本張發票的實際品項為準判斷，歷史只是參考。',
      },
      { role: 'user', content: prompt },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'invoice_categories', strict: true, schema: SUGGESTION_SCHEMA },
    },
  })

  const raw = completion.choices?.[0]?.message?.content
  if (!raw) return []
  return JSON.parse(raw).results ?? []
}

// 對某 uid 的未歸帳發票補建議。已有建議的略過，故重跑不會重複付費。
async function classifyInbox(uid) {
  const [invoices, categories, transactions, aliases, existing] = await Promise.all([
    readCol(uid, 'invoices'),
    readCol(uid, 'categories'),
    readCol(uid, 'transactions'),
    readCol(uid, 'merchantAliases'),
    readCol(uid, 'invoiceSuggestions'),
  ])

  const done = new Set(existing.map((s) => s.id))
  const inbox = invoices.filter((i) => i.status === 'inbox' && !done.has(i.id))
  if (inbox.length === 0) return { history: 0, ai: 0, pending: 0 }

  // 模型／歷史都可能給出已被刪掉的分類 id，寫入前一律驗證存在
  const validIds = new Set(categories.filter((c) => c.kind === 'expense').map((c) => c.id))
  const batch = db.batch()
  const now = new Date().toISOString()
  // categoryId 是 splits[0]（金額最大那列）的複本：既有讀取端與既有資料同形，免遷移
  const write = (inv, splits, source, confidence, model = null) => {
    batch.set(userCol(uid, 'invoiceSuggestions').doc(inv.id), {
      id: inv.id,
      invoiceId: inv.id,
      categoryId: splits[0].categoryId,
      splits,
      source,
      confidence,
      ...(model ? { model } : {}),
      createdAt: now,
    })
  }

  let history = 0
  const needLlm = []
  for (const inv of inbox) {
    const hit = suggestFromHistory(inv, {
      transactions,
      invoices,
      aliases,
      excludeIds: [UNCATEGORIZED_EXPENSE_ID],
    })
    // 歷史夠篤定才直接採用。全聯這種歷史分散的（hit.dispersed）降級送 LLM——
    // 它看得到品項與金額，才有機會判對，甚至建議拆帳。
    if (hit && validIds.has(hit.categoryId) && !hit.dispersed) {
      write(inv, [{ categoryId: hit.categoryId, amount: inv.totalAmount ?? 0 }], 'history', hit.confidence)
      history += 1
    } else {
      // hint 只在分類仍存在時保留——它會被當成 LLM 漏回時的退路寫進建議
      needLlm.push({ inv, hint: hit?.dispersed && validIds.has(hit.categoryId) ? hit : null })
    }
  }

  let ai = 0
  const targets = needLlm.slice(0, LLM_BATCH_CAP)
  if (targets.length > 0) {
    const byId = new Map(targets.map((t) => [t.inv.id, t.inv]))
    const answered = new Set()
    for (const r of await askLlm(targets, categories)) {
      const inv = byId.get(r.invoiceId)
      if (!inv) continue
      const splits = normalizeSplits(r.splits, inv.totalAmount ?? 0, validIds)
      if (!splits) continue
      write(inv, splits, 'ai', r.confidence, OPENAI_MODEL)
      answered.add(inv.id)
      ai += 1
    }
    // 模型漏回或回了不合格的內容時，有歷史的就退回歷史建議——分歧商家的低信心建議
    // 仍勝過完全沒有建議（confidence 已如實反映佔比，不會假裝很篤定）。
    for (const t of targets) {
      if (answered.has(t.inv.id) || !t.hint) continue
      write(t.inv, [{ categoryId: t.hint.categoryId, amount: t.inv.totalAmount ?? 0 }], 'history', t.hint.confidence)
      history += 1
    }
  }

  await batch.commit()
  return { history, ai, pending: needLlm.length - targets.length }
}

// 設定頁／發票匣的「重新分析未歸帳發票」按鈕
export const suggestInvoiceCategories = onCall(
  { secrets: [OPENAI_API_KEY] },
  async (request) => {
    const uid = requireOwner(request, '分析發票')
    try {
      return await classifyInbox(uid)
    } catch (err) {
      logger.error('[autoCategory] 手動分析失敗', err)
      throw new HttpsError('internal', err?.message ?? '分析失敗')
    }
  },
)

// ── 信用卡自動對帳：銀行 App 截圖 → 逐筆明細（docs/10 R2）──────────────
// 截圖只在這次請求中傳遞，不落地（docs/10 D7）。讀表格比分類吃重，nano 不夠準，另用 mini。
const OPENAI_VISION_MODEL = 'gpt-6.1-terra'
// 前端把長截圖切段（src/lib/imageCompress.js），一張長截圖可能變 3–4 段
const MAX_STATEMENT_IMAGES = 12
// 前端已壓到寬 1200px、每段高 ≤ 2000px 的 JPEG（約 200–400 KB）；這裡只擋異常大圖，callable 請求上限 10 MB
const MAX_IMAGE_BASE64 = 2_500_000

const STATEMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['txDate', 'postDate', 'amount', 'desc'],
        properties: {
          txDate: { type: 'string' },
          postDate: { type: ['string', 'null'] },
          amount: { type: 'integer' },
          desc: { type: 'string' },
        },
      },
    },
  },
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const extractCardStatement = onCall(
  { secrets: [OPENAI_API_KEY], timeoutSeconds: 120, memory: '512MiB' },
  async (request) => {
    requireOwner(request, '辨識帳單')
    const { images, periodStart, periodEnd } = request.data ?? {}
    if (!Array.isArray(images) || images.length === 0) {
      throw new HttpsError('invalid-argument', '沒有收到截圖')
    }
    if (images.length > MAX_STATEMENT_IMAGES) {
      throw new HttpsError('invalid-argument', `一次最多 ${MAX_STATEMENT_IMAGES} 張截圖`)
    }
    if (images.some((s) => typeof s !== 'string' || s.length > MAX_IMAGE_BASE64)) {
      throw new HttpsError('invalid-argument', '截圖格式不對或檔案太大')
    }
    if (!DATE_RE.test(periodStart ?? '') || !DATE_RE.test(periodEnd ?? '')) {
      throw new HttpsError('invalid-argument', '缺少帳單期間')
    }

    try {
      const openai = new OpenAI({ apiKey: OPENAI_API_KEY.value() })
      const completion = await openai.chat.completions.create({
        model: OPENAI_VISION_MODEL,
        reasoning_effort: 'low',
        messages: [
          {
            role: 'system',
            content:
              '你在讀台灣信用卡的帳單明細截圖（可能是多張連續捲動的畫面，會有重疊）。' +
              '逐筆列出每一筆消費與退款，重疊重複出現的同一筆只列一次。\n' +
              '- txDate：消費日；postDate：入帳日，畫面沒有就給 null。一律 YYYY-MM-DD。' +
              `畫面只寫月/日時，年份依帳單期間 ${periodStart} ～ ${periodEnd} 推斷（跨年要正確）。\n` +
              '- amount：新台幣整數金額，消費為正、退款或折抵為負；外幣消費取折合新台幣的金額。\n' +
              '- desc：畫面上的商店／說明原文。\n' +
              '- 不要列：繳款、自動扣繳、上期應繳／上期餘額、本期應繳總額、最低應繳、小計等彙總列。' +
              '年費、利息、手續費、國外交易手續費要列。\n' +
              '- 看不清楚的數字不要猜，寧可漏列。',
          },
          {
            role: 'user',
            content: images.map((b64) => ({
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${b64}`, detail: 'high' },
            })),
          },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'card_statement', strict: true, schema: STATEMENT_SCHEMA },
        },
      })
      const raw = completion.choices?.[0]?.message?.content
      if (!raw) throw new Error('模型沒有回應內容')
      // 格式不合的列直接丟：寧可讓它落到「只有 App 有」由使用者自己看，也不要拿壞資料去配對
      const lines = (JSON.parse(raw).lines ?? []).filter(
        (l) => DATE_RE.test(l.txDate) && Number.isInteger(l.amount) && l.amount !== 0,
      )
      return { lines: lines.map((l) => ({ ...l, postDate: DATE_RE.test(l.postDate ?? '') ? l.postDate : null })) }
    } catch (err) {
      logger.error('[reconcile] 截圖辨識失敗', err)
      throw new HttpsError('internal', err?.message ?? '辨識失敗')
    }
  },
)
