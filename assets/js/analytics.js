// ==========================================================================
// ANALYTICS — aggregation helpers feeding charts.js and reportEngine.js
// ==========================================================================
import { getState } from './storage.js';
import { round2, monthKey, monthLabel, addMonths, todayISO, categoryMeta } from './utilities.js';
import { getWallets, netWorth } from './walletEngine.js';
import { allBudgetSummaries } from './budgetEngine.js';

/** Computes the handful of values that multiple Dashboard sections each
 *  independently recomputed on every render — current-month transactions,
 *  the full budget summary list, and the 6mo/3mo net-worth forecast — once,
 *  so the Dashboard render can pass this through to dashboardTotals(),
 *  financialHealthScore(), the budget progress card, and the net-worth
 *  chart instead of triggering 3 separate allBudgetSummaries() calls, 2
 *  separate current-month transaction scans, and 2 separate
 *  forecastNetWorth() calls per visit. Nothing here changes any formula —
 *  it's the exact same function calls, just made once and shared. Only
 *  used by the Dashboard route (see app.js); every consumer still works
 *  standalone with no context, computing its own inputs exactly as before. */
export function buildDashboardContext() {
  const s = getState();
  const monthTxns = s.transactions.filter(t => t.date.startsWith(monthKey(todayISO())));
  const budgetSummaries = allBudgetSummaries();
  const forecast = forecastNetWorth(6, 3);
  return { monthTxns, budgetSummaries, forecast };
}

export function expenseByCategory({ from = null, to = null } = {}) {
  const s = getState();
  let txns = s.transactions.filter(t => t.type === 'expense');
  if (from) txns = txns.filter(t => t.date >= from);
  if (to) txns = txns.filter(t => t.date <= to);
  const map = {};
  txns.forEach(t => {
    const cat = t.category || 'Others';
    map[cat] = round2((map[cat] || 0) + t.amount);
  });
  return Object.entries(map)
    .map(([category, amount]) => ({ category, amount, meta: categoryMeta(s.categories, category) }))
    .sort((a, b) => b.amount - a.amount);
}

export function tagBreakdown({ from = null, to = null } = {}) {
  const s = getState();
  let txns = s.transactions.filter(t => t.type === 'expense' && (t.tags || []).length);
  if (from) txns = txns.filter(t => t.date >= from);
  if (to) txns = txns.filter(t => t.date <= to);
  const map = {};
  txns.forEach(t => {
    t.tags.forEach(tag => { map[tag] = round2((map[tag] || 0) + t.amount); });
  });
  return Object.entries(map)
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);
}

export function incomeBySource({ from = null, to = null } = {}) {
  const s = getState();
  let txns = s.transactions.filter(t => t.type === 'income');
  if (from) txns = txns.filter(t => t.date >= from);
  if (to) txns = txns.filter(t => t.date <= to);
  const map = {};
  txns.forEach(t => {
    const cat = t.category || 'Others';
    map[cat] = round2((map[cat] || 0) + t.amount);
  });
  return Object.entries(map)
    .map(([category, amount]) => ({ category, amount, meta: categoryMeta(s.categories, category) }))
    .sort((a, b) => b.amount - a.amount);
}

/**
 * Reconstructs net worth at each point in transaction history by walking
 * backward from the current combined balance of all active wallets,
 * reversing each transaction's effect. Transfers between two tracked
 * wallets net to zero (money didn't leave the system), matching how net
 * worth actually works. Collapses to one point per date so the chart
 * isn't cluttered by same-day activity.
 */
