// Accuracy audit: for every parsed UC Davis cost study, does every number the Cost Study Repricer and the Farm Cost Planner
// take from it reproduce what the study prints, with nothing repriced?
//
//   npx tsx scripts/studies/audit.ts [--dir data/studies/parsed] [--repricer ../cost-study-repricer] [--json out.json] [--only id]
//
// Each check passes, fails (with the figures) or does not apply to a study. The summary counts studies per check; --json
// writes every failure with its detail so a reviewer can classify it (parser, tool, or the study's own inconsistency).

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import type { ParsedStudy } from '../../src/data/studySchema';
import type { Farm } from '../../src/lib/types';

// The planner's modules use Vite's import.meta.glob, so they are loaded through a Vite server (see main).
type Engine = typeof import('../../src/lib/engine');
type Store = typeof import('../../src/lib/store');
type Studies = typeof import('../../src/data/studies');
let computePlan: Engine['computePlan'];
let newCropFromStudy: Engine['newCropFromStudy'];
let DEFAULT_FARM: Store['DEFAULT_FARM'];
let studyLaborFit: Studies['studyLaborFit'];

const arg = (name: string, dflt: string | null = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const ROOT = path.resolve(import.meta.dirname, '../..');
const DIR = path.resolve(arg('--dir', path.join(ROOT, 'data/studies/parsed'))!);
const REPRICER = path.resolve(arg('--repricer', path.join(ROOT, '../cost-study-repricer'))!);
const ONLY = arg('--only');

type Result = { ok: true } | { ok: false; detail: string } | null; // null: does not apply
const pass: Result = { ok: true };
const fail = (detail: string): Result => ({ ok: false, detail });
const near = (a: number, b: number, abs: number, rel = 0) => Math.abs(a - b) <= Math.max(abs, Math.abs(b) * rel);
const r0 = (n: number) => Math.round(n);
const r2 = (n: number) => Math.round(n * 100) / 100;
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const crf = (r: number, n: number) => (r === 0 ? 1 / n : (r * (1 + r) ** n) / ((1 + r) ** n - 1));
const cells = (o: ParsedStudy['costsPerAcre']['operations'][number]) => (o.labor ?? 0) + (o.fuel ?? 0) + (o.lubeRepairs ?? 0) + (o.materials ?? 0) + (o.customRent ?? 0);

// ---------------------------------------------------------------- production table

function rowCells(s: ParsedStudy): Result {
  const ops = s.costsPerAcre.operations;
  if (!ops.length) return null;
  const bad = ops.filter(o => o.totalCost != null && !near(cells(o), o.totalCost, 1.5));
  return bad.length ? fail(bad.slice(0, 4).map(o => `"${o.name}" cells ${r2(cells(o))} vs total ${o.totalCost} (p.${o.page})`).join('; ')) : pass;
}

function sectionTotals(s: ParsedStudy): Result {
  const st = s.costsPerAcre.sectionTotals;
  if (!st?.length) return null;
  const ops = s.costsPerAcre.operations;
  const bad = st.filter(t => !near(sum(ops.slice(t.from, t.from + t.rows).map(o => o.totalCost ?? 0)), t.value, 2, 0.002));
  return bad.length ? fail(bad.map(t => `${t.label}: rows ${r0(sum(ops.slice(t.from, t.from + t.rows).map(o => o.totalCost ?? 0)))} vs printed ${t.value} (p.${t.page})`).join('; ')) : pass;
}

function operatingTotal(s: ParsedStudy): Result {
  const c = s.costsPerAcre;
  if (!c.operatingTotal || !c.operations.length) return null;
  const rows = sum(c.operations.map(o => o.totalCost ?? 0));
  const interest = c.operatingInterest?.value ?? 0;
  return near(rows + interest, c.operatingTotal.value, 2, 0.005) ? pass
    : fail(`rows ${r0(rows)} + interest ${interest} = ${r0(rows + interest)} vs TOTAL OPERATING ${c.operatingTotal.value} (p.${c.operatingTotal.page})`);
}

/** The repricer's own recomputation (its operatingInterest) on the study's operation rows at the study's rate. */
function interest(s: ParsedStudy, R: Repricer | null): Result {
  const c = s.costsPerAcre;
  const printed = c.operatingInterest?.value;
  const rate = s.assumptions.operatingInterestRatePct?.value;
  if (!R || printed == null || !rate || !c.operations.length) return null;
  // A study whose month-by-month charge does not reproduce its printed interest: both tools scale the printed figure
  // instead (seasonInterest.ts interestPlan), which reproduces it by construction, so it is a failure of the method here.
  const plan = R.studyInterestPlan(s);
  if (plan.scaled) return fail(`not reproducible month by month (${plan.scaled.why}); both tools scale the printed ${printed}`);
  const r = R.operatingInterest(s, sum(c.operations.map(o => o.totalCost ?? 0)), rate / 100);
  if (!r) return fail(`no usable monthly table to recompute the printed ${printed}`);
  return near(r.value, printed, 2, 0.02) ? pass : fail(`recomputed ${r2(r.value)} vs printed ${printed}: ${r.note}`);
}

function cashOverhead(s: ParsedStudy): Result {
  const c = s.costsPerAcre;
  if (!c.cashOverheadTotal || !c.cashOverheadItems.length) return null;
  const items = sum(c.cashOverheadItems.map(i => i.value));
  return near(items, c.cashOverheadTotal.value, 2, 0.005) ? pass : fail(`${c.cashOverheadItems.length} items ${r0(items)} vs TOTAL CASH OVERHEAD ${c.cashOverheadTotal.value} (p.${c.cashOverheadTotal.page})`);
}

function totalCost(s: ParsedStudy): Result {
  const c = s.costsPerAcre;
  if (!c.totalCost || !c.operatingTotal || !c.cashOverheadTotal || !c.nonCashOverheadTotal) return null;
  const parts = c.operatingTotal.value + c.cashOverheadTotal.value + c.nonCashOverheadTotal.value;
  return near(parts, c.totalCost.value, 2, 0.002) ? pass
    : fail(`operating ${c.operatingTotal.value} + cash overhead ${c.cashOverheadTotal.value} + non-cash ${c.nonCashOverheadTotal.value} = ${r0(parts)} vs TOTAL COSTS ${c.totalCost.value} (p.${c.totalCost.page})`);
}

function netReturns(s: ParsedStudy): Result {
  const c = s.costsPerAcre;
  if (!c.grossReturns || (!c.netReturnsAboveOperating && !c.netReturnsAboveTotal)) return null;
  const bad: string[] = [];
  const g = c.grossReturns.value;
  if (c.netReturnsAboveOperating && c.operatingTotal && !near(g - c.operatingTotal.value, c.netReturnsAboveOperating.value, 2, 0.002))
    bad.push(`gross ${g} - operating ${c.operatingTotal.value} = ${r0(g - c.operatingTotal.value)} vs printed ${c.netReturnsAboveOperating.value} (p.${c.netReturnsAboveOperating.page})`);
  if (c.netReturnsAboveTotal && c.totalCost && !near(g - c.totalCost.value, c.netReturnsAboveTotal.value, 2, 0.002))
    bad.push(`gross ${g} - total ${c.totalCost.value} = ${r0(g - c.totalCost.value)} vs printed ${c.netReturnsAboveTotal.value} (p.${c.netReturnsAboveTotal.page})`);
  return bad.length ? fail(bad.join('; ')) : pass;
}

function grossReturns(s: ParsedStudy): Result {
  const ret = s.assumptions.returns;
  const g = s.costsPerAcre.grossReturns;
  if (!ret.length && !g) return null;
  const bad: string[] = [];
  for (const r of ret) if (!near(r.quantity * r.price, r.value, 1, 0.005)) bad.push(`${r.quantity} ${r.unit} x ${r.price} = ${r2(r.quantity * r.price)} vs ${r.value} (p.${r.page})`);
  if (g && ret.length && !near(sum(ret.map(r => r.value)), g.value, 2, 0.005)) bad.push(`returns rows ${r0(sum(ret.map(r => r.value)))} vs GROSS RETURNS ${g.value} (p.${g.page})`);
  return bad.length ? fail(bad.join('; ')) : pass;
}

// ---------------------------------------------------------------- monthly table

function monthlySums(s: ParsedStudy): Result {
  const m = s.monthly;
  const c = s.costsPerAcre;
  if (!m) return null;
  const bad: string[] = [];
  const months = m.cashCostsPerAcre ?? m.operatingPerAcre;
  if (months && !near(sum(months), m.totalCheck, 3, 0.02)) bad.push(`${m.checkedRow} months ${r0(sum(months))} vs Total ${m.totalCheck}`);
  // the monthly table belongs to the costs table: its operating months add to TOTAL OPERATING
  if (m.operatingPerAcre && c.operatingTotal && !near(sum(m.operatingPerAcre), c.operatingTotal.value, 3, 0.01))
    bad.push(`monthly operating ${r0(sum(m.operatingPerAcre))} vs costs table TOTAL OPERATING ${c.operatingTotal.value} (monthly p.${m.page})`);
  if (m.interestTotal != null && c.operatingInterest && !near(m.interestTotal, c.operatingInterest.value, 1, 0.01))
    bad.push(`monthly interest row ${m.interestTotal} vs costs table interest ${c.operatingInterest.value}`);
  return bad.length ? fail(bad.join('; ')) : pass;
}

function harvestMonths(s: ParsedStudy): Result {
  const m = s.monthly;
  if (!m) return null;
  const harvestCost = sum(s.costsPerAcre.operations.filter(o => o.category === 'harvest').map(o => o.totalCost ?? 0));
  const flagged = m.harvestMonths.filter(Boolean).length;
  if (harvestCost > 0 && flagged === 0) return fail(`costs table has $${r0(harvestCost)} of harvest but no harvest month is read from the monthly table (p.${m.page})`);
  const cost = m.operatingPerAcre ?? m.cashCostsPerAcre;
  const idle = cost ? m.harvestMonths.map((h, i) => (h && cost[i] <= 0 ? i : -1)).filter(i => i >= 0) : [];
  if (idle.length) return fail(`harvest read in month(s) ${idle.map(i => i + 1).join(',')} with no cost that month`);
  return flagged || harvestCost === 0 ? pass : null;
}

// ---------------------------------------------------------------- equipment

function equipmentCR(s: ParsedStudy): Result {
  const rate = s.assumptions.interestRatePct?.value;
  const rows = [...s.equipment, ...s.investments].filter(e => e.price > 0 && e.yearsLife > 0);
  if (!rate || !rows.length) return null;
  const r = rate / 100;
  const bad = rows.filter(e => !near((e.price - e.salvageValue) * crf(r, e.yearsLife) + e.salvageValue * r, e.capitalRecovery, 2, 0.01));
  return bad.length ? fail(`${bad.length}/${rows.length} rows, e.g. ${bad.slice(0, 3).map(e => `"${e.description}" ${r0((e.price - e.salvageValue) * crf(r, e.yearsLife) + e.salvageValue * r)} vs ${e.capitalRecovery} (p.${e.page})`).join('; ')}`) : pass;
}

/** Insurance or taxes on average value, (price + salvage) / 2 x the stated rate. 'tenth': every row is a tenth of that. */
function onAverage(s: ParsedStudy, field: 'insurance' | 'taxes'): Result & { tenth?: boolean } {
  const pct = field === 'insurance' ? s.method.insuranceRatePct?.value : s.method.propertyTaxRatePct?.value;
  const rows = [...s.equipment, ...s.investments].filter(e => e.price > 0 && e[field] > 0);
  if (pct == null || !rows.length) return null;
  const want = (e: typeof rows[number]) => (e.price + e.salvageValue) / 2 * pct / 100;
  const bad = rows.filter(e => !near(want(e), e[field], 1, 0.02));
  if (!bad.length) return pass;
  const tenth = rows.every(e => near(want(e) / 10, e[field], 1, 0.02));
  return { ok: false, tenth, detail: `${bad.length}/${rows.length} rows at ${pct}% of average value${tenth ? ` are all a tenth of it (the study prints ${pct}% but charges ${r2(pct / 10)}%)` : ''}, e.g. ${bad.slice(0, 3).map(e => `"${e.description}" ${r0(want(e))} vs ${e[field]} (p.${e.page})`).join('; ')}` };
}

function hourlySums(s: ParsedStudy): Result {
  const h = s.hourlyEquipment;
  if (!h.length) return null;
  const bad = h.filter(x => !near(x.repairsPerHr + x.fuelPerHr, x.totalOperatingPerHr, 0.02, 0.005)
    || !near(x.totalOperatingPerHr + x.capitalRecoveryPerHr + x.insurancePerHr + x.taxesPerHr, x.totalCostPerHr, 0.02, 0.005));
  return bad.length ? fail(`${bad.length}/${h.length} rows, e.g. ${bad.slice(0, 2).map(x => `"${x.description}" repairs ${x.repairsPerHr} + fuel ${x.fuelPerHr} vs operating ${x.totalOperatingPerHr}; + ownership ${r2(x.capitalRecoveryPerHr + x.insurancePerHr + x.taxesPerHr)} vs total ${x.totalCostPerHr} (p.${x.page})`).join('; ')}`) : pass;
}

// ---------------------------------------------------------------- establishment and labor

function establishmentCharge(s: ParsedStudy): Result {
  const es = s.establishmentSummary;
  if (!es?.perennial || !es.annualCharge) return null;
  const cr = es.capitalRecovery;
  if (!cr) return fail(`printed charge ${es.annualCharge.value} (p.${es.annualCharge.page}) has no rate, years or total to recompute it from`);
  return cr.reproduces ? pass : fail(`${es.total?.value} x CRF(${cr.ratePct.value}%, ${cr.years.value}) = ${r2(cr.computed)} vs printed ${es.annualCharge.value} (p.${es.annualCharge.page})`);
}

function laborFit(s: ParsedStudy): Result {
  const timed = s.costsPerAcre.operations.filter(o => (o.timeHrsPerAcre ?? 0) > 0 && (o.labor ?? 0) > 0);
  if (!s.assumptions.laborMachineRate?.value || timed.length < 3) return null;
  const fit = studyLaborFit(s);
  return fit ? pass : fail(`stated machine wage ${s.assumptions.laborMachineRate.value} (general ${s.assumptions.laborNonMachineRate?.value ?? '-'}, overhead ${s.assumptions.laborOverheadPct?.value ?? '-'}%) reproduces fewer than half of ${timed.length} timed rows`);
}

// ---------------------------------------------------------------- the two tools at factor 1

type Repricer = {
  repriceStudy: (s: ParsedStudy, settings: object) => { rows: { id: string; cells: Record<string, { repriced: number | null } | undefined> }[] };
  referencePeriod: (s: ParsedStudy, settings: object) => { period: string };
  operatingInterest: (s: ParsedStudy, operating: number, rate: number) => { value: number; note: string } | null;
  studyInterestPlan: (s: ParsedStudy) => { scaled: { why: string } | null };
  DEFAULT_SETTINGS: object;
};

function repricerAt1(s: ParsedStudy, R: Repricer | null): Result {
  const c = s.costsPerAcre;
  if (!R || (!c.operatingTotal && !c.totalCost) || !c.operations.length) return null;
  const rate = s.assumptions.operatingInterestRatePct?.value;
  // the capital recovery rate the study's tables apply (some texts state another: almonds 2011 say 5.75%, charge 4.75%)
  const crRate = s.establishmentSummary?.capitalRecovery?.ratePct.value ?? s.assumptions.interestRatePct?.value;
  // The printed figures, insurance included: the stated-rate correction is checked on its own (statedInsuranceChange).
  const t = R.repriceStudy(s, { ...studyRates(s, R), statedInsurance: false });
  const cell = (id: string) => t.rows.find(r => r.id === id)?.cells.total?.repriced ?? NaN;
  const bad: string[] = [];
  if (c.operatingTotal && !near(cell('total-operating'), c.operatingTotal.value, 2, 0.005)) bad.push(`operating ${r0(cell('total-operating'))} vs ${c.operatingTotal.value}`);
  if (c.totalCost && !near(cell('total'), c.totalCost.value, 2, 0.005)) bad.push(`total ${r0(cell('total'))} vs ${c.totalCost.value}`);
  return bad.length ? fail(bad.join('; ')) : pass;
}

const slipPctText = (x: number) => { let d = 3; while (d < 6 && Math.abs(Number(x.toFixed(d)) - x) > 1e-9) d++; return x.toFixed(d); };

/** The study's own month and rates: every factor is 1. */
function studyRates(s: ParsedStudy, R: Repricer) {
  const rate = s.assumptions.operatingInterestRatePct?.value;
  const crRate = s.establishmentSummary?.capitalRecovery?.ratePct.value ?? s.assumptions.interestRatePct?.value;
  return { targetPeriod: R.referencePeriod(s, R.DEFAULT_SETTINGS).period, layout: 'production', interestRate: rate ? rate / 100 : null, capitalRecoveryRate: crRate ? crRate / 100 : null };
}

/** Property insurance at the stated rate (insuranceSlip.ts), per acre at the study's own month: the printed and corrected
 *  insurance cells and the change in total cost, with the correction on and off. */
export interface StatedInsuranceChange { id: string; statedPct: number; chargedPct: number; page: number; cells: { rowId: string; printed: number; stated: number }[]; establishmentCells: number; totalPrinted: number | null; totalOff: number; totalOn: number; confirmedLine: boolean }
function statedInsuranceChange(s: ParsedStudy, R: Repricer | null, slipOf: ((s: ParsedStudy) => { statedPct: number; chargedPct: number; page: number } | null) | null): StatedInsuranceChange | null {
  const slip = slipOf?.(s);
  if (!R || !slip || (!s.costsPerAcre.totalCost && !s.costsPerAcre.operatingTotal)) return null;
  type T = ReturnType<Repricer['repriceStudy']> & { statedInsurance?: { cells: { rowId: string; printed: number; stated: number }[] } | null };
  const on = R.repriceStudy(s, studyRates(s, R)) as T, off = R.repriceStudy(s, { ...studyRates(s, R), statedInsurance: false }) as T;
  const total = (t: T) => t.rows.find(r => r.id === 'total')?.cells.total?.repriced ?? NaN;
  const est = s.establishment?.table ? (R.repriceStudy(s, { ...studyRates(s, R), layout: 'establishment' }) as T).statedInsurance?.cells.length ?? 0 : 0;
  return { id: s.source.id, statedPct: slip.statedPct, chargedPct: slip.chargedPct, page: slip.page, cells: on.statedInsurance?.cells ?? [], establishmentCells: est,
    totalPrinted: s.costsPerAcre.totalCost?.value ?? null, totalOff: total(off), totalOn: total(on), confirmedLine: !!on.statedInsurance?.cells.some(c => c.rowId.startsWith('oh-') && !c.rowId.includes('establishment')) };
}

function plannerAt1(s: ParsedStudy): Result {
  const c = s.costsPerAcre;
  if (!c.operatingTotal || !c.operations.length) return null;
  const fit = studyLaborFit(s);
  const a = s.assumptions;
  // the long-term rate the study charged its establishment at: where the text and the investment table differ (2011 almonds
  // and olives, 2012 walnuts, 2016 biodynamic wine grapes) the parser keeps the one that reproduces the printed charge
  const longTerm = s.establishmentSummary?.capitalRecovery?.ratePct?.value ?? a.interestRatePct?.value ?? 0;
  const farm: Farm = { ...DEFAULT_FARM, interestRate: longTerm / 100, operatingInterestRate: (a.operatingInterestRatePct?.value ?? 0) / 100,
    hiredLaborRate: fit?.general ?? a.laborNonMachineRate?.value ?? 0, payrollOverhead: 0, ownLaborRate: 0, landRentPerAcre: 0, overheadItems: [],
    propertyTaxRate: (s.method.propertyTaxRatePct?.value ?? 0) / 100, insuranceRate: (s.method.insuranceRatePct?.value ?? 0) / 100, equipmentBasis: 'hours' };
  const crop = newCropFromStudy(s, 1, 'c');
  const r = computePlan({ farm, crops: [crop], equipment: [], customWork: [] }).crops[0];
  const bad: string[] = [];
  // the study prints one planting; the planner charges every planting of the year
  const per = crop.plantingsPerYear > 0 ? crop.plantingsPerYear : 1;
  const printedInterest = c.operatingInterest?.value ?? 0;
  if (!near(r.operating / per, c.operatingTotal.value, 2, 0.005)) {
    // by column: labor, fuel + lube & repairs, materials, custom/rent, against the study's columns
    const p = r.costParts, sum = (k: 'labor' | 'fuel' | 'lubeRepairs' | 'materials' | 'customRent') => c.operations.reduce((t, o) => t + (o[k] ?? 0), 0);
    const parts = [['labor', (p.handLabor + p.operatorLabor + p.otherLabor + p.ownLabor) / per, sum('labor')], ['machine', p.machineRunning / per, sum('fuel') + sum('lubeRepairs')],
      ['materials', p.materials / per, sum('materials')], ['custom', (p.custom + p.rent + p.hiredMachine + p.hiredJobs) / per, sum('customRent')]] as const;
    const off = parts.filter(([, a, b]) => Math.abs(a - b) > 1).map(([k, a, b]) => `${k} ${r0(a)} vs ${r0(b)}`).join(', ');
    bad.push(`operating ${r0(r.operating / per)} (interest ${r2(r.costParts.interest / per)}) vs ${c.operatingTotal.value} (interest ${printedInterest})${per !== 1 ? `, per planting of ${per}` : ''}${off ? `; ${off}` : ''}`);
  }
  const es = s.establishmentSummary;
  if (r.establishment && es?.annualCharge && es.capitalRecovery?.reproduces && !near(r.establishment.capitalRecovery, es.annualCharge.value, 3, 0.02))
    bad.push(`establishment capital recovery ${r0(r.establishment.capitalRecovery)} vs printed ${es.annualCharge.value}`);
  return bad.length ? fail(bad.join('; ')) : pass;
}

// ---------------------------------------------------------------- run

const CHECKS: [string, (s: ParsedStudy, R: Repricer | null) => Result][] = [
  ['rows: cells add to row total', rowCells],
  ['rows: sections add to printed subtotals', sectionTotals],
  ['rows + interest = TOTAL OPERATING', operatingTotal],
  ['interest on operating capital recomputed', interest],
  ['cash overhead items = TOTAL CASH OVERHEAD', cashOverhead],
  ['operating + cash + non-cash = TOTAL COSTS', totalCost],
  ['net returns = gross - costs', netReturns],
  ['gross returns = yield x price', grossReturns],
  ['monthly table adds up and matches', monthlySums],
  ['harvest months sensible', harvestMonths],
  ['equipment capital recovery formula', equipmentCR],
  ['equipment insurance on average value', s => onAverage(s, 'insurance')],
  ['equipment taxes on average value', s => onAverage(s, 'taxes')],
  ['hourly equipment rows add up', hourlySums],
  ['establishment charge recomputed', establishmentCharge],
  ['labor wage fit', laborFit],
  ['repricer at factor 1 = printed', repricerAt1],
  ['planner at factor 1 = printed operating', plannerAt1],
];

async function main() {
  const vite = await createServer({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error' });
  const engine = await vite.ssrLoadModule('/src/lib/engine.ts') as Engine;
  ({ computePlan, newCropFromStudy } = engine);
  ({ DEFAULT_FARM } = await vite.ssrLoadModule('/src/lib/store.ts') as Store);
  ({ studyLaborFit } = await vite.ssrLoadModule('/src/data/studies.ts') as Studies);
  try { await run(); } finally { await vite.close(); }
}

async function run() {
  let R: Repricer | null = null;
  const reprice = path.join(REPRICER, 'src/lib/reprice.ts');
  if (fs.existsSync(reprice)) R = await import(pathToFileURL(reprice).href) as Repricer;
  else console.warn(`no repricer at ${REPRICER}; its check is skipped`);
  const slipFile = path.join(REPRICER, 'src/lib/insuranceSlip.ts');
  const slipOf = fs.existsSync(slipFile) ? (await import(pathToFileURL(slipFile).href) as { insuranceSlip: (s: ParsedStudy) => { statedPct: number; chargedPct: number; page: number } | null }).insuranceSlip : null;
  const stated: StatedInsuranceChange[] = [];
  const ids = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, '')).filter(id => !ONLY || id.includes(ONLY)).sort();
  const failures: Record<string, Record<string, string>> = {};
  const tally = CHECKS.map(([name]) => ({ name, pass: 0, fail: 0, na: 0 }));
  const tenthInsurance: string[] = [];
  for (const id of ids) {
    const s = JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8')) as ParsedStudy;
    CHECKS.forEach(([name, fn], k) => {
      let r: Result & { tenth?: boolean };
      try { r = fn(s, R); } catch (e) { r = fail(`threw: ${(e as Error).message}`); }
      if (r == null) tally[k].na++;
      else if (r.ok) tally[k].pass++;
      else { tally[k].fail++; (failures[id] ??= {})[name] = r.detail; if (r.tenth && name.includes('insurance')) tenthInsurance.push(id); }
    });
    const x = statedInsuranceChange(s, R, slipOf);
    if (x) stated.push(x);
  }
  const w = Math.max(...tally.map(t => t.name.length));
  console.log(`${'check'.padEnd(w)}  pass  fail  n/a   (${ids.length} studies)`);
  for (const t of tally) console.log(`${t.name.padEnd(w)}  ${String(t.pass).padStart(4)}  ${String(t.fail).padStart(4)}  ${String(t.na).padStart(4)}`);
  console.log(`\ninsurance printed as a tenth of the stated rate (0.710% stated, 0.071% charged): ${tenthInsurance.length} studies`);
  console.log(`property insurance charged at the stated rate by the tools (slip confirmed by every equipment and investment row): ${stated.length} studies, ${stated.filter(x => x.confirmedLine).length} with the cash overhead line confirmed by its property taxes`);
  for (const x of stated) console.log(`  ${x.id.padEnd(60)} ${slipPctText(x.chargedPct)}% printed, ${slipPctText(x.statedPct)}% stated (p.${x.page}): total ${r0(x.totalOff)} -> ${r0(x.totalOn)} (${x.totalOn - x.totalOff >= 0 ? '+' : ''}${r2(x.totalOn - x.totalOff)})${x.confirmedLine ? '' : ', cash overhead line not confirmed'}${x.establishmentCells ? `, ${x.establishmentCells} establishment cells` : ''}`);
  const out = arg('--json');
  if (out) fs.writeFileSync(out, JSON.stringify({ studies: ids.length, tally, tenthInsurance, statedInsurance: stated, failures }, null, 1) + '\n');
  if (ONLY) for (const [id, f] of Object.entries(failures)) { console.log(`\n${id}`); for (const [k, v] of Object.entries(f)) console.log(`  ${k}: ${v}`); }
}

main();
