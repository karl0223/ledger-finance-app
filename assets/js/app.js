// ==========================================================================
// APP — router, view rendering, UI wiring
// ==========================================================================
import * as Storage from './storage.js';
import * as Utils from './utilities.js';
import * as Wallets from './walletEngine.js';
import * as Txns from './transactionEngine.js';
import * as Budgets from './budgetEngine.js';
import * as Goals from './goalEngine.js';
import * as Bills from './billEngine.js';
import * as Debts from './debtEngine.js';
import * as Analytics from './analytics.js';
import * as Charts from './charts.js';
import * as Reports from './reportEngine.js';
import * as Settings from './settings.js';
import * as Lock from './lockEngine.js';
import * as Automation from './automationEngine.js';
import { loadXLSX, loadSortable } from './vendorLoader.js';

const { formatMoney, formatCompact, formatDate, escapeHtml, uid, todayISO, nowTime, relativeTime, daysUntil,
  WALLET_COLORS, WALLET_ICONS, PAYMENT_METHODS, categoryMeta, initials, download, monthKey, monthLabel, addMonths } = Utils;
const { loadState, getState, persist } = Storage;

/* ============================================================
   BOOTSTRAP — gated on a local profile (no password, no server)
   ============================================================ */
let state = null;

const pageContent = document.getElementById('pageContent');
let currentRoute = 'dashboard';
let currentSubState = {}; // per-route ephemeral UI state (filters, selected wallet, etc.)
let dashboardCtx = null; // set only while rendering the dashboard route — see navigate()

document.addEventListener('DOMContentLoaded', boot);

/* ============================================================
   PWA — service worker registration + install prompt
   ============================================================ */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* offline support just won't be available — the app still works online */ });
  });
}

let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const card = document.getElementById('installAppCard');
  if (card) card.hidden = false;
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  const card = document.getElementById('installAppCard');
  if (card) card.hidden = true;
  toast('Ledger installed — you can now launch it like any other app.', 'success');
});

async function promptInstallApp() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  const card = document.getElementById('installAppCard');
  if (card) card.hidden = true;
}

/** Entry point: decide whether we need a profile picker/creator, or can go
 *  straight into the app because a valid active profile already exists. */
function boot() {
  wireAppShell();
  wireIdleLock();
  if (Lock.isLockEnabled()) {
    showLockGate(afterUnlock);
  } else {
    afterUnlock();
  }
}

function afterUnlock() {
  const activeId = Storage.getActiveProfileId();
  const profiles = Storage.getProfiles();
  const active = profiles.find(p => p.id === activeId);
  if (!active) {
    showProfileGate(profiles.length ? 'pick' : 'create');
    return;
  }
  startApp();
}

/** Wires the permanent app-shell chrome — sidebar, topbar, modals, command
 *  palette, FAB, notification drawer. These DOM elements live for the whole
 *  page lifetime (only the routed page content inside them changes), so
 *  this must run exactly once. Calling it again on every profile switch
 *  used to stack duplicate listeners on the same buttons, which made
 *  toggle-style controls (burger menu, dark mode) silently cancel
 *  themselves out on an even number of switches. */
let shellWired = false;
function wireAppShell() {
  if (shellWired) return;
  shellWired = true;
  wireSidebar();
  wireTopbar();
  wireModals();
  wirePalette();
  wireFab();
  wireDrawer();
}

/** Called whenever a profile becomes active — on first boot and every
 *  profile switch/creation. Only touches per-profile state and the routed
 *  page content; never re-wires the shell (see wireAppShell above). */
function startApp() {
  state = loadState();
  Settings.applyTheme(state.settings.theme);
  Budgets.reconcileBudgetRollovers();
  navigate('dashboard');
  renderNotifBadge();
  updateAvatarDisplay();
}

function updateAvatarDisplay() {
  const profile = Storage.getActiveProfile();
  const avatar = document.getElementById('avatarBtn');
  const sbAvatar = document.getElementById('sidebarProfileAvatar');
  const sbName = document.getElementById('sidebarProfileName');
  const name = profile ? profile.name : (state?.settings?.ownerName || 'JD');
  const gradient = profile?.color ? `linear-gradient(135deg, ${profile.color}, var(--blue))` : '';
  avatar.textContent = initials(name);
  avatar.style.background = gradient;
  if (sbAvatar) { sbAvatar.textContent = initials(name); sbAvatar.style.background = gradient; }
  if (sbName) sbName.textContent = name;
}

/* ============================================================
   ROUTER
   ============================================================ */
const ROUTES = {
  dashboard: { title: 'Dashboard', render: renderDashboard },
  analytics: { title: 'Analytics', render: renderAnalytics },
  wallets: { title: 'Wallets', render: renderWallets },
  transactions: { title: 'Transactions', render: renderTransactions },
  transfers: { title: 'Transfers', render: renderTransfers },
  budgets: { title: 'Budgets', render: renderBudgets },
  debts: { title: 'Debts', render: renderDebts },
  paycheck: { title: 'Paycheck Allocator', render: renderPaycheck },
  goals: { title: 'Savings Goals', render: renderGoals },
  bills: { title: 'Bills', render: renderBills },
  reports: { title: 'Reports', render: renderReports },
  help: { title: 'Help & Guide', render: renderHelp },
  settings: { title: 'Settings', render: renderSettings },
};

function navigate(route, params = {}) {
  if (!ROUTES[route]) route = 'dashboard';
  currentRoute = route;
  currentSubState = params;
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.route === route));
  Charts.destroyAllCharts();
  dashboardCtx = route === 'dashboard' ? Analytics.buildDashboardContext() : null;
  pageContent.innerHTML = `<div class="route-view">${ROUTES[route].render(params)}</div>`;
  wireRouteEvents(route);
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  closeMobileSidebar();
  updateTopbarNetWorth();
}

function rerender() { navigate(currentRoute, currentSubState); }

function updateTopbarNetWorth() {
  document.getElementById('topbarNetWorthValue').textContent = formatMoney(Wallets.netWorth());
}

/* ============================================================
   SIDEBAR / TOPBAR / GLOBAL CHROME
   ============================================================ */
function wireSidebar() {
  document.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', () => navigate(el.dataset.route));
  });
  document.getElementById('sidebarCollapseBtn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('collapsed');
  });
  document.getElementById('mobileMenuBtn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('mobile-open');
    document.getElementById('sidebarOverlay').classList.toggle('open');
    document.body.classList.toggle('no-scroll');
  });
  document.getElementById('sidebarOverlay').addEventListener('click', closeMobileSidebar);
  document.getElementById('quickAddSidebarBtn').addEventListener('click', () => openTransactionForm());
  document.getElementById('sidebarProfileBtn').addEventListener('click', (e) => {
    const anchor = e.currentTarget;
    const profile = Storage.getActiveProfile();
    const withClose = (fn) => () => { fn(); closeMobileSidebar(); };
    openActionMenu(anchor, [
      ...(profile ? [{ icon: 'fa-solid fa-user', label: profile.name, onClick: () => {} }, { divider: true }] : []),
      { icon: 'fa-solid fa-people-arrows', label: 'Switch Profile', onClick: withClose(() => openSwitchProfile()) },
      { icon: 'fa-solid fa-sliders', label: 'Manage Profiles', onClick: withClose(() => openManageProfilesModal()) },
      ...(Lock.isLockEnabled() ? [{ divider: true }, { icon: 'fa-solid fa-lock', label: 'Lock Now', onClick: withClose(() => lockNow()) }] : []),
    ]);
  });
}

function closeMobileSidebar() {
  document.getElementById('sidebar').classList.remove('mobile-open');
  document.getElementById('sidebarOverlay').classList.remove('open');
  document.body.classList.remove('no-scroll');
}

window.addEventListener('resize', () => {
  if (window.innerWidth > 980) closeMobileSidebar();
});

function wireTopbar() {
  document.getElementById('topbarSearchBtn').addEventListener('click', openPalette);
  document.getElementById('themeToggleBtn').addEventListener('click', () => {
    const newTheme = state.settings.theme === 'dark' ? 'light' : 'dark';
    Settings.updateSettings({ theme: newTheme });
    document.getElementById('themeToggleBtn').innerHTML = newTheme === 'dark' ? '<i class="fa-solid fa-sun"></i>' : '<i class="fa-solid fa-moon"></i>';
    Charts.updateChartsTheme();
  });
  document.getElementById('notifBtn').addEventListener('click', toggleNotifDrawer);
  document.getElementById('avatarBtn').addEventListener('click', (e) => {
    const profile = Storage.getActiveProfile();
    openActionMenu(e.currentTarget, [
      ...(profile ? [{ icon: 'fa-solid fa-user', label: profile.name, onClick: () => {} }, { divider: true }] : []),
      { icon: 'fa-solid fa-people-arrows', label: 'Switch Profile', onClick: () => openSwitchProfile() },
      { icon: 'fa-solid fa-sliders', label: 'Manage Profiles', onClick: () => openManageProfilesModal() },
    ]);
  });
}

function wireFab() {
  document.getElementById('fabQuickAdd').addEventListener('click', () => openTransactionForm());
}

/* ---------------- Notifications drawer ---------------- */
function wireDrawer() {
  document.getElementById('notifCloseBtn').addEventListener('click', closeNotifDrawer);
  document.getElementById('notifOverlay').addEventListener('click', closeNotifDrawer);
}
function toggleNotifDrawer() {
  const drawer = document.getElementById('notifDrawer');
  if (drawer.classList.contains('open')) closeNotifDrawer(); else openNotifDrawer();
}
function openNotifDrawer() {
  renderNotifList();
  document.getElementById('notifDrawer').classList.add('open');
  document.getElementById('notifOverlay').classList.add('open');
  state.notifications.forEach(n => n.read = true);
  persist();
  renderNotifBadge();
}
function closeNotifDrawer() {
  document.getElementById('notifDrawer').classList.remove('open');
  document.getElementById('notifOverlay').classList.remove('open');
}
function renderNotifBadge() {
  const hasUnread = state.notifications.some(n => !n.read) || computeLiveAlerts().length > 0;
  document.getElementById('notifDot').hidden = !hasUnread;
}

/** Computed fresh every time — reflects the current state of late bills,
 *  over-budget budgets, bills due soon, and completed goals. These aren't
 *  stored or dismissible; they naturally disappear once the condition
 *  resolves (bill paid, budget back under, etc). */
function computeLiveAlerts() {
  const alerts = [];
  Bills.getBills().forEach(b => {
    const status = Bills.effectiveStatus(b);
    if (status === 'Late') {
      alerts.push({ icon: 'fa-solid fa-triangle-exclamation', color: 'coral', title: `${b.name} is late`, desc: `${formatMoney(Bills.billRemaining(b))} due ${formatDate(b.dueDate)}` });
    } else if (status === 'Upcoming') {
      const days = daysUntil(b.dueDate);
      if (days >= 0 && days <= 3) alerts.push({ icon: 'fa-solid fa-clock', color: 'amber', title: `${b.name} due soon`, desc: `${formatMoney(Bills.billRemaining(b))} due in ${days}d` });
    }
  });
  Budgets.allBudgetSummaries().forEach(b => {
    if (b.over) alerts.push({ icon: 'fa-solid fa-sliders', color: 'coral', title: `${b.budget.name} is over budget`, desc: `Spent ${formatMoney(b.spent)} of ${formatMoney(b.effectiveAllocated)}` });
  });
  Goals.getGoals().forEach(g => {
    if (Goals.goalSummary(g).complete) alerts.push({ icon: 'fa-solid fa-trophy', color: 'gold', title: `Goal reached: ${g.name}`, desc: `${formatMoney(g.current)} of ${formatMoney(g.target)}` });
  });
  Debts.getDebts().forEach(d => {
    if (d.balance <= 0) return;
    if (d.minimumPayment > 0) {
      const proj = Debts.projectPayoff(d.balance, d.apr, d.minimumPayment);
      if (!proj.feasible) alerts.push({ icon: 'fa-solid fa-triangle-exclamation', color: 'coral', title: `${d.name} payment is too low`, desc: `${formatMoney(d.minimumPayment)}/mo won't cover the interest — it will never shrink at this rate.` });
    }
  });
  const backup = Settings.backupStatus();
  if (backup.isStale) {
    alerts.push({
      icon: 'fa-solid fa-cloud-arrow-up', color: 'gold', title: 'Backup is overdue',
      desc: backup.lastBackupAt ? `Last backed up ${backup.daysSince} day${backup.daysSince===1?'':'s'} ago — everything lives only on this device.` : 'You haven\u2019t backed up yet — everything lives only on this device.',
    });
  }
  return alerts;
}

function renderNotifList() {
  const list = document.getElementById('notifList');
  const live = computeLiveAlerts();
  const stored = [...state.notifications].reverse();
  if (!live.length && !stored.length) {
    list.innerHTML = emptyState('fa-regular fa-bell-slash', 'No notifications', "You're all caught up.");
    return;
  }
  let html = '';
  if (live.length) {
    html += `<div class="palette-group-label">Live Alerts</div>` + live.map(n => `
      <div class="notif-item">
        <div class="ni-icon badge-${n.color}"><i class="${n.icon}"></i></div>
        <div class="ni-main">
          <div class="ni-title">${escapeHtml(n.title)}</div>
          <div class="ni-desc">${escapeHtml(n.desc)}</div>
        </div>
      </div>`).join('');
  }
  if (stored.length) {
    html += `<div class="palette-group-label">Earlier</div>` + stored.map(n => `
      <div class="notif-item">
        <div class="ni-icon badge-${n.color}"><i class="${n.icon}"></i></div>
        <div class="ni-main">
          <div class="ni-title">${escapeHtml(n.title)}</div>
          <div class="ni-desc">${escapeHtml(n.desc)}</div>
          <div class="ni-time">${relativeTime(n.time)}</div>
        </div>
      </div>`).join('');
  }
  list.innerHTML = html;
}

/* ============================================================
   TOAST
   ============================================================ */
