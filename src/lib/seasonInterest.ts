// Interest on operating capital the way the UC cost studies compute it. Shared, word for word, by the Cost Study Repricer
// and the Farm Cost Planner (src/lib/seasonInterest.ts in both): keep the two files identical.
//
// The studies say: "Interest on operating capital is based on cash operating costs and is calculated monthly until harvest";
// many add: "The interest cost of post-harvest operations is discounted back to the last harvest month using a negative
// interest charge." Their monthly tables print the charge month by month, and it is reproduced by:
//   - walking the table's month columns in printed order (a crop year may start in OCT or NOV and run past twelve months),
//   - each month up to and including the last harvest month: charge = rate / 12 x the operating cost spent so far,
//   - each month after it (only when the study says so): charge = - rate / 12 x the operating cost still to come.
// The 2023 iceberg lettuce table (p.15) prints 3, 5, 10, 20, 23, 84 for NOV..APR (144 in all); this gives 2.6, 4.6, 10.4,
// 19.7, 22.6, 84.2.
//
// "Last harvest month" is the month the study's own interest row stops charging: blackberries 2018 harvest JUL..OCT but
// credit from OCT (p.17), orchardgrass 2016 accrues through its first cutting in JUN. When the table prints no interest row,
// it is the last month with harvest costs, and the last month of the table when it has none.

export interface SeasonMonth { month: number; weight: number; harvest: boolean }

export interface Season {
  months: SeasonMonth[];      // the table's month columns in printed order; month is the calendar month 0..11
  lastHarvest: number;        // index into months: interest accrues through this month
  basis: 'interest row' | 'harvest' | 'last month'; // where lastHarvest comes from
}

export interface SeasonInterest {
  value: number;          // total interest for the season
  charges: number[];      // charge for each season month, in the same order
  credit: number;         // total post-harvest credit taken off (0 when not applied)
}

interface MonthlyTable {
  operatingPerAcre: number[] | null; cashCostsPerAcre: number[] | null; harvestMonths: boolean[];
  byColumn?: { month: number; operating: number | null; cash: number | null; harvest: boolean; interest: number | null }[] | null;
}

/** A study's season from its monthly table: the printed columns in order, weighted by the TOTAL OPERATING COSTS row (TOTAL
 *  CASH COSTS when the table has none). Studies parsed without columns fall back to JAN..DEC. Null without a usable table.
 *
 *  When the table prints its interest row, the season follows it: interest accrues through the last month the row charges
 *  positive interest, and a JAN..DEC table whose charges start over after harvest is read as the crop year it is (the 2002
 *  minneola table charges 4, 4, 5 .. 8 from MAY on the costs since the APR harvest, then 9, 18, 19, 29 for JAN..APR on
 *  those plus the new year's: its year runs MAY..APR). The start is the one whose charges, at the study's rate on the
 *  table's own costs, come closest to the printed row; it replaces the printed order only when it is clearly closer. */
export function studySeason(m: MonthlyTable | null | undefined, fit?: { yearlyRate: number; postHarvestCredit: boolean }): Season | null {
  if (!m) return null;
  let months: SeasonMonth[] | null = null;
  let printed: number[] | null = null;
  const cols = m.byColumn;
  if (cols?.length) {
    const useOperating = cols.some(c => (c.operating ?? 0) > 0);
    const s = cols.map(c => ({ month: c.month, weight: (useOperating ? c.operating : c.cash) ?? 0, harvest: c.harvest }));
    if (s.some(x => x.weight > 0)) {
      months = s;
      if (cols.some(c => (c.interest ?? 0) > 0)) printed = cols.map(c => c.interest ?? 0);
    }
  }
  if (!months) {
    const weights = m.operatingPerAcre ?? m.cashCostsPerAcre;
    if (!weights || weights.length !== 12) return null;
    months = weights.map((w, i) => ({ month: i, weight: w, harvest: !!m.harvestMonths[i] }));
  }
  if (printed) {
    const lastPositive = (p: number[]) => p.reduce((last, v, i) => (v > 0 ? i : last), -1);
    const asPrinted: Season = { months, lastHarvest: lastPositive(printed), basis: 'interest row' };
    if (!fit || months.length !== 12 || new Set(months.map(x => x.month)).size !== 12) return asPrinted;
    const spent = months.reduce((a, x) => a + Math.max(0, x.weight), 0);
    const miss = (season: Season, p: number[]) => {
      const r = seasonInterest(season, spent, fit.yearlyRate, fit.postHarvestCredit);
      return r ? r.charges.reduce((a, c, i) => a + Math.abs(c - p[i]), 0) : Infinity;
    };
    let best = { season: asPrinted, miss: miss(asPrinted, printed) };
    for (let start = 1; start < 12; start++) {
      const order = [...months.slice(start), ...months.slice(0, start)];
      const p = [...printed.slice(start), ...printed.slice(0, start)];
      const season: Season = { months: order, lastHarvest: lastPositive(p), basis: 'interest row' };
      const e = miss(season, p);
      if (e < best.miss * 0.5 && e < best.miss - 1) best = { season, miss: e };
    }
    return best.season;
  }
  let lastHarvest = -1;
  months.forEach((x, i) => { if (x.harvest) lastHarvest = i; });
  return lastHarvest >= 0 ? { months, lastHarvest, basis: 'harvest' } : { months, lastHarvest: months.length - 1, basis: 'last month' };
}