export function netWorthTimeline(limit = 30) {
  const s = getState();
  const wallets = getWallets({ includeArchived: false });
  const walletIds = new Set(wallets.map(w => w.id));
  let running = round2(wallets.reduce((sum, w) => sum + w.balance, 0));

  const txns = s.transactions
    .filter(t => walletIds.has(t.walletId) || walletIds.has(t.toWalletId))
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));

  const byDate = {};
  let cursor = running;
  for (let i = txns.length - 1; i >= 0; i--) {
    const t = txns[i];
    // Walking newest -> oldest: the first time we touch a date is always its
    // chronologically LATEST transaction, so only set it once (first write wins).
    if (!(t.date in byDate)) byDate[t.date] = cursor;
    const fromTracked = walletIds.has(t.walletId);
    const toTracked = walletIds.has(t.toWalletId);
    let effect = 0;
    if (t.type === 'income' || t.type === 'refund') { if (fromTracked) effect += t.amount; }
    else if (t.type === 'expense') { if (fromTracked) effect -= t.amount; }
    else if (t.type === 'adjustment') { if (fromTracked) effect += t.amount; }
    else if (t.type === 'transfer') {
      if (fromTracked) effect -= t.amount;
      if (toTracked) effect += t.amount;
    }
    cursor = round2(cursor - effect);
  }

  const dates = Object.keys(byDate).sort();
  const points = dates.map(date => ({ date, netWorth: byDate[date] }));
  points.unshift({ date: 'Start', netWorth: cursor });
  return points.slice(-limit);
}

/**
 * Projects the existing (cash-based) net worth metric forward — the same
 * figure already shown on the dashboard stat card and the Net Worth Trend
 * chart, not a different definition — using the average monthly net cash
 * flow (income minus expenses) over a recent lookback window. A straight-
 * line projection of "if your recent pattern continues" rather than a
 * compounding model, since that's the honest, easily-explained version of
 * what a lookback average actually predicts.
 */
export function forecastNetWorth(months = 6, lookbackMonths = 3) {
  const current = netWorth();
  const recent = incomeVsExpenseByMonth(lookbackMonths);
  const avgMonthlyNet = recent.length ? round2(recent.reduce((sum, m) => sum + m.net, 0) / recent.length) : 0;
  const points = [];
  for (let i = 1; i <= months; i++) {
    const date = addMonths(todayISO(), i);
    points.push({ date, label: monthLabel(monthKey(date)), netWorth: round2(current + avgMonthlyNet * i) });
  }
  return { points, avgMonthlyNet, startingNetWorth: current };
}

export function walletDistribution() {
  const wallets = getWallets({ includeArchived: false });
  const total = wallets.reduce((s, w) => s + Math.max(0, w.balance), 0) || 1;
  return wallets.map(w => ({ ...w, pct: round2((Math.max(0, w.balance) / total) * 100) }));
}

export function incomeVsExpenseByMonth(months = 6) {
  const s = getState();
  const out = [];
  for (let i = months - 1; i >= 0; i--) {
    const key = monthKey(addMonths(todayISO(), -i));
    const txns = s.transactions.filter(t => t.date.startsWith(key));
    const income = round2(txns.filter(t => t.type === 'income' || t.type === 'refund').reduce((sum, t) => sum + t.amount, 0));
    const expense = round2(txns.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0));
    out.push({ key, label: monthLabel(key), income, expense, net: round2(income - expense) });
  }
  return out;
}

export function monthlySpendingTrend(months = 6) {
  return incomeVsExpenseByMonth(months).map(m => ({ label: m.label, amount: m.expense }));
}

export function cashFlow(months = 6) {
  const data = incomeVsExpenseByMonth(months);
  let running = 0;
  return data.map(m => { running = round2(running + m.net); return { ...m, cumulative: running }; });
}

export function budgetUtilization() {
  return allBudgetSummaries().map(b => ({
    name: b.budget.name, category: b.budget.category, allocated: b.allocated, spent: b.spent, progress: b.progress, over: b.over,
  }));
}

export function savingsGrowth(months = 6) {
  const s = getState();
  const out = [];
  for (let i = months - 1; i >= 0; i--) {
    const key = monthKey(addMonths(todayISO(), -i));
    const contributions = s.transactions.filter(t => t.date.startsWith(key) && t.type === 'transfer' && t.category === 'Savings')
      .reduce((sum, t) => sum + t.amount, 0);
    out.push({ label: monthLabel(key), amount: round2(contributions) });
  }
  return out;
}