export function toast(message, type = 'info') {
  const stack = document.getElementById('toastStack');
  const icons = { success: 'fa-solid fa-circle-check', error: 'fa-solid fa-circle-exclamation', info: 'fa-solid fa-circle-info', warning: 'fa-solid fa-triangle-exclamation' };
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<i class="toast-icon ${icons[type] || icons.info}"></i><span>${escapeHtml(message)}</span><i class="fa-solid fa-xmark toast-close"></i>`;
  el.querySelector('.toast-close').addEventListener('click', () => el.remove());
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}
window.__toast = toast;

/* ============================================================
   MODAL (generic) + CONFIRM
   ============================================================ */
function wireModals() {
  document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
  document.getElementById('modalOverlay').addEventListener('click', (e) => { if (e.target.id === 'modalOverlay') closeModal(); });
  document.getElementById('confirmCancelBtn').addEventListener('click', closeConfirm);
  document.getElementById('confirmOverlay').addEventListener('click', (e) => { if (e.target.id === 'confirmOverlay') closeConfirm(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeModal(); closeConfirm(); closePalette(); closeNotifDrawer(); closeMobileSidebar(); closeActionMenu(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  });
}

function openModal(title, bodyHtml, footerHtml = '', { size = '' } = {}) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = bodyHtml;
  document.getElementById('modalFooter').innerHTML = footerHtml;
  const modal = document.getElementById('modalRoot');
  modal.className = 'modal' + (size ? ' ' + size : '');
  document.getElementById('modalOverlay').classList.add('open');
  document.body.classList.add('no-scroll');
}
function closeModal() {
  document.getElementById('modalOverlay').classList.remove('open');
  document.body.classList.remove('no-scroll');
}

let confirmCallback = null;
function confirmAction(title, message, onConfirm, danger = true) {
  document.getElementById('confirmTitle').textContent = title;
  document.getElementById('confirmMessage').textContent = message;
  const okBtn = document.getElementById('confirmOkBtn');
  okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
  confirmCallback = onConfirm;
  document.getElementById('confirmOverlay').classList.add('open');
}
function closeConfirm() {
  document.getElementById('confirmOverlay').classList.remove('open');
  confirmCallback = null;
}
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('confirmOkBtn').addEventListener('click', () => {
    if (confirmCallback) confirmCallback();
    closeConfirm();
  });
});

/* ============================================================
   SHARED SMALL RENDERERS
   ============================================================ */
function walletChip(w) {
  if (!w) return `<span class="text-low">—</span>`;
  return `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="chip-icon" style="width:20px;height:20px;border-radius:6px;background:${w.color};color:#04120c;font-size:10px;"><i class="${w.icon}"></i></span>${escapeHtml(w.name)}</span>`;
}

function typeIconMeta(type) {
  const map = {
    income: { icon: 'fa-solid fa-arrow-down', cls: 'type-icon-income' },
    expense: { icon: 'fa-solid fa-arrow-up', cls: 'type-icon-expense' },
    transfer: { icon: 'fa-solid fa-right-left', cls: 'type-icon-transfer' },
    adjustment: { icon: 'fa-solid fa-sliders', cls: 'type-icon-adjustment' },
    refund: { icon: 'fa-solid fa-rotate-left', cls: 'type-icon-refund' },
  };
  return map[type] || map.expense;
}

function amountSign(t) {
  if (t.type === 'income' || t.type === 'refund') return { sign: '+', cls: 'text-positive' };
  if (t.type === 'expense') return { sign: '-', cls: 'text-negative' };
  if (t.type === 'adjustment') return { sign: t.amount >= 0 ? '+' : '-', cls: t.amount >= 0 ? 'text-positive' : 'text-negative' };
  return { sign: '', cls: 'text-mid' };
}

function txRowHtml(t) {
  const wallet = Wallets.getWallet(t.walletId);
  const meta = typeIconMeta(t.type);
  const { sign, cls } = amountSign(t);
  const catMeta = t.category ? categoryMeta(state.categories, t.category) : null;
  return `
  <div class="tx-row" data-tx-id="${t.id}">
    <div class="tx-icon ${meta.cls}"><i class="${catMeta ? catMeta.icon : meta.icon}"></i></div>
    <div class="tx-main">
      <div class="tx-title">${escapeHtml(t.title)}</div>
      <div class="tx-meta">${walletChipText(wallet)} · ${formatDate(t.date)}${t.merchant ? ' · ' + escapeHtml(t.merchant) : ''}</div>
    </div>
    <div class="tx-amount ${cls}">${sign}${formatMoney(Math.abs(t.amount))}</div>
  </div>`;
}
function walletChipText(w) { return w ? escapeHtml(w.name) : 'Unknown'; }

/* ============================================================
   DASHBOARD
   ============================================================ */
function renderDashboard() {
  const totals = Analytics.dashboardTotals(dashboardCtx);
  const health = Analytics.financialHealthScore(dashboardCtx);
  const recent = Txns.recentTransactions(6);
  const budgetSums = dashboardCtx.budgetSummaries.slice(0, 4);
  const upcomingBills = Bills.upcomingBills(4);
  const goals = Goals.getGoals().slice(0, 2).map(g => ({ goal: g, ...Goals.goalSummary(g) }));
  const forecast = dashboardCtx.forecast;

  const ringCirc = 2 * Math.PI * 34;
  const ringOffset = ringCirc - (health.score / 100) * ringCirc;

  return `
  <div class="page-head">
    <div>
      <h1>Dashboard</h1>
      <p>Welcome back, ${escapeHtml((state.settings.ownerName || 'there').split(' ')[0])}. Here's your financial overview.</p>
    </div>
    <div class="page-head-actions">
      <button class="btn btn-secondary" data-action="open-export"><i class="fa-solid fa-file-export"></i> Export</button>
      <button class="btn btn-primary" data-action="quick-add"><i class="fa-solid fa-plus"></i> Add Transaction</button>
    </div>
  </div>

  <div class="grid grid-4" style="margin-bottom:18px;">
    ${statCard('Net Worth', formatMoney(totals.netWorth), 'fa-solid fa-scale-balanced', 'gold')}
    ${statCard('Total Wallet Balance', formatMoney(totals.totalBalance), 'fa-solid fa-wallet', 'mint')}
    ${statCard('Income (This Month)', formatMoney(totals.income), 'fa-solid fa-arrow-down', 'mint', true)}
    ${statCard('Expenses (This Month)', formatMoney(totals.expense), 'fa-solid fa-arrow-up', 'coral', true)}
  </div>

  <div class="grid grid-4" style="margin-bottom:18px;">
    ${statCard('Remaining Budget', formatMoney(totals.remainingBudget), 'fa-solid fa-sliders', 'blue')}
    ${statCard('Total Savings', formatMoney(totals.savingsTotal), 'fa-solid fa-piggy-bank', 'violet')}
    ${statCard('Upcoming Bills', String(Bills.billsSummary().upcoming + Bills.billsSummary().late), 'fa-solid fa-file-invoice-dollar', 'amber')}
    ${statCard('Total Debt Remaining', formatMoney(Debts.totalDebtBalance()), 'fa-solid fa-hand-holding-dollar', 'coral')}
  </div>

  <div class="card health-score-card" style="margin-bottom:18px;">
    <div class="health-ring">
      <svg width="84" height="84" viewBox="0 0 84 84">
        <circle class="ring-bg" cx="42" cy="42" r="34"></circle>
        <circle class="ring-fill" cx="42" cy="42" r="34" stroke-dasharray="${ringCirc}" stroke-dashoffset="${ringOffset}"></circle>
      </svg>
      <div class="ring-label">${health.score}</div>
    </div>
    <div class="health-score-body">
      <h3>Financial Health Score — ${health.label}</h3>
      <p>Savings rate ${health.savingsRate}% · Budget health ${health.budgetHealth}% · Bill punctuality ${health.lateBillsRatio}%. This score blends your savings rate, budget discipline, bill payment history, and emergency-fund coverage.</p>
    </div>
  </div>

  <div class="card" style="margin-bottom:18px;">
    <div class="card-title-row"><h3>Net Worth Trend</h3><span class="card-sub">Reconstructed from your transaction history</span></div>
    <div class="chart-box chart-box-lg"><canvas id="chartNetWorthTrend"></canvas></div>
    <p class="form-hint" style="margin-top:10px;margin-bottom:0;">
      <i class="fa-solid ${forecast.avgMonthlyNet >= 0 ? 'fa-arrow-trend-up text-positive' : 'fa-arrow-trend-down text-negative'}"></i>
      Dashed line: projected forward at your recent average of <strong>${forecast.avgMonthlyNet >= 0 ? '+' : '-'}${formatMoney(Math.abs(forecast.avgMonthlyNet))}/mo</strong> —
      about <strong>${formatMoney(forecast.points[forecast.points.length - 1].netWorth)}</strong> by ${forecast.points[forecast.points.length - 1].label}, if that pace continues.
    </p>
  </div>

  <div class="quick-actions-row" style="margin-bottom:18px;">
    ${quickAction('fa-solid fa-arrow-down', 'mint', 'Add Income', 'quick-income')}
    ${quickAction('fa-solid fa-arrow-up', 'coral', 'Add Expense', 'quick-expense')}
    ${quickAction('fa-solid fa-right-left', 'blue', 'Transfer Funds', 'quick-transfer')}
    ${quickAction('fa-solid fa-money-check-dollar', 'gold', 'Allocate Paycheck', 'quick-paycheck')}
  </div>

  <div class="dash-2col" style="margin-bottom:18px;">
    <div class="card">
      <div class="card-title-row"><h3>Cash Flow — Income vs Expense</h3><span class="card-sub">Last 6 months</span></div>
      <div class="chart-box"><canvas id="chartCashFlow"></canvas></div>
    </div>
    <div class="card">
      <div class="card-title-row"><h3>Expense by Category</h3><span class="card-sub">This month</span></div>
      <div class="chart-box"><canvas id="chartExpenseDonut"></canvas></div>
      <div class="chart-legend" id="expenseDonutLegend"></div>
    </div>
  </div>

  <div class="dash-2col">
    <div class="card">
      <div class="card-title-row"><h3>Recent Transactions</h3><span class="card-sub" style="cursor:pointer;" data-action="goto-transactions">View all →</span></div>
      <div class="recent-tx-list">
        ${recent.length ? recent.map(txRowHtml).join('') : emptyState('fa-regular fa-file-lines', 'No transactions yet', 'Add your first transaction to see it here.')}
      </div>
    </div>
    <div class="card">
      <div class="card-title-row"><h3>Wallet Distribution</h3></div>
      <div class="chart-box"><canvas id="chartWalletDonut"></canvas></div>
      <div class="chart-legend" id="walletDonutLegend"></div>
    </div>
  </div>

  <div class="dash-3col" style="margin-top:18px;">
    <div class="card">
      <div class="card-title-row"><h3>Budget Progress</h3><span class="card-sub" style="cursor:pointer;" data-action="goto-budgets">Manage →</span></div>
      <div class="budget-progress-list">
        ${budgetSums.length ? budgetSums.map(b => budgetProgressItem(b)).join('') : emptyState('fa-solid fa-sliders', 'No budgets set', 'Create a budget to track your spending.')}
      </div>
    </div>
    <div class="card">
      <div class="card-title-row"><h3>Savings Progress</h3><span class="card-sub" style="cursor:pointer;" data-action="goto-goals">Manage →</span></div>
      <div class="budget-progress-list">
        ${goals.length ? goals.map(g => goalProgressItem(g)).join('') : emptyState('fa-solid fa-bullseye', 'No goals yet', 'Set a savings goal to start tracking.')}
      </div>
    </div>
    <div class="card">
      <div class="card-title-row"><h3>Upcoming Bills</h3><span class="card-sub" style="cursor:pointer;" data-action="goto-bills">View all →</span></div>
      <div>
        ${upcomingBills.length ? upcomingBills.map(billUpcomingItem).join('') : emptyState('fa-solid fa-file-invoice-dollar', 'No bills due', 'You are all caught up.')}
      </div>
    </div>
  </div>
  `;
}

function statCard(label, value, icon, accent, delta = false) {
  return `
  <div class="stat-card accent-${accent}">
    <div class="stat-icon"><i class="${icon}"></i></div>
    <div class="stat-label">${label}</div>
    <div class="stat-value mono">${value}</div>
  </div>`;
}

function quickAction(icon, accent, label, action) {
  return `<div class="quick-action-btn" data-action="${action}">
    <div class="qa-icon accent-${accent}" style="background:var(--${accent}-dim, var(--mint-dim));color:var(--${accent});"><i class="${icon}"></i></div>
    <span>${label}</span>
  </div>`;
}

function emptyState(icon, title, desc) {
  return `<div class="empty-state"><i class="${icon}"></i><h4>${title}</h4><p>${desc}</p></div>`;
}

function budgetProgressItem(b) {
  const pct = b.progress;
  const cls = b.over ? 'over' : (pct > 85 ? 'warn' : '');
  return `<div class="bp-item">
    <div class="bp-top"><span class="bp-name">${escapeHtml(b.budget.name)}</span><span class="bp-figs">${formatMoney(b.spent)} / ${formatMoney(b.effectiveAllocated)}</span></div>
    <div class="progress thin"><div class="progress-fill ${cls}" style="width:${pct}%"></div></div>
  </div>`;
}
function goalProgressItem(g) {
  return `<div class="bp-item">
    <div class="bp-top"><span class="bp-name">${escapeHtml(g.goal.name)}</span><span class="bp-figs">${formatMoney(g.goal.current)} / ${formatMoney(g.goal.target)}</span></div>
    <div class="progress thin"><div class="progress-fill" style="width:${g.progress}%"></div></div>
  </div>`;
}
function billUpcomingItem(b) {
  const status = Bills.effectiveStatus(b);
  const color = status === 'Late' ? 'coral' : status === 'Paid' ? 'mint' : 'amber';
  const days = daysUntil(b.dueDate);
  return `<div class="bill-upcoming-item">
    <span class="bu-dot" style="background:var(--${color});"></span>
    <div class="bu-main"><div class="bu-name">${escapeHtml(b.name)}</div><div class="bu-date">${days < 0 ? Math.abs(days) + 'd overdue' : 'Due in ' + days + 'd'} · ${formatDate(b.dueDate)}</div></div>
    <div class="bu-amount">${formatMoney(Bills.billRemaining(b))}</div>
  </div>`;
}

/** Builds the combined labels + padded actual/projected arrays that
 *  Charts.renderAreaWithForecast needs, from a historical netWorthTimeline()
 *  result and a forecastNetWorth() result. Shared by the dashboard and
 *  Analytics page net worth charts so the padding logic lives in one place. */
function buildNetWorthForecastChartData(historicalPoints, forecast) {
  const histLabels = historicalPoints.map(p => p.date === 'Start' ? 'Start' : formatDate(p.date));
  const forecastLabels = forecast.points.map(p => formatDate(p.date));
  const histData = historicalPoints.map(p => p.netWorth);
  const actualData = [...histData, ...forecast.points.map(() => null)];
  const projectedData = histData.map(() => null);
  projectedData[projectedData.length - 1] = histData[histData.length - 1];
  forecast.points.forEach(p => projectedData.push(p.netWorth));
  return { labels: [...histLabels, ...forecastLabels], actualData, projectedData };
}

function renderDashboardCharts() {
  const t = Charts.getThemeColors();
  const nwt = Analytics.netWorthTimeline(30);
  const forecast = dashboardCtx.forecast;
  const nw = buildNetWorthForecastChartData(nwt, forecast);
  Charts.renderAreaWithForecast('chartNetWorthTrend', nw.labels, nw.actualData, nw.projectedData, t.gold, t);

  const cf = Analytics.cashFlow(6);
  Charts.renderLine('chartCashFlow', cf.map(m => m.label), [
    { label: 'Income', data: cf.map(m => m.income), borderColor: t.mint, backgroundColor: 'transparent' },
    { label: 'Expense', data: cf.map(m => m.expense), borderColor: t.coral, backgroundColor: 'transparent' },
  ], { theme: t });

  const exp = Analytics.expenseByCategory({ from: monthKey(todayISO()) + '-01', to: monthKey(todayISO()) + '-31' });
  const top = exp.slice(0, 6);
  Charts.renderDonut('chartExpenseDonut', top.map(c => c.category), top.map(c => c.amount), top.map((c, i) => Charts.PALETTE[i % Charts.PALETTE.length]), t);
  document.getElementById('expenseDonutLegend').innerHTML = top.length ? top.map((c, i) => legendItem(Charts.PALETTE[i % Charts.PALETTE.length], c.category, formatMoney(c.amount))).join('') : '<span class="text-low" style="font-size:12px;">No expenses this month yet.</span>';

  const dist = Analytics.walletDistribution();
  Charts.renderDonut('chartWalletDonut', dist.map(w => w.name), dist.map(w => Math.max(0, w.balance)), dist.map(w => w.color), t);
  document.getElementById('walletDonutLegend').innerHTML = dist.length ? dist.map(w => legendItem(w.color, w.name, formatMoney(w.balance))).join('') : '';
}
function legendItem(color, label, value) {
  return `<span class="legend-item"><span class="legend-dot" style="background:${color}"></span>${escapeHtml(label)} <span class="text-low">${value}</span></span>`;
}
function getCss(varName) { return getComputedStyle(document.documentElement).getPropertyValue(varName).trim(); }

/* ============================================================
   WALLETS
   ============================================================ */
function renderWallets() {
  const showArchived = currentSubState.showArchived || false;
  const wallets = Wallets.getWallets({ includeArchived: showArchived }).filter(w => showArchived ? true : !w.archived);
  return `
  <div class="page-head">
    <div><h1>Wallets</h1><p>${wallets.length} wallet${wallets.length === 1 ? '' : 's'} · Total ${formatMoney(Wallets.totalBalance())}</p></div>
    <div class="page-head-actions">
      <button class="filter-pill ${showArchived ? 'active' : ''}" data-action="toggle-archived"><i class="fa-solid fa-box-archive"></i> Show archived</button>
      <button class="btn btn-primary" data-action="add-wallet"><i class="fa-solid fa-plus"></i> New Wallet</button>
    </div>
  </div>
  <div class="wallet-grid">
    ${wallets.map(walletCardHtml).join('')}
    <div class="add-wallet-card" data-action="add-wallet"><i class="fa-solid fa-plus"></i><span>Add Wallet</span></div>
  </div>`;
}

function walletCardHtml(w) {
  return `
  <div class="wallet-card ${w.archived ? 'archived' : ''}" style="--wc-color:${w.color}" data-action="open-wallet" data-id="${w.id}">
    <div class="wallet-card-top">
      <div class="wc-icon" style="background:${w.color}"><i class="${w.icon}"></i></div>
      <div class="wallet-card-top-actions">
        <span class="wallet-drag-handle" title="Drag to reorder" onclick="event.stopPropagation()"><i class="fa-solid fa-grip-vertical"></i></span>
        <div class="dropdown">
          <button class="wc-menu-btn" data-action="wallet-menu" data-id="${w.id}" onclick="event.stopPropagation()"><i class="fa-solid fa-ellipsis-vertical"></i></button>
        </div>
      </div>
    </div>
    <div class="wc-name">${escapeHtml(w.name)}</div>
    <div class="wc-type">${escapeHtml(w.type)}${w.archived ? ' · Archived' : ''}</div>
    <div class="wc-balance mono">${formatMoney(w.balance)}</div>
    <div class="wc-footer"><span>Initial: ${formatMoney(w.initialBalance)}</span></div>
  </div>`;
}

function openWalletDetail(id) {
  const w = Wallets.getWallet(id);
  if (!w) return;
  const timeline = Wallets.walletBalanceTimeline(id, 14);
  const txns = Txns.getTransactions({ walletId: id }).slice(0, 8);
  const body = `
    <div class="wallet-detail-header">
      <div class="wd-icon" style="background:${w.color}"><i class="${w.icon}"></i></div>
      <div><h2>${escapeHtml(w.name)}</h2><div class="wd-sub">${escapeHtml(w.type)} · Created ${formatDate(w.createdAt.slice(0,10))}</div></div>
    </div>
    <div class="grid grid-2" style="margin-bottom:16px;">
      <div class="stat-card accent-mint"><div class="stat-label">Current Balance</div><div class="stat-value mono">${formatMoney(w.balance)}</div></div>
      <div class="stat-card accent-blue"><div class="stat-label">Initial Balance</div><div class="stat-value mono">${formatMoney(w.initialBalance)}</div></div>
    </div>
    <div class="card" style="margin-bottom:16px;padding:14px;">
      <div class="card-title-row"><h3 style="font-size:13px;">Balance Timeline</h3></div>
      <div class="chart-box"><canvas id="chartWalletTimeline"></canvas></div>
    </div>
    ${w.notes ? `<div class="form-group"><span class="form-label">Notes</span><p style="font-size:13px;color:var(--text-mid);">${escapeHtml(w.notes)}</p></div>` : ''}
    <div class="card-title-row"><h3 style="font-size:13px;">Recent Activity</h3></div>
    <div class="recent-tx-list">${txns.length ? txns.map(txRowHtml).join('') : emptyState('fa-regular fa-file-lines', 'No activity', 'This wallet has no transactions yet.')}</div>
  `;
  const footer = `
    <button class="btn btn-ghost" data-action="wallet-history" data-id="${w.id}"><i class="fa-solid fa-clock-rotate-left"></i> Full History</button>
    <button class="btn btn-secondary" data-action="edit-wallet" data-id="${w.id}"><i class="fa-solid fa-pen"></i> Edit</button>
    <button class="btn btn-primary" data-action="quick-transfer-from" data-id="${w.id}"><i class="fa-solid fa-right-left"></i> Transfer</button>
  `;
  openModal(w.name, body, footer, { size: 'modal-lg' });
  const t = timeline;
  Charts.renderArea('chartWalletTimeline', t.map(p => p.date === 'start' ? 'Start' : formatDate(p.date)), { label: 'Balance', data: t.map(p => p.balance) }, w.color);
}

function walletFormHtml(w = null) {
  const isEdit = !!w;
  return `
  <form id="walletForm">
    <div class="form-group">
      <label class="form-label">Wallet Name</label>
      <input class="form-input" name="name" placeholder="e.g. GCash" value="${w ? escapeHtml(w.name) : ''}" required>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">${isEdit ? 'Initial Balance' : 'Starting Balance'}</label>
        <input class="form-input" name="initialBalance" type="number" step="0.01" value="${w ? w.initialBalance : '0'}" required>
      </div>
      <div class="form-group">
        <label class="form-label">Wallet Type</label>
        <select class="form-select" name="type">
          ${Wallets.walletTypes().map(t => `<option value="${t}" ${w && w.type === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">Color</label>
      <div class="color-swatch-row" id="colorSwatchRow">
        ${WALLET_COLORS.map(c => `<div class="color-swatch ${w && w.color === c ? 'selected' : (!w && c === WALLET_COLORS[0] ? 'selected' : '')}" style="background:${c}" data-color="${c}"></div>`).join('')}
      </div>
      <input type="hidden" name="color" value="${w ? w.color : WALLET_COLORS[0]}">
    </div>
    <div class="form-group">
      <label class="form-label">Icon</label>
      <div class="icon-picker" id="iconPicker">
        ${WALLET_ICONS.map(ic => `<div class="icon-opt ${w && w.icon === ic ? 'selected' : (!w && ic === WALLET_ICONS[0] ? 'selected' : '')}" data-icon="${ic}"><i class="${ic}"></i></div>`).join('')}
      </div>
      <input type="hidden" name="icon" value="${w ? w.icon : WALLET_ICONS[0]}">
    </div>
    <div class="form-group">
      <label class="form-label">Notes</label>
      <textarea class="form-textarea" name="notes" placeholder="Optional notes...">${w ? escapeHtml(w.notes) : ''}</textarea>
    </div>
  </form>`;
}

function openWalletForm(existing = null) {
  closeModal();
  setTimeout(() => {
    openModal(existing ? 'Edit Wallet' : 'New Wallet', walletFormHtml(existing), `
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" data-action="save-wallet" data-id="${existing ? existing.id : ''}"><i class="fa-solid fa-check"></i> ${existing ? 'Save Changes' : 'Create Wallet'}</button>
    `);
    document.querySelectorAll('#colorSwatchRow .color-swatch').forEach(sw => sw.addEventListener('click', () => {
      document.querySelectorAll('#colorSwatchRow .color-swatch').forEach(s => s.classList.remove('selected'));
      sw.classList.add('selected');
      document.querySelector('#walletForm [name="color"]').value = sw.dataset.color;
    }));
    document.querySelectorAll('#iconPicker .icon-opt').forEach(op => op.addEventListener('click', () => {
      document.querySelectorAll('#iconPicker .icon-opt').forEach(o => o.classList.remove('selected'));
      op.classList.add('selected');
      document.querySelector('#walletForm [name="icon"]').value = op.dataset.icon;
    }));
  }, 60);
}

function saveWalletFromForm(id) {
  const form = document.getElementById('walletForm');
  const fd = new FormData(form);
  const data = Object.fromEntries(fd.entries());
  if (!data.name || !data.name.trim()) { toast('Please enter a wallet name.', 'error'); return; }
  if (id) { Wallets.updateWallet(id, data); toast('Wallet updated.', 'success'); }
  else { Wallets.createWallet(data); toast('Wallet created.', 'success'); }
  closeModal();
  rerender();
}

/* ============================================================
   TRANSACTIONS
   ============================================================ */
function txTableBodyHtml(list) {
  return list.length ? list.map(txTableRow).join('') : `<tr><td colspan="8"><div class="table-empty"><i class="fa-regular fa-file-lines"></i>No transactions match your filters.</div></td></tr>`;
}

function txFilterPillsHtml(f) {
  return `
    ${(f.query||f.type||f.category||f.walletId||f.flagged||f.tag) ? `<button class="filter-pill" data-action="clear-tx-filters"><i class="fa-solid fa-xmark"></i> Clear</button>` : ''}
    <button class="filter-pill ${f.flagged ? 'active' : ''}" data-action="toggle-flagged-filter"><i class="fa-solid fa-flag"></i> Needs Review</button>
    ${f.tag ? `<button class="filter-pill active" data-action="filter-by-tag" data-tag="">#${escapeHtml(f.tag)} <i class="fa-solid fa-xmark"></i></button>` : ''}`;
}

function renderTransactions() {
  const f = currentSubState.filters || {};
  const list = Txns.getTransactions(f);
  return `
  <div class="page-head">
    <div><h1>Transactions</h1><p>${list.length} record${list.length === 1 ? '' : 's'} found</p></div>
    <div class="page-head-actions">
      <button class="btn btn-secondary" data-action="export-tx-csv"><i class="fa-solid fa-file-csv"></i> CSV</button>
      <button class="btn btn-secondary" data-action="export-tx-xlsx"><i class="fa-solid fa-file-excel"></i> Excel</button>
      <button class="btn btn-primary" data-action="quick-add"><i class="fa-solid fa-plus"></i> Add Transaction</button>
    </div>
  </div>
  <div class="tx-filter-bar">
    <div class="input-icon-wrap" style="width:240px;"><i class="fa-solid fa-magnifying-glass"></i><input class="form-input" id="txSearchInput" placeholder="Search title, merchant, tag..." value="${f.query || ''}"></div>
    <select class="form-select" id="txTypeFilter" style="width:150px;">
      <option value="">All Types</option>
      ${['income','expense','transfer','adjustment','refund'].map(t => `<option value="${t}" ${f.type===t?'selected':''}>${cap(t)}</option>`).join('')}
    </select>
    <select class="form-select" id="txCategoryFilter" style="width:170px;">
      <option value="">All Categories</option>
      ${state.categories.map(c => `<option value="${c.name}" ${f.category===c.name?'selected':''}>${c.name}</option>`).join('')}
    </select>
    <select class="form-select" id="txWalletFilter" style="width:160px;">
      <option value="">All Wallets</option>
      ${Wallets.getWallets().map(w => `<option value="${w.id}" ${f.walletId===w.id?'selected':''}>${w.name}</option>`).join('')}
    </select>
    <div id="txFilterPills" style="display:contents;">${txFilterPillsHtml(f)}</div>
  </div>
  <div class="table-wrap">
    <table class="data-table">
      <thead><tr><th>Date</th><th>Title</th><th>Category</th><th>Wallet</th><th>Type</th><th>Payment</th><th style="text-align:right;">Amount</th><th></th></tr></thead>
      <tbody>
        ${txTableBodyHtml(list)}
      </tbody>
    </table>
  </div>`;
}

function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function txTableRow(t) {
  const wallet = Wallets.getWallet(t.walletId);
  const toWallet = t.toWalletId ? Wallets.getWallet(t.toWalletId) : null;
  const { sign, cls } = amountSign(t);
  const meta = typeIconMeta(t.type);
  return `
  <tr>
    <td class="text-mid">${formatDate(t.date)}</td>
    <td><strong>${t.flagged ? '<i class="fa-solid fa-flag" style="color:var(--gold);font-size:11px;margin-right:5px;" title="Flagged for review"></i>' : ''}${escapeHtml(t.title)}</strong>${t.merchant ? `<div class="text-low" style="font-size:11px;">${escapeHtml(t.merchant)}</div>` : ''}${(t.tags||[]).length ? `<div class="tx-row-tags">${t.tags.map(tag => `<span class="tx-tag-chip" data-action="filter-by-tag" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</span>`).join('')}</div>` : ''}</td>
    <td>${t.category ? `<span class="badge badge-neutral">${escapeHtml(t.category)}</span>` : '—'}</td>
    <td>${walletChip(wallet)}${toWallet ? ' → ' + walletChip(toWallet) : ''}</td>
    <td><span class="badge ${badgeClassForType(t.type)}"><i class="${meta.icon}"></i> ${cap(t.type)}</span></td>
    <td class="text-mid">${escapeHtml(t.paymentMethod || '—')}</td>
    <td style="text-align:right;" class="mono ${cls}">${sign}${formatMoney(Math.abs(t.amount))}</td>
    <td>
      <div class="row-actions">
        <button class="icon-btn btn-icon-only" data-action="edit-tx" data-id="${t.id}" data-tooltip="Edit"><i class="fa-solid fa-pen" style="font-size:11px;"></i></button>
        <button class="icon-btn btn-icon-only" data-action="delete-tx" data-id="${t.id}" data-tooltip="Delete"><i class="fa-solid fa-trash" style="font-size:11px;"></i></button>
      </div>
    </td>
  </tr>`;
}
function badgeClassForType(type) {
  return { income: 'badge-mint', expense: 'badge-coral', transfer: 'badge-blue', adjustment: 'badge-amber', refund: 'badge-violet' }[type] || 'badge-neutral';
}

/** Filter changes on the Transactions page (search typing, dropdown
 *  changes, clear, flagged toggle, tag filter) patch only what actually
 *  needs to change instead of rebuilding the whole page — see the
 *  surrounding comment block for why (this is what stops the search box
 *  losing focus/cursor position while the user is still typing).
 *  syncControls should be passed when the filter change didn't originate
 *  from the search input or the three selects themselves (e.g. "Clear
 *  filters", or a tag-chip click) — those need their displayed value reset
 *  to match; a change that DID originate from the user directly typing/
 *  selecting doesn't, since the control the user just touched already
 *  shows the right thing. */
function applyTransactionFilters(filters, { syncControls = false } = {}) {
  currentSubState = { filters };
  if (currentRoute !== 'transactions') { navigate('transactions', { filters }); return; }

  const list = Txns.getTransactions(filters);
  const countEl = document.querySelector('.page-head p');
  if (countEl) countEl.textContent = `${list.length} record${list.length === 1 ? '' : 's'} found`;
  const pillsEl = document.getElementById('txFilterPills');
  if (pillsEl) pillsEl.innerHTML = txFilterPillsHtml(filters);
  const tbody = document.querySelector('.data-table tbody');
  if (tbody) tbody.innerHTML = txTableBodyHtml(list);

  if (syncControls) {
    const searchEl = document.getElementById('txSearchInput'); if (searchEl) searchEl.value = filters.query || '';
    const typeEl = document.getElementById('txTypeFilter'); if (typeEl) typeEl.value = filters.type || '';
    const catEl = document.getElementById('txCategoryFilter'); if (catEl) catEl.value = filters.category || '';
    const walletEl = document.getElementById('txWalletFilter'); if (walletEl) walletEl.value = filters.walletId || '';
  }
}

/** Refreshes just the Transactions page's table + count (plus the
 *  persistent topbar's net worth figure, since an edit/delete can change
 *  wallet balances) after a transaction is created, edited, or deleted
 *  while that page is the one currently on screen — nothing else visible
 *  needs to change, since no wallet balances, budgets, or stat cards live
 *  on this page itself. Re-derives the list from the exact same
 *  Txns.getTransactions(currentSubState.filters) call the full page render
 *  would use, so an edit that changes a transaction's category/date/etc.
 *  still correctly makes it appear, disappear, or move within the current
 *  filtered/sorted view — this is not a naive "patch the one row in
 *  place" that could go stale. Every other route keeps calling the
 *  existing rerender(), unchanged — this only ever fires when the
 *  Transactions page itself is what's on screen. */
function refreshTransactionsView() {
  if (currentRoute !== 'transactions') { rerender(); return; }
  const filters = currentSubState.filters || {};
  const list = Txns.getTransactions(filters);
  const countEl = document.querySelector('.page-head p');
  if (countEl) countEl.textContent = `${list.length} record${list.length === 1 ? '' : 's'} found`;
  const tbody = document.querySelector('.data-table tbody');
  if (tbody) tbody.innerHTML = txTableBodyHtml(list);
  updateTopbarNetWorth(); // a create/edit/delete can change wallet balances, and net worth lives in the persistent topbar, visible on every route
}

function transactionFormHtml(t = null, presetType = 'expense') {
  const type = t ? t.type : presetType;
  const wallets = Wallets.getWallets({ includeArchived: false });
  return `
  <form id="txForm">
    <div class="tx-type-selector" id="txTypeSelector">
      ${['income','expense','transfer','adjustment','refund'].map(ty => `<div class="tt-opt ${type===ty?'active '+ty:''}" data-type="${ty}">${cap(ty)}</div>`).join('')}
    </div>
    <input type="hidden" name="type" value="${type}">
    <div class="form-group">
      <div class="amount-currency-prefix"><span class="mono">${Utils.currencySymbol()}</span><input class="amount-input-big" name="amount" type="number" step="0.01" min="0" placeholder="0.00" value="${t ? Math.abs(t.amount) : ''}" required></div>
    </div>
    <div class="form-group">
      <label class="form-label">Title</label>
      <input class="form-input" name="title" placeholder="e.g. Grocery Run" value="${t ? escapeHtml(t.title) : ''}">
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label" id="walletLabel">${type === 'transfer' ? 'From Wallet' : 'Wallet'}</label>
        <select class="form-select" name="walletId" id="walletSelect" required>
          ${wallets.map(w => `<option value="${w.id}" ${t && t.walletId===w.id?'selected':''}>${w.name}</option>`).join('')}
        </select>
      </div>
      <div class="form-group" id="toWalletGroup" style="${type==='transfer'?'':'display:none;'}">
        <label class="form-label">To Wallet</label>
        <select class="form-select" name="toWalletId" id="toWalletSelect">
          ${wallets.map(w => `<option value="${w.id}" ${t && t.toWalletId===w.id?'selected':''}>${w.name}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-group" id="categoryGroup" style="${type==='transfer'?'display:none;':''}">
      <label class="form-label">Category</label>
      <div class="category-picker" id="categoryPicker">
        ${state.categories.map(c => `<div class="cat-opt ${t && t.category===c.name?'selected':''}" data-category="${c.name}"><i class="${c.icon}"></i>${c.name}</div>`).join('')}
      </div>
      <input type="hidden" name="category" value="${t ? (t.category||'') : ''}">
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">Date</label>
        <input class="form-input" name="date" type="date" value="${t ? t.date : todayISO()}">
      </div>
      <div class="form-group">
        <label class="form-label">Time</label>
        <input class="form-input" name="time" type="time" value="${t ? t.time : nowTime()}">
      </div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">Merchant</label>
        <input class="form-input" name="merchant" placeholder="Optional" value="${t ? escapeHtml(t.merchant) : ''}">
      </div>
      <div class="form-group">
        <label class="form-label">Payment Method</label>
        <select class="form-select" name="paymentMethod">
          ${PAYMENT_METHODS.map(p => `<option value="${p}" ${t && t.paymentMethod===p?'selected':''}>${p}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">Status</label>
        <select class="form-select" name="status">
          ${['Cleared','Pending','Reconciled'].map(s => `<option value="${s}" ${t && t.status===s?'selected':''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Receipt filename</label>
        <input class="form-input" name="receiptName" placeholder="receipt.jpg" value="${t ? escapeHtml(t.receiptName) : ''}">
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">Notes</label>
      <textarea class="form-textarea" name="notes" placeholder="Optional notes...">${t ? escapeHtml(t.notes) : ''}</textarea>
    </div>
    <div class="form-group">
      <label class="form-label">Tags</label>
      <input class="form-input" id="tagInputField" placeholder="Type a tag and press Enter" list="existingTagsList">
      <datalist id="existingTagsList">${Txns.getAllTags().map(tag => `<option value="${escapeHtml(tag)}">`).join('')}</datalist>
      <div class="tag-input-list" id="txTagsList"></div>
      <input type="hidden" name="tags" id="txTagsHidden" value="${t && t.tags ? escapeHtml(t.tags.join(',')) : ''}">
    </div>
  </form>`;
}

function openTransactionForm(existing = null, presetType = 'expense') {
  const doOpen = () => {
    openModal(existing ? 'Edit Transaction' : 'Add Transaction', transactionFormHtml(existing, presetType), `
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" data-action="save-tx" data-id="${existing ? existing.id : ''}"><i class="fa-solid fa-check"></i> ${existing ? 'Save Changes' : 'Add Transaction'}</button>
    `, { size: 'modal-lg' });
    wireTxFormInteractivity();
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function wireTxFormInteractivity() {
  document.querySelectorAll('#txTypeSelector .tt-opt').forEach(opt => {
    opt.addEventListener('click', () => {
      document.querySelectorAll('#txTypeSelector .tt-opt').forEach(o => o.className = 'tt-opt');
      opt.classList.add('active', opt.dataset.type);
      document.querySelector('#txForm [name="type"]').value = opt.dataset.type;
      const isTransfer = opt.dataset.type === 'transfer';
      document.getElementById('toWalletGroup').style.display = isTransfer ? '' : 'none';
      document.getElementById('categoryGroup').style.display = isTransfer ? 'none' : '';
      document.getElementById('walletLabel').textContent = isTransfer ? 'From Wallet' : 'Wallet';
      const suggested = Txns.suggestedWalletForCategory(document.querySelector('#txForm [name="category"]').value);
      if (suggested && !isTransfer) document.getElementById('walletSelect').value = suggested;
    });
  });
  document.querySelectorAll('#categoryPicker .cat-opt').forEach(opt => {
    opt.addEventListener('click', () => {
      document.querySelectorAll('#categoryPicker .cat-opt').forEach(o => o.classList.remove('selected'));
      opt.classList.add('selected');
      document.querySelector('#txForm [name="category"]').value = opt.dataset.category;
      const suggested = Txns.suggestedWalletForCategory(opt.dataset.category);
      const type = document.querySelector('#txForm [name="type"]').value;
      if (suggested && type !== 'transfer') document.getElementById('walletSelect').value = suggested;
    });
  });
  wireTagInput();
}

function wireTagInput() {
  const hidden = document.getElementById('txTagsHidden');
  const list = document.getElementById('txTagsList');
  const input = document.getElementById('tagInputField');
  if (!hidden || !list || !input) return;
  let tags = hidden.value ? hidden.value.split(',').filter(Boolean) : [];
  const renderChips = () => {
    list.innerHTML = tags.map(tag => `<span class="tag-chip">${escapeHtml(tag)}<i class="fa-solid fa-xmark" data-tag="${escapeHtml(tag)}"></i></span>`).join('');
    hidden.value = tags.join(',');
    list.querySelectorAll('i').forEach(el => el.addEventListener('click', () => {
      tags = tags.filter(t => t !== el.dataset.tag);
      renderChips();
    }));
  };
  const addFromInput = () => {
    const val = input.value.trim().replace(/,$/, '');
    if (val && !tags.includes(val)) { tags.push(val); renderChips(); }
    input.value = '';
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addFromInput(); }
  });
  input.addEventListener('blur', addFromInput);
  renderChips();
}

function saveTxFromForm(id) {
  const form = document.getElementById('txForm');
  const fd = new FormData(form);
  const data = Object.fromEntries(fd.entries());
  data.tags = (data.tags || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!data.amount || Number(data.amount) <= 0) { toast('Please enter a valid amount.', 'error'); return; }
  if (!data.walletId) { toast('Please select a wallet.', 'error'); return; }
  if (data.type === 'transfer' && data.walletId === data.toWalletId) { toast('Source and destination wallets must differ.', 'error'); return; }
  if (id) {
    Txns.updateTransaction(id, data);
    toast('Transaction updated.', 'success');
  } else {
    // Automation rules only run on new transactions — applying them on
    // every edit too would silently re-force fields the user just
    // deliberately changed, which is the opposite of what editing means.
    const ruled = Automation.applyRules(data);
    Object.assign(data, { category: ruled.category, walletId: ruled.walletId, tags: ruled.tags, flagged: ruled.flagged });
    Txns.createTransaction(data);
    toast(ruled.appliedRuleNames.length ? `Transaction added. Rule applied: ${ruled.appliedRuleNames.join(', ')}.` : 'Transaction added.', 'success');
  }
  closeModal();
  refreshTransactionsView();
}

/* ============================================================
   TRANSFERS (dedicated view)
   ============================================================ */
function renderTransfers() {
  const transfers = Txns.getTransactions({ type: 'transfer' });
  return `
  <div class="page-head">
    <div><h1>Transfers</h1><p>Move money between your wallets. ${transfers.length} transfer${transfers.length===1?'':'s'} recorded.</p></div>
    <div class="page-head-actions">
      <button class="btn btn-primary" data-action="quick-transfer"><i class="fa-solid fa-right-left"></i> New Transfer</button>
    </div>
  </div>
  <div class="table-wrap">
    <table class="data-table">
      <thead><tr><th>Date</th><th>From</th><th>To</th><th>Reason</th><th style="text-align:right;">Amount</th><th></th></tr></thead>
      <tbody>
      ${transfers.length ? transfers.map(t => `
        <tr>
          <td class="text-mid">${formatDate(t.date)}</td>
          <td>${walletChip(Wallets.getWallet(t.walletId))}</td>
          <td>${walletChip(Wallets.getWallet(t.toWalletId))}</td>
          <td class="text-mid">${escapeHtml(t.title)}</td>
          <td style="text-align:right;" class="mono">${formatMoney(t.amount)}</td>
          <td><div class="row-actions"><button class="icon-btn btn-icon-only" data-action="delete-tx" data-id="${t.id}"><i class="fa-solid fa-trash" style="font-size:11px;"></i></button></div></td>
        </tr>`).join('') : `<tr><td colspan="6"><div class="table-empty"><i class="fa-solid fa-right-left"></i>No transfers yet.</div></td></tr>`}
      </tbody>
    </table>
  </div>`;
}

function transferFormHtml(fromId = null) {
  const wallets = Wallets.getWallets({ includeArchived: false });
  return `
  <form id="transferForm">
    <div class="form-group">
      <div class="amount-currency-prefix"><span class="mono">${Utils.currencySymbol()}</span><input class="amount-input-big" name="amount" type="number" step="0.01" min="0" placeholder="0.00" required></div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">From Wallet</label>
        <select class="form-select" name="walletId" required>${wallets.map(w => `<option value="${w.id}" ${fromId===w.id?'selected':''}>${w.name} (${formatMoney(w.balance)})</option>`).join('')}</select>
      </div>
      <div class="form-group">
        <label class="form-label">To Wallet</label>
        <select class="form-select" name="toWalletId" required>${wallets.map(w => `<option value="${w.id}" ${fromId && fromId!==w.id?'':''}>${w.name} (${formatMoney(w.balance)})</option>`).join('')}</select>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">Note</label>
      <input class="form-input" name="title" placeholder="e.g. Monthly savings transfer">
    </div>
    <div class="form-group">
      <label class="form-label">Date</label>
      <input class="form-input" name="date" type="date" value="${todayISO()}">
    </div>
  </form>`;
}

function openTransferForm(fromId = null) {
  const doOpen = () => {
    openModal('Transfer Funds', transferFormHtml(fromId), `
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" data-action="save-transfer"><i class="fa-solid fa-check"></i> Transfer</button>
    `);
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function saveTransferFromForm() {
  const form = document.getElementById('transferForm');
  const fd = new FormData(form);
  const data = Object.fromEntries(fd.entries());
  if (!data.amount || Number(data.amount) <= 0) { toast('Please enter a valid amount.', 'error'); return; }
  if (data.walletId === data.toWalletId) { toast('Please choose two different wallets.', 'error'); return; }
  Txns.createTransaction({ type: 'transfer', title: data.title || 'Wallet Transfer', amount: data.amount, walletId: data.walletId, toWalletId: data.toWalletId, date: data.date, paymentMethod: 'Bank Transfer', category: 'Transfer' });
  toast('Transfer completed.', 'success');
  closeModal();
  rerender();
}

/* ============================================================
   BUDGETS
   ============================================================ */
function renderBudgets() {
  const summaries = Budgets.allBudgetSummaries();
  const totals = summaries.reduce((acc, b) => { acc.allocated += b.effectiveAllocated; acc.spent += b.spent; return acc; }, { allocated: 0, spent: 0 });
  const mode = state.settings.budgetMode;
  const monthIncome = Analytics.dashboardTotals().income || Wallets.netWorth();

  let zeroBasedHtml = '';
  if (mode === 'zero-based') {
    const zb = Budgets.zeroBasedSummary(monthIncome);
    zeroBasedHtml = `
    <div class="card" style="margin-bottom:18px;background:${zb.isBalanced ? 'var(--mint-dim)' : 'var(--amber-dim)'};border-color:${zb.isBalanced?'rgba(95,227,168,0.3)':'rgba(242,178,92,0.3)'};">
      <div class="grid grid-3">
        <div><div class="stat-label">Income</div><div class="stat-value mono">${formatMoney(zb.income)}</div></div>
        <div><div class="stat-label">Allocated</div><div class="stat-value mono">${formatMoney(zb.allocated)}</div></div>
        <div><div class="stat-label">${zb.remaining >= 0 ? 'Remaining To Allocate' : 'Over-allocated'}</div><div class="stat-value mono ${zb.remaining>=0?'text-positive':'text-negative'}">${formatMoney(Math.abs(zb.remaining))}</div></div>
      </div>
      <p style="margin:10px 0 0;font-size:12px;color:var(--text-mid);">${zb.isBalanced ? 'Every peso is allocated. Nicely balanced budget.' : (zb.remaining > 0 ? 'You still have unallocated income — assign it to a budget or goal.' : 'You have allocated more than your income. Consider adjusting.')}</p>
    </div>`;
  }

  return `
  <div class="page-head">
    <div><h1>Budgets</h1><p>${summaries.length} budget${summaries.length===1?'':'s'} · ${formatMoney(totals.spent)} spent of ${formatMoney(totals.allocated)} allocated</p></div>
    <div class="page-head-actions">
      <button class="filter-pill ${mode==='zero-based'?'active':''}" data-action="toggle-budget-mode"><i class="fa-solid fa-scale-balanced"></i> ${mode === 'zero-based' ? 'Zero-Based Mode' : 'Traditional Mode'}</button>
      <button class="btn btn-primary" data-action="add-budget"><i class="fa-solid fa-plus"></i> New Budget</button>
    </div>
  </div>
  ${zeroBasedHtml}
  <div class="grid grid-3">
    ${summaries.length ? summaries.map(budgetCardHtml).join('') : `<div class="empty-state" style="grid-column:1/-1;">${emptyState('fa-solid fa-sliders','No budgets yet','Create your first budget to start tracking spending limits.')}</div>`}
  </div>`;
}

function budgetCardHtml(b) {
  const cls = b.over ? 'over' : (b.progress > 85 ? 'warn' : '');
  const meta = categoryMeta(state.categories, b.budget.category);
  return `
  <div class="card">
    <div class="card-title-row">
      <h3><i class="${meta.icon}" style="margin-right:8px;color:${meta.color};"></i>${escapeHtml(b.budget.name)}</h3>
      <div class="dropdown">
        <button class="icon-btn btn-icon-only" data-action="budget-menu" data-id="${b.budget.id}"><i class="fa-solid fa-ellipsis-vertical"></i></button>
      </div>
    </div>
    <div class="text-mid" style="font-size:11.5px;margin-bottom:10px;">${b.budget.period}${b.over ? ' · <span class="text-negative">Over budget</span>' : ''}${b.budget.rolloverEnabled ? ' · <i class="fa-solid fa-arrow-rotate-right" style="font-size:9px;"></i> Rollover on' : ''}</div>
    <div class="progress" style="margin-bottom:10px;"><div class="progress-fill ${cls}" style="width:${b.progress}%"></div></div>
    <div style="display:flex;justify-content:space-between;font-size:12.5px;">
      <span class="text-mid">Spent <strong class="mono" style="color:var(--text-hi);">${formatMoney(b.spent)}</strong></span>
      <span class="text-mid">of <strong class="mono" style="color:var(--text-hi);">${formatMoney(b.effectiveAllocated)}</strong></span>
    </div>
    ${b.carry ? `<div style="margin-top:4px;font-size:11px;" class="${b.carry<0?'text-negative':'text-positive'}"><i class="fa-solid fa-arrow-rotate-right" style="font-size:9px;"></i> ${b.carry<0?'-':'+'}${formatMoney(Math.abs(b.carry))} carried from last month</div>` : ''}
    <div style="margin-top:6px;font-size:12px;" class="${b.remaining<0?'text-negative':'text-positive'}">${b.remaining<0 ? formatMoney(Math.abs(b.remaining)) + ' over' : formatMoney(b.remaining) + ' remaining'}</div>
  </div>`;
}

function budgetFormHtml(b = null) {
  return `
  <form id="budgetForm">
    <div class="form-group">
      <label class="form-label">Budget Name</label>
      <input class="form-input" name="name" placeholder="e.g. Food & Dining" value="${b ? escapeHtml(b.name) : ''}">
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">Category</label>
        <select class="form-select" name="category" required>
          ${state.categories.map(c => `<option value="${c.name}" ${b && b.category===c.name?'selected':''}>${c.name}</option>`).join('')}
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Allocated Amount</label>
        <input class="form-input" name="allocated" type="number" step="0.01" min="0" value="${b ? b.allocated : ''}" required>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label">Period</label>
      <select class="form-select" name="period" id="budgetPeriodSelect">
        ${['Monthly','Weekly','Biweekly','15th Cutoff','30th Cutoff','Custom'].map(p => `<option value="${p}" ${b && b.period===p?'selected':''}>${p}</option>`).join('')}
      </select>
    </div>
    <div class="form-toggle-row" id="budgetRolloverRow" style="${b && b.period !== 'Monthly' ? 'display:none;' : ''}">
      <div><span class="form-label" style="margin:0;">Roll Over Unused Budget</span><div class="form-hint">Carry leftover (or overspent) amount into next month. Monthly budgets only.</div></div>
      <label class="switch"><input type="checkbox" name="rolloverEnabled" ${b && b.rolloverEnabled ? 'checked' : ''}><span class="slider"></span></label>
    </div>
    ${b && b.rolloverEnabled && b.period === 'Monthly' && b.rolloverCarry ? `<p class="form-hint" style="margin-top:-6px;">Currently carrying <strong class="${b.rolloverCarry<0?'text-negative':'text-positive'}">${b.rolloverCarry<0?'-':'+'}${formatMoney(Math.abs(b.rolloverCarry))}</strong> into this month.</p>` : ''}
  </form>`;
}

function openBudgetForm(existing = null) {
  const doOpen = () => {
    openModal(existing ? 'Edit Budget' : 'New Budget', budgetFormHtml(existing), `
    <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
    <button class="btn btn-primary" data-action="save-budget" data-id="${existing ? existing.id : ''}"><i class="fa-solid fa-check"></i> ${existing ? 'Save' : 'Create Budget'}</button>
  `);
    document.getElementById('budgetPeriodSelect').addEventListener('change', (e) => {
      document.getElementById('budgetRolloverRow').style.display = e.target.value === 'Monthly' ? '' : 'none';
    });
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}
function saveBudgetFromForm(id) {
  const form = document.getElementById('budgetForm');
  const fd = new FormData(form);
  const data = Object.fromEntries(fd.entries());
  data.rolloverEnabled = fd.get('rolloverEnabled') === 'on';
  if (!data.category || !data.allocated) { toast('Please complete all required fields.', 'error'); return; }
  const duplicate = Budgets.getBudgets().find(b => b.id !== id && b.category === data.category && b.period === data.period);
  if (duplicate) { toast(`"${duplicate.name}" already budgets ${data.category} for ${data.period} — edit that one instead of creating a duplicate (duplicates would combine spending).`, 'error'); return; }
  if (!data.name) data.name = data.category;
  if (id) Budgets.updateBudget(id, data); else Budgets.createBudget(data);
  toast(id ? 'Budget updated.' : 'Budget created.', 'success');
  closeModal(); rerender();
}

/* ============================================================
   PAYCHECK ALLOCATOR
   ============================================================ */
function renderPaycheck() {
  const wallets = Wallets.getWallets({ includeArchived: false });
  const rules = Txns.getRules();
  const categories = ['Bills','Savings','Emergency','Allowance','Investment','Shopping','Travel'];
  return `
  <div class="page-head">
    <div><h1>Paycheck Allocator</h1><p>Enter your salary and automatically distribute it across your wallets.</p></div>
  </div>
  <div class="grid grid-1-2">
    <div class="card">
      <div class="card-title-row"><h3>1. Enter Salary</h3></div>
      <div class="form-group">
        <div class="amount-currency-prefix"><span class="mono">${Utils.currencySymbol()}</span><input class="amount-input-big" id="paycheckAmount" type="number" step="0.01" min="0" placeholder="0.00" value="18500"></div>
      </div>
      <div class="form-group">
        <label class="form-label">Source Wallet (where salary lands)</label>
        <select class="form-select" id="paycheckSourceWallet">${wallets.map(w => `<option value="${w.id}">${w.name}</option>`).join('')}</select>
      </div>
      <div class="form-group">
        <label class="form-label">Date</label>
        <input class="form-input" id="paycheckDate" type="date" value="${todayISO()}">
      </div>
      <div class="card-title-row" style="margin-top:20px;"><h3>2. Allocate</h3><span class="card-sub" id="paycheckRemainLabel"></span></div>
      <div id="paycheckAllocRows"></div>
      <button class="btn btn-ghost btn-block" id="paycheckAddRowBtn" style="margin-top:8px;"><i class="fa-solid fa-plus"></i> Add allocation row</button>
    </div>
    <div class="card">
      <div class="card-title-row"><h3>Preview</h3></div>
      <div id="paycheckPreview"></div>
      <button class="btn btn-primary btn-block" id="paycheckApplyBtn" style="margin-top:16px;"><i class="fa-solid fa-check"></i> Allocate &amp; Create Transfers</button>
      <p class="form-hint" style="text-align:center;margin-top:10px;">This creates real transfer transactions and updates wallet balances automatically.</p>
    </div>
  </div>`;
}

let paycheckRows = [];
function initPaycheckWizard() {
  const wallets = Wallets.getWallets({ includeArchived: false });
  const rules = Txns.getRules();
  const categories = ['Bills','Savings','Emergency','Allowance','Investment','Shopping','Travel'];
  paycheckRows = categories.slice(0, 5).map((cat, i) => ({
    id: uid('pr'), category: cat, pct: [30,20,10,15,10][i] || 10,
    walletId: (rules.find(r => r.category === cat) || {}).walletId || (wallets[i % wallets.length] || {}).id,
  }));
  renderPaycheckRows();
  document.getElementById('paycheckAddRowBtn').addEventListener('click', () => {
    paycheckRows.push({ id: uid('pr'), category: categories[0], pct: 0, walletId: wallets[0]?.id });
    renderPaycheckRows();
  });
  document.getElementById('paycheckAmount').addEventListener('input', renderPaycheckPreview);
  document.getElementById('paycheckApplyBtn').addEventListener('click', applyPaycheckAllocation);
  renderPaycheckPreview();
}

function renderPaycheckRows() {
  const wallets = Wallets.getWallets({ includeArchived: false });
  const categories = ['Bills','Savings','Emergency','Allowance','Investment','Shopping','Travel','Food','Others'];
  const wrap = document.getElementById('paycheckAllocRows');
  wrap.innerHTML = paycheckRows.map(r => `
    <div class="form-row" style="grid-template-columns:1.3fr 0.7fr 1.3fr auto;gap:8px;align-items:end;margin-bottom:10px;" data-row-id="${r.id}">
      <div class="form-group" style="margin:0;">
        <label class="form-label">Category</label>
        <select class="form-select pr-category">${categories.map(c => `<option value="${c}" ${r.category===c?'selected':''}>${c}</option>`).join('')}</select>
      </div>
      <div class="form-group" style="margin:0;">
        <label class="form-label">%</label>
        <input class="form-input pr-pct" type="number" min="0" max="100" value="${r.pct}">
      </div>
      <div class="form-group" style="margin:0;">
        <label class="form-label">Wallet</label>
        <select class="form-select pr-wallet">${wallets.map(w => `<option value="${w.id}" ${r.walletId===w.id?'selected':''}>${w.name}</option>`).join('')}</select>
      </div>
      <button class="icon-btn btn-icon-only pr-remove" type="button"><i class="fa-solid fa-trash" style="font-size:11px;"></i></button>
    </div>`).join('');

  wrap.querySelectorAll('[data-row-id]').forEach(rowEl => {
    const id = rowEl.dataset.rowId;
    rowEl.querySelector('.pr-category').addEventListener('change', e => { updateRow(id, { category: e.target.value }); });
    rowEl.querySelector('.pr-pct').addEventListener('input', e => { updateRow(id, { pct: Number(e.target.value) || 0 }); });
    rowEl.querySelector('.pr-wallet').addEventListener('change', e => { updateRow(id, { walletId: e.target.value }); });
    rowEl.querySelector('.pr-remove').addEventListener('click', () => { paycheckRows = paycheckRows.filter(r => r.id !== id); renderPaycheckRows(); renderPaycheckPreview(); });
  });
  renderPaycheckPreview();
}
function updateRow(id, patch) {
  const r = paycheckRows.find(x => x.id === id);
  if (r) Object.assign(r, patch);
  renderPaycheckPreview();
}

function renderPaycheckPreview() {
  const amount = Number(document.getElementById('paycheckAmount')?.value) || 0;
  const totalPct = paycheckRows.reduce((s, r) => s + r.pct, 0);
  const remainPct = round2(100 - totalPct);
  const label = document.getElementById('paycheckRemainLabel');
  if (label) { label.textContent = `${remainPct}% unallocated`; label.style.color = remainPct < 0 ? 'var(--coral)' : 'var(--text-low)'; }
  const preview = document.getElementById('paycheckPreview');
  if (!preview) return;
  const wallets = Wallets.getWallets();
  preview.innerHTML = paycheckRows.map(r => {
    const amt = round2(amount * (r.pct / 100));
    const w = wallets.find(x => x.id === r.walletId);
    return `<div class="bp-item"><div class="bp-top"><span class="bp-name">${r.category} → ${w ? w.name : '—'}</span><span class="bp-figs">${formatMoney(amt)} (${r.pct}%)</span></div><div class="progress thin"><div class="progress-fill" style="width:${Math.min(100,r.pct)}%"></div></div></div>`;
  }).join('') + `<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border-subtle);display:flex;justify-content:space-between;font-weight:700;"><span>Total Allocated</span><span class="mono">${formatMoney(round2(amount * (totalPct/100)))}</span></div>`;
}
function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

function applyPaycheckAllocation() {
  const amount = Number(document.getElementById('paycheckAmount').value) || 0;
  const sourceId = document.getElementById('paycheckSourceWallet').value;
  const date = document.getElementById('paycheckDate').value || todayISO();
  if (amount <= 0) { toast('Enter a salary amount first.', 'error'); return; }
  Txns.createTransaction({ type: 'income', title: 'Paycheck Received', amount, walletId: sourceId, category: 'Salary', date, paymentMethod: 'Bank Transfer' });
  paycheckRows.forEach(r => {
    const amt = round2(amount * (r.pct / 100));
    if (amt <= 0 || !r.walletId || r.walletId === sourceId) return;
    Txns.createTransaction({ type: 'transfer', title: `Paycheck Allocation: ${r.category}`, amount: amt, walletId: sourceId, toWalletId: r.walletId, category: r.category, date, paymentMethod: 'Bank Transfer' });
    Txns.setRule(r.category, r.walletId);
  });
  toast('Paycheck allocated across wallets!', 'success');
  navigate('dashboard');
}

/* ============================================================
   SAVINGS GOALS
   ============================================================ */
function renderGoals() {
  const goals = Goals.getGoals().map(g => ({ goal: g, ...Goals.goalSummary(g) }));
  return `
  <div class="page-head">
    <div><h1>Savings Goals</h1><p>${goals.length} goal${goals.length===1?'':'s'} in progress</p></div>
    <div class="page-head-actions"><button class="btn btn-primary" data-action="add-goal"><i class="fa-solid fa-plus"></i> New Goal</button></div>
  </div>
  <div class="grid grid-3">
    ${goals.length ? goals.map(goalCardHtml).join('') : `<div style="grid-column:1/-1;">${emptyState('fa-solid fa-bullseye','No savings goals yet','Set a target and start building toward it.')}</div>`}
  </div>`;
}
function goalCardHtml(g) {
  const wallet = g.goal.walletId ? Wallets.getWallet(g.goal.walletId) : null;
  return `
  <div class="card">
    <div class="card-title-row">
      <h3><i class="fa-solid fa-bullseye" style="margin-right:8px;color:var(--gold);"></i>${escapeHtml(g.goal.name)}</h3>
      <div class="dropdown"><button class="icon-btn btn-icon-only" data-action="goal-menu" data-id="${g.goal.id}"><i class="fa-solid fa-ellipsis-vertical"></i></button></div>
    </div>
    <div class="text-mid" style="font-size:11.5px;margin-bottom:10px;">${wallet ? 'Linked to ' + escapeHtml(wallet.name) : 'No linked wallet'}${g.goal.deadline ? ' · Due ' + formatDate(g.goal.deadline) : ''}</div>
    <div class="progress" style="margin-bottom:10px;"><div class="progress-fill" style="width:${g.progress}%;${g.complete ? 'background:linear-gradient(90deg,var(--gold),var(--mint));' : ''}"></div></div>
    <div style="display:flex;justify-content:space-between;font-size:12.5px;">
      <span class="text-mid">${formatMoney(g.goal.current)} <span style="color:var(--text-low)">of</span> ${formatMoney(g.goal.target)}</span>
      <span class="text-gold" style="font-weight:700;">${g.progress}%</span>
    </div>
    ${g.complete ? `<div class="badge badge-gold" style="margin-top:10px;"><i class="fa-solid fa-trophy"></i> Goal Reached!</div>` : `
    <button class="btn btn-secondary btn-block" style="margin-top:14px;" data-action="contribute-goal" data-id="${g.goal.id}"><i class="fa-solid fa-plus"></i> Add Contribution</button>`}
  </div>`;
}
function goalFormHtml(g = null) {
  const wallets = Wallets.getWallets({ includeArchived: false });
  return `
  <form id="goalForm">
    <div class="form-group"><label class="form-label">Goal Name</label><input class="form-input" name="name" placeholder="e.g. Japan Trip 2027" value="${g?escapeHtml(g.name):''}" required></div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Target Amount</label><input class="form-input" name="target" type="number" step="0.01" min="0" value="${g?g.target:''}" required></div>
      <div class="form-group"><label class="form-label">Current Amount</label><input class="form-input" name="current" type="number" step="0.01" min="0" value="${g?g.current:'0'}"></div>
    </div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Deadline</label><input class="form-input" name="deadline" type="date" value="${g&&g.deadline?g.deadline:''}"></div>
      <div class="form-group"><label class="form-label">Linked Wallet</label><select class="form-select" name="walletId"><option value="">None</option>${wallets.map(w=>`<option value="${w.id}" ${g&&g.walletId===w.id?'selected':''}>${w.name}</option>`).join('')}</select></div>
    </div>
    <div class="form-group"><label class="form-label">Notes</label><textarea class="form-textarea" name="notes" placeholder="Optional notes...">${g?escapeHtml(g.notes):''}</textarea></div>
  </form>`;
}
function openGoalForm(existing = null) {
  const doOpen = () => openModal(existing?'Edit Goal':'New Savings Goal', goalFormHtml(existing), `
    <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
    <button class="btn btn-primary" data-action="save-goal" data-id="${existing?existing.id:''}"><i class="fa-solid fa-check"></i> ${existing?'Save':'Create Goal'}</button>`);
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen,60); } else doOpen();
}
function saveGoalFromForm(id) {
  const data = Object.fromEntries(new FormData(document.getElementById('goalForm')).entries());
  if (!data.name || !data.target) { toast('Please complete required fields.', 'error'); return; }
  if (id) Goals.updateGoal(id, data); else Goals.createGoal(data);
  toast(id?'Goal updated.':'Goal created.', 'success');
  closeModal(); rerender();
}
function openContributeForm(id) {
  const g = Goals.getGoal(id);
  if (!g) return;
  const wallets = Wallets.getWallets({ includeArchived: false });
  const body = `
  <form id="contribForm">
    <div class="form-group"><div class="amount-currency-prefix"><span class="mono">${Utils.currencySymbol()}</span><input class="amount-input-big" name="amount" type="number" step="0.01" min="0" placeholder="0.00" required></div></div>
    <div class="form-group"><label class="form-label">From Wallet (optional — records a transfer)</label>
      <select class="form-select" name="sourceWalletId"><option value="">Don't record a transfer</option>${wallets.map(w=>`<option value="${w.id}">${w.name} (${formatMoney(w.balance)})</option>`).join('')}</select>
    </div>
  </form>`;
  const doOpen = () => openModal(`Contribute to "${g.name}"`, body, `
    <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
    <button class="btn btn-primary" data-action="save-contribution" data-id="${id}"><i class="fa-solid fa-check"></i> Add Contribution</button>`);
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen,60); } else doOpen();
}
function saveContributionFromForm(id) {
  const data = Object.fromEntries(new FormData(document.getElementById('contribForm')).entries());
  if (!data.amount || Number(data.amount) <= 0) { toast('Enter a valid amount.', 'error'); return; }
  Goals.contributeToGoal(id, data.amount, data.sourceWalletId || null);
  toast('Contribution added.', 'success');
  closeModal(); rerender();
}

