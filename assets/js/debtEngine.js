// ==========================================================================
// DEBT ENGINE — payoff-oriented debt tracking (distinct from flat recurring Bills)
// ==========================================================================
import { getState, persist } from './storage.js';
import { uid, round2, todayISO } from './utilities.js';
import { createTransaction, deleteTransaction } from './transactionEngine.js';

export function getDebts() { return getState().debts || []; }
export function getDebt(id) { return getDebts().find(d => d.id === id) || null; }

export function createDebt(data) {
  const s = getState();
  if (!s.debts) s.debts = [];
  const principal = round2(Number(data.principal) || 0);
  const termMonths = Math.max(0, Math.round(Number(data.termMonths) || 0));
  // Monthly payment: use whatever was submitted (the form auto-computes this
  // client-side as principal ÷ termMonths), but fall back to computing it
  // here too in case the debt is created programmatically without going
  // through the form.
  let minimumPayment = round2(Number(data.minimumPayment) || 0);
  if (minimumPayment <= 0 && termMonths > 0 && principal > 0) {
    minimumPayment = round2(principal / termMonths);
  }
  const d = {
    id: uid('debt'),
    name: data.name?.trim() || 'New Debt',
    principal,
    balance: principal,
    apr: round2(Number(data.apr) || 0),
    termMonths,
    minimumPayment,
    walletId: data.walletId || null,
    category: data.category || 'Debt',
    notes: data.notes || '',
    lastPayment: null,
    balanceAdjustments: [],
    createdAt: new Date().toISOString(),
  };
  s.debts.push(d);
  persist();
  return d;
}

export function updateDebt(id, patch) {
  const d = getDebt(id);
  if (!d) return null;
  Object.assign(d, patch);
  if (patch.principal !== undefined) d.principal = round2(Number(patch.principal) || 0);
  if (patch.apr !== undefined) d.apr = round2(Number(patch.apr) || 0);
  if (patch.termMonths !== undefined) d.termMonths = Math.max(0, Math.round(Number(patch.termMonths) || 0));
  // Monthly payment is normally auto-computed client-side from principal ÷
  // termMonths whenever either changes, so by the time it reaches here it's
  // already consistent — but if it's missing/zero and we have enough info,
  // derive it here too so saved data never ends up out of sync.
  if (patch.minimumPayment !== undefined) {
    let mp = round2(Number(patch.minimumPayment) || 0);
    if (mp <= 0 && d.termMonths > 0 && d.principal > 0) mp = round2(d.principal / d.termMonths);
    d.minimumPayment = mp;
  } else if (patch.principal !== undefined || patch.termMonths !== undefined) {
    if (d.termMonths > 0 && d.principal > 0) d.minimumPayment = round2(d.principal / d.termMonths);
  }
  if (!Array.isArray(d.balanceAdjustments)) d.balanceAdjustments = [];
  persist();
  return d;
}

/** Manually correct a debt's remaining balance (e.g. to match a statement
 *  or fix a calculation error). Unlike payDebt, this does NOT move any
 *  money through a wallet — it only corrects the tracked balance — and it
 *  always records an audit entry (previous balance, new balance, the delta,
 *  a reason, and the date) so the correction is fully transparent. Because
 *  "remaining months" is always computed live from balance/apr/payment
 *  (see projectPayoff), the payoff projection recalculates automatically
 *  the moment the balance changes — nothing extra to do there. */
export function adjustDebtBalance(id, newBalance, reason = '', date = null) {
  const d = getDebt(id);
  if (!d) return null;
  const previousBalance = d.balance;
  const balance = round2(Math.max(0, Number(newBalance)));
  if (Number.isNaN(balance)) throw new Error('Enter a valid balance.');
  const adjustment = round2(balance - previousBalance);
  if (!Array.isArray(d.balanceAdjustments)) d.balanceAdjustments = [];
  const entry = {
    id: uid('badj'),
    date: date || todayISO(),
    previousBalance,
    newBalance: balance,
    adjustment,
    reason: (reason || '').trim() || 'Manual balance correction',
    createdAt: new Date().toISOString(),
  };
  d.balanceAdjustments.push(entry);
  d.balance = balance;
  persist();
  return { debt: d, entry };
}

/** Combined, chronological audit trail for a debt: real payments (which move
 *  wallet money) plus manual balance adjustments (which don't), so the
 *  history modal can show one transparent timeline of everything that
 *  changed the balance and why. */
export function debtAuditTrail(id) {
  const payments = debtPaymentHistory(id).map(t => ({
    kind: 'payment',
    id: t.id,
    date: t.date,
    time: t.time,
    amount: t.amount,
    notes: t.notes,
    sortKey: t.date + (t.time || ''),
  }));
  const adjustments = (getDebt(id)?.balanceAdjustments || []).map(a => ({
    kind: 'adjustment',
    id: a.id,
    date: a.date,
    previousBalance: a.previousBalance,
    newBalance: a.newBalance,
    adjustment: a.adjustment,
    reason: a.reason,
    sortKey: a.date + (a.createdAt || ''),
  }));
  return [...payments, ...adjustments].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
}

