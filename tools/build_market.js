#!/usr/bin/env node
/*
  Builds xray-market.js: the data behind the "Outlook 2027" and "Market sources" tabs.

  Usage:  node tools/build_market.js <path-to-benchmark_v7.json> > xray-market.js

  Rules
  - The benchmark file is only read. No figure in it is changed.
  - Outlook figures are a separate scenario. They are labelled as modelled, never as measured.
  - Net is computed from gross with the benchmark's own published table (conversion_table).
    Before anything is written, the same function must reproduce every gross -> net pair
    already printed in the benchmark (all cells and the worked examples). If one differs, the build stops.
  - Source rows are recorded as found on 20 Dec 2026. Nothing here is estimated by this script.
*/
'use strict';
const fs = require('fs');
const bm = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const T = bm.conversion_table;

/* Law 91/2005 as amended by Law 7/2024, Article 8: one table per class of annual net income.
   Above 600,000 the lowest slices fall away class by class (phase_out_above_600000 in the file).
   Annual net income is rounded down to the nearest 10 before tax.
   P2026 matches the file (11 percent, cap 16,700). P2027 = from 1 Jan 2027 (11.5 percent, cap 19,300; Law 148/2019 art. 19). */
const P2026 = { rate: T.employee_insurance_rate, cap: T.insurable_wage_cap_monthly };
const P2027 = { rate: 0.115, cap: 19300 };
function slicesFor(taxable) {
  if (taxable <= 600000) return T.brackets.map(b => [b.from, b.to == null ? Infinity : b.to, b.rate]);
  const c = T.phase_out_above_600000.classes.filter(c => taxable > c.net_income_over && (c.to == null || taxable <= c.to))[0];
  return c.slices.map(x => [x[0], x[1] == null ? Infinity : x[1], x[2]]);
}
function netFromGross(g, P) {
  P = P || P2026;
  const ins = P.rate * Math.min(g, P.cap);
  const taxable = Math.floor(((g - ins) * 12 - T.personal_exemption_annual) / 10) * 10;
  let tax = 0;
  slicesFor(taxable).forEach(x => { if (taxable > x[0]) tax += (Math.min(taxable, x[1]) - x[0]) * x[2]; });
  return Math.round(g - ins - tax / 12);
}

/* ---- gate 1: the function must reproduce the benchmark's own gross -> net pairs ---- */
let checked = 0;
const bad = [];
function same(g, n, where) { checked++; const got = netFromGross(g); if (got !== n) bad.push(where + ': gross ' + g + ' -> ' + got + ', file says ' + n); }
T.worked_examples.forEach(w => same(w.gross, w.net, 'worked example'));
bm.roles.forEach(r => {
  if (r.sme_local && r.sme_local.present)
    ['floor', 'central', 'ceiling'].forEach(k => same(r.sme_local.gross[k], r.sme_local.net[k], r.id + ' sme ' + k));
  const L = r.large_multi;
  if (L && L.present) {
    ['floor', 'central', 'ceiling'].forEach(k => {
      same(L.base_2024.gross[k], L.base_2024.net[k], r.id + ' base_2024 ' + k);
      same(L.band_2026.gross[k], L.band_2026.net[k], r.id + ' band_2026 ' + k);
    });
  }
});
if (bad.length) { console.error('Net function does not reproduce the benchmark:\n' + bad.join('\n')); process.exit(1); }
console.error('gate 1 ok: ' + checked + ' gross -> net pairs reproduced exactly (worked examples, SME cells, 2024 base cells, 2026 Large cells)');

/* ---- gate 2: the file's own 2026 band must equal base_2024 x its factor ---- */
let g2 = 0;
const bad2 = [];
bm.roles.forEach(r => {
  const L = r.large_multi;
  if (!(L && L.present)) return;
  ['floor', 'central', 'ceiling'].forEach(k => { g2++; const got = Math.round(L.base_2024.gross[k] * L.factor); if (got !== L.band_2026.gross[k]) bad2.push(r.id + ' ' + k + ': ' + got + ' vs ' + L.band_2026.gross[k]); });
});
if (bad2.length) { console.error('2026 band is not base x factor:\n' + bad2.join('\n')); process.exit(1); }
console.error('gate 2 ok: ' + g2 + ' band_2026 gross values equal base_2024 x factor');

