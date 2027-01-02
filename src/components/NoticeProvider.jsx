import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCheck, faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { settle } from '../hooks/useAsyncAction'
import { loginExpired } from '../lib/firebase'

export const NOTICE_MS = 6000

const NoticeContext = createContext(() => {})

// 儲存後的短暫提示。放在全站層級：記帳表單存完就關掉了，提示要留在返回後的那一頁。
export function NoticeProvider({ children }) {
  const [notice, setNotice] = useState(null) // { text, undo }
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  const show = useCallback((text, undo = null) => {
    clearTimeout(timer.current)
    setNotice({ text, undo })
    timer.current = setTimeout(() => setNotice(null), NOTICE_MS)
  }, [])

  useEffect(() => {
    if (loginExpired) show('登入已失效，剛記的帳可能沒存到')
  }, [show])

  const handleUndo = async () => {
    const { undo } = notice
    clearTimeout(timer.current)
    setNotice(null)
    try {
      await settle(undo())
      show('已復原')
    } catch (e) {
      show(`復原失敗：${e?.message ?? '請再試一次'}`)
    }
  }

  return (
    <NoticeContext.Provider value={show}>
      {children}
      {notice && (
        <div
          role="status"
          className="fixed z-[45] left-4 right-4 bottom-28 lg:bottom-6 mx-auto max-w-[400px] flex items-center gap-2 pl-4 pr-1.5 min-h-[48px] bg-surface border border-line rounded-card shadow-sheet text-[14px]"
        >
          <span className="flex-1 min-w-0 truncate py-2">
            {notice.undo && <FontAwesomeIcon icon={faCheck} className="text-success text-xs mr-2" />}
            {notice.text}
          </span>
          {notice.undo && (
            <button
              onClick={handleUndo}
              className="flex-none flex items-center gap-1.5 h-11 px-3 text-brand font-semibold"
            >
              <FontAwesomeIcon icon={faRotateLeft} className="text-xs" /> 復原
            </button>
          )}
        </div>
      )}
    </NoticeContext.Provider>
  )
}

export function useNotice() {
  return useContext(NoticeContext)
}
