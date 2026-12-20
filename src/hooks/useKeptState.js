import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

// 記帳頁與卡片頁在 AppLayout 之外，從明細頁點進去再返回時明細頁會整個重建，
// 月份、搜尋條件、日曆檢視全部歸零。這裡把值存在記憶體，返回「同一筆瀏覽紀錄」時還原。
//
// 以 location.key 認瀏覽紀錄：返回鍵回來的 key 相同 → 還原；從底部頁籤重新點進來是新的 key
// → 用預設值，不會莫名其妙停在上次的搜尋結果。只留最近一筆，重新整理即清空。
const slot = { key: null, values: new Map() }

// 同 useState，但返回本頁時保留上次的值。name 在同一頁內不可重複。
export default function useKeptState(name, initial) {
  const { key } = useLocation()
  const [value, setValue] = useState(() => {
    if (slot.key === key && slot.values.has(name)) return slot.values.get(name)
    return typeof initial === 'function' ? initial() : initial
  })

  useEffect(() => {
    // 頁面還開著但網址換了（例：切分頁寫回 URL）：各個值的 effect 都會重跑，用新 key 重存一份
    if (slot.key !== key) {
      slot.key = key
      slot.values = new Map()
    }
    slot.values.set(name, value)
  }, [key, name, value])

  return [value, setValue]
}

// 使用者主動關掉某個面板時呼叫，否則在同一頁再打開會冒出上次的內容
export function dropKeptState(prefix) {
  for (const name of [...slot.values.keys()]) {
    if (name.startsWith(prefix)) slot.values.delete(name)
  }
}
