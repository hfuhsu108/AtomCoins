import { useEffect, useRef } from 'react'

// 系統返回手勢（Android）與 Esc 先關最上層的面板，而不是直接離開整頁。
//
// 用 CloseWatcher 而非自己塞瀏覽紀錄：塞紀錄的話，每次關面板都要再退一格，會和路由的
// navigate(-1) 互相干擾。不支援的瀏覽器維持原本行為（返回＝上一頁）。
//
// 全 App 共用一個 watcher、自己維護疊層：各面板各建一個時，「關掉後重建」的先後順序
// 會讓下層跑到上層前面。
const layers = []
let watcher = null

function sync() {
  if (layers.length > 0 && !watcher && 'CloseWatcher' in window) {
    watcher = new window.CloseWatcher()
    watcher.onclose = () => {
      watcher = null // 每個 watcher 只能用一次
      layers.at(-1)?.current()
      sync()
    }
  } else if (layers.length === 0 && watcher) {
    watcher.destroy()
    watcher = null
  }
}

export default function useBackClose(active, onClose) {
  const handler = useRef(onClose)
  useEffect(() => {
    handler.current = onClose
  })
  useEffect(() => {
    if (!active) return
    layers.push(handler)
    sync()
    return () => {
      layers.splice(layers.indexOf(handler), 1)
      sync()
    }
  }, [active])
}
