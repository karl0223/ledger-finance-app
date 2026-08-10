// ==========================================================================
// CHARTS — thin Chart.js wrapper with app theme baked in
// ==========================================================================
import { formatCompact, formatMoney } from './utilities.js';

const activeCharts = new Map();

function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  return {
    text: cs.getPropertyValue('--text-mid').trim() || '#9aa7b6',
    textLow: cs.getPropertyValue('--text-low').trim() || '#8b96a3',
    grid: cs.getPropertyValue('--border-subtle').trim() || 'rgba(255,255,255,0.06)',
    borderStrong: cs.getPropertyValue('--border-strong').trim() || 'rgba(255,255,255,0.16)',
    mint: cs.getPropertyValue('--mint').trim() || '#5fe3a8',
    blue: cs.getPropertyValue('--blue').trim() || '#6f93ff',
    coral: cs.getPropertyValue('--coral').trim() || '#ff6f6f',
    amber: cs.getPropertyValue('--amber').trim() || '#f2b25c',
    gold: cs.getPropertyValue('--gold').trim() || '#e7c581',
    violet: cs.getPropertyValue('--violet').trim() || '#b18aff',
  };
}

/** Public entry point for themeColors() — lets a caller that's about to
 *  create several charts in a row (renderDashboardCharts(),
 *  renderAnalyticsCharts()) read the current theme palette ONCE and pass
 *  it into each render*() call, instead of every single chart
 *  independently forcing its own getComputedStyle() call. On the
 *  Analytics page specifically (10 charts) this was ~20+ redundant style
 *  reads on a single visit — same values every time within one render
 *  pass, since nothing here changes mid-render. Optional: every render*()
 *  function below still works exactly as before if called without one. */
export function getThemeColors() { return themeColors(); }

export const PALETTE = ['#5fe3a8', '#6f93ff', '#ff6f6f', '#f2b25c', '#e7c581', '#b18aff', '#4dd0e1', '#f06fb0', '#8bc34a', '#ff9e5e'];

function destroy(canvasId) {
  if (activeCharts.has(canvasId)) {
    activeCharts.get(canvasId).destroy();
    activeCharts.delete(canvasId);
  }
}

let defaultsApplied = false;
function ensureChartReady() {
  if (typeof Chart === 'undefined') {
    console.error('Chart.js failed to load from CDN — charts will be skipped. Check your internet connection.');
    return false;
  }
  if (!defaultsApplied) {
    Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
    Chart.defaults.font.size = 11.5;
    defaultsApplied = true;
  }
  return true;
}

export function renderDonut(canvasId, labels, data, colors = PALETTE, theme = null) {
  if (!ensureChartReady()) return null;
  destroy(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx) return;
  const t = theme || themeColors();
  const chart = new Chart(ctx, {
    type: 'doughnut',
    data: { labels, datasets: [{ data, backgroundColor: colors, borderColor: 'transparent', borderWidth: 0, hoverOffset: 6 }] },
    options: {
      cutout: '68%',
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1a2330', borderColor: t.grid, borderWidth: 1, padding: 10, titleColor: '#fff', bodyColor: '#cfd6dd',
          callbacks: { label: (c) => ` ${c.label}: ${formatMoney(c.parsed)}` },
        },
      },
      maintainAspectRatio: false,
      animation: { duration: 300 },
    },
  });
  activeCharts.set(canvasId, chart);
  return chart;
}

export function renderBar(canvasId, labels, datasets, opts = {}) {
  if (!ensureChartReady()) return null;
  destroy(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx) return;
  const { theme, ...restOpts } = opts;
  const t = theme || themeColors();
  const chart = new Chart(ctx, {
    type: 'bar',
    data: { labels, datasets: datasets.map((d, i) => ({ borderRadius: 6, barPercentage: 0.6, categoryPercentage: 0.7, ...d })) },
    options: {
      maintainAspectRatio: false,
      plugins: {
        legend: { display: datasets.length > 1, labels: { color: t.text, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'circle' } },
        tooltip: {
          backgroundColor: '#1a2330', borderColor: t.grid, borderWidth: 1, padding: 10, titleColor: '#fff', bodyColor: '#cfd6dd',
          callbacks: { label: (c) => ` ${c.dataset.label}: ${formatMoney(c.parsed.y)}` },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: t.text } },
        y: { grid: { color: t.grid }, ticks: { color: t.text, callback: (v) => formatCompact(v) }, beginAtZero: true },
      },
      animation: { duration: 300 },
      ...restOpts,
    },
  });
  activeCharts.set(canvasId, chart);
  return chart;
}

