import { useLayoutEffect } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

// 各頁共用同一個視窗捲軸，換頁後會停在上一頁的捲動位置，故換頁時回到頂端。
// 返回（POP）不處理：瀏覽器會自己還原離開時的位置，從記帳頁回來要停在原處。
export default function ScrollToTop() {
  const { pathname } = useLocation()
  const navType = useNavigationType()

  useLayoutEffect(() => {
    if (navType !== 'POP') window.scrollTo(0, 0)
    // 只看 pathname：同一頁切分頁也會改網址，那種情況不該跳回頂端
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  return null
}