/* ---- factors (each one is a published figure; see FACTORS below for source and date) ---- */
const F = { y2025: 1.20, y2026: 1.17, y2027: 1.157 };
const toMercer2026 = F.y2025 * F.y2026;      /* 2024 survey level -> 2026 level */
const to2027 = toMercer2026 * F.y2027;       /* 2024 survey level -> 2027 level */

function scale(band, f) {
  const o = { gross: {}, net: {} };
  ['floor', 'central', 'ceiling'].forEach(k => { const g = Math.round(band[k] * f); o.gross[k] = g; o.net[k] = netFromGross(g, P2027); });
  return o;
}

const outlook = {};
bm.roles.forEach(r => {
  const e = {};
  if (r.sme_local && r.sme_local.present) {
    e.sme_local = scale(r.sme_local.gross, F.y2027);
    e.sme_local.from = 'December 2026 verified ads x ' + F.y2027;
  }
  const L = r.large_multi;
  if (L && L.present) {
    e.large_multi = scale(L.base_2024.gross, to2027);
    e.large_multi.from = '2024 survey x ' + F.y2025 + ' x ' + F.y2026 + ' x ' + F.y2027;
    e.large_multi.level2026 = scale(L.base_2024.gross, toMercer2026);   /* same chain stopped at end-2026, for comparison with the locked chain */
    e.large_multi.medianOnly = L.percentiles_published === false;
  }
  outlook[r.title] = e;
});

/* wage-floor check: every outlook value must sit at or above the 1 Jan 2027 planning floor */
const floorG = bm.statutory_floor.planning_floor.gross_monthly;
Object.keys(outlook).forEach(t => ['sme_local', 'large_multi'].forEach(s => {
  const o = outlook[t][s]; if (!o) return;
  if (o.gross.floor < floorG) { console.error('below the wage floor: ' + t + ' ' + s); process.exit(1); }
}));
console.error('gate 3 ok: every outlook floor is at or above ' + floorG + ' gross');

const FACTORS = [
  { key: 'y2025', mult: F.y2025, label: 'Egypt 2025 pay movement', fact: 'Salaries overall rose by about 20 percent in 2025.', source: 'Mercer Egypt (2025 remuneration survey: 438 companies, about 200,000 employees, 4,000 job descriptions), as reported by Business Monthly', url: 'https://businessmonthlyeg.com/will-wages-keep-up-experts-weigh-in-on-2026-compensation/', note: 'Secondary report. Fieldwork and publication dates are not stated on the page. Market-wide, not HR-specific.' },
  { key: 'y2026', mult: F.y2026, label: 'Egypt 2026 pay movement', fact: 'An actual increase of 17 percent for 2026, the step already adopted in the benchmark.', source: 'Marsh, as recorded in the benchmark review log (Business Monthly, 13 Nov 2026)', url: '', note: 'Taken from the benchmark file; not re-checked against the original article here. It replaces the earlier Mercer expectation of about 18 percent for 2026, which was a forecast.' },
  { key: 'y2027', mult: F.y2027, label: 'Egypt 2027 pay movement', fact: 'Overall average salary increase of 15.7 percent forecast for Egypt in 2027.', source: 'Korn Ferry Global Rewards Pulse Survey (conducted June 2026, 5,512 employers, 135 countries), as reported by HR Dive on 31 Aug 2026', url: 'https://www.hrdive.com/news/us-firms-plan-to-increase-employee-base-salary-budgets-by-an-average-33-i/829177/', note: 'A forecast. The report does not say whether the figure is a budget or an amount paid, and gives no Egypt sample size.' }
];