export function renderLine(canvasId, labels, datasets, opts = {}) {
  if (!ensureChartReady()) return null;
  destroy(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx) return;
  const { theme, ...restOpts } = opts;
  const t = theme || themeColors();
  const chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: datasets.map(d => ({
        tension: 0.4, borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 5, fill: !!d.area,
        ...d,
      })),
    },
    options: {
      maintainAspectRatio: false,
      plugins: {
        legend: { display: datasets.length > 1, labels: { color: t.text, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'circle' } },
        tooltip: {
          backgroundColor: '#1a2330', borderColor: t.grid, borderWidth: 1, padding: 10, titleColor: '#fff', bodyColor: '#cfd6dd',
          callbacks: { label: (c) => ` ${c.dataset.label}: ${formatMoney(c.parsed.y)}` },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: t.text } },
        y: { grid: { color: t.grid }, ticks: { color: t.text, callback: (v) => formatCompact(v) } },
      },
      animation: { duration: 300 },
      ...restOpts,
    },
  });
  activeCharts.set(canvasId, chart);
  return chart;
}

export function renderArea(canvasId, labels, dataset, color, theme = null) {
  const t = theme || themeColors();
  const c = color || t.mint;
  return renderLine(canvasId, labels, [{
    label: dataset.label || 'Value', data: dataset.data,
    borderColor: c, backgroundColor: hexToRgba(c, 0.14), area: true,
  }], { theme: t });
}

/**
 * Same as renderArea, but appends a second dashed "Projected" dataset that
 * continues from the last actual point. actualData and projectedData must
 * be pre-padded to the same combined length as `labels` (null where a
 * dataset has no value at that position) — see forecastNetWorth() and its
 * caller in app.js for how that padding is built.
 */
export function renderAreaWithForecast(canvasId, labels, actualData, projectedData, color, theme = null) {
  const t = theme || themeColors();
  const c = color || t.mint;
  return renderLine(canvasId, labels, [
    { label: 'Net Worth', data: actualData, borderColor: c, backgroundColor: hexToRgba(c, 0.14), area: true },
    { label: 'Projected', data: projectedData, borderColor: t.textLow || 'rgba(160,170,180,0.7)', backgroundColor: 'transparent', borderDash: [6, 4], area: false, pointRadius: 0 },
  ], { theme: t });
}

function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '');
  const bigint = parseInt(h.length === 3 ? h.split('').map(x => x + x).join('') : h, 16);
  const r = (bigint >> 16) & 255, g = (bigint >> 8) & 255, b = bigint & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

export function destroyAllCharts() {
  activeCharts.forEach(c => c.destroy());
  activeCharts.clear();
}

/** Refreshes the theme-dependent chrome (grid lines, tick/legend label
 *  color, tooltip border) of every currently active chart in place, using
 *  Chart.js's own update() rather than destroying and recreating the
 *  chart — for when only the color theme changed, not the underlying
 *  data. Only touches charts that are actually on screen right now
 *  (whatever's in activeCharts); anything not currently rendered was
 *  already torn down by destroyAllCharts() on the last route change and
 *  will simply pick up the new theme colors fresh the next time it's
 *  created, same as before.
 *
 *  Most chart colors here (the brand accents — mint/blue/coral/amber/gold/
 *  violet) are identical in both themes (see variables.css), so the only
 *  things that actually need refreshing are the structural chrome above,
 *  plus the "Projected" forecast dataset specifically, since
 *  renderAreaWithForecast() is the one place in this module that colors a
 *  dataset from a theme-variant token (--text-low) instead of a fixed
 *  brand accent. */
export function updateChartsTheme() {
  if (activeCharts.size === 0) return;
  const t = themeColors();
  activeCharts.forEach(chart => {
    const o = chart.options;
    if (o.plugins?.legend?.labels) o.plugins.legend.labels.color = t.text;
    if (o.plugins?.tooltip) o.plugins.tooltip.borderColor = t.grid;
    if (o.scales?.x?.ticks) o.scales.x.ticks.color = t.text;
    if (o.scales?.y?.ticks) o.scales.y.ticks.color = t.text;
    if (o.scales?.y?.grid) o.scales.y.grid.color = t.grid;
    chart.data.datasets.forEach(d => {
      if (d.label === 'Projected') d.borderColor = t.textLow;
    });
    chart.update('none'); // 'none' = apply immediately, skip the transition animation
  });
}