/* ============================================================
   BILLS
   ============================================================ */
function renderBills() {
  const bills = Bills.getBills();
  const summary = Bills.billsSummary();
  const dismissed = new Set(state.dismissedRecurringKeys || []);
  const detected = Analytics.detectRecurringCharges().filter(d => !dismissed.has(d.key));
  return `
  <div class="page-head">
    <div><h1>Bills</h1><p>${summary.upcoming} upcoming · ${summary.late} late · ${formatMoney(summary.totalDue)} due</p></div>
    <div class="page-head-actions"><button class="btn btn-primary" data-action="add-bill"><i class="fa-solid fa-plus"></i> New Bill</button></div>
  </div>
  ${detected.length ? `
  <div class="card" style="margin-bottom:20px;border-color:rgba(230,180,80,0.25);">
    <div class="card-title-row">
      <h3 style="font-size:14px;"><i class="fa-solid fa-magnifying-glass-dollar" style="color:var(--gold);margin-right:6px;"></i>Detected Recurring Charges</h3>
      <span class="card-sub">${detected.length} found</span>
    </div>
    <p class="form-hint" style="margin-bottom:14px;">These expenses repeat on a regular schedule but aren't tracked as a Bill yet — spotting subscriptions you might've forgotten about.</p>
    ${detected.map(recurringChargeCardHtml).join('')}
  </div>` : ''}
  <div class="table-wrap">
    <table class="data-table">
      <thead><tr><th>Bill</th><th>Category</th><th>Wallet</th><th>Due Date</th><th>Recurrence</th><th>Status</th><th style="text-align:right;">Amount</th><th></th></tr></thead>
      <tbody>
      ${bills.length ? bills.map(billRowHtml).join('') : `<tr><td colspan="8"><div class="table-empty"><i class="fa-solid fa-file-invoice-dollar"></i>No bills tracked yet.</div></td></tr>`}
      </tbody>
    </table>
  </div>`;
}

/** Bills only support Weekly/Monthly/Yearly (+ semi-monthly cutoffs) recurrence,
 *  so a detected biweekly or quarterly cadence maps to its closest supported
 *  option — the recurrence dropdown stays fully editable before saving, so
 *  this is just a reasonable starting point, not a silent decision. */
function billRecurrenceForCadence(cadenceKey) {
  return { weekly: 'Weekly', biweekly: 'Weekly', monthly: 'Monthly', quarterly: 'Monthly', yearly: 'Yearly' }[cadenceKey] || 'Monthly';
}