export function deleteDebt(id) {
  const s = getState();
  s.debts = getDebts().filter(d => d.id !== id);
  (s.bills || []).forEach(b => { if (b.linkedDebtId === id) b.linkedDebtId = null; });
  persist();
}

/** % of the original principal that's been paid off so far. */
export function debtProgress(debt) {
  return debt.principal > 0 ? Math.min(100, round2(((debt.principal - debt.balance) / debt.principal) * 100)) : 0;
}

/** Record a real payment against a debt's balance. Balance only ever moves
 *  via an actual recorded payment — interest is never silently added to it. */
export function payDebt(id, amount, date = null) {
  const d = getDebt(id);
  if (!d) return null;
  amount = round2(Math.min(Number(amount) || 0, d.balance));
  if (amount <= 0) return d;
  if (!d.walletId) throw new Error('This debt has no wallet assigned to pay from — edit it first.');

  const previousBalance = d.balance;
  const txn = createTransaction({
    type: 'expense', title: `${d.name} Payment`, amount, walletId: d.walletId,
    category: d.category, paymentMethod: 'Bank Transfer', notes: 'Debt payment',
    date: date || todayISO(), debtId: d.id,
  });
  d.balance = round2(Math.max(0, d.balance - amount));
  d.lastPayment = { transactionId: txn.id, previousBalance };
  persist();
  return d;
}

/** Undo the single most recent payment: deletes its transaction (restoring the
 *  wallet balance) and restores the debt's prior balance. One level of undo. */
export function undoDebtPayment(id) {
  const d = getDebt(id);
  if (!d || !d.lastPayment) return null;
  const { transactionId, previousBalance } = d.lastPayment;
  if (transactionId) deleteTransaction(transactionId);
  d.balance = previousBalance;
  d.lastPayment = null;
  persist();
  return d;
}

export function debtPaymentHistory(id) {
  return getState().transactions
    .filter(t => t.debtId === id)
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
}

export function totalDebtBalance() {
  return round2(getDebts().reduce((sum, d) => sum + d.balance, 0));
}

/**
 * Project payoff of a single debt using fixed monthly payments.
 * Returns the number of months, total interest paid,
 * and whether the payment is sufficient to ever pay off the debt.
 */
export function projectPayoff(balance, apr, monthlyPayment) {
    // Normalize inputs
    balance = round2(Number(balance) || 0);
    apr = Number(apr) || 0;
    monthlyPayment = round2(Number(monthlyPayment) || 0);

    // Invalid / empty balance
    if (balance <= 0) {
        return {
            feasible: true,
            months: 0,
            totalInterest: 0,
            totalPaid: 0
        };
    }

    // No payment means the balance can never be paid off
    if (monthlyPayment <= 0) {
        return {
            feasible: false,
            months: Infinity,
            totalInterest: Infinity,
            totalPaid: Infinity
        };
    }

    // Treat negative APR as 0%
    apr = Math.max(0, apr);

    // No interest
    if (apr === 0) {
        const months = Math.ceil(balance / monthlyPayment);
        const finalPayment = round2(
            balance - (months - 1) * monthlyPayment
        );

        return {
            feasible: true,
            months,
            totalInterest: 0,
            totalPaid: round2(
                (months - 1) * monthlyPayment + finalPayment
            )
        };
    }

    const monthlyRate = (apr / 100) / 12;

    // Payment must be greater than the monthly interest
    // or the balance will never decrease.
    const firstMonthInterest = round2(balance * monthlyRate);

    if (monthlyPayment <= firstMonthInterest) {
        return {
            feasible: false,
            months: Infinity,
            totalInterest: Infinity,
            totalPaid: Infinity
        };
    }

    let remaining = balance;
    let months = 0;
    let totalInterest = 0;
    let totalPaid = 0;

    // 50 years is a reasonable safety limit for a payoff projection.
    const MAX_MONTHS = 600;

    while (remaining > 0 && months < MAX_MONTHS) {
        // Interest is calculated and rounded to cents each month.
        const interest = round2(remaining * monthlyRate);

        remaining = round2(remaining + interest);

        // Never pay more than the amount actually owed.
        const payment = round2(Math.min(monthlyPayment, remaining));

        remaining = round2(remaining - payment);

        totalInterest = round2(totalInterest + interest);
        totalPaid = round2(totalPaid + payment);

        months++;
    }

    // Safety check: debt was not paid off within the limit.
    if (remaining > 0) {
        return {
            feasible: false,
            months: Infinity,
            totalInterest: Infinity,
            totalPaid: Infinity
        };
    }

    return {
        feasible: true,
        months,
        totalInterest: round2(totalInterest),
        totalPaid: round2(totalPaid)
    };
}

/**
 * Amortization projection: given a fixed monthly payment, estimate months to
 * payoff and total interest paid, using the debt's current balance and APR.
 * This is a pure calculator for display only — it never mutates stored state.
 * If apr is 0, this is just balance / monthlyPayment with zero interest.
 */
