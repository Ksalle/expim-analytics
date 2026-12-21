'use strict';

/*
 * One GET api/report response feeds the whole screen, including the drawer that explains
 * each figure, so the numbers cannot disagree. Money is integer kopecks. Text reaches the
 * DOM through text nodes only.
 *
 * 1. formatting  2. DOM helpers  3. API  4. state and loading
 * 5. report sections  6. drawer explanations  7. forms  8. start
 */

// ---------- 1. Formatting and parsing ----------

const NBSP = '\u00A0';
const MINUS = '\u2212';

/** 161000 -> "1 610 ₽", -50 -> "−0,50 ₽". Kopecks appear only when non-zero. */
function rub(kopecks) {
  const abs = Math.abs(kopecks);
  const rest = abs % 100;
  const fraction = rest ? `,${String(rest).padStart(2, '0')}` : '';
  return `${kopecks < 0 ? MINUS : ''}${((abs - rest) / 100).toLocaleString('ru-RU')}${fraction}${NBSP}₽`;
}

/** 0.2333 -> "23,3%", null -> a dash. */
function percent(share) {
  if (share === null) return '\u2014';
  const tenths = Math.round(share * 1000);
  const text = (Math.abs(tenths) / 10).toLocaleString('ru-RU', { minimumFractionDigits: 1 });
  return `${tenths < 0 ? MINUS : ''}${text}%`;
}

const ratio = (part, whole) => (whole ? part / whole : null);
const pieces = (qty) => `${qty.toLocaleString('ru-RU')}${NBSP}шт.`;
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
const formatDate = (iso) => iso.split('-').reverse().join('.');

/** Russian plural: plural(23, ['копейка', 'копейки', 'копеек']) -> "копейки". */
function plural(n, [one, few, many]) {
  if (n % 100 >= 11 && n % 100 <= 14) return many;
  if (n % 10 === 1) return one;
  return n % 10 >= 2 && n % 10 <= 4 ? few : many;
}

/** Local calendar date. toISOString() would give the UTC day, which is wrong at night. */
function isoDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "1 500,5" -> 150050. Works on digits, not floats. Returns null when it is not a price. */
function parseRubles(text) {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text.replace(/[\s₽]/g, ''));
  if (!match) return null;
  const kopecks = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(kopecks) ? kopecks : null;
}

function parseQuantity(text) {
  const digits = text.replace(/\s/g, '');
  const qty = /^\d+$/.test(digits) ? Number(digits) : 0;
  return qty > 0 && Number.isSafeInteger(qty) ? qty : null;
}

function periodText({ from, to }) {
  if (!from && !to) return 'за всё время';
  return [from && `с ${formatDate(from)}`, to && `по ${formatDate(to)}`].filter(Boolean).join(' ');
}

const capitalize = (text) => text[0].toUpperCase() + text.slice(1);

// ---------- 2. DOM helpers ----------

const $ = (selector, root = document) => root.querySelector(selector);