function recurringChargeCardHtml(d) {
  const confBadge = d.confidence === 'high' ? 'badge-mint' : 'badge-amber';
  return `
  <div class="recurring-charge-row">
    <div class="rc-icon"><i class="fa-solid fa-rotate"></i></div>
    <div class="rc-info">
      <div class="rc-name">${escapeHtml(d.name)} <span class="badge ${confBadge}" style="font-size:9.5px;">${d.confidence === 'high' ? 'Likely' : 'Possible'}</span></div>
      <div class="rc-meta">${d.cadenceLabel} · ${d.occurrences} charges seen · last on ${formatDate(d.lastDate)} · ~${formatMoney(d.monthlyCost)}/mo</div>
    </div>
    <div class="rc-amount mono">${formatMoney(d.amount)}</div>
    <div class="rc-actions">
      <button class="btn btn-secondary btn-sm" data-action="convert-recurring-to-bill" data-key="${d.key}"><i class="fa-solid fa-file-invoice-dollar"></i> Convert to Bill</button>
      <button class="icon-btn btn-icon-only" data-action="dismiss-recurring" data-key="${d.key}" title="Dismiss"><i class="fa-solid fa-xmark" style="font-size:11px;"></i></button>
    </div>
  </div>`;
}
function billRowHtml(b) {
  const status = Bills.effectiveStatus(b);
  const badgeCls = status === 'Late' ? 'badge-coral' : status === 'Paid' ? 'badge-mint' : 'badge-amber';
  const wallet = b.walletId ? Wallets.getWallet(b.walletId) : null;
  const remaining = Bills.billRemaining(b);
  const cycleTotal = Bills.billCycleTotal(b);
  const progress = Bills.billProgress(b);
  const hasPartial = (b.amountPaid || 0) > 0 && status !== 'Paid';
  const hasCarryOver = (b.carryOver || 0) > 0;
  const linkedDebt = b.linkedDebtId ? Debts.getDebt(b.linkedDebtId) : null;
  return `
  <tr>
    <td>
      <strong>${escapeHtml(b.name)}</strong>${b.autopay ? ' <span class="badge badge-blue" style="margin-left:6px;">Autopay</span>' : ''}
      ${linkedDebt ? `<div class="text-mid" style="font-size:10.5px;margin-top:3px;"><i class="fa-solid fa-link" style="font-size:9px;"></i> Also pays down "${escapeHtml(linkedDebt.name)}"</div>` : ''}
      ${hasCarryOver ? `<div class="text-negative" style="font-size:10.5px;margin-top:3px;"><i class="fa-solid fa-arrow-turn-down" style="font-size:9px;"></i> ${formatMoney(b.carryOver)} carried over from last cycle</div>` : ''}
      ${hasPartial ? `
        <div class="progress thin" style="width:130px;margin-top:6px;"><div class="progress-fill" style="width:${progress}%"></div></div>
        <div class="text-low" style="font-size:10.5px;margin-top:3px;">${formatMoney(b.amountPaid)} of ${formatMoney(cycleTotal)} paid</div>
      ` : ''}
    </td>
    <td>${escapeHtml(b.category)}</td>
    <td>${wallet ? walletChip(wallet) : '—'}</td>
    <td class="text-mid">${formatDate(b.dueDate)}</td>
    <td class="text-mid">${b.recurrence}</td>
    <td><span class="badge ${badgeCls}">${status}</span></td>
    <td style="text-align:right;" class="mono">${hasPartial || hasCarryOver ? formatMoney(remaining) + ' left' : formatMoney(b.amount)}</td>
    <td>
      <div class="row-actions">
        ${status !== 'Paid' ? `<button class="icon-btn btn-icon-only" data-action="bill-pay-menu" data-id="${b.id}" data-tooltip="Pay"><i class="fa-solid fa-money-bill-wave" style="font-size:11px;"></i></button>` : ''}
        ${b.lastPayment ? `<button class="icon-btn btn-icon-only" data-action="undo-bill-payment" data-id="${b.id}" data-tooltip="Undo Last Payment"><i class="fa-solid fa-rotate-left" style="font-size:11px;"></i></button>` : ''}
        <button class="icon-btn btn-icon-only" data-action="bill-history" data-id="${b.id}" data-tooltip="Payment History"><i class="fa-solid fa-clock-rotate-left" style="font-size:11px;"></i></button>
        <button class="icon-btn btn-icon-only" data-action="edit-bill" data-id="${b.id}" data-tooltip="Edit"><i class="fa-solid fa-pen" style="font-size:11px;"></i></button>
        <button class="icon-btn btn-icon-only" data-action="delete-bill" data-id="${b.id}" data-tooltip="Delete"><i class="fa-solid fa-trash" style="font-size:11px;"></i></button>
      </div>
    </td>
  </tr>`;
}
function billFormHtml(b = null) {
  const wallets = Wallets.getWallets({ includeArchived: false });
  return `
  <form id="billForm">
    <div class="form-group"><label class="form-label">Bill Name</label><input class="form-input" name="name" placeholder="e.g. Electricity (Meralco)" value="${b?escapeHtml(b.name):''}" required></div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Amount</label><input class="form-input" name="amount" type="number" step="0.01" min="0" value="${b?b.amount:''}" required></div>
      <div class="form-group"><label class="form-label">Category</label><select class="form-select" name="category">${state.categories.map(c=>`<option value="${c.name}" ${b&&b.category===c.name?'selected':''}>${c.name}</option>`).join('')}</select></div>
    </div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Due Date</label><input class="form-input" name="dueDate" type="date" value="${b?b.dueDate:todayISO()}"></div>
      <div class="form-group"><label class="form-label">Recurrence</label><select class="form-select" name="recurrence">${['Monthly','Weekly','15th Cutoff','30th Cutoff','Yearly','One-time'].map(r=>`<option value="${r}" ${b&&b.recurrence===r?'selected':''}>${r}</option>`).join('')}</select></div>
      <p class="form-hint" style="margin:-8px 0 14px;">Use "15th Cutoff" / "30th Cutoff" for semi-monthly bills — each one recurs monthly, landing on the 15th or the last day near the 30th (clamped to shorter months).</p>
    </div>
    <div class="form-group"><label class="form-label">Pay From Wallet</label><select class="form-select" name="walletId"><option value="">None</option>${wallets.map(w=>`<option value="${w.id}" ${b&&b.walletId===w.id?'selected':''}>${w.name}</option>`).join('')}</select></div>
    <div class="form-group">
      <label class="form-label">Link to Debt <span class="text-low">(optional)</span></label>
      <select class="form-select" name="linkedDebtId"><option value="">None — standalone bill</option>${Debts.getDebts().filter(d=>d.balance>0).map(d=>`<option value="${d.id}" ${b&&b.linkedDebtId===d.id?'selected':''}>${d.name} (${formatMoney(d.balance)} left)</option>`).join('')}</select>
      <p class="form-hint">When you pay this bill, the same payment also reduces the linked debt's balance — no double charge, one real payment tagged to both.</p>
    </div>
    <div class="form-toggle-row"><span class="form-label" style="margin:0;">Autopay enabled</span><label class="switch"><input type="checkbox" name="autopay" ${b&&b.autopay?'checked':''}><span class="slider"></span></label></div>
  </form>`;
}
function openBillForm(existing = null) {
  const isEdit = !!existing?.id;
  const doOpen = () => openModal(isEdit?'Edit Bill':'New Bill', billFormHtml(existing), `
    <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
    <button class="btn btn-primary" data-action="save-bill" data-id="${isEdit?existing.id:''}"><i class="fa-solid fa-check"></i> ${isEdit?'Save':'Create Bill'}</button>`);
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen,60); } else doOpen();
}
function saveBillFromForm(id) {
  const form = document.getElementById('billForm');
  const fd = new FormData(form);
  const data = Object.fromEntries(fd.entries());
  data.autopay = fd.get('autopay') === 'on';
  if (!data.name || !data.amount) { toast('Please complete required fields.', 'error'); return; }
  const otherSameCategory = Bills.getBills().filter(b => b.id !== id && b.category === data.category);
  if (id) Bills.updateBill(id, data); else Bills.createBill(data);
  closeModal(); rerender();
  if (otherSameCategory.length) {
    toast(`Heads up: ${otherSameCategory.length} other bill(s) also use "${data.category}" — a Budget for that category will combine all of them.`, 'warning');
  } else {
    toast(id ? 'Bill updated.' : 'Bill created.', 'success');
  }
}

