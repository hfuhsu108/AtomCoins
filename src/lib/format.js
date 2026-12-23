// 金額一律整數（元）；顯示加千分位、NT$，正負由呼叫端決定
// 負號統一用 U+2212（−）而非 hyphen，對齊設計稿排版

// 遮蔽金額時的替代字串。export 供少數無法走 format 函式的位置（圓餅中心、日曆格）共用，
// 免得各處自己寫死不同點數，同一畫面出現長短不一的遮罩。
export const MASK = '••••••'
// 窄欄位專用（日曆格、百分比欄）：6 點會撐破版面
export const MASK_SHORT = '••'

// 純數字千分位（無貨幣符號），股價等小數用 maximumFractionDigits 控制
export function formatNumber(n, maxFractionDigits = 0) {
  // 缺值/非數欄位顯示 NT$ 0 勝過 NT$ NaN
  if (!Number.isFinite(Number(n))) n = 0
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: maxFractionDigits })
}

// NT$ + 千分位，取絕對值（正負交給呼叫端上色/加號）
export function formatAmount(n, { hidden = false } = {}) {
  if (hidden) return MASK
  return 'NT$ ' + formatNumber(Math.abs(n))
}

// 縮寫（日曆格等窄空間）：≥ 10000 顯示「x.x萬」，否則千分位整數（docs/09 批次 5）
export function formatWan(n) {
  if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(1)}萬`
  return formatNumber(n)
}

// 帶正負號：收入/應收用 +，支出/應付/負餘額用 −
export function formatSigned(n, { hidden = false } = {}) {
  if (hidden) return MASK
  const sign = n < 0 ? '−' : '+'
  return sign + 'NT$ ' + formatNumber(Math.abs(n))
}

// 餘額顯示：負數帶 −，正數不帶號（帳戶餘額慣例）
export function formatBalance(n, { hidden = false } = {}) {
  if (hidden) return MASK
  return (n < 0 ? '−' : '') + 'NT$ ' + formatNumber(Math.abs(n))
}

// 信用卡已用金額。繳超過欠款時 used 為負，只取絕對值會把溢繳顯示成欠款
export function formatCardUsed(used, opt = {}) {
  return `${used < 0 && !opt.hidden ? '溢繳' : '已用'} ${formatAmount(used, opt)}`
}