/* ---- source rows, per benchmark title. Paylab: 80 percent range of respondents, gross, per month, bonuses included. ---- */
const PAYLAB = (title, range, extra) => Object.assign({
  name: 'Paylab Egypt', kind: 'Salary survey (self-reported)', matched: title,
  basis: 'Gross per month, bonuses included. 80 percent of respondents fall in this range.',
  gross: range, asOf: 'Retrieved 20 Dec 2026; survey date not published',
  use: 'Cross-check only. Not used in any band.'
}, extra || {});
const sources = {
  'HR Specialist': [
    PAYLAB('HR Generalist (closest Paylab title)', { low: 9372, high: 16258 }, { url: 'https://www.paylab.com/eg/salaryinfo/human-resources/hr-generalist', caution: 'Different title from HR Specialist. Read as indicative.' })
  ],
  'Talent Acquisition Specialist': [],
  'HR Business Partner': [
    PAYLAB('HR Business Partner', { low: 21715, high: 68080 }, { url: 'https://www.paylab.com/eg/salaryinfo/human-resources/hr-business-partner' })
  ],
  'HR Manager': [
    PAYLAB('HR Manager', { low: 21088, high: 85174 }, { url: 'https://www.paylab.com/eg/salaryinfo/management/hr-manager', sample: '49 verified respondents', caution: 'The page moved between retrievals: a second copy showed 22,610 to 83,613. Both are close; the first is shown.' }),
    { name: 'Glassdoor (Cairo)', kind: 'Aggregator (self-reported)', matched: 'HR Manager', basis: 'Page text mixes annual and monthly labels.', gross: { low: 19000, high: 60000 }, url: 'https://www.glassdoor.com/Salaries/cairo-egypt-hr-manager-salary-SRCH_IL.0,11_IM1175_KO12,22.htm', asOf: 'Page age shown as 496 days; 343 salaries submitted', caution: 'Labels are inconsistent. Indicative only.', use: 'Reference only. Not used in any band.' },
    { name: 'MaxisHR Egypt Salary Guide 2026', kind: 'Salary guide', matched: 'HR Manager', basis: 'Monthly, EGP. Gross or net is not stated.', gross: { low: 16000, high: 28000 }, url: 'https://maxishr.com/en/egypt/salary-benchmarking', asOf: '2026 guide', caution: 'Method and sample are not published. Junior 9,000 to 16,000; senior 28,000 to 48,000.', use: 'Reference only. Not used in any band.' },
    { name: 'Playroll Egypt hiring guide 2026', kind: 'Employer-of-record guide', matched: 'HR Manager', basis: 'Average salary, monthly, EGP. Gross or net is not stated.', gross: { low: 40000, high: 40000 }, point: true, url: 'https://www.playroll.com/employment-cost/egypt', asOf: '2026 guide', caution: 'A single average. Method is not published.', use: 'Reference only. Not used in any band.' }
  ],
  'Talent Acquisition Manager': [],
  'HR Director': [
    PAYLAB('Personnel Manager (closest Paylab title for the head of HR)', { low: 8208, high: 40912 }, { url: 'https://www.paylab.com/eg/salaryinfo/top-management', caution: 'Paylab does not list an HR Director. This title is the nearest and its range looks low for the role. Indicative only.' }),
    { name: 'Glassdoor (Egypt)', kind: 'Aggregator (self-reported)', matched: 'HR Director', basis: 'Page text mixes annual and monthly labels.', gross: { low: 41000, high: 103000 }, url: 'https://www.glassdoor.com/Salaries/egypt-hr-director-salary-SRCH_IL.0,5_IN69_KO6,17.htm', asOf: 'Page age shown as 653 days; entries up to Sep 2026', caution: 'Labels are inconsistent. Indicative only.', use: 'Reference only. Not used in any band.' }
  ],
  'Recruitment Manager': []
};

const out = {
  generated: '2026-12-20',
  benchmark: { document: bm.document, version: bm.version },
  factors: FACTORS,
  chainMultiplier: { to2026: Number(toMercer2026.toFixed(4)), to2027: Number(to2027.toFixed(6)) },
  lockedChain: { note: 'The benchmark itself keeps its adopted chain (2024 survey x 1.17 x 1.17 = x' + bm.roles[0].large_multi.factor + ' to 2026). It is not changed. The Outlook tab is a separate scenario: 2025 uses the Mercer Egypt actual in place of the earlier proxy.' },
  outlook: outlook,
  sources: sources,
  notes: {
    outlook: 'Modelled projection of the level after 2027 pay reviews. It is not a measured figure and does not replace the benchmark. Net is worked out with the 2027 employee insurance (11.5 and a monthly insurable wage cap of 19,300 from 1 January 2027) and the current income tax table.',
    sme: 'The 2027 factor is a pay-review average. It is applied to December 2026 hiring ads as an approximation.',
    paylab: 'Paylab figures are self-reported gross pay per month with bonuses. The benchmark Large segment is basic salary from a licensed survey. The two are not the same measure.'
  }
};
process.stdout.write('/* Generated by tools/build_market.js from ' + bm.document + ' v' + bm.version + '. Do not edit by hand. */\nwindow.XRayMarket = ' + JSON.stringify(out, null, 1) + ';\n');