function openPartialPaymentForm(id) {
  const b = Bills.getBill(id);
  if (!b) return;
  const remaining = Bills.billRemaining(b);
  const linkedDebt = b.linkedDebtId ? Debts.getDebt(b.linkedDebtId) : null;
  const doOpen = () => {
    openModal(`Partial Payment — ${b.name}`, `
      <form id="partialPayForm">
        <p class="form-hint" style="margin-bottom:12px;">Remaining balance this cycle: <strong style="color:var(--text-hi);">${formatMoney(remaining)}</strong></p>
        <div class="form-group"><div class="amount-currency-prefix"><span class="mono">${Utils.currencySymbol()}</span><input class="amount-input-big" name="amount" type="number" step="0.01" min="0.01" max="${remaining}" placeholder="0.00" required></div></div>
        <p class="form-hint">Paying the full remaining amount will automatically mark this bill Paid and advance it to the next cycle.${linkedDebt ? ` This also reduces "${escapeHtml(linkedDebt.name)}" by the amount you pay here.` : ''}</p>
      </form>
    `, `
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" id="savePartialPayBtn"><i class="fa-solid fa-check"></i> Record Payment</button>
    `);
    document.getElementById('savePartialPayBtn').addEventListener('click', () => {
      const amt = Number(document.querySelector('#partialPayForm [name="amount"]').value);
      if (!amt || amt <= 0) { toast('Enter a valid amount.', 'error'); return; }
      try {
        const wasFull = amt >= remaining - 0.001;
        Bills.payBill(id, amt);
        toast(wasFull ? 'Bill paid in full.' : 'Partial payment recorded.', 'success');
        closeModal(); rerender();
      } catch (e) { toast(e.message, 'error'); }
    });
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function openBillHistoryModal(id) {
  const b = Bills.getBill(id);
  if (!b) return;
  const history = Bills.billPaymentHistory(id);
  const totalPaid = round2(history.reduce((sum, t) => sum + t.amount, 0));
  const body = `
    <div class="grid grid-2" style="margin-bottom:16px;">
      <div class="stat-card accent-mint"><div class="stat-label">Total Paid (all time)</div><div class="stat-value mono">${formatMoney(totalPaid)}</div></div>
      <div class="stat-card accent-amber"><div class="stat-label">Current Cycle Remaining</div><div class="stat-value mono">${formatMoney(Bills.billRemaining(b))}</div></div>
    </div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Note</th><th style="text-align:right;">Amount</th></tr></thead><tbody>
      ${history.length ? history.map(t => `<tr><td>${formatDate(t.date)}</td><td class="text-mid">${escapeHtml(t.notes || '—')}</td><td style="text-align:right;" class="mono text-negative">-${formatMoney(t.amount)}</td></tr>`).join('') : `<tr><td colspan="3"><div class="table-empty"><i class="fa-solid fa-clock-rotate-left"></i>No payments recorded yet.</div></td></tr>`}
    </tbody></table></div>
  `;
  openModal(`${b.name} — Payment History`, body, `<button class="btn btn-ghost" data-action="close-modal">Close</button>`, { size: 'modal-lg' });
}

/* ============================================================
   REPORTS
   ============================================================ */
function renderReports() {
  return `
  <div class="page-head"><div><h1>Reports</h1><p>Generate and export detailed financial reports.</p></div></div>
  <div class="grid grid-3">
    ${reportCardHtml('fa-solid fa-calendar-days', 'mint', 'Monthly Report', 'Income, expenses, and category breakdown for the selected month.', 'monthly')}
    ${reportCardHtml('fa-solid fa-wallet', 'blue', 'Wallet Report', 'Balances and status across all your wallets.', 'wallet')}
    ${reportCardHtml('fa-solid fa-arrow-up', 'coral', 'Expense Report', 'Where your money went, broken down by category.', 'expense')}
    ${reportCardHtml('fa-solid fa-arrow-down', 'mint', 'Income Report', 'All income sources for a given date range.', 'income')}
    ${reportCardHtml('fa-solid fa-tags', 'blue', 'Tag Report', 'Spending broken down by the tags you\u2019ve added to transactions.', 'tags')}
    ${reportCardHtml('fa-solid fa-sliders', 'amber', 'Budget Report', 'Allocated vs spent across all active budgets.', 'budget')}
    ${reportCardHtml('fa-solid fa-piggy-bank', 'violet', 'Savings Report', 'Progress across all your savings goals.', 'savings')}
  </div>`;
}
function reportCardHtml(icon, accent, title, desc, key) {
  return `
  <div class="card">
    <div class="stat-icon accent-${accent}" style="background:var(--${accent}-dim);color:var(--${accent});margin-bottom:14px;"><i class="${icon}"></i></div>
    <h3 style="font-family:var(--font-display);font-size:15px;margin:0 0 6px;">${title}</h3>
    <p style="font-size:12.5px;color:var(--text-mid);margin:0 0 16px;">${desc}</p>
    <button class="btn btn-secondary btn-block" data-action="generate-report" data-report="${key}"><i class="fa-solid fa-file-lines"></i> Generate</button>
  </div>`;
}

function openReportModal(key) {
  let report, extraForm = '';
  const thisMonth = monthKey(todayISO());
  if (key === 'monthly') report = Reports.generateMonthlyReport(thisMonth);
  else if (key === 'wallet') report = Reports.generateWalletReport();
  else if (key === 'expense') report = Reports.generateExpenseReport(null, null);
  else if (key === 'income') report = Reports.generateIncomeReport(null, null);
  else if (key === 'tags') report = Reports.generateTagReport(null, null);
  else if (key === 'budget') report = Reports.generateBudgetReport();
  else if (key === 'savings') report = Reports.generateSavingsReport();

  const body = `<div id="reportPreviewBody">${reportPreviewHtml(report)}</div>`;
  const footer = `
    <button class="btn btn-ghost" data-action="close-modal">Close</button>
    <button class="btn btn-secondary" data-action="report-print" data-report="${key}"><i class="fa-solid fa-print"></i> Print / PDF</button>
    <button class="btn btn-secondary" data-action="report-json" data-report="${key}"><i class="fa-solid fa-file-code"></i> JSON</button>
    <button class="btn btn-primary" data-action="report-excel" data-report="${key}"><i class="fa-solid fa-file-excel"></i> Excel</button>
  `;
  openModal(report.title, body, footer, { size: 'modal-lg' });
  window.__lastReport = { key, report };
}

function reportPreviewHtml(report) {
  if (report.transactions) {
    return `<div class="grid grid-3" style="margin-bottom:16px;">
      <div class="stat-card accent-mint"><div class="stat-label">Income</div><div class="stat-value mono">${formatMoney(report.income)}</div></div>
      <div class="stat-card accent-coral"><div class="stat-label">Expense</div><div class="stat-value mono">${formatMoney(report.expense)}</div></div>
      <div class="stat-card accent-blue"><div class="stat-label">Net</div><div class="stat-value mono">${formatMoney(report.net)}</div></div>
    </div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Title</th><th>Category</th><th style="text-align:right;">Amount</th></tr></thead><tbody>
      ${report.transactions.slice(0,50).map(t => `<tr><td>${formatDate(t.date)}</td><td>${escapeHtml(t.title)}</td><td>${t.category||'—'}</td><td style="text-align:right;" class="mono">${formatMoney(t.amount)}</td></tr>`).join('') || '<tr><td colspan="4"><div class="table-empty">No records.</div></td></tr>'}
    </tbody></table></div>`;
  }
  if (report.wallets) {
    return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Wallet</th><th>Type</th><th>Status</th><th style="text-align:right;">Balance</th></tr></thead><tbody>
      ${report.wallets.map(w => `<tr><td>${walletChip(w)}</td><td>${w.type}</td><td>${w.archived?'Archived':'Active'}</td><td style="text-align:right;" class="mono">${formatMoney(w.balance)}</td></tr>`).join('')}
    </tbody></table></div>`;
  }
  if (report.categories) {
    const label = report.title === 'Tag Report' ? 'Tag' : 'Category';
    return `<div class="table-wrap"><table class="data-table"><thead><tr><th>${label}</th><th style="text-align:right;">Amount</th></tr></thead><tbody>
      ${report.categories.map(c => `<tr><td>${report.title === 'Tag Report' ? '#' : ''}${c.category}</td><td style="text-align:right;" class="mono">${formatMoney(c.amount)}</td></tr>`).join('') || '<tr><td colspan="2"><div class="table-empty">No data.</div></td></tr>'}
    </tbody></table></div>`;
  }
  if (report.sources) {
    return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Source</th><th style="text-align:right;">Amount</th></tr></thead><tbody>
      ${report.sources.map(c => `<tr><td>${c.category}</td><td style="text-align:right;" class="mono">${formatMoney(c.amount)}</td></tr>`).join('') || '<tr><td colspan="2"><div class="table-empty">No data.</div></td></tr>'}
    </tbody></table></div>`;
  }
  if (report.budgets) {
    return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Budget</th><th style="text-align:right;">Allocated</th><th style="text-align:right;">Spent</th><th style="text-align:right;">Remaining</th></tr></thead><tbody>
      ${report.budgets.map(b => `<tr><td>${b.budget.name}</td><td style="text-align:right;" class="mono">${formatMoney(b.effectiveAllocated)}</td><td style="text-align:right;" class="mono">${formatMoney(b.spent)}</td><td style="text-align:right;" class="mono">${formatMoney(b.remaining)}</td></tr>`).join('') || '<tr><td colspan="4"><div class="table-empty">No budgets.</div></td></tr>'}
    </tbody></table></div>`;
  }
  if (report.goals) {
    return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Goal</th><th style="text-align:right;">Target</th><th style="text-align:right;">Current</th><th>Progress</th></tr></thead><tbody>
      ${report.goals.map(g => `<tr><td>${g.goal.name}</td><td style="text-align:right;" class="mono">${formatMoney(g.goal.target)}</td><td style="text-align:right;" class="mono">${formatMoney(g.goal.current)}</td><td>${g.progress}%</td></tr>`).join('') || '<tr><td colspan="4"><div class="table-empty">No goals.</div></td></tr>'}
    </tbody></table></div>`;
  }
  return '';
}

/* ============================================================
   ANALYTICS
   ============================================================ */
function renderAnalytics() {
  return `
  <div class="page-head"><div><h1>Analytics</h1><p>Deep dive into your spending and saving patterns.</p></div></div>
  <div class="chart-card" style="margin-bottom:18px;">
    <div class="card-title-row"><h3>Net Worth Over Time</h3><span class="card-sub">Reconstructed from your full transaction history</span></div>
    <div class="chart-box chart-box-lg"><canvas id="anChartNetWorth"></canvas></div>
  </div>
  <div class="dash-2col" style="margin-bottom:18px;">
    <div class="chart-card"><div class="card-title-row"><h3>Income vs Expense</h3><span class="card-sub">Last 6 months</span></div><div class="chart-box"><canvas id="anChartIncomeExpense"></canvas></div></div>
    <div class="chart-card"><div class="card-title-row"><h3>Cash Flow (Cumulative)</h3></div><div class="chart-box"><canvas id="anChartCashFlow"></canvas></div></div>
  </div>
  <div class="dash-2col" style="margin-bottom:18px;">
    <div class="chart-card"><div class="card-title-row"><h3>Expense Categories</h3></div><div class="chart-box chart-box-sm"><canvas id="anChartExpenseCat"></canvas></div><div class="chart-legend" id="anExpenseCatLegend"></div></div>
    <div class="chart-card"><div class="card-title-row"><h3>Income Sources</h3></div><div class="chart-box chart-box-sm"><canvas id="anChartIncomeSrc"></canvas></div><div class="chart-legend" id="anIncomeSrcLegend"></div></div>
  </div>
  <div class="dash-2col">
    <div class="chart-card"><div class="card-title-row"><h3>Monthly Spending Trend</h3></div><div class="chart-box"><canvas id="anChartSpendTrend"></canvas></div></div>
    <div class="chart-card"><div class="card-title-row"><h3>Savings Growth</h3></div><div class="chart-box"><canvas id="anChartSavingsGrowth"></canvas></div></div>
  </div>
  <div class="card" style="margin-top:18px;">
    <div class="card-title-row"><h3>Budget Utilization</h3></div>
    <div class="chart-box chart-box-lg"><canvas id="anChartBudgetUtil"></canvas></div>
  </div>
  <div class="chart-card" style="margin-top:18px;">
    <div class="card-title-row"><h3>Wallet Distribution</h3></div>
    <div class="chart-box chart-box-sm"><canvas id="anChartWalletDist"></canvas></div><div class="chart-legend" id="anWalletDistLegend"></div>
  </div>`;
}
function renderAnalyticsCharts() {
  const t = Charts.getThemeColors();
  const nwt = Analytics.netWorthTimeline(60);
  const nwForecast = Analytics.forecastNetWorth(6, 3);
  const nw = buildNetWorthForecastChartData(nwt, nwForecast);
  Charts.renderAreaWithForecast('anChartNetWorth', nw.labels, nw.actualData, nw.projectedData, t.gold, t);

  const ie = Analytics.incomeVsExpenseByMonth(6);
  Charts.renderBar('anChartIncomeExpense', ie.map(m => m.label), [
    { label: 'Income', data: ie.map(m => m.income), backgroundColor: t.mint },
    { label: 'Expense', data: ie.map(m => m.expense), backgroundColor: t.coral },
  ], { theme: t });
  const cf = Analytics.cashFlow(6);
  Charts.renderArea('anChartCashFlow', cf.map(m => m.label), { label: 'Cumulative', data: cf.map(m => m.cumulative) }, t.gold, t);

  const exp = Analytics.expenseByCategory();
  const topExp = exp.slice(0, 7);
  Charts.renderDonut('anChartExpenseCat', topExp.map(c => c.category), topExp.map(c => c.amount), topExp.map((c,i)=>Charts.PALETTE[i%Charts.PALETTE.length]), t);
  document.getElementById('anExpenseCatLegend').innerHTML = topExp.map((c,i)=>legendItem(Charts.PALETTE[i%Charts.PALETTE.length], c.category, formatMoney(c.amount))).join('') || '<span class="text-low" style="font-size:12px;">No expense data.</span>';

  const inc = Analytics.incomeBySource();
  Charts.renderDonut('anChartIncomeSrc', inc.map(c=>c.category), inc.map(c=>c.amount), inc.map((c,i)=>Charts.PALETTE[i%Charts.PALETTE.length]), t);
  document.getElementById('anIncomeSrcLegend').innerHTML = inc.map((c,i)=>legendItem(Charts.PALETTE[i%Charts.PALETTE.length], c.category, formatMoney(c.amount))).join('') || '<span class="text-low" style="font-size:12px;">No income data.</span>';

  const trend = Analytics.monthlySpendingTrend(6);
  Charts.renderBar('anChartSpendTrend', trend.map(t2=>t2.label), [{ label: 'Spending', data: trend.map(t2=>t2.amount), backgroundColor: t.blue }], { theme: t });

  const sg = Analytics.savingsGrowth(6);
  Charts.renderArea('anChartSavingsGrowth', sg.map(s=>s.label), { label: 'Savings Contributions', data: sg.map(s=>s.amount) }, t.mint, t);

  const util = Analytics.budgetUtilization();
  Charts.renderBar('anChartBudgetUtil', util.map(u=>u.name), [
    { label: 'Allocated', data: util.map(u=>u.allocated), backgroundColor: t.borderStrong },
    { label: 'Spent', data: util.map(u=>u.spent), backgroundColor: util.map(u=>u.over?t.coral:t.mint) },
  ], { theme: t });

  const dist = Analytics.walletDistribution();
  Charts.renderDonut('anChartWalletDist', dist.map(w=>w.name), dist.map(w=>Math.max(0,w.balance)), dist.map(w=>w.color), t);
  document.getElementById('anWalletDistLegend').innerHTML = dist.map(w=>legendItem(w.color, w.name, formatMoney(w.balance) + ` (${w.pct}%)`)).join('');
}

/* ============================================================
   SETTINGS
   ============================================================ */
/* ============================================================
   HELP & GUIDE
   ============================================================ */
const HELP_SECTIONS = [
  {
    icon: 'fa-solid fa-wallet', color: 'mint', title: 'Wallets', subtitle: 'Where your money actually lives',
    keywords: 'wallet cash bank account balance archive',
    preview: `<div class="help-preview-wallet">
      <div class="hpw-icon"><i class="fa-solid fa-wallet"></i></div>
      <div class="hpw-text"><div class="hpw-name">Cash Wallet</div><div class="hpw-type">E-wallet</div></div>
      <div class="hpw-amount">₱5,000</div>
    </div>`,
    html: `
      <p>Think of a wallet as any place you keep or owe money — your cash, a bank account, GCash, a credit card. Every peso you track has to belong to one.</p>
      <ul>
        <li><strong>Start here first.</strong> Add each wallet you actually use, with today's real balance.</li>
        <li>Drag a wallet card to reorder it, or tap it to see everything that's happened in it.</li>
        <li>Closed an account? <strong>Archive</strong> it instead of deleting — you keep the history, it just gets out of the way.</li>
      </ul>`,
    route: 'wallets', cta: 'Go to Wallets',
  },
  {
    icon: 'fa-solid fa-right-left', color: 'blue', title: 'Transactions & Tags', subtitle: 'Every peso in or out, logged',
    keywords: 'transaction income expense transfer refund adjustment category tag flag',
    preview: `<div class="help-preview-tx">
      <div class="hpt-row"><span class="hpt-dot income"><i class="fa-solid fa-arrow-down"></i></span><span class="hpt-label">Salary</span><span class="hpt-amt income">+₱25,000</span></div>
      <div class="hpt-row"><span class="hpt-dot expense"><i class="fa-solid fa-arrow-up"></i></span><span class="hpt-label">Groceries</span><span class="hpt-amt expense">-₱850</span></div>
    </div>`,
    html: `
      <p>A transaction is just "money moved." Five kinds: <strong>Income</strong> (money in), <strong>Expense</strong> (money out), <strong>Transfer</strong> (between your own wallets), <strong>Refund</strong>, and <strong>Adjustment</strong> (fixing a wrong balance).</p>
      <ul>
        <li>Tap the <strong>+</strong> button anywhere in the app to log one — it only takes a few seconds.</li>
        <li>Pick a <strong>category</strong> so your charts and reports make sense later — this is the single most useful habit in the whole app.</li>
        <li><strong>Tags</strong> are optional extra labels (like "business trip" or "Christmas") — type one and hit Enter. Tap any tag chip later to instantly filter by it.</li>
        <li>Not sure what a transaction is for yet? Mark it <strong>flagged for review</strong> and sort it out later.</li>
      </ul>`,
    route: 'transactions', cta: 'Go to Transactions',
  },
  {
    icon: 'fa-solid fa-robot', color: 'violet', title: 'Automation Rules', subtitle: 'Let the app categorize things for you',
    keywords: 'automation rules category wallet default recurring auto',
    preview: `<div class="help-preview-flow">
      <span class="hpf-chip if">If merchant has "Netflix"</span>
      <i class="fa-solid fa-arrow-right hpf-arrow"></i>
      <span class="hpf-chip then">Set category: Subscriptions</span>
    </div>`,
    html: `
      <p>Tired of picking the same category for the same transaction every single time? Set a rule once, in <strong>Settings → Automation Rules</strong>, and the app does it for you from then on.</p>
      <ul>
        <li>Example: <em>if the merchant contains "Netflix" → set category to Subscriptions.</em></li>
        <li>Rules only apply to <strong>new</strong> transactions automatically — use <strong>Run on Existing</strong> if you want a rule to clean up your past entries too.</li>
        <li>There's also a simpler shortcut, <strong>Default Wallets by Category</strong> — pick a category and its usual wallet fills in by itself.</li>
      </ul>`,
    route: 'settings', cta: 'Go to Settings',
  },
  {
    icon: 'fa-solid fa-sliders', color: 'gold', title: 'Budgets', subtitle: 'A spending limit that keeps you honest',
    keywords: 'budget zero-based rollover allocation envelope',
    preview: `<div class="help-preview-budget">
      <div class="hpb-top"><span>Groceries</span><span class="mono">₱3,200 / ₱5,000</span></div>
      <div class="progress thin"><div class="progress-fill" style="width:64%"></div></div>
    </div>`,
    html: `
      <p>Pick a category and set how much you want to spend on it per month. The app tracks it automatically as you log expenses — no manual math.</p>
      <ul>
        <li>You don't have to budget every category — just the ones you actually want to watch.</li>
        <li>Prefer to plan your whole paycheck down to zero? Switch to <strong>Zero-Based</strong> mode in Settings → General.</li>
        <li><strong>Rollover</strong> carries what you didn't spend into next month (or carries an overspend forward as less room) — turn it on per-budget if you want that.</li>
      </ul>`,
    route: 'budgets', cta: 'Go to Budgets',
  },
  {
    icon: 'fa-solid fa-hand-holding-dollar', color: 'coral', title: 'Debts', subtitle: 'Anything you owe and are paying off',
    keywords: 'debt payoff avalanche snowball balance adjustment interest apr',
    preview: `<div class="help-preview-debt">
      <div class="hpd-bar"><div class="hpd-fill" style="width:38%"></div></div>
      <div class="hpd-labels"><span>₱38,000 left</span><span class="text-low">of ₱100,000</span></div>
    </div>`,
    html: `
      <p>Credit cards, loans, anything with a balance you're chipping away at. Enter the amount and how many months you want to pay it off in, and the monthly payment works itself out.</p>
      <ul>
        <li>Statement doesn't match what the app shows? Use <strong>Adjust Balance</strong> — it asks for a reason and keeps a full history, so nothing changes quietly.</li>
        <li>Got more than one debt? The <strong>Payoff Planner</strong> shows you two strategies side by side: pay the highest-interest one first (saves the most money) or the smallest balance first (fastest wins to keep you motivated) — and how much extra you'd save by paying a bit more each month.</li>
      </ul>`,
    route: 'debts', cta: 'Go to Debts',
  },
  {
    icon: 'fa-solid fa-file-invoice-dollar', color: 'amber', title: 'Bills & Subscriptions', subtitle: 'Never get surprised by a due date',
    keywords: 'bills recurring subscription detection due date autopay',
    preview: `<div class="help-preview-bill"><i class="fa-solid fa-calendar-days"></i><div><div class="hpbill-name">Electric Bill</div><div class="hpbill-due text-negative">Due in 3 days</div></div></div>`,
    html: `
      <p>Bills are the recurring stuff — rent, electricity, subscriptions. Set it up once with how often it repeats, and the app reminds you before it's due.</p>
      <ul>
        <li>Repeats weekly, monthly, yearly, or on a specific cutoff day (15th/30th) — whatever matches your actual bill.</li>
        <li>Check the top of the Bills page for <strong>Detected Recurring Charges</strong> — the app quietly notices expenses that repeat on a schedule but were never set up as a Bill. Great for catching a subscription you forgot about.</li>
      </ul>`,
    route: 'bills', cta: 'Go to Bills',
  },
  {
    icon: 'fa-solid fa-bullseye', color: 'mint', title: 'Savings Goals', subtitle: 'Save toward something specific',
    keywords: 'goals savings target contribute',
    preview: `<div class="help-preview-budget"><div class="hpb-top"><span>New Laptop</span><span class="mono">₱18,000 / ₱40,000</span></div><div class="progress thin"><div class="progress-fill" style="width:45%;background:linear-gradient(90deg, var(--blue), #8bb0ff);"></div></div></div>`,
    html: `<p>Set a target amount — a trip, an emergency fund, a gadget — and log contributions whenever you put money toward it. It's tracked on its own, separate from your regular budgets.</p>`,
    route: 'goals', cta: 'Go to Goals',
  },
  {
    icon: 'fa-solid fa-money-check-dollar', color: 'blue', title: 'Paycheck Allocator', subtitle: 'Split a new paycheck in one go',
    keywords: 'paycheck allocator split income',
    html: `<p>Every time income lands, instead of manually moving money to five different places, use the Paycheck Allocator to split it across wallets, budgets, and goals in a single step.</p>`,
    route: 'paycheck', cta: 'Go to Paycheck Allocator',
  },
  {
    icon: 'fa-solid fa-chart-pie', color: 'violet', title: 'Analytics & Reports', subtitle: 'See the big picture',
    keywords: 'analytics reports health score net worth forecast tag report export csv excel',
    preview: `<div class="help-preview-chart"><div class="hpc-bar" style="height:40%"></div><div class="hpc-bar" style="height:70%"></div><div class="hpc-bar" style="height:55%"></div><div class="hpc-bar" style="height:85%"></div><div class="hpc-bar" style="height:60%"></div></div>`,
    html: `
      <ul>
        <li>Your <strong>Financial Health Score</strong> blends savings rate, budget discipline, bill punctuality, and emergency-fund coverage into one easy number.</li>
        <li><strong>Net Worth Trend</strong> shows where your cash has been — and a dashed line projecting where it's headed if your recent habits continue.</li>
        <li><strong>Reports</strong> gives you clean summaries (and CSV/Excel export) for any month, category, wallet, or tag.</li>
      </ul>`,
    route: 'analytics', cta: 'Go to Analytics',
  },
  {
    icon: 'fa-solid fa-lock', color: 'coral', title: 'Security (App Lock)', subtitle: 'Keep this private, even on a shared device',
    keywords: 'security pin lock biometric password',
    preview: `<div class="help-preview-pin">${[1,1,1,0].map(f=>`<span class="hpp-dot ${f?'filled':''}"></span>`).join('')}</div>`,
    html: `
      <p>Turn on a 4-digit PIN in <strong>Settings → Security</strong> so the app doesn't just open for anyone who picks up your device.</p>
      <ul>
        <li>It auto-locks after a few minutes of inactivity (you choose how long), and you can lock it instantly from the sidebar profile menu.</li>
        <li>If your device supports it, turn on <strong>biometric unlock</strong> as a faster shortcut — your PIN still always works as backup.</li>
        <li>No account, no server, no password recovery — "Forgot PIN" removes the lock only, never your data, so you can set a fresh one.</li>
      </ul>`,
    route: 'settings', cta: 'Go to Settings',
  },
  {
    icon: 'fa-solid fa-cloud-arrow-up', color: 'mint', title: 'Backup & Data', subtitle: 'Your data lives only on this device',
    keywords: 'backup restore export import cloud drive dropbox encrypted',
    preview: `<div class="help-preview-cloud"><i class="fa-solid fa-cloud-arrow-up"></i><span class="text-positive"><i class="fa-solid fa-check-circle"></i> Backed up today</span></div>`,
    html: `
      <p>This is the single most important thing to set up. There's no account and no server — if this device is lost, damaged, or its storage is cleared, unbacked-up data is gone for good.</p>
      <ul>
        <li>Go to <strong>Settings → Backup & Data</strong> and hit <strong>Backup Now (Encrypted)</strong>. On most computers you'll be able to choose exactly where it saves — pick a folder your Google Drive or Dropbox already syncs, and you've got a real cloud backup with no extra setup.</li>
        <li>You'll get a gentle reminder if it's been a while since your last backup.</li>
      </ul>`,
    route: 'settings', cta: 'Go to Settings',
  },
  {
    icon: 'fa-solid fa-users', color: 'blue', title: 'Multiple Profiles', subtitle: 'Separate sets of data on one device',
    keywords: 'profile switch multiple household',
    html: `<p>Each profile is completely separate — its own wallets, transactions, everything. Handy for keeping personal and business finances apart. Switch or manage profiles from the menu at the bottom of the sidebar.</p>`,
  },
  {
    icon: 'fa-solid fa-keyboard', color: 'gold', title: 'Command Palette & Shortcuts', subtitle: 'Get anywhere without touching the sidebar',
    keywords: 'keyboard shortcuts command palette search',
    html: `<p>Press <code>Ctrl</code> <code>K</code> (or tap the search bar up top) any time to jump straight to a page or action by typing a few letters.</p>`,
  },
];

function helpQuickStartSteps() {
  const wallets = Wallets.getWallets({ includeArchived: true });
  const txns = Txns.getTransactions();
  const budgets = Budgets.getBudgets();
  const hasDebtOrBill = Debts.getDebts().length > 0 || Bills.getBills().length > 0;
  const backedUp = !!Settings.backupStatus().lastBackupAt;
  const lockOn = Lock.isLockEnabled();
  return [
    { icon: 'fa-solid fa-wallet', title: 'Add your first wallet', desc: 'Cash, bank account, e-wallet — wherever your money actually sits.', done: wallets.length > 0, route: 'wallets' },
    { icon: 'fa-solid fa-right-left', title: 'Log a transaction', desc: 'Tap + anywhere and record something you spent or earned.', done: txns.length > 0, route: 'transactions' },
    { icon: 'fa-solid fa-sliders', title: 'Set a budget', desc: 'Pick one category you want to keep an eye on.', done: budgets.length > 0, route: 'budgets' },
    { icon: 'fa-solid fa-hand-holding-dollar', title: 'Track a debt or bill', desc: 'So it shows up in reminders instead of catching you off guard.', done: hasDebtOrBill, route: 'debts' },
    { icon: 'fa-solid fa-cloud-arrow-up', title: 'Back up your data', desc: 'Everything lives only on this device — protect it in one click.', done: backedUp, route: 'settings' },
    { icon: 'fa-solid fa-lock', title: 'Turn on App Lock', desc: 'Optional, but recommended if anyone else uses this device.', done: lockOn, route: 'settings' },
  ];
}

function renderHelp() {
  const steps = helpQuickStartSteps();
  const doneCount = steps.filter(s => s.done).length;
  const pct = Math.round((doneCount / steps.length) * 100);
  return `
  <div class="page-head"><div><h1>Help &amp; Guide</h1><p>New here? Start with the checklist below, then explore anything you're curious about.</p></div></div>

  <div class="help-flow-card">
    <div class="help-flow-title"><i class="fa-solid fa-diagram-project"></i> How your money flows through the app</div>
    <div class="help-flow-diagram">
      <div class="help-flow-node"><div class="hfn-icon mint"><i class="fa-solid fa-arrow-down"></i></div><span>Income</span></div>
      <i class="fa-solid fa-arrow-right help-flow-arrow"></i>
      <div class="help-flow-node"><div class="hfn-icon blue"><i class="fa-solid fa-wallet"></i></div><span>Wallets</span></div>
      <i class="fa-solid fa-arrow-right help-flow-arrow"></i>
      <div class="help-flow-node"><div class="hfn-icon gold"><i class="fa-solid fa-sliders"></i></div><span>Budgets, Bills, Debts &amp; Goals</span></div>
      <i class="fa-solid fa-arrow-right help-flow-arrow"></i>
      <div class="help-flow-node"><div class="hfn-icon violet"><i class="fa-solid fa-chart-pie"></i></div><span>Reports &amp; Insights</span></div>
    </div>
    <p class="form-hint" style="margin:12px 0 0;">Money comes in, sits in a wallet, gets planned or spent, and every step of that shows up automatically in your charts and reports below. That's the whole idea.</p>
  </div>

  <div class="help-checklist-card">
    <div class="help-checklist-top">
      <div><div class="help-flow-title" style="margin-bottom:2px;"><i class="fa-solid fa-list-check"></i> Getting Started Checklist</div><span class="card-sub">${doneCount} of ${steps.length} done</span></div>
      <div class="help-progress-ring" style="--pct:${pct}"><span>${pct}%</span></div>
    </div>
    <div class="help-checklist">
      ${steps.map(s => `
        <div class="help-check-step ${s.done ? 'done' : ''}" data-route="${s.route || ''}">
          <div class="hcs-check">${s.done ? '<i class="fa-solid fa-check"></i>' : `<i class="${s.icon}"></i>`}</div>
          <div class="hcs-text"><strong>${s.title}</strong><span>${s.desc}</span></div>
          ${s.done ? '<span class="badge badge-mint" style="font-size:9.5px;">Done</span>' : (s.route ? `<button class="btn btn-secondary btn-sm hcs-go" data-route="${s.route}">Do it</button>` : '')}
        </div>`).join('')}
    </div>
  </div>

  <div class="help-jump-row">
    ${HELP_SECTIONS.map((s, i) => `<button class="help-jump-chip" data-jump="${i}"><i class="${s.icon}" style="color:var(--${s.color});"></i> ${s.title}</button>`).join('')}
  </div>

  <div class="help-search-wrap"><i class="fa-solid fa-magnifying-glass"></i><input class="form-input" id="helpSearchInput" placeholder="Search the guide..."></div>

  <div id="helpSections">
    ${HELP_SECTIONS.map((s, i) => `
      <div class="help-section" data-keywords="${escapeHtml((s.title + ' ' + s.subtitle + ' ' + s.keywords).toLowerCase())}" data-idx="${i}">
        <div class="help-section-header" data-idx="${i}">
          <div class="help-icon-badge ${s.color}"><i class="${s.icon}"></i></div>
          <div class="help-title-wrap"><span class="help-title">${s.title}</span><span class="help-subtitle">${s.subtitle}</span></div>
          <i class="fa-solid fa-chevron-down help-chevron"></i>
        </div>
        <div class="help-section-body">
          <div class="help-section-inner">
            ${s.preview ? `<div class="help-preview-wrap">${s.preview}</div>` : ''}
            ${s.html}
            ${s.route ? `<button class="btn btn-secondary btn-sm help-cta" data-route="${s.route}"><i class="fa-solid fa-arrow-right"></i> ${s.cta}</button>` : ''}
          </div>
        </div>
      </div>`).join('')}
  </div>
  <div class="help-no-results" id="helpNoResults" hidden>No sections match your search.</div>
  `;
}

function wireHelpPage() {
  document.querySelectorAll('.help-section-header').forEach(header => {
    header.addEventListener('click', () => {
      header.closest('.help-section').classList.toggle('open');
    });
  });
  document.querySelectorAll('.help-cta, .hcs-go').forEach(btn => {
    btn.addEventListener('click', (e) => { e.stopPropagation(); navigate(btn.dataset.route); });
  });
  document.querySelectorAll('.help-jump-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const section = document.querySelector(`.help-section[data-idx="${chip.dataset.jump}"]`);
      if (!section) return;
      section.classList.add('open');
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
  const searchInput = document.getElementById('helpSearchInput');
  if (searchInput) searchInput.addEventListener('input', Utils.debounce(() => {
    const q = searchInput.value.trim().toLowerCase();
    let anyVisible = false;
    document.querySelectorAll('.help-section').forEach(section => {
      const match = !q || section.dataset.keywords.includes(q);
      section.classList.toggle('filtered-out', !match);
      if (match) { anyVisible = true; if (q) section.classList.add('open'); }
    });
    document.getElementById('helpNoResults').hidden = anyVisible;
  }, 200));
}

function renderSettings() {
  const s = state.settings;
  return `
  <div class="page-head"><div><h1>Settings</h1><p>Configure your preferences, categories, and data.</p></div></div>
  <div class="tabs" id="settingsTabs">
    <div class="tab-item active" data-tab="general">General</div>
    <div class="tab-item" data-tab="security">Security</div>
    <div class="tab-item" data-tab="categories">Categories</div>
    <div class="tab-item" data-tab="walletTypes">Wallet Types</div>
    <div class="tab-item" data-tab="automation">Automation Rules</div>
    <div class="tab-item" data-tab="data">Backup &amp; Data</div>
  </div>
  <div id="settingsPanel">${settingsGeneralPanel(s)}</div>`;
}

function settingsGeneralPanel(s) {
  return `
  <div class="card" id="installAppCard" ${deferredInstallPrompt ? '' : 'hidden'} style="max-width:640px;margin-bottom:16px;border-color:rgba(95,227,168,0.25);">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
      <div>
        <div class="form-label" style="margin-bottom:2px;"><i class="fa-solid fa-arrow-down-to-bracket" style="margin-right:6px;color:var(--mint);"></i>Install Ledger</div>
        <div class="form-hint">Add it to your home screen or apps list — opens in its own window, works offline.</div>
      </div>
      <button class="btn btn-primary btn-sm" id="doInstallAppBtn"><i class="fa-solid fa-download"></i> Install</button>
    </div>
  </div>
  <div class="card" style="max-width:640px;">
    <div class="form-group"><label class="form-label">Owner Name</label><input class="form-input" id="setOwnerName" value="${escapeHtml(s.ownerName)}"></div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Currency</label>
        <select class="form-select" id="setCurrency">
          ${['PHP','USD','EUR','GBP','JPY','SGD','AUD','CAD'].map(c => `<option value="${c}" ${s.currency===c?'selected':''}>${c}</option>`).join('')}
        </select>
      </div>
      <div class="form-group"><label class="form-label">Date Format</label>
        <select class="form-select" id="setDateFormat">
          ${['MMM D, YYYY','MM/DD/YYYY','DD/MM/YYYY','YYYY-MM-DD'].map(f => `<option value="${f}" ${s.dateFormat===f?'selected':''}>${f}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-toggle-row">
      <div><span class="form-label" style="margin:0;">Theme</span><div class="form-hint">Switch between dark and light mode</div></div>
      <label class="switch"><input type="checkbox" id="setThemeToggle" ${s.theme==='light'?'checked':''}><span class="slider"></span></label>
    </div>
    <div class="form-toggle-row">
      <div><span class="form-label" style="margin:0;">Zero-Based Budgeting</span><div class="form-hint">Require every peso of income to be allocated</div></div>
      <label class="switch"><input type="checkbox" id="setBudgetMode" ${s.budgetMode==='zero-based'?'checked':''}><span class="slider"></span></label>
    </div>
    <button class="btn btn-primary" id="saveGeneralSettingsBtn" style="margin-top:10px;"><i class="fa-solid fa-check"></i> Save Settings</button>
  </div>`;
}

function settingsSecurityPanel() {
  const cfg = Lock.getLockConfig();
  const bioSupported = Lock.webAuthnSupported();
  if (!Lock.cryptoAvailable()) {
    return `
    <div class="card" style="max-width:640px;">
      <div class="form-toggle-row">
        <div><span class="form-label" style="margin:0;">App Lock</span><div class="form-hint">Require a PIN to open the app on this device</div></div>
        <label class="switch"><input type="checkbox" disabled></label>
      </div>
      <p class="form-hint" style="margin-top:8px;color:var(--coral);">App Lock needs a secure connection (HTTPS, or a local server like <code>localhost</code>) to hash your PIN — it can't run when this file is opened directly from disk. Serve the app over HTTP(S) to enable this.</p>
    </div>`;
  }
  return `
  <div class="card" style="max-width:640px;">
    <div class="form-toggle-row">
      <div><span class="form-label" style="margin:0;">App Lock</span><div class="form-hint">Require a PIN to open the app on this device</div></div>
      <label class="switch"><input type="checkbox" id="setLockEnabled" ${cfg.enabled ? 'checked' : ''}><span class="slider"></span></label>
    </div>
    ${cfg.enabled ? `
    <div class="form-row" style="margin-top:14px;">
      <div class="form-group">
        <label class="form-label">Auto-Lock After</label>
        <select class="form-select" id="setAutoLockMinutes">
          ${[1,2,5,10,15,30,0].map(m => `<option value="${m}" ${cfg.autoLockMinutes===m?'selected':''}>${m === 0 ? 'Never (manual only)' : m + ' minute' + (m>1?'s':'') + ' idle'}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-toggle-row" style="margin-top:4px;">
      <div>
        <span class="form-label" style="margin:0;">Change PIN</span>
        <div class="form-hint">Update your 4-digit unlock PIN</div>
      </div>
      <button class="btn btn-secondary btn-sm" id="changePinBtn"><i class="fa-solid fa-key"></i> Change</button>
    </div>
    ${bioSupported ? `
    <div class="form-toggle-row">
      <div><span class="form-label" style="margin:0;">Biometric Unlock</span><div class="form-hint">Use Face/Touch ID or your device's biometrics as a shortcut — PIN always works as backup</div></div>
      <label class="switch"><input type="checkbox" id="setBiometricEnabled" ${Lock.isBiometricEnabled() ? 'checked' : ''}><span class="slider"></span></label>
    </div>` : `<p class="form-hint">Biometric unlock isn't available on this device/browser.</p>`}
    <button class="btn btn-ghost" id="turnOffLockBtn" style="margin-top:10px;color:var(--coral);"><i class="fa-solid fa-lock-open"></i> Turn Off App Lock</button>
    ` : `<p class="form-hint" style="margin-top:8px;">When enabled, you'll need a PIN to open the app, and it'll auto-lock again after a period of inactivity.</p>`}
  </div>`;
}
function settingsCategoriesPanel() {
  return `
  <div class="card" style="max-width:720px;">
    <div class="section-toolbar"><h3 style="font-family:var(--font-display);font-size:14px;margin:0;">Transaction Categories</h3><div class="spacer"></div>
      <button class="btn btn-secondary btn-sm" id="addCategoryBtn"><i class="fa-solid fa-plus"></i> Add Category</button></div>
    <div class="tag-input-list">
      ${state.categories.map(c => `<span class="tag-chip"><i class="${c.icon}" style="color:${c.color}"></i>${escapeHtml(c.name)}<i class="fa-solid fa-xmark" data-action="delete-category" data-name="${escapeHtml(c.name)}"></i></span>`).join('')}
    </div>
  </div>`;
}
function settingsWalletTypesPanel() {
  return `
  <div class="card" style="max-width:640px;">
    <div class="section-toolbar"><h3 style="font-family:var(--font-display);font-size:14px;margin:0;">Wallet Types</h3><div class="spacer"></div>
      <button class="btn btn-secondary btn-sm" id="addWalletTypeBtn"><i class="fa-solid fa-plus"></i> Add Type</button></div>
    <div class="tag-input-list">${Wallets.walletTypes().map(t => `<span class="tag-chip">${escapeHtml(t)}</span>`).join('')}</div>
  </div>`;
}
function settingsAutomationPanel() {
  const rules = Txns.getRules();
  const wallets = Wallets.getWallets({ includeArchived: false });
  const autoRules = Automation.getRules();
  return `
  <div class="card" style="max-width:700px;margin-bottom:18px;">
    <div class="card-title-row"><h3 style="font-size:14px;">Default Wallets by Category</h3></div>
    <p class="form-hint" style="margin-bottom:14px;">When adding a transaction under a matching category, the wallet below is auto-suggested.</p>
    ${rules.length ? rules.map(r => `
      <div class="form-row" style="grid-template-columns:1fr 1fr auto;align-items:center;margin-bottom:10px;">
        <span class="badge badge-neutral">${escapeHtml(r.category)}</span>
        <select class="form-select rule-wallet-select" data-rule-id="${r.id}">${wallets.map(w=>`<option value="${w.id}" ${r.walletId===w.id?'selected':''}>${w.name}</option>`).join('')}</select>
        <button class="icon-btn btn-icon-only" data-action="delete-rule" data-id="${r.id}"><i class="fa-solid fa-trash" style="font-size:11px;"></i></button>
      </div>`).join('') : emptyState('fa-solid fa-wand-magic-sparkles', 'No rules yet', 'Rules are created automatically via the Paycheck Allocator, or add one below.')}
    <div class="form-row" style="margin-top:16px;">
      <select class="form-select" id="newRuleCategory">${state.categories.map(c=>`<option value="${c.name}">${c.name}</option>`).join('')}</select>
      <select class="form-select" id="newRuleWallet">${wallets.map(w=>`<option value="${w.id}">${w.name}</option>`).join('')}</select>
    </div>
    <button class="btn btn-secondary" id="addRuleBtn" style="margin-top:10px;"><i class="fa-solid fa-plus"></i> Add Rule</button>
  </div>

  <div class="card" style="max-width:700px;">
    <div class="card-title-row">
      <h3 style="font-size:14px;">Automation Rules</h3>
      <button class="btn btn-ghost btn-sm" id="runRulesOnExistingBtn" ${autoRules.length ? '' : 'disabled'}><i class="fa-solid fa-rotate"></i> Run on Existing</button>
    </div>
    <p class="form-hint" style="margin-bottom:14px;">Automatically set a category, wallet, tag, or review flag on new transactions that match conditions you define — e.g. "If merchant contains Netflix, set category to Subscriptions." Rules run in order on new transactions only; use "Run on Existing" to apply them retroactively.</p>
    <div id="automationRulesList">
      ${autoRules.length ? autoRules.map(automationRuleCardHtml).join('') : emptyState('fa-solid fa-robot', 'No automation rules yet', 'Add one below to start automating categorization.')}
    </div>
    <button class="btn btn-secondary" id="addAutomationRuleBtn" style="margin-top:12px;"><i class="fa-solid fa-plus"></i> Add Rule</button>
  </div>`;
}

function automationRuleCardHtml(rule) {
  const condSummary = rule.conditions.map(c => {
    const field = Automation.FIELDS.find(f => f.key === c.field)?.label || c.field;
    const opType = Automation.FIELDS.find(f => f.key === c.field)?.type || 'text';
    const op = (Automation.OPERATORS[opType] || Automation.OPERATORS.text).find(o => o.key === c.operator)?.label || c.operator;
    return `${field} ${op} "${c.value}"`;
  }).join(rule.matchType === 'any' ? ' OR ' : ' AND ');
  const actionSummary = rule.actions.map(a => {
    const label = Automation.ACTION_TYPES.find(t => t.key === a.type)?.label || a.type;
    if (a.type === 'setWallet') { const w = Wallets.getWallet(a.value); return `${label} ${w ? w.name : '—'}`; }
    return a.value ? `${label} "${a.value}"` : label;
  }).join(', ');
  return `
  <div class="automation-rule-card ${rule.enabled ? '' : 'disabled'}">
    <div class="automation-rule-top">
      <div style="min-width:0;">
        <div class="automation-rule-name">${escapeHtml(rule.name)}</div>
        <div class="automation-rule-summary">If ${escapeHtml(condSummary)} \u2192 ${escapeHtml(actionSummary)}</div>
      </div>
      <div class="automation-rule-controls">
        <label class="switch"><input type="checkbox" class="toggle-automation-rule" data-id="${rule.id}" ${rule.enabled ? 'checked' : ''}><span class="slider"></span></label>
        <button class="icon-btn btn-icon-only" data-action="edit-automation-rule" data-id="${rule.id}"><i class="fa-solid fa-pen" style="font-size:11px;"></i></button>
        <button class="icon-btn btn-icon-only" data-action="delete-automation-rule" data-id="${rule.id}"><i class="fa-solid fa-trash" style="font-size:11px;"></i></button>
      </div>
    </div>
  </div>`;
}

function rerenderAutomationPanel() {
  document.getElementById('settingsPanel').innerHTML = settingsAutomationPanel();
  wireSettingsPanel('automation');
}

/* ---- Automation rule builder modal ---- */
let ruleDraft = null;

function openAutomationRuleForm(existing = null) {
  ruleDraft = existing
    ? JSON.parse(JSON.stringify(existing))
    : { name: '', matchType: 'all', conditions: [{ field: 'title', operator: 'contains', value: '' }], actions: [{ type: 'setCategory', value: '' }] };
  const doOpen = () => {
    openModal(existing ? 'Edit Rule' : 'New Automation Rule', `
      <div class="form-group"><label class="form-label">Rule Name</label><input class="form-input" id="ruleNameInput" placeholder="e.g. Netflix \u2192 Subscriptions" value="${escapeHtml(ruleDraft.name)}"></div>
      <div class="form-group">
        <label class="form-label">Match</label>
        <select class="form-select" id="ruleMatchType" style="max-width:240px;">
          <option value="all" ${ruleDraft.matchType === 'all' ? 'selected' : ''}>ALL conditions (AND)</option>
          <option value="any" ${ruleDraft.matchType === 'any' ? 'selected' : ''}>ANY condition (OR)</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">If\u2026</label>
        <div id="ruleConditionsList"></div>
        <button type="button" class="btn btn-ghost btn-sm" id="addConditionBtn" style="margin-top:6px;"><i class="fa-solid fa-plus"></i> Add Condition</button>
      </div>
      <div class="form-group">
        <label class="form-label">Then\u2026</label>
        <div id="ruleActionsList"></div>
        <button type="button" class="btn btn-ghost btn-sm" id="addActionBtn" style="margin-top:6px;"><i class="fa-solid fa-plus"></i> Add Action</button>
      </div>
    `, `
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" id="saveRuleBtn"><i class="fa-solid fa-check"></i> ${existing ? 'Save' : 'Create Rule'}</button>
    `, { size: 'modal-lg' });
    renderRuleConditions();
    renderRuleActions();
    document.getElementById('addConditionBtn').addEventListener('click', () => {
      ruleDraft.conditions.push({ field: 'title', operator: 'contains', value: '' });
      renderRuleConditions();
    });
    document.getElementById('addActionBtn').addEventListener('click', () => {
      ruleDraft.actions.push({ type: 'setCategory', value: '' });
      renderRuleActions();
    });
    document.getElementById('saveRuleBtn').addEventListener('click', () => saveAutomationRuleForm(existing ? existing.id : null));
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function renderRuleConditions() {
  const wrap = document.getElementById('ruleConditionsList');
  wrap.innerHTML = ruleDraft.conditions.map((c, i) => conditionRowHtml(c, i)).join('');
  wrap.querySelectorAll('.rule-field-select').forEach(sel => sel.addEventListener('change', () => {
    const i = Number(sel.dataset.idx);
    const newType = Automation.FIELDS.find(f => f.key === sel.value)?.type || 'text';
    const oldType = Automation.FIELDS.find(f => f.key === ruleDraft.conditions[i].field)?.type || 'text';
    ruleDraft.conditions[i].field = sel.value;
    if (newType !== oldType) { ruleDraft.conditions[i].operator = (Automation.OPERATORS[newType] || Automation.OPERATORS.text)[0].key; ruleDraft.conditions[i].value = ''; }
    renderRuleConditions();
  }));
  wrap.querySelectorAll('.rule-operator-select').forEach(sel => sel.addEventListener('change', () => { ruleDraft.conditions[Number(sel.dataset.idx)].operator = sel.value; }));
  wrap.querySelectorAll('.rule-value-input').forEach(el => el.addEventListener('input', () => { ruleDraft.conditions[Number(el.dataset.idx)].value = el.value; }));
  wrap.querySelectorAll('.rule-remove-condition').forEach(btn => btn.addEventListener('click', () => {
    ruleDraft.conditions.splice(Number(btn.dataset.idx), 1);
    renderRuleConditions();
  }));
}

function conditionRowHtml(cond, i) {
  const type = Automation.FIELDS.find(f => f.key === cond.field)?.type || 'text';
  const ops = Automation.OPERATORS[type] || Automation.OPERATORS.text;
  return `
  <div class="rule-row">
    <select class="form-select rule-field-select" data-idx="${i}">
      ${Automation.FIELDS.map(f => `<option value="${f.key}" ${cond.field === f.key ? 'selected' : ''}>${f.label}</option>`).join('')}
    </select>
    <select class="form-select rule-operator-select" data-idx="${i}">
      ${ops.map(o => `<option value="${o.key}" ${cond.operator === o.key ? 'selected' : ''}>${o.label}</option>`).join('')}
    </select>
    ${conditionValueInputHtml(cond, type, i)}
    <button type="button" class="icon-btn btn-icon-only rule-remove-condition" data-idx="${i}"><i class="fa-solid fa-xmark" style="font-size:11px;"></i></button>
  </div>`;
}

function conditionValueInputHtml(cond, type, i) {
  if (type === 'select') return `<select class="form-select rule-value-input" data-idx="${i}">${state.categories.map(c => `<option value="${c.name}" ${cond.value === c.name ? 'selected' : ''}>${c.name}</option>`).join('')}</select>`;
  if (type === 'type') return `<select class="form-select rule-value-input" data-idx="${i}">${['income','expense','transfer','adjustment','refund'].map(t => `<option value="${t}" ${cond.value === t ? 'selected' : ''}>${cap(t)}</option>`).join('')}</select>`;
  if (type === 'paymentMethod') return `<select class="form-select rule-value-input" data-idx="${i}">${PAYMENT_METHODS.map(p => `<option value="${p}" ${cond.value === p ? 'selected' : ''}>${p}</option>`).join('')}</select>`;
  if (type === 'number') return `<input class="form-input rule-value-input" data-idx="${i}" type="number" step="0.01" value="${cond.value || ''}" placeholder="0.00">`;
  return `<input class="form-input rule-value-input" data-idx="${i}" type="text" value="${escapeHtml(cond.value || '')}" placeholder="value">`;
}

function renderRuleActions() {
  const wrap = document.getElementById('ruleActionsList');
  wrap.innerHTML = ruleDraft.actions.map((a, i) => actionRowHtml(a, i)).join('');
  wrap.querySelectorAll('.rule-action-type-select').forEach(sel => sel.addEventListener('change', () => {
    const i = Number(sel.dataset.idx);
    ruleDraft.actions[i].type = sel.value;
    ruleDraft.actions[i].value = '';
    renderRuleActions();
  }));
  wrap.querySelectorAll('.rule-action-value-input').forEach(el => el.addEventListener('input', () => { ruleDraft.actions[Number(el.dataset.idx)].value = el.value; }));
  wrap.querySelectorAll('.rule-remove-action').forEach(btn => btn.addEventListener('click', () => {
    ruleDraft.actions.splice(Number(btn.dataset.idx), 1);
    renderRuleActions();
  }));
}

function actionRowHtml(action, i) {
  return `
  <div class="rule-row">
    <select class="form-select rule-action-type-select" data-idx="${i}">
      ${Automation.ACTION_TYPES.map(a => `<option value="${a.key}" ${action.type === a.key ? 'selected' : ''}>${a.label}</option>`).join('')}
    </select>
    ${actionValueInputHtml(action, i)}
    <button type="button" class="icon-btn btn-icon-only rule-remove-action" data-idx="${i}"><i class="fa-solid fa-xmark" style="font-size:11px;"></i></button>
  </div>`;
}

function actionValueInputHtml(action, i) {
  if (action.type === 'setCategory') return `<select class="form-select rule-action-value-input" data-idx="${i}">${state.categories.map(c => `<option value="${c.name}" ${action.value === c.name ? 'selected' : ''}>${c.name}</option>`).join('')}</select>`;
  if (action.type === 'setWallet') {
    const wallets = Wallets.getWallets({ includeArchived: false });
    return `<select class="form-select rule-action-value-input" data-idx="${i}">${wallets.map(w => `<option value="${w.id}" ${action.value === w.id ? 'selected' : ''}>${w.name}</option>`).join('')}</select>`;
  }
  if (action.type === 'addTag') return `<input class="form-input rule-action-value-input" data-idx="${i}" type="text" value="${escapeHtml(action.value || '')}" placeholder="tag name">`;
  return `<span class="text-low" style="font-size:12px;flex:1;">No value needed</span>`;
}

function saveAutomationRuleForm(existingId) {
  const name = document.getElementById('ruleNameInput').value.trim();
  const matchType = document.getElementById('ruleMatchType').value;
  if (!name) { toast('Please name this rule.', 'error'); return; }
  if (!ruleDraft.conditions.length) { toast('Add at least one condition.', 'error'); return; }
  if (ruleDraft.conditions.some(c => !c.value)) { toast('Every condition needs a value.', 'error'); return; }
  if (!ruleDraft.actions.length) { toast('Add at least one action.', 'error'); return; }
  if (ruleDraft.actions.some(a => a.type !== 'flagForReview' && !a.value)) { toast('Every action needs a value.', 'error'); return; }
  const payload = { name, matchType, conditions: ruleDraft.conditions, actions: ruleDraft.actions };
  if (existingId) Automation.updateRule(existingId, payload); else Automation.createRule(payload);
  toast(existingId ? 'Rule updated.' : 'Rule created.', 'success');
  closeModal();
  rerenderAutomationPanel();
}

function runAutomationRulesOnExisting() {
  const txns = Txns.getTransactions({}, { sort: false });
  let appliedCount = 0;
  txns.forEach(t => {
    const ruled = Automation.applyRules(t);
    if (!ruled.appliedRuleNames.length) return;
    const changed = ruled.category !== (t.category || null) || ruled.walletId !== t.walletId || ruled.flagged !== !!t.flagged || JSON.stringify(ruled.tags) !== JSON.stringify(t.tags || []);
    if (changed) {
      Txns.updateTransaction(t.id, { category: ruled.category, walletId: ruled.walletId, tags: ruled.tags, flagged: ruled.flagged });
      appliedCount++;
    }
  });
  toast(appliedCount ? `Applied rules to ${appliedCount} existing transaction${appliedCount > 1 ? 's' : ''}.` : 'No existing transactions matched your rules.', 'success');
  rerender();
}
function settingsDataPanel() {
  const status = Settings.backupStatus();
  const canPickLocation = !!window.showSaveFilePicker;
  const statusLine = status.lastBackupAt
    ? `Last backed up ${status.daysSince === 0 ? 'today' : status.daysSince === 1 ? '1 day ago' : status.daysSince + ' days ago'}`
    : 'No backup yet';
  return `
  <div class="grid grid-2" style="max-width:900px;">
    <div class="card" style="grid-column:1/-1;${status.isStale ? 'border-color:rgba(230,180,80,0.3);' : ''}">
      <h3 style="font-family:var(--font-display);font-size:14px;margin:0 0 6px;"><i class="fa-solid fa-cloud-arrow-up" style="margin-right:6px;color:var(--mint);"></i>Backup Now</h3>
      <p class="form-hint" style="margin-bottom:6px;">This app only stores data on this device — there's no account or server behind it. Backing up regularly, ideally to a folder your cloud provider (Google Drive, Dropbox, OneDrive) syncs automatically, is the only way to protect against losing it.</p>
      <p class="form-hint" style="margin-bottom:14px;${status.isStale ? 'color:var(--gold);font-weight:600;' : ''}"><i class="fa-solid ${status.isStale ? 'fa-triangle-exclamation' : 'fa-circle-check'}"></i> ${statusLine}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" id="backupNowEncryptedBtn"><i class="fa-solid fa-lock"></i> Backup Now (Encrypted)</button>
        <button class="btn btn-secondary" id="backupNowPlainBtn"><i class="fa-solid fa-file-code"></i> Backup Now (Plain JSON)</button>
      </div>
      <p class="form-hint" style="margin-top:10px;">${canPickLocation ? 'You\u2019ll be able to choose exactly where to save the file — pick your cloud-synced folder to back it up there directly.' : 'Your browser can\u2019t choose a save location, so this downloads to your default Downloads folder — move it into your cloud-synced folder afterward.'}</p>
      <div class="form-group" style="margin-top:14px;max-width:280px;">
        <label class="form-label">Remind Me If Overdue</label>
        <select class="form-select" id="backupReminderSelect">
          ${[0,7,14,30].map(d => `<option value="${d}" ${status.reminderDays===d?'selected':''}>${d === 0 ? 'Never' : 'Every ' + d + ' days'}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="card">
      <h3 style="font-family:var(--font-display);font-size:14px;margin:0 0 6px;">Other Exports</h3>
      <p class="form-hint" style="margin-bottom:14px;">Additional formats and partial exports.</p>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <button class="btn btn-secondary" id="exportBackupXlsxBtn"><i class="fa-solid fa-file-excel"></i> Full Backup (Excel)</button>
        <button class="btn btn-secondary" id="exportTxCsvBtn"><i class="fa-solid fa-file-csv"></i> Transactions (CSV)</button>
      </div>
    </div>
    <div class="card">
      <h3 style="font-family:var(--font-display);font-size:14px;margin:0 0 6px;">Restore</h3>
      <p class="form-hint" style="margin-bottom:14px;">Restore from a backup, or import transactions from CSV/Excel.</p>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <button class="btn btn-secondary" id="restoreEncryptedBtn"><i class="fa-solid fa-lock-open"></i> Restore Encrypted Backup</button>
        <label class="btn btn-secondary" style="cursor:pointer;"><i class="fa-solid fa-upload"></i> Restore Plain JSON Backup<input type="file" id="importJsonInput" accept=".json" hidden></label>
        <label class="btn btn-secondary" style="cursor:pointer;"><i class="fa-solid fa-upload"></i> Import Transactions (Excel)<input type="file" id="importXlsxInput" accept=".xlsx,.xls" hidden></label>
        <input type="file" id="restoreEncryptedInput" accept=".json" hidden>
      </div>
    </div>
    <div class="card" style="border-color:rgba(255,111,111,0.3);grid-column:1/-1;">
      <h3 style="font-family:var(--font-display);font-size:14px;margin:0 0 6px;color:var(--coral);">Danger Zone</h3>
      <p class="form-hint" style="margin-bottom:14px;">Resetting will erase all current data on this device.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-danger" id="resetWithSampleBtn"><i class="fa-solid fa-rotate-left"></i> Reset with Sample Data</button>
        <button class="btn btn-danger" id="resetEmptyBtn"><i class="fa-solid fa-trash"></i> Reset to Empty</button>
      </div>
    </div>
  </div>`;
}

/** Saves file content via the File System Access API (letting the person
 *  pick exactly where — including a cloud-synced folder) when the browser
 *  supports it, falling back to a normal download otherwise. Returns false
 *  if the person cancelled the save picker (not an error). */
async function saveFileWithPicker(filename, content, mime, description) {
  if (window.showSaveFilePicker) {
    try {
      const ext = filename.slice(filename.lastIndexOf('.'));
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description, accept: { [mime]: [ext] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
      throw e;
    }
  }
  download(filename, content, mime);
  return true;
}

function openBackupPasswordModal(mode, onSubmit) {
  const isExport = mode === 'export';
  openModal(isExport ? 'Encrypt Backup' : 'Restore Encrypted Backup', `
    <p class="form-hint" style="margin-bottom:14px;">${isExport ? 'This password protects your backup file. You\u2019ll need it to restore — write it down somewhere safe, since it can\u2019t be recovered if lost.' : 'Enter the password used when this backup was created.'}</p>
    <div class="form-group"><label class="form-label">Password</label><input class="form-input" type="password" id="backupPasswordInput" autocomplete="new-password"></div>
    ${isExport ? `<div class="form-group"><label class="form-label">Confirm Password</label><input class="form-input" type="password" id="backupPasswordConfirm"></div>` : ''}
    <p class="error-text" id="backupPasswordError" style="color:var(--coral);font-size:12px;min-height:16px;"></p>
  `, `
    <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
    <button class="btn btn-primary" id="backupPasswordSubmitBtn"><i class="fa-solid fa-check"></i> ${isExport ? 'Encrypt & Save' : 'Decrypt & Restore'}</button>
  `);
  document.getElementById('backupPasswordSubmitBtn').addEventListener('click', async () => {
    const pw = document.getElementById('backupPasswordInput').value;
    const errEl = document.getElementById('backupPasswordError');
    errEl.textContent = '';
    if (!pw || pw.length < 6) { errEl.textContent = 'Password must be at least 6 characters.'; return; }
    if (isExport && pw !== document.getElementById('backupPasswordConfirm').value) { errEl.textContent = 'Passwords do not match.'; return; }
    try { await onSubmit(pw); } catch (e) { errEl.textContent = e.message || 'Something went wrong.'; }
  });
}

/* ============================================================
   ACTION MENU (lightweight floating dropdown)
   ============================================================ */
function openActionMenu(anchorEl, items) {
  closeActionMenu();
  const menu = document.createElement('div');
  menu.className = 'dropdown-menu open';
  menu.id = 'floatingActionMenu';
  menu.style.position = 'fixed';
  menu.style.transition = 'none';
  menu.style.right = 'auto';
  menu.style.bottom = 'auto';
  // Render off-screen first so we can measure its real width/height before
  // ever painting it at a location — avoids a flash-then-jump.
  menu.style.left = '-9999px';
  menu.style.top = '-9999px';
  menu.innerHTML = items.map((it, i) => it.divider ? `<div class="dd-divider"></div>` : `<div class="dd-item ${it.danger ? 'danger' : ''}" data-idx="${i}"><i class="${it.icon}"></i>${it.label}</div>`).join('');
  document.body.appendChild(menu);

  const margin = 8;
  const vw = window.innerWidth, vh = window.innerHeight;
  const rect = anchorEl.getBoundingClientRect();
  const menuW = menu.offsetWidth, menuH = menu.offsetHeight;

  // Horizontal: prefer aligning the menu's right edge to the anchor's right
  // edge; if that would push it off the left of the screen, align to the
  // anchor's left edge instead. Then clamp either way so it never runs off
  // either side, however narrow the viewport.
  let left = rect.right - menuW;
  if (left < margin) left = rect.left;
  left = Math.min(Math.max(margin, left), vw - menuW - margin);

  // Vertical: prefer opening below the anchor; flip above it if there's not
  // enough room below but there is above. As a last resort (tiny viewport),
  // clamp to the screen and let the menu scroll internally.
  let top = rect.bottom + 6;
  if (top + menuH > vh - margin) {
    const above = rect.top - 6 - menuH;
    top = above >= margin ? above : margin;
  }
  const maxH = vh - top - margin;
  if (menuH > maxH) { menu.style.maxHeight = maxH + 'px'; menu.style.overflowY = 'auto'; }

  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  menu.querySelectorAll('.dd-item').forEach(el => {
    el.addEventListener('click', () => { items[Number(el.dataset.idx)].onClick(); closeActionMenu(); });
  });
  setTimeout(() => document.addEventListener('click', outsideMenuHandler), 0);
}
function outsideMenuHandler(e) {
  const menu = document.getElementById('floatingActionMenu');
  if (menu && !menu.contains(e.target)) closeActionMenu();
}
function closeActionMenu() {
  const menu = document.getElementById('floatingActionMenu');
  if (menu) menu.remove();
  document.removeEventListener('click', outsideMenuHandler);
}

/* ============================================================
   GLOBAL ACTION DISPATCH (event delegation)
   ============================================================ */
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  const id = el.dataset.id;
  handleAction(action, id, el);
});

function handleAction(action, id, el) {
  switch (action) {
    case 'close-modal': closeModal(); break;
    case 'quick-add': openTransactionForm(null, 'expense'); break;
    case 'quick-income': openTransactionForm(null, 'income'); break;
    case 'quick-expense': openTransactionForm(null, 'expense'); break;
    case 'quick-transfer': openTransferForm(); break;
    case 'quick-transfer-from': closeModal(); setTimeout(() => openTransferForm(id), 80); break;
    case 'quick-paycheck': closeModal(); navigate('paycheck'); break;
    case 'goto-transactions': navigate('transactions'); break;
    case 'goto-budgets': navigate('budgets'); break;
    case 'goto-goals': navigate('goals'); break;
    case 'goto-bills': navigate('bills'); break;
    case 'open-export': openExportMenu(); break;

    // Wallets
    case 'add-wallet': openWalletForm(); break;
    case 'open-wallet': openWalletDetail(id); break;
    case 'edit-wallet': { const w = Wallets.getWallet(id); closeModal(); setTimeout(()=>openWalletForm(w), 80); break; }
    case 'wallet-history': openWalletFullHistory(id); break;
    case 'toggle-archived': navigate('wallets', { showArchived: !currentSubState.showArchived }); break;
    case 'save-wallet': saveWalletFromForm(id || null); break;
    case 'wallet-menu': {
      const w = Wallets.getWallet(id);
      openActionMenu(el, [
        { icon: 'fa-solid fa-eye', label: 'View Details', onClick: () => openWalletDetail(id) },
        { icon: 'fa-solid fa-pen', label: 'Edit', onClick: () => openWalletForm(w) },
        { icon: 'fa-solid fa-copy', label: 'Duplicate', onClick: () => { Wallets.duplicateWallet(id); toast('Wallet duplicated.', 'success'); rerender(); } },
        { icon: 'fa-solid fa-code-merge', label: 'Merge Into…', onClick: () => openMergeWalletModal(id) },
        { icon: w.archived ? 'fa-solid fa-box-open' : 'fa-solid fa-box-archive', label: w.archived ? 'Unarchive' : 'Archive', onClick: () => { Wallets.archiveWallet(id, !w.archived); toast(w.archived ? 'Wallet unarchived.' : 'Wallet archived.', 'success'); rerender(); } },
        { divider: true },
        { icon: 'fa-solid fa-trash', label: 'Delete', danger: true, onClick: () => confirmAction('Delete Wallet?', `This will permanently delete "${w.name}" and its transactions.`, () => { Wallets.deleteWallet(id); toast('Wallet deleted.', 'success'); rerender(); }) },
      ]);
      break;
    }

    // Transactions
    case 'export-tx-csv': Reports.exportTransactionsCSV(Txns.getTransactions(currentSubState.filters || {})); toast('CSV exported.', 'success'); break;
    case 'export-tx-xlsx': (async () => { await Reports.exportTransactionsExcel(Txns.getTransactions(currentSubState.filters || {})); toast('Excel file exported.', 'success'); })(); break;
    case 'edit-tx': { const t = Txns.getTransaction(id); openTransactionForm(t, t.type); break; }
    case 'delete-tx': confirmAction('Delete Transaction?', 'This action cannot be undone and will reverse its effect on wallet balances.', () => { Txns.deleteTransaction(id); toast('Transaction deleted.', 'success'); refreshTransactionsView(); }); break;
    case 'save-tx': saveTxFromForm(id || null); break;
    case 'clear-tx-filters': applyTransactionFilters({}, { syncControls: true }); break;
    case 'toggle-flagged-filter': {
      const filters = { ...(currentSubState.filters || {}) };
      if (filters.flagged) delete filters.flagged; else filters.flagged = true;
      applyTransactionFilters(filters);
      break;
    }
    case 'filter-by-tag': {
      const filters = { ...(currentSubState.filters || {}) };
      if (el.dataset.tag) filters.tag = el.dataset.tag; else delete filters.tag;
      applyTransactionFilters(filters, { syncControls: true });
      break;
    }
    case 'save-transfer': saveTransferFromForm(); break;

    // Budgets
    case 'toggle-budget-mode': { const mode = state.settings.budgetMode === 'zero-based' ? 'traditional' : 'zero-based'; Settings.updateSettings({ budgetMode: mode }); rerender(); break; }
    case 'add-budget': openBudgetForm(); break;
    case 'save-budget': saveBudgetFromForm(id || null); break;
    case 'budget-menu': {
      const b = Budgets.getBudget(id);
      openActionMenu(el, [
        { icon: 'fa-solid fa-pen', label: 'Edit', onClick: () => openBudgetForm(b) },
        { divider: true },
        { icon: 'fa-solid fa-trash', label: 'Delete', danger: true, onClick: () => confirmAction('Delete Budget?', `Delete "${b.name}"?`, () => { Budgets.deleteBudget(id); toast('Budget deleted.', 'success'); rerender(); }) },
      ]);
      break;
    }

    // Goals
    case 'add-goal': openGoalForm(); break;
    case 'save-goal': saveGoalFromForm(id || null); break;
    case 'contribute-goal': openContributeForm(id); break;
    case 'save-contribution': saveContributionFromForm(id); break;
    case 'goal-menu': {
      const g = Goals.getGoal(id);
      openActionMenu(el, [
        { icon: 'fa-solid fa-pen', label: 'Edit', onClick: () => openGoalForm(g) },
        { icon: 'fa-solid fa-plus', label: 'Add Contribution', onClick: () => openContributeForm(id) },
        { divider: true },
        { icon: 'fa-solid fa-trash', label: 'Delete', danger: true, onClick: () => confirmAction('Delete Goal?', `Delete "${g.name}"?`, () => { Goals.deleteGoal(id); toast('Goal deleted.', 'success'); rerender(); }) },
      ]);
      break;
    }

    // Bills
    case 'add-bill': openBillForm(); break;
    case 'convert-recurring-to-bill': {
      const d = Analytics.detectRecurringCharges().find(x => x.key === el.dataset.key);
      if (!d) { toast('That suggestion is no longer available.', 'error'); break; }
      openBillForm({
        name: d.name, amount: d.amount, category: d.category || 'Bills',
        dueDate: d.estimatedNextDate, recurrence: billRecurrenceForCadence(d.cadenceKey),
        walletId: d.walletId, linkedDebtId: null, autopay: false,
      });
      break;
    }
    case 'dismiss-recurring':
      state.dismissedRecurringKeys = [...(state.dismissedRecurringKeys || []), el.dataset.key];
      persist();
      toast('Dismissed.', 'success');
      rerender();
      break;
    case 'edit-bill': openBillForm(Bills.getBill(id)); break;
    case 'save-bill': saveBillFromForm(id || null); break;
    case 'delete-bill': confirmAction('Delete Bill?', 'This will remove the bill permanently.', () => { Bills.deleteBill(id); toast('Bill deleted.', 'success'); rerender(); }); break;
    case 'bill-pay-menu': {
      const b = Bills.getBill(id);
      const remaining = Bills.billRemaining(b);
      const isLate = Bills.effectiveStatus(b) === 'Late';
      const linkedDebt = b.linkedDebtId ? Debts.getDebt(b.linkedDebtId) : null;
      const linkNote = linkedDebt ? ` This will also reduce "${linkedDebt.name}"'s balance by the same amount.` : '';
      openActionMenu(el, [
        { icon: 'fa-solid fa-check', label: `Pay in Full (${formatMoney(remaining)})`, onClick: () => confirmAction('Mark as Paid?', `This records a ${formatMoney(remaining)} expense and advances the due date.${linkNote}`, () => { try { Bills.markBillPaid(id); toast('Bill marked as paid.', 'success'); rerender(); } catch (e) { toast(e.message, 'error'); } }, false) },
        { icon: 'fa-solid fa-coins', label: 'Add Partial Payment…', onClick: () => openPartialPaymentForm(id) },
        ...(isLate && b.recurrence !== 'One-time' ? [{ icon: 'fa-solid fa-arrow-turn-down', label: `Roll Over to Next Cycle (+${formatMoney(remaining)})`, onClick: () => confirmAction('Roll Over Unpaid Balance?', `This advances "${b.name}" to its next due date and adds the unpaid ${formatMoney(remaining)} onto that cycle's total — nothing is forgiven, it just moves forward.`, () => { Bills.rollOverBill(id); toast('Rolled over to next cycle.', 'success'); rerender(); }, false) }] : []),
      ]);
      break;
    }
    case 'undo-bill-payment': {
      const b = Bills.getBill(id);
      confirmAction('Undo Last Payment?', 'This removes the recorded transaction, restores the wallet balance, and reverts the due date/status.', () => { Bills.undoBillPayment(id); toast('Payment undone.', 'success'); rerender(); });
      break;
    }
    case 'bill-history': openBillHistoryModal(id); break;

    // Reports
    case 'generate-report': openReportModal(el.dataset.report); break;
    case 'report-print': Reports.printableHTML(window.__lastReport.report); break;
    case 'report-json': Reports.exportReportJSON(window.__lastReport.report); toast('Report exported as JSON.', 'success'); break;
    case 'report-excel': (async () => { await exportReportExcel(window.__lastReport.report); toast('Report exported as Excel.', 'success'); })(); break;

    // Settings misc
    case 'delete-category': confirmAction('Remove Category?', `Remove "${el.dataset.name}" from your category list?`, () => { Txns.deleteCategory(el.dataset.name); toast('Category removed.', 'success'); rerender(); }); break;
    case 'delete-rule': Txns.deleteRule(id); toast('Rule removed.', 'success'); rerender(); break;
    case 'edit-automation-rule': openAutomationRuleForm(Automation.getRule(id)); break;
    case 'delete-automation-rule':
      confirmAction('Delete Rule?', 'This automation rule will no longer run on new transactions.', () => { Automation.deleteRule(id); toast('Rule deleted.', 'success'); rerenderAutomationPanel(); });
      break;

    // Debts
    case 'add-debt': openDebtForm(); break;
    case 'open-payoff-planner': openDebtPayoffPlanner(); break;
    case 'save-debt': saveDebtFromForm(id || null); break;
    case 'pay-debt-menu': openPayDebtForm(id); break;
    case 'adjust-debt-balance': openAdjustDebtBalanceForm(id); break;
    case 'debt-menu': {
      const d = Debts.getDebt(id);
      openActionMenu(el, [
        ...(d.balance > 0 ? [{ icon: 'fa-solid fa-money-bill-wave', label: 'Make a Payment', onClick: () => openPayDebtForm(id) }] : []),
        { icon: 'fa-solid fa-pen', label: 'Edit', onClick: () => openDebtForm(d) },
        { icon: 'fa-solid fa-sliders', label: 'Adjust Balance', onClick: () => openAdjustDebtBalanceForm(id) },
        { icon: 'fa-solid fa-clock-rotate-left', label: 'Payment & Adjustment History', onClick: () => openDebtHistoryModal(id) },
        ...(d.lastPayment ? [{ icon: 'fa-solid fa-rotate-left', label: 'Undo Last Payment', onClick: () => confirmAction('Undo Last Payment?', 'This removes the recorded transaction and restores the wallet balance and prior debt balance.', () => { Debts.undoDebtPayment(id); toast('Payment undone.', 'success'); rerender(); }) }] : []),
        { divider: true },
        { icon: 'fa-solid fa-trash', label: 'Delete', danger: true, onClick: () => confirmAction('Delete Debt?', `Delete "${d.name}"? This doesn't delete its past payment transactions, and any bills linked to it will become standalone again.`, () => { Debts.deleteDebt(id); toast('Debt deleted.', 'success'); rerender(); }) },
      ]);
      break;
    }

    default: break;
  }
}

async function exportReportExcel(report) {
  await loadXLSX();
  const rows = report.transactions || report.wallets || report.categories || report.sources || report.budgets?.map(b=>({Name:b.budget.name,Allocated:b.effectiveAllocated,Spent:b.spent,Remaining:b.remaining})) || report.goals?.map(g=>({Name:g.goal.name,Target:g.goal.target,Current:g.goal.current,Progress:g.progress})) || [];
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  XLSX.writeFile(wb, `${report.title.toLowerCase().replace(/[^a-z0-9]+/g,'-')}.xlsx`);
}

function openExportMenu() {
  openModal('Export Data', `
    <div style="display:flex;flex-direction:column;gap:10px;">
      <button class="btn btn-secondary btn-block" id="exportModalJson"><i class="fa-solid fa-file-code"></i> Full Backup (JSON)</button>
      <button class="btn btn-secondary btn-block" id="exportModalXlsx"><i class="fa-solid fa-file-excel"></i> Full Backup (Excel)</button>
      <button class="btn btn-secondary btn-block" id="exportModalCsv"><i class="fa-solid fa-file-csv"></i> Transactions (CSV)</button>
    </div>`, `<button class="btn btn-ghost" data-action="close-modal">Close</button>`);
  document.getElementById('exportModalJson').addEventListener('click', () => { Settings.exportBackupJSON(); toast('Backup exported.', 'success'); });
  document.getElementById('exportModalXlsx').addEventListener('click', async () => { await Reports.exportFullBackupExcel(); toast('Backup exported.', 'success'); });
  document.getElementById('exportModalCsv').addEventListener('click', () => { Reports.exportTransactionsCSV(Txns.getTransactions()); toast('CSV exported.', 'success'); });
}

function openMergeWalletModal(sourceId) {
  const source = Wallets.getWallet(sourceId);
  const targets = Wallets.getWallets({ includeArchived: false }).filter(w => w.id !== sourceId);
  if (!targets.length) { toast('No other wallets to merge into.', 'error'); return; }
  openModal(`Merge "${source.name}" Into…`, `
    <p style="font-size:13px;color:var(--text-mid);margin-bottom:14px;">All transactions and balance from "${escapeHtml(source.name)}" will move into the selected wallet. This cannot be undone.</p>
    <select class="form-select" id="mergeTargetSelect">${targets.map(w => `<option value="${w.id}">${w.name} (${formatMoney(w.balance)})</option>`).join('')}</select>
  `, `
    <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
    <button class="btn btn-danger" id="confirmMergeBtn"><i class="fa-solid fa-code-merge"></i> Merge Wallets</button>
  `);
  document.getElementById('confirmMergeBtn').addEventListener('click', () => {
    const targetId = document.getElementById('mergeTargetSelect').value;
    Wallets.mergeWallets(sourceId, targetId);
    toast('Wallets merged.', 'success');
    closeModal(); rerender();
  });
}

function openWalletFullHistory(id) {
  const w = Wallets.getWallet(id);
  const txns = Txns.getTransactions({ walletId: id });
  openModal(`${w.name} — Full History`, `
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Title</th><th>Type</th><th style="text-align:right;">Amount</th></tr></thead><tbody>
      ${txns.length ? txns.map(t => { const {sign,cls} = amountSign(t); return `<tr><td>${formatDate(t.date)}</td><td>${escapeHtml(t.title)}</td><td><span class="badge ${badgeClassForType(t.type)}">${cap(t.type)}</span></td><td style="text-align:right;" class="mono ${cls}">${sign}${formatMoney(Math.abs(t.amount))}</td></tr>`; }).join('') : `<tr><td colspan="4"><div class="table-empty">No history.</div></td></tr>`}
    </tbody></table></div>
  `, `<button class="btn btn-ghost" data-action="close-modal">Close</button>`, { size: 'modal-lg' });
}

/* ============================================================
   PER-ROUTE WIRING (inputs, tabs, filters, charts)
   ============================================================ */
function wireRouteEvents(route) {
  if (route === 'dashboard') { renderDashboardCharts(); }
  else if (route === 'analytics') { renderAnalyticsCharts(); }
  else if (route === 'transactions') { wireTransactionFilters(); }
  else if (route === 'wallets') { wireWalletDragSort(); }
  else if (route === 'paycheck') { initPaycheckWizard(); }
  else if (route === 'settings') { wireSettingsTabs(); }
  else if (route === 'help') { wireHelpPage(); }
}

function wireTransactionFilters() {
  const apply = () => {
    const query = document.getElementById('txSearchInput').value;
    const type = document.getElementById('txTypeFilter').value;
    const category = document.getElementById('txCategoryFilter').value;
    const walletId = document.getElementById('txWalletFilter').value;
    const filters = {};
    if (query) filters.query = query;
    if (type) filters.type = type;
    if (category) filters.category = category;
    if (walletId) filters.walletId = walletId;
    if (currentSubState.filters?.flagged) filters.flagged = true;
    if (currentSubState.filters?.tag) filters.tag = currentSubState.filters.tag;
    applyTransactionFilters(filters);
  };
  document.getElementById('txSearchInput').addEventListener('input', Utils.debounce(apply, 300));
  document.getElementById('txTypeFilter').addEventListener('change', apply);
  document.getElementById('txCategoryFilter').addEventListener('change', apply);
  document.getElementById('txWalletFilter').addEventListener('change', apply);
}

function wireSettingsTabs() {
  document.querySelectorAll('#settingsTabs .tab-item').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#settingsTabs .tab-item').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const panel = document.getElementById('settingsPanel');
      const key = tab.dataset.tab;
      if (key === 'general') panel.innerHTML = settingsGeneralPanel(state.settings);
      else if (key === 'security') panel.innerHTML = settingsSecurityPanel();
      else if (key === 'categories') panel.innerHTML = settingsCategoriesPanel();
      else if (key === 'walletTypes') panel.innerHTML = settingsWalletTypesPanel();
      else if (key === 'automation') panel.innerHTML = settingsAutomationPanel();
      else if (key === 'data') panel.innerHTML = settingsDataPanel();
      wireSettingsPanel(key);
    });
  });
  wireSettingsPanel('general');
}

