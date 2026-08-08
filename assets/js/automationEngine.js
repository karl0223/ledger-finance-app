// ==========================================================================
// AUTOMATION RULES ENGINE
//
// Rules are evaluated against a transaction's fields (title, merchant,
// notes, category, type, payment method, amount) and, when matched, apply
// actions (set category, set wallet, add a tag, flag for review). This
// module is intentionally pure/data-only — it doesn't touch wallet balances
// or the transactions list itself, so it has no dependency on
// transactionEngine.js. The caller (app.js) is responsible for actually
// applying the results, which matters especially when re-running rules on
// *existing* transactions: changing a transaction's wallet has to go
// through transactionEngine's updateTransaction() so the balance-reversal
// logic runs correctly, rather than being poked in here directly.
// ==========================================================================
import { getState, persist } from './storage.js';
import { uid } from './utilities.js';

export const FIELDS = [
  { key: 'title', label: 'Title', type: 'text' },
  { key: 'merchant', label: 'Merchant', type: 'text' },
  { key: 'notes', label: 'Notes', type: 'text' },
  { key: 'category', label: 'Category', type: 'select' },
  { key: 'type', label: 'Transaction Type', type: 'type' },
  { key: 'paymentMethod', label: 'Payment Method', type: 'paymentMethod' },
  { key: 'amount', label: 'Amount', type: 'number' },
];

export const OPERATORS = {
  text: [
    { key: 'contains', label: 'contains' },
    { key: 'equals', label: 'is exactly' },
    { key: 'startsWith', label: 'starts with' },
  ],
  select: [{ key: 'equals', label: 'is' }],
  type: [{ key: 'equals', label: 'is' }],
  paymentMethod: [{ key: 'equals', label: 'is' }],
  number: [
    { key: 'equals', label: '=' },
    { key: 'gt', label: '>' },
    { key: 'gte', label: '\u2265' },
    { key: 'lt', label: '<' },
    { key: 'lte', label: '\u2264' },
  ],
};

export const ACTION_TYPES = [
  { key: 'setCategory', label: 'Set category to' },
  { key: 'setWallet', label: 'Set wallet to' },
  { key: 'addTag', label: 'Add tag' },
  { key: 'flagForReview', label: 'Flag for review' },
];

function fieldType(fieldKey) {
  return FIELDS.find(f => f.key === fieldKey)?.type || 'text';
}

/* ---------------- CRUD ---------------- */

export function getRules() {
  const s = getState();
  if (!Array.isArray(s.automationRules)) s.automationRules = [];
  return s.automationRules;
}

export function getRule(id) {
  return getRules().find(r => r.id === id) || null;
}

export function createRule(data) {
  const s = getState();
  if (!Array.isArray(s.automationRules)) s.automationRules = [];
  const rule = {
    id: uid('autorule'),
    name: (data.name || '').trim() || 'Untitled Rule',
    enabled: true,
    matchType: data.matchType === 'any' ? 'any' : 'all',
    conditions: Array.isArray(data.conditions) ? data.conditions : [],
    actions: Array.isArray(data.actions) ? data.actions : [],
    createdAt: new Date().toISOString(),
  };
  s.automationRules.push(rule);
  persist();
  return rule;
}

export function updateRule(id, patch) {
  const rule = getRule(id);
  if (!rule) return null;
  Object.assign(rule, patch);
  persist();
  return rule;
}

export function deleteRule(id) {
  const s = getState();
  s.automationRules = getRules().filter(r => r.id !== id);
  persist();
}

export function toggleRule(id) {
  const rule = getRule(id);
  if (!rule) return null;
  rule.enabled = !rule.enabled;
  persist();
  return rule;
}

export function reorderRules(orderedIds) {
  const s = getState();
  const byId = new Map(getRules().map(r => [r.id, r]));
  s.automationRules = orderedIds.map(id => byId.get(id)).filter(Boolean);
  persist();
}

/* ---------------- Evaluation ---------------- */

function normalize(v) {
  return (v ?? '').toString().trim().toLowerCase();
}

function evaluateCondition(txnLike, cond) {
  const type = fieldType(cond.field);
  const raw = txnLike[cond.field];
  if (type === 'number') {
    const a = Number(raw) || 0;
    const b = Number(cond.value) || 0;
    switch (cond.operator) {
      case 'gt': return a > b;
      case 'gte': return a >= b;
      case 'lt': return a < b;
      case 'lte': return a <= b;
      default: return a === b;
    }
  }
  const a = normalize(raw);
  const b = normalize(cond.value);
  if (!b) return false; // an empty condition value never matches — avoids accidental "match everything" rules
  switch (cond.operator) {
    case 'startsWith': return a.startsWith(b);
    case 'equals': return a === b;
    default: return a.includes(b); // 'contains' and the select/type/paymentMethod default
  }
}

export function matchesRule(txnLike, rule) {
  if (!rule.enabled || !rule.conditions.length) return false;
  return rule.matchType === 'any'
    ? rule.conditions.some(c => evaluateCondition(txnLike, c))
    : rule.conditions.every(c => evaluateCondition(txnLike, c));
}

/** Runs every enabled rule (in stored order) against a transaction-shaped
 *  object and returns the cumulative result of every matching rule's
 *  actions, plus the names of whichever rules fired (for UI feedback).
 *  Later matching rules can override an earlier rule's category/wallet;
 *  tags accumulate; flagForReview is sticky once set. Input is read-only —
 *  callers apply the returned values themselves. */
export function applyRules(txnLike) {
  const result = {
    category: txnLike.category || null,
    walletId: txnLike.walletId || null,
    tags: Array.isArray(txnLike.tags) ? [...txnLike.tags] : [],
    flagged: !!txnLike.flagged,
  };
  const appliedRuleNames = [];
  for (const rule of getRules()) {
    // Conditions are evaluated against the ORIGINAL transaction fields
    // (not the in-progress result), so two rules can't "chain" off each
    // other unpredictably within a single run.
    if (!matchesRule(txnLike, rule)) continue;
    let fired = false;
    for (const action of rule.actions) {
      if (action.type === 'setCategory' && action.value) { result.category = action.value; fired = true; }
      else if (action.type === 'setWallet' && action.value) { result.walletId = action.value; fired = true; }
      else if (action.type === 'addTag' && action.value) {
        const tag = action.value.trim();
        if (tag && !result.tags.includes(tag)) { result.tags.push(tag); fired = true; }
      } else if (action.type === 'flagForReview') { result.flagged = true; fired = true; }
    }
    if (fired) appliedRuleNames.push(rule.name);
  }
  return { ...result, appliedRuleNames };
}