/**
 * "If you just pay minimums and never redirect anything" baseline — each
 * debt is projected independently and in parallel (nothing cascades between
 * them), which is what most people actually do without a deliberate
 * strategy. Used as the comparison point for payoffPlan()'s savings figures.
 */
export function independentMinimumsBaseline(debtList = null) {
  const debts = (debtList || getDebts()).filter(d => d.balance > 0);
  if (!debts.length) return { months: 0, totalInterest: 0, feasible: true };
  let months = 0;
  let totalInterest = 0;
  let feasible = true;
  debts.forEach(d => {
    const proj = projectPayoff(d.balance, d.apr, d.minimumPayment);
    if (!proj.feasible) { feasible = false; return; }
    months = Math.max(months, proj.months);
    totalInterest = round2(totalInterest + proj.totalInterest);
  });
  return { months, totalInterest, feasible };
}

/**
 * Simulates paying off multiple debts together, month by month, under the
 * Avalanche (highest APR first) or Snowball (smallest balance first)
 * strategy. The total monthly budget — sum of every debt's minimum payment
 * plus any extra you commit — stays constant throughout; as each debt gets
 * paid off, its former minimum payment cascades into the extra pool applied
 * to the next-priority debt, which is what makes either strategy
 * accelerate over time rather than just paying minimums forever.
 *
 * This is read-only: it operates on a snapshot of balances and never
 * touches stored debt records.
 */
export function payoffPlan(strategy = 'avalanche', extraMonthly = 0, debtList = null) {
  const source = (debtList || getDebts()).filter(d => d.balance > 0 && d.minimumPayment > 0);
  if (!source.length) {
    return { feasible: true, months: 0, totalInterest: 0, totalPaid: 0, timeline: [], debtResults: [], baseline: { months: 0, totalInterest: 0, feasible: true }, interestSaved: 0, monthsSaved: 0 };
  }
  extraMonthly = Math.max(0, Number(extraMonthly) || 0);
  const order = [...source].sort((a, b) => strategy === 'snowball' ? a.balance - b.balance : b.apr - a.apr);
  const sim = source.map(d => ({ id: d.id, name: d.name, apr: d.apr, minimumPayment: d.minimumPayment, remaining: d.balance, payoffMonth: null }));
  const totalBudget = round2(source.reduce((sum, d) => sum + d.minimumPayment, 0) + extraMonthly);

  const MAX_MONTHS = 600; // 50-year safety cap, in case the budget can't outpace interest
  let month = 0;
  let totalInterest = 0;
  let totalPaid = 0;
  const timeline = [];

  while (sim.some(d => d.remaining > 0.005) && month < MAX_MONTHS) {
    month++;
    // 1. Accrue this month's interest on every still-active debt.
    sim.forEach(d => {
      if (d.remaining <= 0) return;
      const interest = round2(d.remaining * ((d.apr / 100) / 12));
      d.remaining = round2(d.remaining + interest);
      totalInterest = round2(totalInterest + interest);
    });
    // 2. Pay each active debt's minimum.
    let budgetLeft = totalBudget;
    sim.forEach(d => {
      if (d.remaining <= 0) return;
      const pay = Math.min(d.minimumPayment, d.remaining, budgetLeft);
      d.remaining = round2(d.remaining - pay);
      budgetLeft = round2(budgetLeft - pay);
      totalPaid = round2(totalPaid + pay);
    });
    // 3. Cascade whatever's left (extra + freed-up minimums from paid-off
    //    debts) onto the highest-priority active debt, spilling over to the
    //    next one if it's enough to finish more than one in the same month.
    for (const target of order) {
      if (budgetLeft <= 0.005) break;
      const d = sim.find(x => x.id === target.id);
      if (!d || d.remaining <= 0) continue;
      const pay = Math.min(d.remaining, budgetLeft);
      d.remaining = round2(d.remaining - pay);
      budgetLeft = round2(budgetLeft - pay);
      totalPaid = round2(totalPaid + pay);
    }
    // 4. Record any debts that just hit zero this month.
    sim.forEach(d => {
      if (d.remaining <= 0.005 && d.payoffMonth === null) {
        d.remaining = 0;
        d.payoffMonth = month;
        timeline.push({ month, debtId: d.id, name: d.name });
      }
    });
  }

  const feasible = sim.every(d => d.remaining <= 0.005);
  const baseline = independentMinimumsBaseline(source);
  return {
    feasible,
    months: feasible ? month : Infinity,
    totalInterest: feasible ? totalInterest : Infinity,
    totalPaid: feasible ? totalPaid : Infinity,
    timeline,
    debtResults: sim.map(d => ({ id: d.id, name: d.name, payoffMonth: d.payoffMonth })),
    baseline,
    interestSaved: feasible && baseline.feasible ? round2(baseline.totalInterest - totalInterest) : null,
    monthsSaved: feasible && baseline.feasible ? baseline.months - month : null,
  };
}