function wireSettingsPanel(key) {
  if (key === 'general') {
    const installBtn = document.getElementById('doInstallAppBtn');
    if (installBtn) installBtn.addEventListener('click', () => promptInstallApp());
    document.getElementById('saveGeneralSettingsBtn').addEventListener('click', () => {
      const patch = {
        ownerName: document.getElementById('setOwnerName').value,
        currency: document.getElementById('setCurrency').value,
        dateFormat: document.getElementById('setDateFormat').value,
        theme: document.getElementById('setThemeToggle').checked ? 'light' : 'dark',
        budgetMode: document.getElementById('setBudgetMode').checked ? 'zero-based' : 'traditional',
      };
      Settings.updateSettings(patch);
      toast('Settings saved.', 'success');
      updateAvatarDisplay();
      updateTopbarNetWorth();
    });
  } else if (key === 'security') {
    const rerenderSecurity = () => { document.getElementById('settingsPanel').innerHTML = settingsSecurityPanel(); wireSettingsPanel('security'); };
    document.getElementById('setLockEnabled').addEventListener('change', (e) => {
      if (e.target.checked) {
        showLockGate(() => { toast('PIN set. App lock is on.', 'success'); rerenderSecurity(); }, 'setup', rerenderSecurity);
      } else {
        showLockGate(rerenderSecurity, 'disable', rerenderSecurity);
      }
    });
    const autoLockSel = document.getElementById('setAutoLockMinutes');
    if (autoLockSel) autoLockSel.addEventListener('change', () => {
      Lock.setAutoLockMinutes(Number(autoLockSel.value));
      toast('Auto-lock timing updated.', 'success');
    });
    const changeBtn = document.getElementById('changePinBtn');
    if (changeBtn) changeBtn.addEventListener('click', () => showLockGate(() => {}, 'change-current', () => {}));
    const turnOffBtn = document.getElementById('turnOffLockBtn');
    if (turnOffBtn) turnOffBtn.addEventListener('click', () => showLockGate(rerenderSecurity, 'disable', () => {}));
    const bioToggle = document.getElementById('setBiometricEnabled');
    if (bioToggle) bioToggle.addEventListener('change', async (e) => {
      if (e.target.checked) {
        try { await Lock.registerBiometric(); toast('Biometric unlock enabled.', 'success'); }
        catch (err) { toast(err.message || 'Could not set up biometric unlock.', 'error'); }
      } else {
        Lock.disableBiometric();
        toast('Biometric unlock turned off.', 'success');
      }
      rerenderSecurity();
    });
  } else if (key === 'categories') {
    document.getElementById('addCategoryBtn').addEventListener('click', () => openAddCategoryModal());
  } else if (key === 'walletTypes') {
    document.getElementById('addWalletTypeBtn').addEventListener('click', () => openAddWalletTypeModal());
  } else if (key === 'automation') {
    document.querySelectorAll('.rule-wallet-select').forEach(sel => {
      sel.addEventListener('change', () => {
        const rule = state.rules.find(r => r.id === sel.dataset.ruleId);
        if (rule) { rule.walletId = sel.value; persist(); toast('Rule updated.', 'success'); }
      });
    });
    document.getElementById('addRuleBtn').addEventListener('click', () => {
      const category = document.getElementById('newRuleCategory').value;
      const walletId = document.getElementById('newRuleWallet').value;
      Txns.setRule(category, walletId);
      toast('Rule added.', 'success');
      rerender();
    });
    document.getElementById('addAutomationRuleBtn').addEventListener('click', () => openAutomationRuleForm());
    document.querySelectorAll('.toggle-automation-rule').forEach(cb => {
      cb.addEventListener('change', () => { Automation.toggleRule(cb.dataset.id); rerenderAutomationPanel(); });
    });
    const runBtn = document.getElementById('runRulesOnExistingBtn');
    if (runBtn) runBtn.addEventListener('click', () => {
      confirmAction(
        'Run Rules on Existing Transactions?',
        'This checks every transaction against your enabled rules and applies any that match — category, wallet, tags, or review flag. Changing a transaction\u2019s wallet will move its amount between wallet balances. This can\u2019t be undone in bulk.',
        () => runAutomationRulesOnExisting(),
        false
      );
    });
  } else if (key === 'data') {
    document.getElementById('backupNowEncryptedBtn').addEventListener('click', () => {
      openBackupPasswordModal('export', async (pw) => {
        const content = await Settings.exportEncryptedBackup(pw);
        closeModal();
        const saved = await saveFileWithPicker(`finance-backup-${todayISO()}.encrypted.json`, content, 'application/json', 'Encrypted backup');
        if (saved) { toast('Encrypted backup saved.', 'success'); rerenderDataPanel(); }
      });
    });
    document.getElementById('backupNowPlainBtn').addEventListener('click', async () => {
      try {
        const content = Storage.exportJSON();
        const saved = await saveFileWithPicker(`finance-backup-${todayISO()}.json`, content, 'application/json', 'Backup file');
        if (saved) { Settings.recordBackupTimestamp(); toast('Backup saved.', 'success'); rerenderDataPanel(); }
      } catch (e) { toast('Could not save the backup file.', 'error'); }
    });
    document.getElementById('backupReminderSelect').addEventListener('change', (e) => {
      Settings.setBackupReminderDays(Number(e.target.value));
      toast('Backup reminder updated.', 'success');
      rerenderDataPanel();
    });
    document.getElementById('exportBackupXlsxBtn').addEventListener('click', async () => { await Reports.exportFullBackupExcel(); Settings.recordBackupTimestamp(); toast('Backup exported.', 'success'); rerenderDataPanel(); });
    document.getElementById('exportTxCsvBtn').addEventListener('click', () => { Reports.exportTransactionsCSV(Txns.getTransactions()); toast('CSV exported.', 'success'); });
    document.getElementById('restoreEncryptedBtn').addEventListener('click', () => document.getElementById('restoreEncryptedInput').click());
    document.getElementById('restoreEncryptedInput').addEventListener('change', (e) => {
      const file = e.target.files[0]; if (!file) return;
      openBackupPasswordModal('import', async (pw) => {
        const text = await file.text();
        await Settings.importEncryptedBackup(text, pw);
        closeModal();
        state = getState();
        toast('Backup restored successfully.', 'success');
        navigate('dashboard');
      });
      e.target.value = '';
    });
    document.getElementById('importJsonInput').addEventListener('change', async (e) => {
      const file = e.target.files[0]; if (!file) return;
      try { const text = await file.text(); Settings.importBackupJSON(text); state = getState(); toast('Backup restored successfully.', 'success'); navigate('dashboard'); }
      catch (err) { toast('Failed to import backup. Invalid file.', 'error'); }
    });
    document.getElementById('importXlsxInput').addEventListener('change', async (e) => {
      const file = e.target.files[0]; if (!file) return;
      try {
        const sheets = await Reports.importExcelFile(file);
        let imported = 0;
        if (sheets.Transactions) { sheets.Transactions.forEach(row => { try { Txns.createTransaction(mapImportedRow(row)); imported++; } catch(_){} }); }
        toast(`Imported ${imported} transaction(s) from Excel.`, 'success');
        rerender();
      } catch (err) { toast('Failed to import Excel file.', 'error'); }
    });
    document.getElementById('resetWithSampleBtn').addEventListener('click', () => confirmAction('Reset with Sample Data?', 'This replaces all current data with fresh sample data.', () => { Settings.resetApp(true); state = getState(); toast('Application reset with sample data.', 'success'); navigate('dashboard'); }));
    document.getElementById('resetEmptyBtn').addEventListener('click', () => confirmAction('Reset to Empty?', 'This permanently erases all your data.', () => { Settings.resetApp(false); state = getState(); toast('Application reset.', 'success'); navigate('dashboard'); }));
  }
}

