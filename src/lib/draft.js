// 新增記帳的草稿。離開前會先詢問，但瀏覽器的上一頁、分頁被關、App 被系統收掉都攔不到，
// 所以邊填邊存一份在這台裝置，下次開記帳頁可以接著填。只留最近一筆。
const KEY = 'atomcoins.draft'

// localStorage 在隱私模式或空間不足時會丟錯；草稿只是保險，存不了不該讓記帳壞掉
function quietly(fn) {
  try {
    return fn()
  } catch (e) {
    console.warn('草稿無法存取', e)
    return null
  }
}

export const readDraft = () => quietly(() => JSON.parse(localStorage.getItem(KEY)))
export const writeDraft = (draft) => quietly(() => localStorage.setItem(KEY, JSON.stringify(draft)))
export const clearDraft = () => quietly(() => localStorage.removeItem(KEY))
