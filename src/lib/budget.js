// 分類月預算。金額存在支出大分類的 monthlyBudget 欄位：刪分類時預算跟著消失、備份也自動包含。
// 子分類不設預算，因為報表一律把子分類併入大分類統計。

export function budgetCategories(categories) {
  return categories
    .filter((c) => c.kind === 'expense' && c.parentId == null && !c.isArchived)
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

// statRows：engine.categoryStatsRange 的 rows（同一口徑，含轉帳手續費）。
// 沒有任何分類設預算時回 null。rows 依使用比例由高到低，快用完的排前面
export function budgetStatus(categories, statRows) {
  const spentOf = new Map(statRows.map((r) => [r.id, r.amount]))
  const rows = budgetCategories(categories)
    .filter((c) => c.monthlyBudget > 0)
    .map((c) => {
      const spent = spentOf.get(c.id) ?? 0
      return { id: c.id, name: c.name, icon: c.icon, budget: c.monthlyBudget, spent, left: c.monthlyBudget - spent }
    })
    .sort((a, b) => b.spent / b.budget - a.spent / a.budget)
  if (rows.length === 0) return null
  const sum = (key) => rows.reduce((s, r) => s + r[key], 0)
  return { rows, budget: sum('budget'), spent: sum('spent'), left: sum('left') }
}

// 編輯中的輸入（{ 分類id: 字串 }）與現值比對，只回傳真的有變的；清空或填 0 視為取消預算
export function budgetChanges(categories, drafts) {
  const out = []
  for (const c of budgetCategories(categories)) {
    if (!(c.id in drafts)) continue
    const next = Number(drafts[c.id]) || null
    if (next !== (c.monthlyBudget ?? null)) out.push({ id: c.id, monthlyBudget: next })
  }
  return out
}