function rerenderDataPanel() {
  document.getElementById('settingsPanel').innerHTML = settingsDataPanel();
  wireSettingsPanel('data');
}

function mapImportedRow(row) {
  const wallet = Wallets.getWallets().find(w => w.name === row.Wallet) || Wallets.getWallets()[0];
  return {
    type: (row.Type || 'expense').toLowerCase(), title: row.Title || row.Category || 'Imported',
    amount: Number(row.Amount) || 0, walletId: wallet?.id, category: row.Category || 'Others',
    merchant: row.Merchant || '', paymentMethod: row['Payment Method'] || 'Cash',
    status: row.Status || 'Cleared', date: row.Date || todayISO(), notes: row.Notes || '',
  };
}

function openAddCategoryModal() {
  openModal('Add Category', `
    <form id="addCatForm">
      <div class="form-group"><label class="form-label">Name</label><input class="form-input" name="name" required></div>
      <div class="form-group"><label class="form-label">Icon (Font Awesome class)</label><input class="form-input" name="icon" placeholder="fa-solid fa-tag" value="fa-solid fa-tag"></div>
      <div class="form-group"><label class="form-label">Color</label>
        <div class="color-swatch-row">${WALLET_COLORS.map((c,i) => `<div class="color-swatch ${i===0?'selected':''}" style="background:${c}" data-color="${c}"></div>`).join('')}</div>
        <input type="hidden" name="color" value="${WALLET_COLORS[0]}">
      </div>
    </form>
  `, `<button class="btn btn-ghost" data-action="close-modal">Cancel</button><button class="btn btn-primary" id="saveCatBtn"><i class="fa-solid fa-check"></i> Add</button>`);
  document.querySelectorAll('#addCatForm .color-swatch').forEach(sw => sw.addEventListener('click', () => {
    document.querySelectorAll('#addCatForm .color-swatch').forEach(s => s.classList.remove('selected'));
    sw.classList.add('selected'); document.querySelector('#addCatForm [name="color"]').value = sw.dataset.color;
  }));
  document.getElementById('saveCatBtn').addEventListener('click', () => {
    const data = Object.fromEntries(new FormData(document.getElementById('addCatForm')).entries());
    if (!data.name) { toast('Enter a category name.', 'error'); return; }
    Txns.addCategory({ name: data.name, icon: data.icon || 'fa-solid fa-tag', color: data.color, kind: 'both' });
    toast('Category added.', 'success'); closeModal(); rerender();
  });
}
function openAddWalletTypeModal() {
  openModal('Add Wallet Type', `<form id="addTypeForm"><div class="form-group"><label class="form-label">Type Name</label><input class="form-input" name="name" required></div></form>`,
    `<button class="btn btn-ghost" data-action="close-modal">Cancel</button><button class="btn btn-primary" id="saveTypeBtn"><i class="fa-solid fa-check"></i> Add</button>`);
  document.getElementById('saveTypeBtn').addEventListener('click', () => {
    const name = document.querySelector('#addTypeForm [name="name"]').value.trim();
    if (!name) { toast('Enter a type name.', 'error'); return; }
    Wallets.addWalletType(name); toast('Wallet type added.', 'success'); closeModal(); rerender();
  });
}

/* ============================================================
   COMMAND PALETTE (Ctrl+K) + GLOBAL SEARCH
   ============================================================ */
let paletteSelectedIdx = 0;
let paletteCurrentItems = [];

function wirePalette() {
  document.getElementById('paletteOverlay').addEventListener('click', (e) => { if (e.target.id === 'paletteOverlay') closePalette(); });
  const input = document.getElementById('paletteInput');
  input.addEventListener('input', () => renderPaletteResults(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); paletteSelectedIdx = Math.min(paletteSelectedIdx + 1, paletteCurrentItems.length - 1); highlightPaletteSelection(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); paletteSelectedIdx = Math.max(paletteSelectedIdx - 1, 0); highlightPaletteSelection(); }
    else if (e.key === 'Enter') { e.preventDefault(); const item = paletteCurrentItems[paletteSelectedIdx]; if (item) { item.onSelect(); closePalette(); } }
  });
}
function openPalette() {
  document.getElementById('paletteOverlay').classList.add('open');
  const input = document.getElementById('paletteInput');
  input.value = ''; input.focus();
  renderPaletteResults('');
}
function closePalette() { document.getElementById('paletteOverlay').classList.remove('open'); }

function paletteCommands() {
  return [
    { icon: 'fa-solid fa-gauge-high', label: 'Go to Dashboard', group: 'Navigate', onSelect: () => navigate('dashboard') },
    { icon: 'fa-solid fa-wallet', label: 'Go to Wallets', group: 'Navigate', onSelect: () => navigate('wallets') },
    { icon: 'fa-solid fa-right-left', label: 'Go to Transactions', group: 'Navigate', onSelect: () => navigate('transactions') },
    { icon: 'fa-solid fa-sliders', label: 'Go to Budgets', group: 'Navigate', onSelect: () => navigate('budgets') },
    { icon: 'fa-solid fa-bullseye', label: 'Go to Savings Goals', group: 'Navigate', onSelect: () => navigate('goals') },
    { icon: 'fa-solid fa-file-invoice-dollar', label: 'Go to Bills', group: 'Navigate', onSelect: () => navigate('bills') },
    { icon: 'fa-solid fa-hand-holding-dollar', label: 'Go to Debts', group: 'Navigate', onSelect: () => navigate('debts') },
    { icon: 'fa-solid fa-chart-pie', label: 'Go to Analytics', group: 'Navigate', onSelect: () => navigate('analytics') },
    { icon: 'fa-solid fa-chart-line', label: 'Go to Reports', group: 'Navigate', onSelect: () => navigate('reports') },
    { icon: 'fa-solid fa-gear', label: 'Go to Settings', group: 'Navigate', onSelect: () => navigate('settings') },
    { icon: 'fa-regular fa-circle-question', label: 'Go to Help & Guide', group: 'Navigate', onSelect: () => navigate('help') },
    { icon: 'fa-solid fa-plus', label: 'Add Transaction', group: 'Actions', onSelect: () => openTransactionForm() },
    { icon: 'fa-solid fa-right-left', label: 'Transfer Funds', group: 'Actions', onSelect: () => openTransferForm() },
    { icon: 'fa-solid fa-wallet', label: 'Create New Wallet', group: 'Actions', onSelect: () => openWalletForm() },
    { icon: 'fa-solid fa-bullseye', label: 'Create Savings Goal', group: 'Actions', onSelect: () => openGoalForm() },
    { icon: 'fa-solid fa-money-check-dollar', label: 'Allocate Paycheck', group: 'Actions', onSelect: () => navigate('paycheck') },
    { icon: 'fa-solid fa-moon', label: 'Toggle Theme', group: 'Actions', onSelect: () => document.getElementById('themeToggleBtn').click() },
  ];
}

function renderPaletteResults(query) {
  const q = query.trim().toLowerCase();
  const resultsEl = document.getElementById('paletteResults');
  let items = [];

  if (!q) {
    items = paletteCommands();
  } else {
    items = paletteCommands().filter(c => c.label.toLowerCase().includes(q));
    // search wallets
    Wallets.getWallets().forEach(w => { if (w.name.toLowerCase().includes(q)) items.push({ icon: w.icon, label: `Wallet: ${w.name}`, sub: formatMoney(w.balance), group: 'Wallets', onSelect: () => { navigate('wallets'); setTimeout(() => openWalletDetail(w.id), 100); } }); });
    // search transactions
    Txns.getTransactions({ query: q }).slice(0, 6).forEach(t => { items.push({ icon: 'fa-solid fa-receipt', label: t.title, sub: formatMoney(t.amount), group: 'Transactions', onSelect: () => { navigate('transactions', { filters: { query: t.title } }); } }); });
    // search bills
    Bills.getBills().forEach(b => { if (b.name.toLowerCase().includes(q)) items.push({ icon: 'fa-solid fa-file-invoice-dollar', label: `Bill: ${b.name}`, sub: formatMoney(b.amount), group: 'Bills', onSelect: () => navigate('bills') }); });
    // search goals
    Goals.getGoals().forEach(g => { if (g.name.toLowerCase().includes(q)) items.push({ icon: 'fa-solid fa-bullseye', label: `Goal: ${g.name}`, sub: `${Goals.goalSummary(g).progress}%`, group: 'Goals', onSelect: () => navigate('goals') }); });
    // search budgets
    Budgets.getBudgets().forEach(b => { if (b.name.toLowerCase().includes(q) || b.category.toLowerCase().includes(q)) items.push({ icon: 'fa-solid fa-sliders', label: `Budget: ${b.name}`, sub: b.category, group: 'Budgets', onSelect: () => navigate('budgets') }); });
    // search categories
    state.categories.forEach(c => { if (c.name.toLowerCase().includes(q)) items.push({ icon: c.icon, label: `Category: ${c.name}`, group: 'Categories', onSelect: () => navigate('transactions', { filters: { category: c.name } }) }); });
  }

  paletteCurrentItems = items;
  paletteSelectedIdx = 0;

  if (!items.length) { resultsEl.innerHTML = `<div class="palette-empty">No results for "${escapeHtml(query)}"</div>`; return; }

  const groups = {};
  items.forEach((it, i) => { it.__idx = i; (groups[it.group] = groups[it.group] || []).push(it); });
  resultsEl.innerHTML = Object.entries(groups).map(([group, groupItems]) => `
    <div class="palette-group-label">${group}</div>
    ${groupItems.map(it => `
      <div class="palette-item ${it.__idx === paletteSelectedIdx ? 'selected' : ''}" data-idx="${it.__idx}">
        <i class="${it.icon}"></i><span>${escapeHtml(it.label)}</span>${it.sub ? `<span class="pi-sub">${it.sub}</span>` : ''}
      </div>`).join('')}
  `).join('');

  resultsEl.querySelectorAll('.palette-item').forEach(el => {
    el.addEventListener('click', () => { paletteCurrentItems[Number(el.dataset.idx)].onSelect(); closePalette(); });
    el.addEventListener('mouseenter', () => { paletteSelectedIdx = Number(el.dataset.idx); highlightPaletteSelection(); });
  });
}
function highlightPaletteSelection() {
  document.querySelectorAll('.palette-item').forEach(el => el.classList.toggle('selected', Number(el.dataset.idx) === paletteSelectedIdx));
}

/* ============================================================
   DRAG-TO-REORDER (SortableJS) — wallets grid
   ============================================================ */
async function wireWalletDragSort() {
  await loadSortable();
  const grid = document.querySelector('.wallet-grid');
  if (!grid) return; // navigated away before Sortable finished loading
  if (Sortable.get(grid)) return; // already initialized — e.g. an overlapping call resolved first
  Sortable.create(grid, {
    animation: 180,
    filter: '.add-wallet-card',
    draggable: '.wallet-card',
    handle: '.wallet-drag-handle',
    delay: 120,
    delayOnTouchOnly: true,
    touchStartThreshold: 6,
    ghostClass: 'skeleton',
    onEnd: () => {
      const ids = [...grid.querySelectorAll('.wallet-card')].map(el => el.dataset.id);
      const s = getState();
      s.wallets.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      persist();
    },
  });
}

/* ============================================================
   DEBTS (payoff tracker — distinct from flat recurring Bills)
   ============================================================ */
function renderDebts() {
  const debts = Debts.getDebts();
  const total = Debts.totalDebtBalance();
  const activeCount = debts.filter(d => d.balance > 0).length;
  return `
  <div class="page-head">
    <div><h1>Debts</h1><p>${debts.length} debt${debts.length===1?'':'s'} tracked · ${formatMoney(total)} remaining across all of them</p></div>
    <div class="page-head-actions">
      ${activeCount >= 1 ? `<button class="btn btn-secondary" data-action="open-payoff-planner"><i class="fa-solid fa-route"></i> Payoff Planner</button>` : ''}
      <button class="btn btn-primary" data-action="add-debt"><i class="fa-solid fa-plus"></i> New Debt</button>
    </div>
  </div>
  <div class="grid grid-2">
    ${debts.length ? debts.map(debtCardHtml).join('') : `<div style="grid-column:1/-1;">${emptyState('fa-solid fa-hand-holding-dollar','No debts tracked yet','Add a credit card, loan, or anything you are paying down over time.')}</div>`}
  </div>`;
}

function debtCardHtml(d) {
  const progress = Debts.debtProgress(d);
  const wallet = d.walletId ? Wallets.getWallet(d.walletId) : null;
  const paidOff = round2(d.principal - d.balance);
  const projection = d.minimumPayment > 0 ? Debts.projectPayoff(d.balance, d.apr, d.minimumPayment) : null;
  const linkedBills = Bills.getBills().filter(b => b.linkedDebtId === d.id);
  return `
  <div class="card">
    <div class="card-title-row">
      <h3><i class="fa-solid fa-hand-holding-dollar" style="margin-right:8px;color:var(--coral);"></i>${escapeHtml(d.name)}</h3>
      <div class="dropdown"><button class="icon-btn btn-icon-only" data-action="debt-menu" data-id="${d.id}"><i class="fa-solid fa-ellipsis-vertical"></i></button></div>
    </div>
    <div class="text-mid" style="font-size:11.5px;margin-bottom:10px;">${wallet ? 'Paid from ' + escapeHtml(wallet.name) : 'No linked wallet'}${d.apr > 0 ? ` · ${d.apr}% APR` : ' · No interest tracked'}${d.termMonths ? ` · ${d.termMonths}-month term` : ''}</div>
    ${linkedBills.length ? `<div class="text-mid" style="font-size:11px;margin-bottom:10px;"><i class="fa-solid fa-link" style="font-size:9px;"></i> Auto-paid via: ${linkedBills.map(b=>escapeHtml(b.name)).join(', ')}</div>` : ''}
    <div class="progress" style="margin-bottom:10px;"><div class="progress-fill" style="width:${progress}%;${progress>=100?'background:linear-gradient(90deg,var(--gold),var(--mint));':''}"></div></div>
    <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px;">
      <span class="text-mid">${formatMoney(paidOff)} <span style="color:var(--text-low)">paid of</span> ${formatMoney(d.principal)}</span>
      <span class="text-gold" style="font-weight:700;">${progress}%</span>
    </div>
    <div class="stat-value mono" style="font-size:19px;margin:8px 0;">${formatMoney(d.balance)} <span style="font-size:11px;font-weight:500;color:var(--text-low);">remaining</span></div>
    ${d.balance <= 0 ? `<div class="badge badge-gold" style="margin-bottom:10px;"><i class="fa-solid fa-trophy"></i> Debt-Free!</div>` : projection ? `
      <div class="text-mid" style="font-size:11.5px;margin-bottom:12px;">
        ${projection.feasible
          ? `At ${formatMoney(d.minimumPayment)}/mo: <strong style="color:var(--text-hi);">${projection.months} month${projection.months===1?'':'s'}</strong> to payoff${d.apr>0 ? `, ~${formatMoney(projection.totalInterest)} in interest` : ''}.`
          : `<span class="text-negative">${formatMoney(d.minimumPayment)}/mo doesn't cover the interest — this debt will never shrink at that rate.</span>`}
      </div>` : `<p class="form-hint" style="margin-bottom:12px;">Set a minimum/monthly payment to see a payoff projection.</p>`}
    ${d.balance > 0 ? `<button class="btn btn-secondary btn-block" data-action="pay-debt-menu" data-id="${d.id}"><i class="fa-solid fa-money-bill-wave"></i> Make a Payment</button>` : ''}
  </div>`;
}

function debtFormHtml(d = null) {
  const wallets = Wallets.getWallets({ includeArchived: false });
  return `
  <form id="debtForm">
    <div class="form-group"><label class="form-label">Debt Name</label><input class="form-input" name="name" placeholder="e.g. Credit Card Balance" value="${d?escapeHtml(d.name):''}" required></div>
    <div class="form-row">
      <div class="form-group"><label class="form-label">Original Principal Amount</label><input class="form-input" name="principal" id="debtPrincipalInput" type="number" step="0.01" min="0" value="${d?d.principal:''}" required></div>
      <div class="form-group"><label class="form-label">Number of Months to Pay</label><input class="form-input" name="termMonths" id="debtTermInput" type="number" step="1" min="0" placeholder="e.g. 12" value="${d && d.termMonths ? d.termMonths : ''}"></div>
    </div>
    <div class="form-row">
      <div class="form-group">
        <label class="form-label">Monthly Payment <span class="text-low">(auto-calculated)</span></label>
        <input class="form-input" name="minimumPayment" id="debtMonthlyPaymentInput" type="number" step="0.01" min="0" value="${d?d.minimumPayment:''}">
        <p class="form-hint">Principal ÷ Months, filled in automatically — edit it yourself if your actual payment differs (e.g. interest-adjusted).</p>
      </div>
      <div class="form-group"><label class="form-label">APR % <span class="text-low">(0 if none)</span></label><input class="form-input" name="apr" type="number" step="0.01" min="0" value="${d?d.apr:'0'}"></div>
    </div>
    <div class="form-group"><label class="form-label">Pay From Wallet</label><select class="form-select" name="walletId"><option value="">None</option>${wallets.map(w=>`<option value="${w.id}" ${d&&d.walletId===w.id?'selected':''}>${w.name}</option>`).join('')}</select></div>
    <div class="form-group"><label class="form-label">Notes</label><textarea class="form-textarea" name="notes" placeholder="Optional notes...">${d?escapeHtml(d.notes):''}</textarea></div>
    ${!d ? `<p class="form-hint">This sets both the original principal and starting balance to the amount above.</p>` : `
    <div class="card" style="padding:14px;margin-top:4px;background:var(--bg-2);">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <div>
          <div class="form-label" style="margin-bottom:2px;">Current Remaining Balance</div>
          <div class="stat-value mono" style="font-size:18px;">${formatMoney(d.balance)}</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-action="adjust-debt-balance" data-id="${d.id}"><i class="fa-solid fa-sliders"></i> Adjust Balance</button>
      </div>
      <p class="form-hint" style="margin-top:8px;margin-bottom:0;">Editing the principal or term here doesn't change what you currently owe — use Adjust Balance to correct the remaining balance itself. That always keeps a dated record of the change.</p>
    </div>`}
  </form>`;
}

/** Keeps Monthly Payment auto-computed as Principal ÷ Months whenever either
 *  changes, so the two stay consistent without the user doing the math. */
function wireDebtFormAutoCalc() {
  const principalEl = document.getElementById('debtPrincipalInput');
  const termEl = document.getElementById('debtTermInput');
  const paymentEl = document.getElementById('debtMonthlyPaymentInput');
  if (!principalEl || !termEl || !paymentEl) return;
  const recalc = () => {
    const principal = Number(principalEl.value) || 0;
    const months = Number(termEl.value) || 0;
    if (principal > 0 && months > 0) paymentEl.value = round2(principal / months);
  };
  principalEl.addEventListener('input', recalc);
  termEl.addEventListener('input', recalc);
}

