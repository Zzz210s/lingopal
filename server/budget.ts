/** Daily spend budget helpers (pure, no dependencies). */

/** dailyBudgetUsd <= 0 means unlimited. */
export function isBudgetExceeded(todayCostUsd: number, dailyBudgetUsd: number): boolean {
  return dailyBudgetUsd > 0 && todayCostUsd >= dailyBudgetUsd;
}

export function budgetMessage(todayCostUsd: number, dailyBudgetUsd: number): string {
  const today = Number.isFinite(todayCostUsd) ? todayCostUsd : 0;
  const budget = Number.isFinite(dailyBudgetUsd) ? dailyBudgetUsd : 0;
  return `今日已花费 $${today.toFixed(2)}，已达到每日预算上限 $${budget.toFixed(2)}。请明天再试，或在设置中提高每日预算。`;
}
