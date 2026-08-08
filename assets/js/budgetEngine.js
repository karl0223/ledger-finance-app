// ==========================================================================
// BUDGET ENGINE — traditional + zero-based budgeting
// ==========================================================================
import { getState, persist } from './storage.js';
import { uid, round2, todayISO, startOfMonth, endOfMonth, monthKey, addMonths } from './utilities.js';

export function getBudgets() { return getState().budgets; }
export function getBudget(id) { return getState().budgets.find(b => b.id === id) || null; }

export function createBudget(data) {
  const s = getState();
  const b = {
    id: uid('bud'),
    name: data.name?.trim() || data.category,
    category: data.category,
    period: data.period || 'Monthly',
    allocated: round2(Number(data.allocated) || 0),
    startDate: data.startDate || startOfMonth(),
    endDate: data.endDate || null,
    rolloverEnabled: !!data.rolloverEnabled,
    rolloverCarry: 0,
    lastRolloverMonth: null,
    createdAt: new Date().toISOString(),
  };
  s.budgets.push(b);
  persist();
  return b;
}

export function updateBudget(id, patch) {
  const b = getBudget(id);
  if (!b) return null;
  Object.assign(b, patch);
  if (patch.allocated !== undefined) b.allocated = round2(Number(patch.allocated) || 0);
  if (patch.rolloverEnabled !== undefined) b.rolloverEnabled = !!patch.rolloverEnabled;
  persist();
  return b;
}

export function deleteBudget(id) {
  const s = getState();
  s.budgets = s.budgets.filter(b => b.id !== id);
  persist();
}

function periodRange(budget) {
  const now = new Date();
  switch (budget.period) {
    case 'Weekly': {
      const d = new Date(now); const day = d.getDay();
      const start = new Date(d); start.setDate(d.getDate() - day);
      const end = new Date(start); end.setDate(start.getDate() + 6);
      return [start.toISOString().slice(0,10), end.toISOString().slice(0,10)];
    }
    case 'Biweekly': {
      const start = new Date(now); start.setDate(now.getDate() - 13);
      return [start.toISOString().slice(0,10), now.toISOString().slice(0,10)];
    }
    case '15th Cutoff': {
      const y = now.getFullYear(), m = now.getMonth();
      return [new Date(y,m,1).toISOString().slice(0,10), new Date(y,m,15).toISOString().slice(0,10)];
    }
    case '30th Cutoff': {
      const y = now.getFullYear(), m = now.getMonth();
      return [new Date(y,m,16).toISOString().slice(0,10), new Date(y,m+1,0).toISOString().slice(0,10)];
    }
    case 'Custom':
      return [budget.startDate, budget.endDate || todayISO()];
    case 'Monthly':
    default:
      return [startOfMonth(), endOfMonth()];
  }
}

export function budgetSpent(budget) {
  const s = getState();
  const [start, end] = periodRange(budget);
  return round2(s.transactions
    .filter(t => t.type === 'expense' && t.category === budget.category && t.date >= start && t.date <= end)
    .reduce((sum, t) => sum + t.amount, 0));
}

export function budgetSummary(budget) {
  const spent = budgetSpent(budget);
  const carry = (budget.rolloverEnabled && budget.period === 'Monthly') ? round2(budget.rolloverCarry || 0) : 0;
  const effectiveAllocated = round2(budget.allocated + carry);
  const remaining = round2(effectiveAllocated - spent);
  const progress = effectiveAllocated > 0 ? Math.min(100, round2((spent / effectiveAllocated) * 100)) : 0;
  const over = spent > effectiveAllocated;
  return { spent, remaining, progress, over, allocated: budget.allocated, carry, effectiveAllocated };
}

export function allBudgetSummaries() {
  return getBudgets().map(b => ({ budget: b, ...budgetSummary(b) }));
}

function categorySpendInRange(category, start, end) {
  const s = getState();
  return round2(s.transactions
    .filter(t => t.type === 'expense' && t.category === category && t.date >= start && t.date <= end)
    .reduce((sum, t) => sum + t.amount, 0));
}

function monthRangeFromKey(key) {
  const d = new Date(key + '-01T00:00:00');
  return [startOfMonth(d), endOfMonth(d)];
}

function nextMonthKey(key) {
  return monthKey(addMonths(`${key}-01`, 1));
}

/**
 * Rolls unused (or overspent) budget forward into the current month, for
 * any Monthly-period budget with rollover turned on. Meant to run once per
 * app load. If the app wasn't opened for one or more full months, this
 * walks forward through each skipped month in sequence using that month's
 * actual transaction history, so the carried amount stays accurate no
 * matter how long the gap was — it never just guesses or skips ahead.
 * Overspending carries forward as a negative amount (next month's
 * effective budget shrinks), matching standard envelope-budgeting
 * behavior, exactly the same as underspending carries forward as a surplus.
 */
export function reconcileBudgetRollovers() {
  const s = getState();
  const currentMonth = monthKey(todayISO());
  let changed = false;
  (s.budgets || []).forEach(b => {
    if (!b.rolloverEnabled || b.period !== 'Monthly') return;
    if (b.rolloverCarry === undefined) { b.rolloverCarry = 0; changed = true; }
    if (!b.lastRolloverMonth) { b.lastRolloverMonth = currentMonth; changed = true; return; }
    if (b.lastRolloverMonth >= currentMonth) return; // already reconciled through the current month
    let cursor = b.lastRolloverMonth;
    let carry = b.rolloverCarry || 0;
    while (cursor < currentMonth) {
      const [start, end] = monthRangeFromKey(cursor);
      const spent = categorySpendInRange(b.category, start, end);
      const effective = round2(b.allocated + carry);
      carry = round2(effective - spent);
      cursor = nextMonthKey(cursor);
    }
    b.rolloverCarry = carry;
    b.lastRolloverMonth = currentMonth;
    changed = true;
  });
  if (changed) persist();
}

/* ---------------- Zero-based budgeting ---------------- */
export function zeroBasedSummary(monthlyIncome) {
  const budgets = getBudgets();
  const allocated = round2(budgets.reduce((sum, b) => sum + b.allocated, 0));
  const remaining = round2(monthlyIncome - allocated);
  return { income: monthlyIncome, allocated, remaining, isBalanced: Math.abs(remaining) < 0.01 };
}