function openDebtForm(existing = null) {
  const doOpen = () => {
    openModal(existing?'Edit Debt':'New Debt', debtFormHtml(existing), `
    <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
    <button class="btn btn-primary" data-action="save-debt" data-id="${existing?existing.id:''}"><i class="fa-solid fa-check"></i> ${existing?'Save':'Create Debt'}</button>`);
    wireDebtFormAutoCalc();
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function saveDebtFromForm(id) {
  const data = Object.fromEntries(new FormData(document.getElementById('debtForm')).entries());
  if (!data.name || !data.principal) { toast('Please complete required fields.', 'error'); return; }
  if (id) Debts.updateDebt(id, data); else Debts.createDebt(data);
  toast(id?'Debt updated.':'Debt created.', 'success');
  closeModal(); rerender();
}

function openAdjustDebtBalanceForm(id) {
  const d = Debts.getDebt(id);
  if (!d) return;
  const doOpen = () => {
    openModal(`Adjust Balance — ${escapeHtml(d.name)}`, `
      <form id="adjustBalanceForm">
        <p class="form-hint" style="margin-bottom:14px;">Use this to correct the remaining balance if it doesn't match your statement or the payoff was recorded wrong. This doesn't move any money — it only fixes what's tracked here — and it's logged with a reason so the correction stays auditable.</p>
        <div class="stat-card accent-coral" style="margin-bottom:16px;">
          <div class="stat-label">Current Tracked Balance</div>
          <div class="stat-value mono">${formatMoney(d.balance)}</div>
        </div>
        <div class="form-group">
          <label class="form-label">Correct Remaining Balance</label>
          <div class="amount-currency-prefix"><span class="mono">${Utils.currencySymbol()}</span><input class="amount-input-big" id="adjustNewBalanceInput" name="newBalance" type="number" step="0.01" min="0" value="${d.balance}" required></div>
        </div>
        <div class="form-group">
          <label class="form-label">Reason for Adjustment</label>
          <textarea class="form-textarea" name="reason" id="adjustReasonInput" placeholder="e.g. Statement shows a different balance, correcting a data-entry error, bank added a fee..." required></textarea>
        </div>
        <div class="form-group"><label class="form-label">Date</label><input class="form-input" name="date" type="date" value="${todayISO()}"></div>
        <p class="form-hint" id="adjustPreviewText"></p>
      </form>
    `, `
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" id="saveAdjustBalanceBtn"><i class="fa-solid fa-check"></i> Save Adjustment</button>
    `);
    const newBalanceEl = document.getElementById('adjustNewBalanceInput');
    const previewEl = document.getElementById('adjustPreviewText');
    const updatePreview = () => {
      const newBalance = Number(newBalanceEl.value);
      if (Number.isNaN(newBalance) || newBalance < 0) { previewEl.textContent = ''; return; }
      const delta = round2(newBalance - d.balance);
      const proj = d.minimumPayment > 0 ? Debts.projectPayoff(newBalance, d.apr, d.minimumPayment) : null;
      const deltaTxt = delta === 0 ? 'No change from the current balance.' : `${delta > 0 ? 'Increases' : 'Decreases'} the balance by ${formatMoney(Math.abs(delta))}.`;
      const monthsTxt = proj && proj.feasible ? ` Remaining months recalculates to ${proj.months} at the current monthly payment.` : '';
      previewEl.textContent = deltaTxt + monthsTxt;
    };
    newBalanceEl.addEventListener('input', updatePreview);
    updatePreview();
    document.getElementById('saveAdjustBalanceBtn').addEventListener('click', () => {
      const newBalance = Number(document.getElementById('adjustNewBalanceInput').value);
      const reason = document.getElementById('adjustReasonInput').value.trim();
      const date = document.querySelector('#adjustBalanceForm [name="date"]').value;
      if (Number.isNaN(newBalance) || newBalance < 0) { toast('Enter a valid balance.', 'error'); return; }
      if (!reason) { toast('A reason is required for the audit trail.', 'error'); return; }
      try {
        Debts.adjustDebtBalance(id, newBalance, reason, date);
        toast('Balance adjusted.', 'success');
        closeModal(); rerender();
      } catch (e) { toast(e.message, 'error'); }
    });
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function openPayDebtForm(id) {
  const d = Debts.getDebt(id);
  if (!d) return;
  const doOpen = () => {
    openModal(`Make a Payment — ${d.name}`, `
      <form id="payDebtForm">
        <p class="form-hint" style="margin-bottom:12px;">Current balance: <strong style="color:var(--text-hi);">${formatMoney(d.balance)}</strong></p>
        <div class="form-group"><div class="amount-currency-prefix"><span class="mono">${Utils.currencySymbol()}</span><input class="amount-input-big" name="amount" type="number" step="0.01" min="0.01" max="${d.balance}" placeholder="${d.minimumPayment || '0.00'}" value="${d.minimumPayment || ''}" required></div></div>
      </form>
    `, `
      <button class="btn btn-ghost" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" id="savePayDebtBtn"><i class="fa-solid fa-check"></i> Record Payment</button>
    `);
    document.getElementById('savePayDebtBtn').addEventListener('click', () => {
      const amt = Number(document.querySelector('#payDebtForm [name="amount"]').value);
      if (!amt || amt <= 0) { toast('Enter a valid amount.', 'error'); return; }
      try { Debts.payDebt(id, amt); toast('Payment recorded.', 'success'); closeModal(); rerender(); }
      catch (e) { toast(e.message, 'error'); }
    });
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function openDebtHistoryModal(id) {
  const d = Debts.getDebt(id);
  if (!d) return;
  const trail = Debts.debtAuditTrail(id);
  const totalPaid = round2(trail.filter(e => e.kind === 'payment').reduce((sum, e) => sum + e.amount, 0));
  const adjustmentCount = trail.filter(e => e.kind === 'adjustment').length;
  const rowHtml = (e) => {
    if (e.kind === 'payment') {
      return `<tr>
        <td>${formatDate(e.date)}</td>
        <td><span class="badge badge-mint" style="font-size:10px;"><i class="fa-solid fa-money-bill-wave"></i> Payment</span></td>
        <td class="text-mid">${escapeHtml(e.notes || '—')}</td>
        <td style="text-align:right;" class="mono text-negative">-${formatMoney(e.amount)}</td>
      </tr>`;
    }
    const deltaCls = e.adjustment > 0 ? 'text-negative' : e.adjustment < 0 ? 'text-positive' : 'text-mid';
    const deltaSign = e.adjustment > 0 ? '+' : e.adjustment < 0 ? '-' : '';
    return `<tr>
      <td>${formatDate(e.date)}</td>
      <td><span class="badge badge-gold" style="font-size:10px;"><i class="fa-solid fa-sliders"></i> Adjustment</span></td>
      <td class="text-mid">${escapeHtml(e.reason)}<br><span style="font-size:11px;">${formatMoney(e.previousBalance)} → ${formatMoney(e.newBalance)}</span></td>
      <td style="text-align:right;" class="mono ${deltaCls}">${deltaSign}${formatMoney(Math.abs(e.adjustment))}</td>
    </tr>`;
  };
  const body = `
    <div class="grid grid-3" style="margin-bottom:16px;">
      <div class="stat-card accent-mint"><div class="stat-label">Total Paid</div><div class="stat-value mono">${formatMoney(totalPaid)}</div></div>
      <div class="stat-card accent-coral"><div class="stat-label">Balance Remaining</div><div class="stat-value mono">${formatMoney(d.balance)}</div></div>
      <div class="stat-card accent-gold"><div class="stat-label">Balance Adjustments</div><div class="stat-value mono">${adjustmentCount}</div></div>
    </div>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>Date</th><th>Type</th><th>Details</th><th style="text-align:right;">Amount</th></tr></thead><tbody>
      ${trail.length ? trail.map(rowHtml).join('') : `<tr><td colspan="4"><div class="table-empty"><i class="fa-solid fa-clock-rotate-left"></i>No payments or adjustments recorded yet.</div></td></tr>`}
    </tbody></table></div>
  `;
  openModal(`${escapeHtml(d.name)} — Payment & Adjustment History`, body, `<button class="btn btn-ghost" data-action="close-modal">Close</button>`, { size: 'modal-lg' });
}

/* ---- Debt Payoff Strategy Planner ---- */
let payoffPlannerState = { strategy: 'avalanche', extra: 0 };

function openDebtPayoffPlanner() {
  const doOpen = () => {
    openModal('Debt Payoff Strategy Planner', `<div id="payoffPlannerBody"></div>`, `<button class="btn btn-ghost" data-action="close-modal">Close</button>`, { size: 'modal-lg' });
    renderPayoffPlannerBody();
  };
  if (document.getElementById('modalOverlay').classList.contains('open')) { closeModal(); setTimeout(doOpen, 60); } else doOpen();
}

function renderPayoffPlannerBody() {
  const debts = Debts.getDebts().filter(d => d.balance > 0);
  const wrap = document.getElementById('payoffPlannerBody');
  if (!wrap) return;
  const prevExtraInput = document.getElementById('payoffExtraInput');
  const hadFocus = prevExtraInput && document.activeElement === prevExtraInput;
  if (!debts.length) {
    wrap.innerHTML = emptyState('fa-solid fa-route', 'No active debts', 'Once you have a debt with a remaining balance, plan its payoff here.');
    return;
  }
  const sameApr = debts.every(d => d.apr === debts[0].apr);
  const plan = Debts.payoffPlan(payoffPlannerState.strategy, payoffPlannerState.extra, debts);
  const debtsByPayoff = [...plan.debtResults].sort((a, b) => (a.payoffMonth ?? Infinity) - (b.payoffMonth ?? Infinity));

  wrap.innerHTML = `
    <p class="form-hint" style="margin-bottom:14px;">Compare strategies for paying off multiple debts together. Each keeps your total monthly payment (minimums + any extra) constant — as a debt gets paid off, its minimum payment redirects to the next one instead of just disappearing.</p>
    <div class="form-row" style="margin-bottom:16px;">
      <div class="form-group">
        <label class="form-label">Strategy</label>
        <div class="strategy-toggle">
          <button type="button" class="strategy-opt ${payoffPlannerState.strategy==='avalanche'?'active':''}" data-strategy="avalanche"><i class="fa-solid fa-percent"></i> Avalanche <span>Highest APR first — minimizes interest</span></button>
          <button type="button" class="strategy-opt ${payoffPlannerState.strategy==='snowball'?'active':''}" data-strategy="snowball"><i class="fa-solid fa-snowflake"></i> Snowball <span>Smallest balance first — quick wins</span></button>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">Extra Monthly Payment <span class="text-low">(on top of minimums)</span></label>
        <input class="form-input" id="payoffExtraInput" type="number" step="10" min="0" value="${payoffPlannerState.extra}">
      </div>
    </div>
    ${!plan.feasible ? `
      <div class="card" style="border-color:rgba(232,93,93,0.3);"><p class="form-hint" style="color:var(--coral);margin:0;">At this payment level, one or more debts won't ever be paid off — interest is outpacing what you're putting toward it. Try adding more to Extra Monthly Payment.</p></div>
    ` : `
      <div class="grid grid-3" style="margin-bottom:18px;">
        <div class="stat-card accent-mint"><div class="stat-label">Debt-Free In</div><div class="stat-value">${plan.months} mo${plan.months===1?'':'s'}</div>${plan.monthsSaved > 0 ? `<div class="text-positive" style="font-size:11px;margin-top:4px;">${plan.monthsSaved} mo${plan.monthsSaved===1?'':'s'} faster than minimums alone</div>` : ''}</div>
        <div class="stat-card accent-coral"><div class="stat-label">Total Interest Paid</div><div class="stat-value mono">${formatMoney(plan.totalInterest)}</div>${plan.interestSaved > 0 ? `<div class="text-positive" style="font-size:11px;margin-top:4px;">${formatMoney(plan.interestSaved)} saved vs. minimums alone</div>` : ''}</div>
        <div class="stat-card accent-gold"><div class="stat-label">Total Paid</div><div class="stat-value mono">${formatMoney(plan.totalPaid)}</div></div>
      </div>
      ${sameApr && debts.length > 1 ? `<p class="form-hint" style="margin-bottom:12px;">All your debts have the same APR, so Avalanche and Snowball will pay off debts in the same order here — the difference only shows up when interest rates vary.</p>` : ''}
      <div class="card" style="padding:14px;">
        <div class="form-label" style="margin-bottom:10px;">Payoff Order</div>
        ${debtsByPayoff.map((d, i) => `
          <div class="payoff-order-row">
            <div class="por-rank">${i + 1}</div>
            <div class="por-name">${escapeHtml(d.name)}</div>
            <div class="por-month">${d.payoffMonth ? `Paid off in <strong>${d.payoffMonth}</strong> mo${d.payoffMonth===1?'':'s'} <span class="text-low">(~${formatDate(addMonths(todayISO(), d.payoffMonth))})</span>` : '—'}</div>
          </div>
        `).join('')}
      </div>
    `}
  `;
  document.querySelectorAll('.strategy-opt').forEach(btn => btn.addEventListener('click', () => {
    payoffPlannerState.strategy = btn.dataset.strategy;
    renderPayoffPlannerBody();
  }));
  const extraInput = document.getElementById('payoffExtraInput');
  if (extraInput) {
    extraInput.addEventListener('input', Utils.debounce(() => {
      payoffPlannerState.extra = Math.max(0, Number(extraInput.value) || 0);
      renderPayoffPlannerBody();
    }, 300));
    if (hadFocus) { extraInput.focus(); const v = extraInput.value; extraInput.value = ''; extraInput.value = v; }
  }
}

/* ============================================================
   LOCK GATE — local PIN + optional biometric unlock
   ============================================================ */
let pinBuffer = '';
let lockOnSuccess = null; // callback invoked once the correct PIN/biometric is confirmed
let lockOnCancel = null; // callback invoked if the user backs out of a non-entry flow (setup/change/disable)
let lockMode = 'unlock'; // 'unlock' | 'setup' | 'setup-confirm' | 'change-current' | 'change-new' | 'change-confirm' | 'disable'
let pendingNewPin = '';

function showLockGate(onSuccess, mode = 'unlock', onCancel = null) {
  lockOnSuccess = onSuccess;
  lockOnCancel = onCancel;
  lockMode = mode;
  pinBuffer = '';

  // Only clear the pending PIN when STARTING a new PIN flow.
  // Do NOT clear it when moving from:
  //   setup       -> setup-confirm
  //   change-new  -> change-confirm
  if (mode === 'setup' || mode === 'change-new') {
    pendingNewPin = '';
  }

  document.getElementById('lockGate').classList.add('open');
  document.body.classList.add('no-scroll');
  renderLockGate();
}

function hideLockGate() {
  document.getElementById('lockGate').classList.remove('open');
  document.body.classList.remove('no-scroll');
  pinBuffer = '';
  pendingNewPin = '';
}

function lockGateCopy() {
  switch (lockMode) {
    case 'setup': return { title: 'Create a PIN', sub: 'Choose a 4-digit PIN to lock the app.' };
    case 'setup-confirm': return { title: 'Confirm PIN', sub: 'Enter the same PIN again.' };
    case 'change-current': return { title: 'Enter Current PIN', sub: 'Confirm your current PIN to continue.' };
    case 'change-new': return { title: 'New PIN', sub: 'Choose a new 4-digit PIN.' };
    case 'change-confirm': return { title: 'Confirm New PIN', sub: 'Enter the new PIN again.' };
    case 'disable': return { title: 'Turn Off App Lock', sub: 'Enter your PIN to confirm.' };
    default: return { title: 'Enter PIN', sub: 'Unlock to continue to your finances.' };
  }
}

function renderLockGate() {
  const { title, sub } = lockGateCopy();
  const canBiometric = lockMode === 'unlock' && Lock.isBiometricEnabled();
  const dots = Array.from({ length: Lock.PIN_LENGTH }).map((_, i) =>
    `<div class="pin-dot ${i < pinBuffer.length ? 'filled' : ''}" id="pinDot${i}"></div>`).join('');
  const keys = [1,2,3,4,5,6,7,8,9];
  const inner = document.getElementById('lockGateInner');
  inner.innerHTML = `
    ${canBiometric ? `<button class="biometric-btn" id="biometricBtn" title="Use biometric unlock"><i class="fa-solid fa-fingerprint"></i></button>` : `<div class="lock-gate-brand"><i class="fa-solid fa-lock"></i></div>`}
    <h2>${title}</h2>
    <p class="sub">${sub}</p>
    <div class="pin-dots">${dots}</div>
    <p class="error-text" id="lockErrorText"></p>
    <div class="pin-keypad">
      ${keys.map(n => `<button class="pin-key" data-digit="${n}">${n}</button>`).join('')}
      <button class="pin-key pin-key-ghost"></button>
      <button class="pin-key" data-digit="0">0</button>
      <button class="pin-key" data-action="pin-backspace"><i class="fa-solid fa-delete-left"></i></button>
    </div>
    <div class="lock-gate-footer">
      ${lockMode === 'unlock' ? `<button class="lock-gate-link" id="forgotPinBtn">Forgot PIN?</button>` : ''}
      ${lockOnCancel ? `<button class="lock-gate-link" id="cancelLockFlowBtn">Cancel</button>` : ''}
    </div>
  `;
  inner.querySelectorAll('.pin-key[data-digit]').forEach(btn => {
    btn.addEventListener('click', () => pinKeyPress(btn.dataset.digit));
  });
  const backBtn = inner.querySelector('[data-action="pin-backspace"]');
  if (backBtn) backBtn.addEventListener('click', pinBackspace);
  const bioBtn = document.getElementById('biometricBtn');
  if (bioBtn) bioBtn.addEventListener('click', attemptBiometricUnlock);
  const forgotBtn = document.getElementById('forgotPinBtn');
  if (forgotBtn) forgotBtn.addEventListener('click', openForgotPinFlow);
  const cancelBtn = document.getElementById('cancelLockFlowBtn');
  if (cancelBtn) cancelBtn.addEventListener('click', () => { const onCancel = lockOnCancel; hideLockGate(); onCancel && onCancel(); });
  if (canBiometric) setTimeout(attemptBiometricUnlock, 300); // offer it automatically, PIN pad still usable as fallback
}

function pinKeyPress(digit) {
  if (pinBuffer.length >= Lock.PIN_LENGTH) return;
  pinBuffer += digit;
  const dot = document.getElementById(`pinDot${pinBuffer.length - 1}`);
  if (dot) dot.classList.add('filled');
  if (pinBuffer.length === Lock.PIN_LENGTH) setTimeout(submitPinBuffer, 120);
}

function pinBackspace() {
  if (!pinBuffer.length) return;
  pinBuffer = pinBuffer.slice(0, -1);
  const dot = document.getElementById(`pinDot${pinBuffer.length}`);
  if (dot) dot.classList.remove('filled');
}

function shakePinDots(message) {
  document.querySelectorAll('.pin-dot').forEach(d => { d.classList.add('shake'); setTimeout(() => d.classList.remove('shake'), 400); });
  const err = document.getElementById('lockErrorText');
  if (err) err.textContent = message;
  pinBuffer = '';
  document.querySelectorAll('.pin-dot').forEach(d => d.classList.remove('filled'));
}

async function submitPinBuffer() {
  const pin = pinBuffer;
  try {
    if (lockMode === 'unlock') {
      const ok = await Lock.verifyPin(pin);
      if (!ok) return shakePinDots('Incorrect PIN.');
      const onSuccess = lockOnSuccess;
      hideLockGate();
      onSuccess && onSuccess();
    } else if (lockMode === 'setup') {
      pendingNewPin = pin;
      showLockGate(lockOnSuccess, 'setup-confirm', lockOnCancel);
    } else if (lockMode === 'setup-confirm') {
      if (pin !== pendingNewPin) { pendingNewPin = ''; showLockGate(lockOnSuccess, 'setup', lockOnCancel); shakePinDots("PINs didn't match — try again."); return; }
      await Lock.setPin(pin);
      const onSuccess = lockOnSuccess;
      hideLockGate();
      onSuccess && onSuccess();
    } else if (lockMode === 'change-current') {
      const ok = await Lock.verifyPin(pin);
      if (!ok) return shakePinDots('Incorrect PIN.');
      showLockGate(lockOnSuccess, 'change-new', lockOnCancel);
    } else if (lockMode === 'change-new') {
      pendingNewPin = pin;
      showLockGate(lockOnSuccess, 'change-confirm', lockOnCancel);
    } else if (lockMode === 'change-confirm') {
      if (pin !== pendingNewPin) { pendingNewPin = ''; showLockGate(lockOnSuccess, 'change-new', lockOnCancel); shakePinDots("PINs didn't match — try again."); return; }
      await Lock.setPin(pin);
      const onSuccess = lockOnSuccess;
      hideLockGate();
      toast('PIN updated.', 'success');
      onSuccess && onSuccess();
    } else if (lockMode === 'disable') {
      await Lock.disableLock(pin);
      const onSuccess = lockOnSuccess;
      hideLockGate();
      toast('App lock turned off.', 'success');
      onSuccess && onSuccess();
    }
  } catch (e) {
    shakePinDots(e.message || 'Something went wrong.');
  }
}

async function attemptBiometricUnlock() {
  try {
    const ok = await Lock.verifyBiometric();
    if (ok) { const onSuccess = lockOnSuccess; hideLockGate(); onSuccess && onSuccess(); }
  } catch (e) { /* user cancelled or it failed — PIN pad remains available */ }
}

function openForgotPinFlow() {
  confirmAction(
    'Forgot PIN?',
    "There's no account or server behind this app, so there's no way to recover a PIN — the only option is to remove the lock. This does NOT erase your profiles or finance data, only the lock itself. You'll be able to set a new PIN afterward.",
    () => { Lock.forceResetLock(); hideLockGate(); toast('App lock removed. You can set a new PIN in Settings.', 'success'); afterUnlock(); }
  );
}

/** Manually locks the app right now (from the sidebar profile menu). */
function lockNow() {
  if (!Lock.isLockEnabled()) { toast('Set a PIN in Settings \u2192 Security first.', 'error'); return; }
  closeMobileSidebar();
  showLockGate(() => { lastActivityAt = Date.now(); });
}

/* ---- Auto-lock on idle / on returning to the tab ---- */
let lastActivityAt = Date.now();
let hiddenAt = null;

function wireIdleLock() {
  const resetIdle = Utils.debounce(() => { lastActivityAt = Date.now(); }, 400);
  ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'].forEach(evt => {
    document.addEventListener(evt, resetIdle, { passive: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!hiddenAt) return;
    const mins = Lock.getAutoLockMinutes();
    const elapsed = Date.now() - hiddenAt;
    hiddenAt = null;
    if (Lock.isLockEnabled() && mins > 0 && elapsed >= mins * 60000) triggerAutoLock();
    else lastActivityAt = Date.now();
  });
  setInterval(() => {
    if (!Lock.isLockEnabled()) return;
    const mins = Lock.getAutoLockMinutes();
    if (mins <= 0) return;
    if (Date.now() - lastActivityAt >= mins * 60000) triggerAutoLock();
  }, 15000);
}

function triggerAutoLock() {
  if (document.getElementById('lockGate').classList.contains('open')) return;
  if (document.getElementById('profileGate').classList.contains('open')) return;
  showLockGate(() => { lastActivityAt = Date.now(); });
}

/* ============================================================
   PROFILE GATE — password-less local profile picker/creator
   ============================================================ */
function showProfileGate(mode) {
  document.getElementById('app-shell').style.display = 'none';
  document.getElementById('fabQuickAdd').style.display = 'none';
  Charts.destroyAllCharts();
  document.getElementById('profileGate').classList.add('open');
  if (mode === 'create') renderProfileCreateGate();
  else renderProfilePickGate();
}

function hideProfileGate() {
  document.getElementById('profileGate').classList.remove('open');
  document.getElementById('app-shell').style.display = '';
  document.getElementById('fabQuickAdd').style.display = '';
}


function renderProfilePickGate() {
  const profiles = Storage.getProfiles();
  const inner = document.getElementById('profileGateInner');
  inner.innerHTML = `
    <div class="profile-gate-brand"><i class="fa-solid fa-layer-group"></i></div>
    <h2>Who's using Ledger?</h2>
    <p class="sub">Pick a profile — no password needed. Each one keeps its own separate wallets, bills, and budgets on this device.</p>
    <div class="profile-grid">
      ${profiles.map(p => `
        <div class="profile-card" data-id="${p.id}">
          <div class="pc-avatar" style="background:${p.color}">${initials(p.name)}</div>
          <div class="pc-name">${escapeHtml(p.name)}</div>
        </div>`).join('')}
      <div class="profile-card add-profile-card" id="gateAddProfileBtn">
        <div class="pc-avatar"><i class="fa-solid fa-plus"></i></div>
        <div class="pc-name">Add Profile</div>
      </div>
    </div>
    <div id="profileCreateSlot"></div>
  `;
  inner.querySelectorAll('.profile-card[data-id]').forEach(el => {
    el.addEventListener('click', () => {
      Storage.setActiveProfileId(el.dataset.id);
      hideProfileGate();
      startApp();
    });
  });
  document.getElementById('gateAddProfileBtn').addEventListener('click', () => {
    document.getElementById('profileCreateSlot').innerHTML = profileCreateFormHtml();
    wireProfileCreateForm(false);
  });
}

function renderProfileCreateGate() {
  const inner = document.getElementById('profileGateInner');
  inner.innerHTML = `
    <div class="profile-gate-brand"><i class="fa-solid fa-layer-group"></i></div>
    <h2>Welcome to Ledger</h2>
    <p class="sub">Create a profile to get started — just a name, no password. You can add more profiles later so other people can use this device with their own separate data.</p>
    ${profileCreateFormHtml()}
  `;
  wireProfileCreateForm(true);
}

function profileCreateFormHtml() {
  return `
  <form id="profileCreateForm" class="profile-create-form">
    <div class="form-group">
      <label class="form-label">Name</label>
      <input class="form-input" name="name" placeholder="e.g. Karl, Mom, Household" required autofocus>
    </div>
    <div class="form-group">
      <label class="form-label">Color</label>
      <div class="color-swatch-row" id="gateColorSwatchRow">
        ${WALLET_COLORS.map((c,i) => `<div class="color-swatch ${i===0?'selected':''}" style="background:${c}" data-color="${c}"></div>`).join('')}
      </div>
      <input type="hidden" name="color" value="${WALLET_COLORS[0]}">
    </div>
    <div class="form-toggle-row">
      <div><span class="form-label" style="margin:0;">Start with example data</span><div class="form-hint">Adds sample wallets/bills/budgets so there's something to look at right away</div></div>
      <label class="switch"><input type="checkbox" name="withSample" checked><span class="slider"></span></label>
    </div>
    <button type="submit" class="btn btn-primary btn-block" style="margin-top:16px;"><i class="fa-solid fa-check"></i> Create Profile</button>
  </form>`;
}

function wireProfileCreateForm(isFirst) {
  const form = document.getElementById('profileCreateForm');
  form.querySelectorAll('.color-swatch').forEach(sw => sw.addEventListener('click', () => {
    form.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('selected'));
    sw.classList.add('selected');
    form.querySelector('[name="color"]').value = sw.dataset.color;
  }));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const name = fd.get('name');
    if (!name || !name.trim()) return;
    const profile = Storage.createProfile({ name, color: fd.get('color'), withSample: fd.get('withSample') === 'on' });
    Storage.setActiveProfileId(profile.id);
    hideProfileGate();
    startApp();
    if (isFirst) setTimeout(() => toast('Welcome! Check out Help & Guide in the sidebar any time you want a walkthrough.', 'success'), 500);
  });
}

/* ---------------- In-app profile switching / management ---------------- */
function openSwitchProfile() {
  showProfileGate('pick');
}

function openManageProfilesModal() {
  const profiles = Storage.getProfiles();
  const activeId = Storage.getActiveProfileId();
  const body = `
    <p class="form-hint" style="margin-bottom:14px;">Rename or delete profiles on this device. Deleting a profile permanently erases its finance data — this can't be undone.</p>
    <div id="profileManageList">
      ${profiles.map(p => profileManageRowHtml(p, p.id === activeId)).join('')}
    </div>
  `;
  openModal('Manage Profiles', body, `<button class="btn btn-ghost" data-action="close-modal">Close</button>`);
  wireProfileManageList();
}

function profileManageRowHtml(p, isActive) {
  return `
  <div class="profile-manage-row" data-id="${p.id}">
    <div class="pm-avatar" style="background:${p.color}">${initials(p.name)}</div>
    <div class="pm-name">${escapeHtml(p.name)}${isActive ? ' <span class="badge badge-mint pm-active-badge">Active</span>' : ''}</div>
    <button class="icon-btn btn-icon-only pm-rename-btn" data-tooltip="Rename"><i class="fa-solid fa-pen" style="font-size:11px;"></i></button>
    <button class="icon-btn btn-icon-only pm-delete-btn" data-tooltip="${isActive ? 'Switch away first to delete' : 'Delete'}" ${isActive ? 'disabled' : ''}><i class="fa-solid fa-trash" style="font-size:11px;"></i></button>
  </div>`;
}

function wireProfileManageList() {
  document.querySelectorAll('.profile-manage-row').forEach(row => {
    const id = row.dataset.id;
    row.querySelector('.pm-rename-btn').addEventListener('click', () => {
      const p = Storage.getProfiles().find(x => x.id === id);
      const newName = window.prompt('Rename profile', p.name);
      if (newName && newName.trim()) {
        Storage.renameProfile(id, newName);
        toast('Profile renamed.', 'success');
        if (id === Storage.getActiveProfileId()) updateAvatarDisplay();
        closeModal(); openManageProfilesModal();
      }
    });
    const delBtn = row.querySelector('.pm-delete-btn');
    if (!delBtn.disabled) {
      delBtn.addEventListener('click', () => {
        const p = Storage.getProfiles().find(x => x.id === id);
        confirmAction('Delete Profile?', `Permanently delete "${p.name}" and all of its finance data? This cannot be undone.`, () => {
          Storage.deleteProfile(id);
          toast('Profile deleted.', 'success');
          closeModal(); openManageProfilesModal();
        });
      });
    }
  });
}