/** Interest on `operating` dollars spread over the season by its weights (negative weights count as zero). */
export function seasonInterest(season: Season, operating: number, yearlyRate: number, postHarvestCredit: boolean): SeasonInterest | null {
  const weights = season.months.map(m => Math.max(0, m.weight));
  const total = weights.reduce((a, b) => a + b, 0);
  if (!weights.length || total <= 0) return null;
  const spend = weights.map(w => operating * w / total);
  const rate = yearlyRate / 12;
  const end = Math.min(Math.max(season.lastHarvest, 0), weights.length - 1);
  const charges = weights.map(() => 0);
  let spent = 0;
  for (let i = 0; i <= end; i++) { spent += spend[i]; charges[i] = spent * rate; }
  let credit = 0;
  if (postHarvestCredit) for (let i = end + 1; i < weights.length; i++) {
    const toCome = spend.slice(i).reduce((a, b) => a + b, 0);
    charges[i] = -toCome * rate;
    credit += toCome * rate;
  }
  return { value: charges.reduce((a, b) => a + b, 0), charges, credit };
}

/** How a tool charges a study's interest on operating capital:
 *  - season: month by month as above, because that reproduces the study's printed interest at its own rate and costs;
 *  - scaled: the printed interest x (rate in use / study rate) x (operating cost now / study operating cost), when the month
 *    by month method does not reproduce it (the 2011 avocado studies charge a flat 2.3% of each month's cost) or the study
 *    has no usable monthly table; `why` says which. */
export interface InterestPlan {
  season: Season | null;
  scaled: { interest: number; yearlyRate: number | null; operating: number; why: string } | null;
}

export function interestPlan(p: {
  monthly: MonthlyTable | null | undefined; printedInterest: number | null; yearlyRate: number | null;
  operating: number; postHarvestCredit: boolean;
}): InterestPlan {
  const season = p.yearlyRate ? studySeason(p.monthly, { yearlyRate: p.yearlyRate, postHarvestCredit: p.postHarvestCredit }) : studySeason(p.monthly);
  if (p.printedInterest == null) return { season, scaled: null };
  const scaled = (why: string) => ({ season: null, scaled: { interest: p.printedInterest!, yearlyRate: p.yearlyRate, operating: p.operating, why } });
  if (!p.yearlyRate) return scaled('the study states no operating interest rate');
  if (!season) return scaled('the study has no usable monthly table');
  const r = seasonInterest(season, p.operating, p.yearlyRate, p.postHarvestCredit);
  if (!r) return scaled('the study has no usable monthly table');
  if (Math.abs(r.value - p.printedInterest) <= Math.max(2, Math.abs(p.printedInterest) * 0.02)) return { season, scaled: null };
  return scaled(`charging it month by month on the study's monthly table gives ${r.value.toFixed(2)}, not the printed ${p.printedInterest}`);
}

/** The scaled charge: printed x rate ratio x operating ratio. */
export function scaledInterest(s: NonNullable<InterestPlan['scaled']>, operating: number, yearlyRate: number | null): number {
  const rateRatio = s.yearlyRate && yearlyRate != null ? yearlyRate / s.yearlyRate : 1;
  return s.interest * rateRatio * (s.operating > 0 ? operating / s.operating : 1);
}

const MONTH_NAMES =['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Oct through Apr" style description of where interest accrues, for notes. */
export function seasonSpan(season: Season): { from: string; through: string } {
  return { from: MONTH_NAMES[season.months[0].month], through: MONTH_NAMES[season.months[season.lastHarvest].month] };
}
