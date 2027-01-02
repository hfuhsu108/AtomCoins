import { useLayoutEffect } from 'react'

// 面板開著時鎖住背後頁面的捲動，否則手指在面板或遮罩上滑動，清單會跟著跑掉。
// 面板可以疊面板（預覽 → 確認框），所以用計數：最後一個關掉才解鎖。
let count = 0

export default function useScrollLock(active) {
  useLayoutEffect(() => {
    if (!active) return
    const root = document.documentElement
    if (count++ === 0) {
      // 桌面的捲軸佔寬度，鎖住時要留著那塊空間，畫面才不會左右跳
      if (window.innerWidth > root.clientWidth) root.style.scrollbarGutter = 'stable'
      root.style.overflow = 'hidden'
    }
    return () => {
      if (--count > 0) return
      root.style.overflow = ''
      root.style.scrollbarGutter = ''
    }
  }, [active])
}
