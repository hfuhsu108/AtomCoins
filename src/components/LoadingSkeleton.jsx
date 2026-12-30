// 資料還沒到之前的佔位：空資料算出來的 0 元會被誤認成真的餘額，所以整頁先不顯示數字
export default function LoadingSkeleton() {
  return (
    <div role="status" aria-label="載入中" className="px-4 pt-4 lg:px-7 lg:pt-6 max-w-3xl mx-auto flex flex-col gap-3">
      <div className="h-[38px] w-24 rounded-chip bg-line-light" />
      {['h-[120px]', 'h-[150px]', 'h-[280px]'].map((h) => (
        <div key={h} className={`${h} rounded-card bg-surface border border-line p-4`}>
          <div className="h-3.5 w-20 rounded-chip bg-line-light" />
          <div className="h-7 w-40 rounded-chip bg-line-light mt-3" />
        </div>
      ))}
    </div>
  )
}
