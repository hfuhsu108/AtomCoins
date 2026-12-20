import { NavLink, useNavigate } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faHouse,
  faReceipt,
  faPlus,
  faChartPie,
  faGear,
} from '@fortawesome/free-solid-svg-icons'
import useUnseenInvoices from '../hooks/useUnseenInvoices'

const tabs = [
  { to: '/', icon: faHouse, label: '首頁' },
  { to: '/transactions', icon: faReceipt, label: '明細' },
  null,
  { to: '/reports', icon: faChartPie, label: '報表' },
  { to: '/settings', icon: faGear, label: '設定' },
]

export default function BottomNav() {
  const navigate = useNavigate()
  const hasUnseenInvoices = useUnseenInvoices().length > 0

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-50 bg-surface border-t border-line pb-[env(safe-area-inset-bottom,22px)]">
      {/* 每格等寬等高、整格可點；圖示與文字置中，手勢列不佔高度的手機上文字才不會貼著螢幕底 */}
      <div className="flex h-14">
        {tabs.map((tab, i) =>
          tab ? (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.to === '/'}
              className={({ isActive }) =>
                `flex-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                  isActive ? 'text-brand' : 'text-text-tertiary'
                }`
              }
            >
              {/* 新發票紅點（樣式同首頁鈴鐺）。外層用 flex，高度才會等於圖示本身、版面不位移 */}
              <span className="relative flex text-lg">
                <FontAwesomeIcon icon={tab.icon} />
                {tab.to === '/transactions' && hasUnseenInvoices && (
                  <span className="absolute -top-0.5 -right-1.5 w-[7px] h-[7px] bg-error rounded-full" />
                )}
              </span>
              <span>{tab.label}</span>
            </NavLink>
          ) : (
            <div key="fab" className="flex-1 flex justify-center">
              <button
                onClick={() => navigate('/add')}
                aria-label="記帳"
                className="flex items-center justify-center w-14 h-14 -translate-y-4 rounded-full bg-brand shadow-fab"
              >
                <FontAwesomeIcon icon={faPlus} className="text-white text-xl" />
              </button>
            </div>
          ),
        )}
      </div>
    </nav>
  )
}
