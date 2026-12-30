import { Outlet } from 'react-router-dom'
import useMediaQuery from '../hooks/useMediaQuery'
import useDailyPriceSync from '../hooks/useDailyPriceSync'
import useDailySnapshot from '../hooks/useDailySnapshot'
import { useDataReady } from '../db/DataProvider'
import LoadingSkeleton from '../components/LoadingSkeleton'
import BottomNav from '../components/BottomNav'
import Sidebar from '../components/Sidebar'

export default function AppLayout() {
  const isDesktop = useMediaQuery('(min-width: 1024px)')
  const ready = useDataReady()
  useDailyPriceSync() // 每日開啟自動同步股價一次（全頁只掛一次）
  useDailySnapshot() // 每日淨資產快照（趨勢圖資料源，全頁只掛一次）

  return (
    <div className="min-h-screen bg-app-bg">
      {isDesktop ? <Sidebar /> : <BottomNav />}
      <main
        className={
          isDesktop
            ? 'ml-[236px] min-h-screen'
            : 'pb-24'
        }
      >
        {ready ? <Outlet /> : <LoadingSkeleton />}
      </main>
    </div>
  )
}
