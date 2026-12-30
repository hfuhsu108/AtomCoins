import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './lib/fontawesome'
import '@fontsource-variable/noto-sans-tc/index.css'
import './index.css'
import { loadBoot } from './lib/bootCache'
import { initTheme } from './lib/theme'
import App from './App.jsx'

// 主題須在首次 render 前套好（防閃爍 script 已先套過一次，這裡接手 system 模式的跟隨）
initTheme()

// 種子與週期性收支皆於登入後由 DataProvider 觸發（Firestore 需要 auth）。
// 先讀完開機快照再掛載：第一個畫面就是上次的數字，不會先閃一下空白資料
loadBoot().then(() => {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
