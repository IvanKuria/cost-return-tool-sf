// A study's interest on operating capital plan (seasonInterest.ts interestPlan), for the planner and the studies bundle.
// No Vite-only imports here: scripts/studies/build.ts runs it under tsx to store the plan in the bundle compactly, because
// the monthly columns it is worked out from are too large to ship to the browser.
import type { ParsedStudy } from '../data/studySchema';
import postHarvestCreditJson from './postHarvestCredit.json';
import { interestPlan, type InterestPlan, type Season } from './seasonInterest';

/** Studies whose text says post-harvest operations are discounted back to the last harvest month (page and sentence). */
export const POST_HARVEST_CREDIT: Record<string, { page: number; quote: string }> = postHarvestCreditJson;

/** The interest a study prints, else the one its TOTAL OPERATING COSTS implies over its operation rows (the Cost Study
 *  Repricer's impliedInterest): the 2020 pasture studies print operating totals equal to their rows, no interest. */
function printedInterest(s: ParsedStudy): number | null {
  const c = s.costsPerAcre;
  if (c.operatingInterest) return c.operatingInterest.value;
  const total = c.operatingTotal?.value;
  if (!total || !c.operations.length) return null;
  const gap = total - c.operations.reduce((t, o) => t + (o.totalCost ?? 0), 0);
  return gap < 0 || gap > total * 0.15 ? null : Math.round(gap);
}

/** The study's plan, checked against its printed interest on its own operation rows, as the Cost Study Repricer does. */
export function studyInterestPlan(s: ParsedStudy): InterestPlan {
  const rate = s.assumptions.operatingInterestRatePct?.value;
  return interestPlan({ monthly: s.monthly, printedInterest: printedInterest(s), yearlyRate: rate ? rate / 100 : null,
    operating: s.costsPerAcre.operations.reduce((t, o) => t + (o.totalCost ?? 0), 0), postHarvestCredit: !!POST_HARVEST_CREDIT[s.source.id] });
}

/** Compact form for the bundle:
 *  - o: a season over the twelve calendar months in the given column order, its weights and harvest flags read back from the
 *    study's calendar monthly arrays (operating cost, else cash cost; harvest months);
 *  - s: any other season in full: [calendar months, weights, harvest flags (0/1)];
 *  with the last month charged and the basis; or k: the printed interest to scale; or null. */
export type PackedPlan =
  | { o: number[]; l: number; b: Season['basis'] }
  | { s: [number[], number[], number[]]; l: number; b: Season['basis'] }
  | { k: NonNullable<InterestPlan['scaled']> }
  | null;

type Monthly = ParsedStudy['monthly'];

function fromCalendar(order: number[], m: Monthly): Season['months'] | null {
  const weights = m?.operatingPerAcre ?? m?.cashCostsPerAcre;
  if (!m || !weights || weights.length !== 12) return null;
  return order.map(month => ({ month, weight: weights[month], harvest: !!m.harvestMonths[month] }));
}

const sameMonths = (a: Season['months'], b: Season['months'] | null) =>
  !!b && a.length === b.length && a.every((x, i) => x.month === b[i].month && x.weight === b[i].weight && x.harvest === b[i].harvest);

export function packPlan(p: InterestPlan, m: Monthly): PackedPlan {
  if (p.season) {
    const months = p.season.months, order = months.map(x => x.month);
    const { lastHarvest: l, basis: b } = p.season;
    if (sameMonths(months, fromCalendar(order, m))) return { o: order, l, b };
    return { s: [order, months.map(x => x.weight), months.map(x => (x.harvest ? 1 : 0))], l, b };
  }
  return p.scaled ? { k: p.scaled } : null;
}

export function unpackPlan(p: PackedPlan, m: Monthly): InterestPlan {
  if (p && 'o' in p) {
    const months = fromCalendar(p.o, m);
    return months ? { season: { months, lastHarvest: p.l, basis: p.b }, scaled: null } : { season: null, scaled: null };
  }
  if (p && 's' in p) {
    const [order, weights, harvest] = p.s;
    return { season: { months: order.map((month, i) => ({ month, weight: weights[i], harvest: harvest[i] === 1 })), lastHarvest: p.l, basis: p.b }, scaled: null };
  }
  return { season: null, scaled: p && 'k' in p ? p.k : null };
}
