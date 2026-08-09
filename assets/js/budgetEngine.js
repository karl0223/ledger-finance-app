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

function summaryFromSpent(budget, spent) {
  const carry = (budget.rolloverEnabled && budget.period === 'Monthly') ? round2(budget.rolloverCarry || 0) : 0;
  const effectiveAllocated = round2(budget.allocated + carry);
  const remaining = round2(effectiveAllocated - spent);
  const progress = effectiveAllocated > 0 ? Math.min(100, round2((spent / effectiveAllocated) * 100)) : 0;
  const over = spent > effectiveAllocated;
  return { spent, remaining, progress, over, allocated: budget.allocated, carry, effectiveAllocated };
}

export function budgetSpent(budget) {
  const s = getState();
  const [start, end] = periodRange(budget);
  return round2(s.transactions
    .filter(t => t.type === 'expense' && t.category === budget.category && t.date >= start && t.date <= end)
    .reduce((sum, t) => sum + t.amount, 0));
}

export function budgetSummary(budget) {
  return summaryFromSpent(budget, budgetSpent(budget));
}

/**
 * Same results as calling budgetSummary() on every budget, but shares the
 * transaction scan across budgets that resolve to the same period range
 * instead of each budget independently re-scanning the full transactions
 * array. This matters because every period type except "Custom" is
 * computed purely from today's date, not from anything budget-specific —
 * e.g. every "Monthly" budget resolves to the exact same [start,end]
 * regardless of its category — so in the common case (most budgets on the
 * default Monthly period) this collapses what was N full scans into 1.
 *
 * Numerically identical to the old per-budget loop: each category's spent
 * total is still the sum of that category's matching transactions in the
 * same array order, rounded once at the end — grouping by range only
 * changes how many passes it takes to get there, never what's summed.
 */
export function allBudgetSummaries() {
  const budgets = getBudgets();
  if (budgets.length === 0) return [];
  const s = getState();

  const withRange = budgets.map(b => {
    const [start, end] = periodRange(b);
    return { budget: b, key: `${start}|${end}`, start, end };
  });

  const rangeGroups = new Map(); // "start|end" -> { start, end, rawTotals: Map<category, unrounded sum> }
  withRange.forEach(({ key, start, end }) => {
    if (!rangeGroups.has(key)) rangeGroups.set(key, { start, end, rawTotals: new Map() });
  });

  rangeGroups.forEach(group => {
    for (const t of s.transactions) {
      if (t.type !== 'expense' || t.date < group.start || t.date > group.end) continue;
      group.rawTotals.set(t.category, (group.rawTotals.get(t.category) || 0) + t.amount);
    }
  });

  return withRange.map(({ budget: b, key }) => {
    const spent = round2(rangeGroups.get(key).rawTotals.get(b.category) || 0);
    return { budget: b, ...summaryFromSpent(b, spent) };
  });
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