/** Creates an element. Children may be nodes, strings, nested arrays; empty values are skipped. */
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'onclick') node.addEventListener('click', value);
    else if (name === 'style') Object.assign(node.style, value);
    else node.setAttribute(name, value);
  }
  node.append(...children.flat(3).filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

const button = (text, onclick, className = 'btn') => el('button', { type: 'button', class: className, onclick }, text);

/** A clickable amount. `spec` tells the drawer what to explain, see section 6. */
function figure(value, spec, text = rub(value), open = openDrawer) {
  return el('button', {
    type: 'button',
    class: spec.metric === 'profit' && value < 0 ? 'fig loss' : 'fig',
    'aria-label': `${METRICS[spec.metric].label}: ${text}. Показать расчёт`,
    onclick: () => open({ ...spec, value }),
  }, text);
}

/** Makes the whole row a target for its main figure; the figure itself stays the keyboard control. */
function openByRow(row, selector) {
  row.addEventListener('click', (event) => {
    const main = $(selector, row);
    if (main && !event.target.closest('button')) main.click();
  });
  return row;
}

/** Fills `list` with the first rows and returns a button that adds more. Long histories stay fast. */
function showInPages(list, rows, renderRow, pageSize = 20) {
  let shown = 0;
  const more = button('', () => grow());
  const grow = () => {
    list.append(...rows.slice(shown, shown + pageSize).map(renderRow));
    shown = Math.min(rows.length, shown + pageSize);
    more.hidden = shown === rows.length;
    more.textContent = `Показать ещё, осталось ${(rows.length - shown).toLocaleString('ru-RU')}`;
  };
  grow();
  return more;
}

/** Marketplace name with its colour mark: colour never works alone. */
const marketplaceTag = (code, name) => el('span', { class: 'mp' }, el('i', { 'data-mp': code }), name);

// ---------- 3. API ----------

/** Error with a message that can be shown as is. `rejected`: the server answered and declined. */
class ApiError extends Error {
  constructor(message, rejected = false) {
    super(message);
    this.rejected = rejected;
  }
}

/** Resolves to { status, body }. The published demo has no server and supplies its own transport. */
async function transport(method, path, body) {
  if (window.expimTransport) return window.expimTransport(method, path, body);
  const response = await fetch(path, body === undefined ? { method } : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** The only way this page talks to the backend. */
async function api(method, path, body) {
  let response;
  try {
    response = await transport(method, path, body);
  } catch {
    throw new ApiError('Нет связи с сервером. Проверьте, что приложение запущено.');
  }
  if (response.status >= 200 && response.status < 300 && response.body) return response.body;
  const detail = response.body && response.body.detail;
  const message = typeof detail === 'string' ? detail : `Сервер ответил с ошибкой, код ${response.status}.`;
  throw new ApiError(message, response.status >= 400 && response.status < 500);
}

function fetchReport({ from, to }) {
  const query = [from && `from=${from}`, to && `to=${to}`].filter(Boolean).join('&');
  return api('GET', query ? `api/report?${query}` : 'api/report');
}

// ---------- 4. State and loading ----------

const state = {
  period: { from: null, to: null },
  report: null,   // response for the current period, null while unknown
  catalog: null,  // last known products and marketplaces, survives failed loads
  history: null,  // promise of the report without the lower bound, see historyReport()
  loadId: 0,
};

/** Loads the report for state.period. Resolves to "ok", "failed" or "stale". */
async function loadReport() {
  const id = ++state.loadId;
  const main = $('#report');
  main.setAttribute('aria-busy', 'true');
  if (!state.report) renderLoading();

  let report = null;
  let error;
  try {
    report = await fetchReport(state.period);
  } catch (caught) {
    error = caught;
  }
  // Filters changed while we were waiting: a newer request owns the screen.
  if (id !== state.loadId) return 'stale';

  $('#drawer').close(); // it explains figures of the previous report
  state.report = report;
  state.history = null;
  main.setAttribute('aria-busy', 'false');
  if (error) {
    renderFailure(error);
    return 'failed';
  }
  state.catalog = report.catalog;
  $('#open-sale').disabled = $('#open-purchase').disabled = false;
  renderReport(report);
  return 'ok';
}

/**
 * Stock and lots depend on everything before the period end, while the period report lists only
 * operations inside it. When the period has a start, the full history is fetched once on demand.
 */
function historyReport() {
  if (!state.report.period.from) return Promise.resolve(state.report);
  if (!state.history) {
    const request = fetchReport({ to: state.report.period.to });
    request.catch(() => { if (state.history === request) state.history = null; });
    state.history = request;
  }
  return state.history;
}

function presetPeriod(name) {
  const now = new Date();
  const day = (month, date) => isoDate(new Date(now.getFullYear(), month, date));
  const month = now.getMonth();
  if (name === 'month') return { from: day(month, 1), to: day(month + 1, 0) };
  if (name === 'week') return { from: day(month, now.getDate() - 6), to: isoDate(now) };
  return { from: null, to: null };
}

function setPeriod(period) {
  state.period = period;
  const { from, to } = $('#period-form').elements;
  from.value = period.from || '';
  to.value = period.to || '';
  let custom = true;
  for (const node of $('#presets').querySelectorAll('[data-preset]')) {
    const preset = presetPeriod(node.dataset.preset);
    const active = preset.from === period.from && preset.to === period.to;
    node.setAttribute('aria-pressed', active);
    if (active) custom = false;
  }
  $('#toggle-dates').classList.toggle('active', custom);
  hideNotice();
  return loadReport();
}

const showAllTime = () => setPeriod(presetPeriod('all'));

// ---------- 5. Report sections ----------

const EXPENSE_KINDS = [
  { key: 'commission', label: 'Комиссия' },
  { key: 'logistics', label: 'Логистика' },
  { key: 'ads', label: 'Реклама' },
];

/** Everything subtracted from revenue, in the order of the cascade. */
const DEDUCTIONS = [{ key: 'cogs', label: 'Себестоимость' }, ...EXPENSE_KINDS];

function renderReport(report) {
  const hasSales = report.sales.length > 0;
  const LARGE = 1e9; // kopecks, 10 million rubles
  $('#report').classList.toggle('large', Math.max(report.totals.revenue, report.reconciliation.purchased) >= LARGE);
  $('#report').replaceChildren(
    lead(hasSales ? [summary(report), cascade(report.totals)] : emptyPeriod(report.period)),
    el('div', { class: 'wrap columns' },
      el('div', { class: 'columns__main' }, hasSales && breakdowns(report)),
      el('div', { class: 'columns__side' },
        hasSales && section('Расходы по видам', expensesByKind(report)),
        section('Остатки на складе', stockList(report))),
      el('div', { class: 'columns__main' },
        section('Продажи', salesTable(report)),
        section('Поступления', purchasesTable(report)))),
  );
}

const lead = (content) => el('section', { class: 'lead' }, el('div', { class: 'wrap lead__grid' }, content));
const section = (title, content) => el('section', { class: 'section' }, el('h2', null, title), content);

/** Same grid and row heights as the finished report, so nothing jumps when data arrives. */
function renderLoading() {
  const note = el('p', { class: 'hint' });
  $('#report').replaceChildren(lead([
    el('div', { class: 'summary', role: 'status' }, el('p', { class: 'summary__main' }, 'Считаем отчёт…'), note),
    cascade(null),
  ]));
  setTimeout(() => { note.textContent = 'Первая загрузка может занять несколько секунд.'; }, 2000);
}

function renderFailure(error) {
  $('#report').replaceChildren(lead(el('div', { class: 'summary', role: 'alert' },
    el('p', { class: 'summary__main' }, 'Отчёт не загрузился'),
    el('p', null, error.message),
    // A rejected period would be rejected again: offer a way out instead of a retry.
    error.rejected ? button('Показать всё время', showAllTime) : button('Повторить', loadReport))));
}

function emptyPeriod(period) {
  const filtered = period.from || period.to;
  return el('div', { class: 'summary' },
    el('p', { class: 'summary__main' }, filtered ? `${capitalize(periodText(period))} продаж не было` : 'Продаж пока нет'),
    el('p', null, filtered
      ? 'Остатки ниже показаны на конец этого периода.'
      : 'Добавьте поступление товара, затем продажу. Отчёт посчитается сам.'),
    filtered && button('Показать всё время', showAllTime));
}

/** The answer in plain language, before any table. */
function summary({ period, totals, products }) {
  const best = products[0]; // the API sorts products by profit
  const largest = EXPENSE_KINDS.reduce((max, kind) => (totals[kind.key] > totals[max.key] ? kind : max));
  const kopecks = Math.round(totals.margin * 100);
  const loss = totals.profit < 0;
  return el('div', { class: 'summary' },
    el('p', { class: 'summary__main' },
      `${capitalize(periodText(period))} компания ${loss ? 'получила убыток' : 'заработала'} `,
      figure(totals.profit, { metric: 'profit', scope: {} }, rub(Math.abs(totals.profit)))),
    kopecks >= 1 && el('p', null,
      `С каждого рубля выручки остаётся ${kopecks} ${plural(kopecks, ['копейка', 'копейки', 'копеек'])} прибыли.`),
    best.profit > 0
      ? el('p', null, 'Больше всего принёс ', el('b', null, best.name), ': ',
        figure(best.profit, { metric: 'profit', scope: { productId: best.id } }), '.')
      : el('p', null, 'Ни один товар не принёс прибыли.'),
    totals.expenses > 0 && el('p', null,
      `Самый большой расход помимо себестоимости: ${largest.label.toLowerCase()}, `,
      figure(totals[largest.key], { metric: largest.key, scope: {} }), '.'),
    el('p', null, 'В товаре на складе лежит ', figure(totals.stock_value, { metric: 'stock', scope: {} }), '.'),
    el('p', { class: 'hint' }, 'Нажмите на любую сумму или строку: откроются формула и операции, из которых она сложилась.'));
}

/** Linear scale that always includes zero. Returns a position in percent. */
function scale(values) {
  const min = Math.min(0, ...values);
  const span = Math.max(0, ...values) - min;
  return (value) => (span ? ((value - min) / span) * 100 : 0);
}

const barStyle = (position, a, b) => ({
  left: `${position(Math.min(a, b))}%`,
  width: `${Math.abs(position(b) - position(a))}%`,
});

/**
 * Revenue shrinks step by step down to profit. Each deduction starts where the previous one
 * ended; with a loss the scale extends below zero. Without totals it is the loading state.
 */
function cascade(totals) {
  const amounts = totals || { revenue: 0, cogs: 0, commission: 0, logistics: 0, ads: 0, profit: 0, margin: null };
  let left = amounts.revenue;
  const steps = [
    { key: 'revenue', label: 'Выручка', from: 0, to: left, next: left, amount: left },
    ...DEDUCTIONS.map(({ key, label }) => {
      const from = left;
      left -= amounts[key];
      return { key, label, from, to: left, next: left, amount: -amounts[key] };
    }),
    { key: 'profit', label: amounts.profit < 0 ? 'Убыток' : 'Прибыль', from: 0, to: amounts.profit, amount: amounts.profit },
  ];
  const position = scale(steps.map((step) => step.to));

  const row = ({ key, label, from, to, next, amount }) => {
    const isProfit = key === 'profit';
    const share = isProfit ? amounts.margin : ratio(Math.abs(amount), amounts.revenue);
    return openByRow(el('tr', { 'data-step': key, 'data-loss': amounts.profit < 0 },
      el('th', { scope: 'row' }, label),
      el('td', { class: 'cascade__chart', 'aria-hidden': 'true' }, totals && [
        el('span', { class: 'cascade__zero', style: { left: `${position(0)}%` } }),
        !isProfit && el('span', { class: 'cascade__link', style: { left: `${position(next)}%` } }),
        el('span', { class: 'cascade__bar', style: barStyle(position, from, to) }),
      ]),
      el('td', { class: 'cascade__amount' }, totals
        ? figure(isProfit ? amount : Math.abs(amount), { metric: key, scope: {} }, rub(amount)) : NBSP),
      el('td', { class: 'cascade__share' }, totals && isProfit
        ? figure(amount, { metric: 'margin', scope: {}, margin: share }, percent(share))
        : totals && percent(share),
      isProfit && el('small', null, 'маржинальность'))), '.cascade__amount .fig');
  };

  return el('table', { class: 'cascade', 'aria-hidden': totals ? null : 'true' },
    el('caption', { class: 'visually-hidden' }, 'Как из выручки получается прибыль'),
    el('thead', null, el('tr', null,
      el('td'), el('td'), el('th', { scope: 'col' }, 'Сумма'), el('th', { scope: 'col' }, 'Доля выручки'))),
    el('tbody', null, steps.map(row)));
}

/**
 * Table that becomes a compact two-line list on narrow screens (see styles.css). CSS display
 * changes drop native table semantics there, so the roles are explicit.
 * Column: { label, short, kind, cell(row), total }, where kind is the CSS class of its cells and
 * short replaces the label on narrow screens.
 */
function dataTable(className, columns, rows, mainFigure = '.main .fig') {
  const line = (cells) => el('tr', { role: 'row' }, cells);
  const body = el('tbody', { role: 'rowgroup' });
  const more = showInPages(body, rows, (row) => openByRow(line(columns.map(({ kind, label, short = label, cell }) => (
    el('td', { role: 'cell', class: kind, 'data-label': short }, cell(row))))), mainFigure));
  return [
    el('table', { class: `data ${className}`, role: 'table' },
      el('thead', { role: 'rowgroup' }, line(columns.map(({ kind, label }) => (
        el('th', { role: 'columnheader', scope: 'col', class: kind }, label))))),
      body,
      columns[0].total && el('tfoot', { role: 'rowgroup' }, openByRow(line(columns.map(({ kind, label, short = label, total }) => (
        el('td', { role: 'cell', class: kind, 'data-label': short }, total)))), mainFigure))),
    more,
  ];
}

/** Revenue, costs, profit and margin: the same columns for products, marketplaces and sales. */
function metricColumns(scopeOf, totals) {
  const column = (metric, label, kind, short) => {
    const cell = (row, scope) => (metric === 'margin'
      ? figure(row.profit, { metric, scope, margin: row.margin }, percent(row.margin))
      : figure(row[metric], { metric, scope }));
    return { label, short, kind, cell: (row) => cell(row, scopeOf(row)), total: totals && cell(totals, {}) };
  };
  return [
    column('revenue', 'Выручка', 'num'),
    column('cogs', 'Себестоимость', 'num quiet', 'Себест.'),
    column('expenses', 'Расходы', 'num quiet'),
    column('profit', 'Прибыль', 'num main'),
    column('margin', 'Маржа', 'num share'),
  ];
}

function breakdowns({ products, marketplaces, totals }) {
  const table = (className, title, rows, scopeOf, nameOf) => {
    const position = scale(rows.map((row) => row.profit));
    return dataTable(className, [
      {
        label: title,
        kind: 'name',
        cell: (row) => [nameOf(row), el('small', null, `продано ${pieces(row.qty)}`)],
        total: 'Итого',
      },
      ...metricColumns(scopeOf, totals),
      {
        label: 'По прибыли',
        kind: 'bar',
        cell: ({ profit }) => el('span', { class: profit < 0 ? 'bar bar--loss' : 'bar', style: barStyle(position, 0, profit) }),
      },
    ], rows);
  };
  return [
    section('Товары', table('', 'Товар', products, ({ id }) => ({ productId: id }), ({ name }) => name)),
    section('Площадки', table('data--places', 'Площадка', marketplaces,
      ({ id }) => ({ marketplaceId: id }), ({ code, name }) => marketplaceTag(code, name))),
  ];
}

/** Expense kinds as bars split by marketplace; every part opens its own explanation. */
function expensesByKind({ totals, marketplaces }) {
  // Fixed order by id: the split must not reshuffle when profits change.
  const places = [...marketplaces].sort((a, b) => a.id - b.id);
  const position = scale(EXPENSE_KINDS.map(({ key }) => totals[key]));
  const row = ({ key, label }) => el('li', { class: 'kind' },
    el('span', null, label),
    el('span', { class: 'kind__share' }, `${percent(ratio(totals[key], totals.revenue))} выручки`),
    figure(totals[key], { metric: key, scope: {} }),
    el('div', { class: 'kind__bar', style: { width: `${position(totals[key])}%` } },
      places.filter((place) => place[key] > 0).map((place) => el('button', {
        type: 'button',
        'data-mp': place.code,
        style: { flexGrow: place[key] },
        title: `${place.name}: ${rub(place[key])}`,
        'aria-label': `${label}, ${place.name}: ${rub(place[key])}. Показать расчёт`,
        onclick: () => openDrawer({ metric: key, scope: { marketplaceId: place.id }, value: place[key] }),
      }))));
  return [
    el('p', { class: 'legend' }, places.map((place) => marketplaceTag(place.code, place.name))),
    el('ul', null, EXPENSE_KINDS.map(row)),
    el('p', { class: 'sumline' }, 'Итого без себестоимости', figure(totals.expenses, { metric: 'expenses', scope: {} })),
  ];
}

const lotText = (lot) => `${pieces(lot.qty)} × ${rub(lot.unit_cost)} из поступления ${formatDate(lot.date)}`;

function stockList({ period, stock, totals, reconciliation }) {
  const LOTS_SHOWN = 3;
  const list = el('ul');
  const more = showInPages(list, stock, (item) => {
    const hidden = item.lots.length - LOTS_SHOWN;
    return openByRow(el('li', { class: 'stock' },
      el('div', null, item.name, ', ', pieces(item.qty),
        item.lots.slice(0, LOTS_SHOWN).map((lot) => el('small', null, `${pieces(lot.qty)} × ${rub(lot.unit_cost)} от ${formatDate(lot.date)}`)),
        hidden > 0 && el('small', null, `и ещё ${hidden} ${plural(hidden, ['партия', 'партии', 'партий'])}`)),
      figure(item.value, { metric: 'stock', scope: { productId: item.product_id } })), '.fig');
  });
  const { purchased, cogs, stock: rest } = reconciliation;
  const difference = purchased - cogs - rest;
  return [
    period.to && el('p', { class: 'hint' }, `На конец дня ${formatDate(period.to)}`),
    stock.length ? list : el('p', null, 'Непроданного товара нет.'),
    el('p', { class: 'sumline' }, 'Итого', figure(totals.stock_value, { metric: 'stock', scope: {} })),
    more,
    el('p', { class: 'equation' },
      'Закупки ', figure(purchased, { metric: 'purchased', scope: {} }),
      ' = себестоимость проданного ', figure(cogs, { metric: 'cogs', scope: {}, history: true }),
      ' + остатки ', figure(rest, { metric: 'stock', scope: {} }), '. ',
      difference ? el('b', { class: 'loss' }, `Не сходится на ${rub(Math.abs(difference))}.`) : 'Сходится.'),
    period.from && el('p', { class: 'hint' }, 'Сверка считается с первой операции, а не с начала периода.'),
  ];
}

function salesTable({ sales, catalog }) {
  if (!sales.length) return el('p', { class: 'hint' }, 'В этом периоде продаж нет.');
  const codes = new Map(catalog.marketplaces.map((place) => [place.id, place.code]));
  return dataTable('data--sales', [
    {
      label: 'Товар',
      kind: 'name',
      cell: (sale) => [sale.product, el('small', null, `${formatDate(sale.date)}, ${pieces(sale.qty)} × ${rub(sale.unit_price)}`)],
    },
    ...metricColumns((sale) => ({ saleId: sale.id })),
    { label: 'Площадка', kind: 'place', cell: (sale) => marketplaceTag(codes.get(sale.marketplace_id), sale.marketplace) },
  ], sales);
}

function purchasesTable({ purchases }) {
  if (!purchases.length) return el('p', { class: 'hint' }, 'В этом периоде поступлений нет.');
  return dataTable('data--purchases', [
    { label: 'Товар', kind: 'name', cell: (lot) => [lot.product, el('small', null, formatDate(lot.date))] },
    { label: 'Количество', kind: 'num', cell: (lot) => pieces(lot.qty) },
    { label: 'Цена за штуку', kind: 'num', cell: (lot) => rub(lot.unit_cost) },
    { label: 'Сумма', kind: 'num main', cell: (lot) => figure(lot.total, { metric: 'purchase', scope: { purchaseId: lot.id } }) },
    { label: '', kind: 'filler', cell: () => null },
  ], purchases);
}

// ---------- 6. Drawer: where a figure comes from ----------

/*
 * A spec describes a clicked figure:
 *   metric   key of METRICS
 *   scope    { productId | marketplaceId | saleId | purchaseId }, empty for the whole company
 *   value    the clicked amount in kopecks (for margin: the profit behind it)
 *   margin   the clicked ratio, only for metric "margin"
 *   history  count from the first operation instead of the period start
 *
 * explain() turns it into blocks of rows. The rows of every block must add up to the clicked
 * value; ledger() checks that and says so if they do not.
 */

const shareLine = (key) => (sale) => [`${percent(ratio(sale[key], sale.revenue))} от выручки ${rub(sale.revenue)}`];

/** `lines` explains the metric of a single sale. */
const METRICS = {
  revenue: {
    label: 'Выручка',
    formula: 'Количество × цена продажи',
    lines: (sale) => [`${pieces(sale.qty)} × ${rub(sale.unit_price)}`],
  },
  cogs: {
    label: 'Себестоимость',
    formula: 'Закупочная цена проданных штук. По FIFO первыми списываются самые ранние поступления.',
    lines: (sale) => sale.lots.map((lot, index) => `${index ? '+ ' : ''}${lotText(lot)}`),
  },
  commission: { label: 'Комиссия', formula: 'Сумма комиссий площадок по продажам', lines: shareLine('commission') },
  logistics: { label: 'Логистика', formula: 'Сумма расходов на логистику по продажам', lines: shareLine('logistics') },
  ads: { label: 'Реклама', formula: 'Сумма расходов на рекламу по продажам', lines: shareLine('ads') },
  expenses: {
    label: 'Расходы',
    formula: 'Комиссия + логистика + реклама, без себестоимости',
    lines: (sale) => [`${rub(sale.commission)} + ${rub(sale.logistics)} + ${rub(sale.ads)}`],
  },
  profit: {
    label: 'Прибыль',
    formula: 'Выручка − себестоимость − комиссия − логистика − реклама',
    lines: (sale) => [`${rub(sale.revenue)} ${MINUS} ${rub(sale.cogs)} себестоимость ${MINUS} ${rub(sale.expenses)} расходы`],
  },
  margin: { label: 'Маржинальность', formula: 'Прибыль ÷ выручка' },
  stock: { label: 'Остатки', formula: 'Непроданные штуки по цене их закупки' },
  purchased: { label: 'Закупки', formula: 'Количество × закупочная цена, все поступления' },
  purchase: { label: 'Поступление', formula: 'Количество × закупочная цена' },
};

const needsHistory = ({ history, metric }) => history || metric === 'purchased' || metric === 'purchase';

function salesInScope(report, { productId, marketplaceId, saleId }) {
  return report.sales.filter((sale) => (
    (productId === undefined || sale.product_id === productId)
    && (marketplaceId === undefined || sale.marketplace_id === marketplaceId)
    && (saleId === undefined || sale.id === saleId)));
}

const saleTitle = (sale) => `${formatDate(sale.date)}, ${sale.product}, ${sale.marketplace}`;

const lotRow = (lot, title = `Поступление ${formatDate(lot.date)}`) => ({
  title,
  lines: [`${pieces(lot.qty)} × ${rub(lot.unit_cost)}`],
  amount: lot.qty * lot.unit_cost,
});

/** Returns blocks: { title, rows: [{ title, lines, amount, spec }] }. */
function explain({ metric, scope }, report) {
  if (metric === 'purchased') {
    return [{ title: 'Все поступления', rows: report.purchases.map((lot) => lotRow(lot, `${formatDate(lot.date)}, ${lot.product}`)) }];
  }
  if (metric === 'purchase') return [{ title: 'Что стало с этой партией', rows: lotUsage(report, scope.purchaseId) }];
  if (metric === 'stock') {
    const items = report.stock.filter((item) => scope.productId === undefined || item.product_id === scope.productId);
    return [{
      title: 'Партии на складе',
      rows: items.flatMap((item) => item.lots.map((lot) => lotRow(lot, `${item.name}, поступление ${formatDate(lot.date)}`))),
    }];
  }

  const sales = salesInScope(report, scope);
  const single = scope.saleId !== undefined;
  if (metric === 'cogs' && single) return [{ title: 'Списанные партии', rows: sales[0].lots.map((lot) => lotRow(lot)) }];

  const part = ({ key, label }, sign) => ({
    title: label,
    amount: sign * sum(sales, (sale) => sale[key]),
    spec: { metric: key, scope },
  });
  const compound = metric === 'expenses' || metric === 'profit' || metric === 'margin';
  const perSale = metric === 'margin' ? 'profit' : metric;
  const bySale = {
    title: 'По продажам',
    rows: sales.map((sale) => ({
      title: saleTitle(sale),
      lines: METRICS[perSale].lines(sale),
      amount: sale[perSale],
      spec: compound ? { metric: perSale, scope: { saleId: sale.id } } : null,
    })),
  };
  if (!compound) return [bySale];
  const breakdown = {
    title: 'Из чего складывается',
    rows: metric === 'expenses'
      ? EXPENSE_KINDS.map((kind) => part(kind, 1))
      : [part({ key: 'revenue', label: 'Выручка' }, 1), ...DEDUCTIONS.map((kind) => part(kind, -1))],
  };
  return single ? [breakdown] : [breakdown, bySale];
}

/** Follows one lot: which sales used it and what is still in stock. */
function lotUsage(report, purchaseId) {
  const pick = (lots, title) => lots.filter((lot) => lot.purchase_id === purchaseId).map((lot) => lotRow(lot, title));
  return [
    ...report.stock.flatMap((item) => pick(item.lots, 'Осталось на складе')),
    ...report.sales.flatMap((sale) => pick(sale.lots, `Продано ${formatDate(sale.date)}, ${sale.marketplace}`)),
  ];
}

/** "Товар А, за всё время" */
function scopeText({ metric, scope }, report) {
  const byId = (list, id) => list.find((item) => item.id === id);
  if (scope.saleId !== undefined) return `Продажа ${saleTitle(byId(report.sales, scope.saleId))}`;
  if (scope.purchaseId !== undefined) {
    const lot = byId(report.purchases, scope.purchaseId);
    return `${lot.product}, ${formatDate(lot.date)}, ${pieces(lot.qty)} × ${rub(lot.unit_cost)}`;
  }
  const owner = byId(report.catalog.products, scope.productId) || byId(report.catalog.marketplaces, scope.marketplaceId);
  const { to } = report.period;
  const stockDate = to ? `на конец дня ${formatDate(to)}` : 'сейчас';
  return `${owner ? owner.name : 'Вся компания'}, ${metric === 'stock' ? stockDate : periodText(report.period)}`;
}

/** Specs opened one from another; the last one is on screen, "Назад" removes it. */
let drawerPath = [];

function openDrawer(spec) {
  drawerPath = [spec];
  showCurrentSpec();
}

function drillDown(spec) {
  drawerPath.push(spec);
  showCurrentSpec();
}

async function showCurrentSpec() {
  const spec = drawerPath[drawerPath.length - 1];
  const drawer = $('#drawer');
  const show = (content) => {
    drawer.replaceChildren(
      el('div', { class: 'drawer__top' },
        drawerPath.length > 1 && button('Назад', () => { drawerPath.pop(); showCurrentSpec(); }),
        el('h2', { id: 'drawer-title', tabindex: '-1' }, METRICS[spec.metric].label),
        button('Закрыть', () => drawer.close())),
      ...content);
    if (!drawer.open) drawer.showModal();
    drawer.scrollTop = 0;
    $('#drawer-title').focus();
  };
  let report = state.report;
  if (needsHistory(spec) && report.period.from) {
    show([el('p', { class: 'hint' }, 'Загружаем операции до начала периода…')]);
    try {
      report = await historyReport();
    } catch (error) {
      show([el('p', { class: 'form-error' }, error.message)]);
      return;
    }
    if (!drawer.open || drawerPath[drawerPath.length - 1] !== spec) return;
  }
  show(explanation(spec, report));
}

function explanation(spec, report) {
  const { metric, scope, value, margin } = spec;
  const isMargin = metric === 'margin';
  const revenue = isMargin ? sum(salesInScope(report, scope), (sale) => sale.revenue) : 0;
  return [
    el('p', { class: 'hint' }, scopeText(spec, report)),
    el('p', { class: metric === 'profit' && value < 0 ? 'drawer__value loss' : 'drawer__value' }, isMargin ? percent(margin) : rub(value)),
    el('p', null, METRICS[metric].formula),
    ...(isMargin ? [el('p', null, revenue ? `${rub(value)} ÷ ${rub(revenue)} = ${percent(margin)}` : 'Выручка нулевая, делить не на что.')] : []),
    ...explain(spec, report).map((block) => ledger(block, value)),
  ];
}

/** Column addition: rows, a rule, and the total that must equal the clicked figure. */
function ledger({ title, rows }, expected) {
  const total = sum(rows, (row) => row.amount);
  const list = el('ul');
  const more = showInPages(list, rows, ({ title: name, lines = [], amount, spec }) => openByRow(el('li', { class: spec ? 'opens' : null },
    el('div', null, name, lines.map((line) => el('small', null, line))),
    spec
      // A deduction is shown with a minus, but its own explanation is a positive cost.
      ? figure(spec.metric === 'profit' ? amount : Math.abs(amount), spec, rub(amount), drillDown)
      : el('span', null, rub(amount))), '.fig'));
  return el('section', { class: 'ledger' },
    el('h3', null, title),
    list,
    // The total comes before the button: it always covers all rows, shown or not.
    el('p', { class: 'sumline' }, rows.length > 20 ? `Итого, строк: ${rows.length.toLocaleString('ru-RU')}` : 'Итого', el('span', null, rub(total))),
    more,
    total !== expected && el('p', { class: 'form-error' }, `Строки дают ${rub(total)}, а в отчёте ${rub(expected)}. Обновите страницу.`));
}

// ---------- 7. Forms ----------

/** Problem with one field, found before sending anything. */
class FieldError extends Error {
  constructor(input, message) {
    super(message);
    this.input = input;
  }
}

function readDate(input) {
  if (!input.value) throw new FieldError(input, 'Укажите дату.');
  return input.value;
}

function readQuantity(input) {
  const qty = parseQuantity(input.value);
  if (qty === null) throw new FieldError(input, 'Количество должно быть целым числом больше нуля.');
  return qty;
}

function readMoney(input, name, optional = false) {
  if (optional && !input.value.trim()) return 0;
  const kopecks = parseRubles(input.value);
  if (kopecks === null) throw new FieldError(input, `${name}: введите сумму в рублях, например 1500 или 1500,50.`);
  return kopecks;
}

const readSale = (fields) => ({
  date: readDate(fields.date),
  marketplace_id: Number(fields.marketplace_id.value),
  product_id: Number(fields.product_id.value),
  qty: readQuantity(fields.qty),
  unit_price: readMoney(fields.unit_price, 'Цена за штуку'),
  commission: readMoney(fields.commission, 'Комиссия', true),
  logistics: readMoney(fields.logistics, 'Логистика', true),
  ads: readMoney(fields.ads, 'Реклама', true),
});

const NEW_PRODUCT = 'new';

function readPurchase(fields) {
  const body = { date: readDate(fields.date) };
  if (fields.product_id.value === NEW_PRODUCT) {
    body.new_product_name = fields.new_product_name.value.trim();
    if (!body.new_product_name) throw new FieldError(fields.new_product_name, 'Введите название нового товара.');
  } else {
    body.product_id = Number(fields.product_id.value);
  }
  body.qty = readQuantity(fields.qty);
  body.unit_cost = readMoney(fields.unit_cost, 'Закупка за штуку');
  return body;
}

function showFormError(form, message = '', input = null) {
  for (const field of form.querySelectorAll('[aria-invalid]')) field.removeAttribute('aria-invalid');
  const box = $('[data-error]', form);
  box.textContent = message;
  box.hidden = !message;
  if (input) {
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }
}

/** Wires a dialog form. `read` returns the request body, `onSaved` runs after the dialog has closed. */
function setupForm(name, path, read, onSaved) {
  const form = $(`#${name}-form`);
  const dialog = $(`#${name}-dialog`);
  const submit = $('[type="submit"]', form);
  const label = submit.textContent;
  let saving = false;
  const setSaving = (value) => {
    saving = submit.disabled = value;
    submit.textContent = value ? 'Сохраняем…' : label;
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    showFormError(form);
    let body;
    try {
      body = read(form.elements);
      setSaving(true);
      await api('POST', path, body);
    } catch (error) {
      if (!(error instanceof FieldError || error instanceof ApiError)) throw error;
      const unknown = error instanceof ApiError && !error.rejected;
      showFormError(form, unknown ? `${error.message} Прежде чем повторить, проверьте, не появилась ли операция в списке.` : error.message, error.input);
      return;
    } finally {
      setSaving(false);
    }
    form.reset();
    dialog.close();
    onSaved(body);
  });

  // Closing in the middle of a save would hide its result.
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  $('[data-close]', form).addEventListener('click', () => { if (!saving) dialog.close(); });
  $(`#open-${name}`).addEventListener('click', () => {
    prepareForm(form);
    dialog.showModal();
  });
  return form;
}

/** Fills in today and the current catalog; whatever was typed before stays. */
function prepareForm(form) {
  const { date, marketplace_id: marketplace, product_id: product } = form.elements;
  const fill = (select, items, extra = []) => {
    const previous = select.value;
    select.replaceChildren(...items.map((item) => el('option', { value: item.id }, item.name)), ...extra);
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  };
  if (date && !date.value) date.value = isoDate(new Date());
  if (marketplace) fill(marketplace, state.catalog.marketplaces);
  if (product) {
    fill(product, state.catalog.products, form.id === 'purchase-form' ? [el('option', { value: NEW_PRODUCT }, 'Новый товар…')] : []);
  }
  showFormError(form);
  form.dispatchEvent(new Event('input')); // refreshes the preview
}

/** Reloads the report and says what the new operation changed. */
async function reportChange(done, date) {
  const before = state.report;
  const result = await loadReport();
  const after = state.report;
  if (result !== 'ok' || !before) {
    showNotice(result === 'failed' ? `${done} Но отчёт обновить не удалось.` : done);
    return;
  }
  const messages = [done];
  for (const [label, key] of [['Прибыль', 'profit'], ['Остатки', 'stock_value']]) {
    const [was, now] = [before.totals[key], after.totals[key]];
    if (was !== now) messages.push(`${label}: ${rub(was)} → ${rub(now)}.`);
  }
  const { from, to } = after.period;
  const outside = (from && date < from) || (to && date > to);
  if (outside) messages.push(`Дата ${formatDate(date)} не входит в выбранный период, поэтому в списках операции нет.`);
  showNotice(messages.join(' '), outside);
}

function showNotice(text, offerAllTime = false) {
  $('#notice').replaceChildren(el('div', { class: 'wrap notice__row' },
    el('p', null, text),
    offerAllTime && button('Показать всё время', showAllTime, 'link'),
    button('Скрыть', hideNotice, 'link')));
}

const hideNotice = () => $('#notice').replaceChildren();

/** Live totals under the fields: makes clear what is per unit and what is for the whole sale. */
function previewText({ qty, unit_price: price, unit_cost: cost, commission, logistics, ads }) {
  const count = parseQuantity(qty.value);
  const unit = parseRubles((price || cost).value);
  if (count === null || unit === null) return '';
  if (cost) return `Сумма поступления: ${rub(count * unit)}`;
  const expenses = sum([commission, logistics, ads], (input) => parseRubles(input.value) || 0);
  return `Выручка: ${rub(count * unit)}, расходы: ${rub(expenses)}`;
}

function setupForms() {
  const sale = setupForm('sale', 'api/sales', readSale, (body) => reportChange('Продажа добавлена.', body.date));
  const purchase = setupForm('purchase', 'api/purchases', readPurchase, (body) => reportChange('Поступление добавлено.', body.date));
  setupForm('reset', 'api/reset', () => undefined, async () => {
    const result = await loadReport();
    showNotice(`Тестовые данные восстановлены${result === 'failed' ? ', но отчёт обновить не удалось' : ''}.`);
  });
  for (const form of [sale, purchase]) {
    form.addEventListener('input', () => { $('[data-preview]', form).textContent = previewText(form.elements); });
  }
  purchase.addEventListener('input', () => {
    $('[data-new-product]', purchase).hidden = purchase.elements.product_id.value !== NEW_PRODUCT;
  });
}

// ---------- 8. Start ----------

function setupPeriod() {
  const form = $('#period-form');
  const { from, to } = form.elements;
  let timer;
  $('#presets').addEventListener('click', ({ target }) => {
    if (!target.dataset.preset) return;
    clearTimeout(timer);
    setPeriod(presetPeriod(target.dataset.preset));
  });
  // Narrow screens keep the date fields folded.
  $('#toggle-dates').addEventListener('click', ({ currentTarget }) => {
    currentTarget.setAttribute('aria-expanded', $('#dates').classList.toggle('open'));
  });
  form.addEventListener('submit', (event) => event.preventDefault());
  // Typing a year fires a change per digit ("0002-12-01"), so wait for a finished date.
  form.addEventListener('change', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const unfinished = [from, to].some((input) => input.validity.badInput || (input.value && input.value < '1900'));
      if (!unfinished) setPeriod({ from: from.value || null, to: to.value || null });
    }, 400);
  });
}

// Not earlier than DOMContentLoaded: another script may still define window.expimTransport.
document.addEventListener('DOMContentLoaded', () => {
  // A click on the backdrop closes the drawer. Forms stay open, so nothing typed is lost by accident.
  $('#drawer').addEventListener('click', ({ target, currentTarget }) => { if (target === currentTarget) currentTarget.close(); });
  setupForms();
  setupPeriod();
  showAllTime();
});