/* ---------------- Financial Health Score ---------------- */
export function financialHealthScore(ctx = null) {
  const s = getState();
  const wallets = getWallets({ includeArchived: false });
  const totalBal = wallets.reduce((sum, w) => sum + w.balance, 0);
  const negativeWallets = wallets.filter(w => w.balance < 0).length;

  const monthTxns = ctx ? ctx.monthTxns : s.transactions.filter(t => t.date.startsWith(monthKey(todayISO())));
  const income = monthTxns.filter(t => t.type === 'income' || t.type === 'refund').reduce((sum, t) => sum + t.amount, 0);
  const expense = monthTxns.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
  const savingsRate = income > 0 ? Math.max(0, (income - expense) / income) : 0;

  const budgets = ctx ? ctx.budgetSummaries : allBudgetSummaries();
  const overBudgetCount = budgets.filter(b => b.over).length;
  const budgetHealth = budgets.length > 0 ? 1 - (overBudgetCount / budgets.length) : 1;

  const lateBillsRatio = (() => {
    const bills = s.bills;
    if (!bills.length) return 1;
    const late = bills.filter(b => b.status === 'Late').length;
    return 1 - (late / bills.length);
  })();

  let emergencyScore;
  if (expense > 0) {
    emergencyScore = Math.min(1, Math.max(0, (totalBal / expense) / 3));
  } else {
    emergencyScore = totalBal >= 0 ? 1 : 0;
  }

  let score = (savingsRate * 30) + (budgetHealth * 25) + (lateBillsRatio * 20) + (emergencyScore * 20) + (negativeWallets === 0 ? 5 : 0);
  score = Math.round(Math.max(0, Math.min(100, score)));

  let label = 'Needs Attention';
  if (score >= 85) label = 'Excellent';
  else if (score >= 70) label = 'Good';
  else if (score >= 50) label = 'Fair';

  return { score, label, savingsRate: round2(savingsRate * 100), budgetHealth: round2(budgetHealth * 100), lateBillsRatio: round2(lateBillsRatio * 100) };
}

/* ---------------- Recurring charge (subscription) detection ---------------- */

function normalizeMerchantName(raw) {
  return (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')  // strip punctuation
    .replace(/\b\d{3,}\b/g, ' ')   // strip long numbers (invoice/order/receipt numbers)
    .replace(/\s+/g, ' ')
    .trim();
}

function daysBetween(isoA, isoB) {
  const a = new Date(isoA + 'T00:00:00').getTime();
  const b = new Date(isoB + 'T00:00:00').getTime();
  return Math.round((b - a) / 86400000);
}

function addDaysIso(iso, days) {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + Math.round(days));
  return d.toISOString().slice(0, 10);
}

function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : round2((sorted[mid - 1] + sorted[mid]) / 2);
}

const CADENCE_BUCKETS = [
  { key: 'weekly', label: 'Weekly', minDays: 5, maxDays: 9, monthlyMultiplier: 30 / 7 },
  { key: 'biweekly', label: 'Every 2 Weeks', minDays: 10, maxDays: 18, monthlyMultiplier: 30 / 14 },
  { key: 'monthly', label: 'Monthly', minDays: 25, maxDays: 35, monthlyMultiplier: 1 },
  { key: 'quarterly', label: 'Every 3 Months', minDays: 80, maxDays: 100, monthlyMultiplier: 1 / 3 },
  { key: 'yearly', label: 'Yearly', minDays: 350, maxDays: 380, monthlyMultiplier: 1 / 12 },
];

function classifyCadence(medianGapDays) {
  return CADENCE_BUCKETS.find(b => medianGapDays >= b.minDays && medianGapDays <= b.maxDays) || null;
}

/**
 * Groups past expense transactions by normalized merchant/title + similar
 * amount, then looks for a consistent cadence between occurrences (weekly,
 * monthly, etc.) to surface charges that look like subscriptions or other
 * recurring obligations the user never explicitly set up as a Bill.
 * Transactions already linked to a Bill (billId set), or whose merchant
 * name matches an existing Bill, are excluded — this is specifically for
 * finding *untracked* recurring spending.
 */
export function detectRecurringCharges({ minOccurrences = 2 } = {}) {
  const s = getState();
  const billNames = new Set((s.bills || []).map(b => normalizeMerchantName(b.name)));
  const expenses = s.transactions.filter(t => t.type === 'expense' && !t.billId);

  const groups = {};
  expenses.forEach(t => {
    const name = normalizeMerchantName(t.merchant || t.title);
    if (!name) return;
    const amountBucket = Math.round(t.amount); // near-identical amounts group together
    const key = `${name}|${amountBucket}`;
    if (!groups[key]) groups[key] = { name, amounts: [], dates: [], txnIds: [] };
    const g = groups[key];
    g.amounts.push(t.amount);
    g.dates.push(t.date);
    g.txnIds.push(t.id);
    if (t.date >= (g.lastDate || '')) {
      g.lastDate = t.date;
      g.category = t.category;
      g.walletId = t.walletId;
      g.displayName = t.merchant || t.title;
    }
  });

  const today = todayISO();
  const results = [];
  Object.values(groups).forEach(g => {
    if (g.dates.length < minOccurrences) return;
    if (billNames.has(g.name)) return;

    const sortedDates = [...g.dates].sort();
    const gaps = [];
    for (let i = 1; i < sortedDates.length; i++) gaps.push(daysBetween(sortedDates[i - 1], sortedDates[i]));
    if (!gaps.length) return;

    const medianGap = median(gaps);
    const cadence = classifyCadence(medianGap);
    if (!cadence) return; // gaps too irregular to call this "recurring"

    const consistentGaps = gaps.filter(gap => Math.abs(gap - medianGap) <= Math.max(4, medianGap * 0.35)).length;
    const consistency = consistentGaps / gaps.length;
    if (consistency < 0.6) return; // too inconsistent to be confident

    const lastDate = sortedDates[sortedDates.length - 1];
    if (daysBetween(lastDate, today) > cadence.maxDays * 1.6) return; // hasn't recurred recently — likely cancelled

    const avgAmount = round2(g.amounts.reduce((a, b) => a + b, 0) / g.amounts.length);

    results.push({
      key: `${g.name}|${Math.round(avgAmount)}`,
      name: g.displayName,
      category: g.category,
      walletId: g.walletId,
      amount: avgAmount,
      cadenceKey: cadence.key,
      cadenceLabel: cadence.label,
      occurrences: g.dates.length,
      confidence: consistency >= 0.85 ? 'high' : 'medium',
      lastDate,
      estimatedNextDate: addDaysIso(lastDate, medianGap),
      monthlyCost: round2(avgAmount * cadence.monthlyMultiplier),
      txnIds: g.txnIds,
    });
  });

  return results.sort((a, b) => b.monthlyCost - a.monthlyCost);
}

export function dashboardTotals(ctx = null) {
  const s = getState();
  const wallets = getWallets({ includeArchived: false });
  const monthTxns = ctx ? ctx.monthTxns : s.transactions.filter(t => t.date.startsWith(monthKey(todayISO())));
  const income = round2(monthTxns.filter(t => t.type === 'income' || t.type === 'refund').reduce((sum, t) => sum + t.amount, 0));
  const expense = round2(monthTxns.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0));
  const budgets = ctx ? ctx.budgetSummaries : allBudgetSummaries();
  const totalAllocated = round2(budgets.reduce((sum, b) => sum + b.allocated, 0));
  const totalSpent = round2(budgets.reduce((sum, b) => sum + b.spent, 0));
  const remainingBudget = round2(totalAllocated - totalSpent);
  const goals = s.goals;
  const savingsTotal = round2(goals.reduce((sum, g) => sum + g.current, 0));
  return {
    netWorth: netWorth(),
    totalBalance: round2(wallets.reduce((sum, w) => sum + w.balance, 0)),
    income, expense,
    remainingBudget, totalAllocated, totalSpent,
    savingsTotal,
  };
}
