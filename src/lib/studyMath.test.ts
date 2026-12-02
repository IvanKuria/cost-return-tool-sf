// Regression tests: the planner computes each quantity it shares with the Cost Study Repricer the same way, and reproduces
// the UC Davis studies' own printed figures. Every number below is read off a real study; the page is cited beside it.
import { describe, expect, it } from 'vitest';
import { computePlan, crf, hiredHourly, machineRates, newCropFromStudy, newEquipmentFromCatalog, ownership, repairsPerHourOf, withPricePaid } from './engine';
import { equipmentCatalog, normalizeDescription, operationsFromStudy, studyById, studyLaborFit } from '../data/studies';
import { buildSamplePlan } from '../data/sample';
import { DEFAULT_FARM, migratePlan } from './store';
import type { CropOperation, Equipment, Farm, Plan } from './types';

const BROCCOLI = 'broccoli-2023-broccrowncut-full-final';          // 2023 Broccoli, Crown Cut, Central Coast
const ALMONDS = 'almonds-2024sacvalleyalmonds7-5-24-final-draft';   // 2024 Almonds, Sacramento Valley
const BLACKBERRIES = 'blackberries-2024blackberries-correctedfinal-april2024'; // 2024 Blackberries, Central Coast
const STRAWBERRIES = 'strawberries-2024strawberry-full-final-march2024';

const study = (id: string) => { const s = studyById(id); if (!s) throw new Error(`missing study ${id}`); return s; };

/** A farm on the study's own rates: capital recovery and operating interest rates, 1 percent property tax. */
function studyFarm(id: string, over: Partial<Farm> = {}): Farm {
  const s = study(id);
  return { ...DEFAULT_FARM, interestRate: s.assumptions.interestRatePct!.value / 100, operatingInterestRate: s.assumptions.operatingInterestRatePct!.value / 100,
    propertyTaxRate: s.method.propertyTaxRatePct!.value / 100, insuranceRate: s.method.insuranceRatePct!.value / 100,
    hiredLaborRate: 0, payrollOverhead: 0, ownLaborRate: 0, landRentPerAcre: 0, overheadItems: [], equipmentBasis: 'hours', ...over };
}

/** A machine started from one study's equipment table row, as the Equipment screen starts it. */
function studyMachine(id: string, description: string, eid = 'm'): Equipment {
  const entry = equipmentCatalog().find(e => e.key === normalizeDescription(description));
  const pick = entry?.rows.find(r => r.studyId === id);
  if (!entry || !pick) throw new Error(`${description} not in ${id}`);
  return newEquipmentFromCatalog(entry, 'new', eid, pick);
}

/** The Cost Study Repricer's operatingInterest (cost-study-repricer src/lib/reprice.ts), restated for comparison. */
function repricerInterest(weights: number[], harvest: boolean[], operating: number, rate: number, postHarvestCredit = false): number {
  const total = weights.reduce((a, b) => a + Math.max(0, b), 0);
  const last = harvest.lastIndexOf(true), end = last >= 0 ? last : 11;
  let cum = 0, interest = 0;
  for (let i = 0; i <= end; i++) { cum += operating * Math.max(0, weights[i]) / total; interest += cum * rate / 12; }
  if (postHarvestCredit) for (let i = end + 1; i < 12; i++) { let rest = 0; for (let j = i; j < 12; j++) rest += operating * Math.max(0, weights[j]) / total; interest -= rest * rate / 12; }
  return interest;
}

describe('1. interest on operating capital, the study way', () => {
  /** The crop on one acre with the study's operating cost before interest as a lump, timed by the study's months. */
  function oneAcre(id: string) {
    const s = study(id);
    const printedInterest = s.costsPerAcre.operatingInterest!.value;
    const base = s.costsPerAcre.operatingTotal!.value - printedInterest;
    const crop = { ...newCropFromStudy(s, 1, 'c'), operations: [], operatingCostPerAcre: base };
    const plan: Plan = { farm: studyFarm(id), crops: [crop], equipment: [], customWork: [] };
    return { s, base, printedInterest, crop, r: computePlan(plan).crops[0] };
  }

  it('reproduces the broccoli study: cumulative cost, not netted against sales, January through the last harvest month', () => {
    // Broccoli 2023, Table 3 p.14: operating costs by month, harvest in October; TOTAL OPERATING 9,865 including
    // "Interest on Operating Capital @ 7.00%" 127 (Table 2 p.13). p.6: "calculated monthly until harvest at ... 7.0 percent".
    const { s, base, printedInterest, r } = oneAcre(BROCCOLI);
    expect(base).toBe(9738);
    expect(printedInterest).toBe(127);
    expect(r.costParts.interest).toBeCloseTo(126.63, 1);
    expect(Math.abs(r.costParts.interest - printedInterest)).toBeLessThan(1);
    // Same figure as the repricer's recomputation on the same base (it prints 126.64 for this study).
    const m = s.monthly!;
    expect(r.costParts.interest).toBeCloseTo(repricerInterest(m.operatingPerAcre!, m.harvestMonths, base, 0.07), 6);
  });

  it('keeps the cash chart: each month carries the interest it accrues, none after the last harvest month', () => {
    const { base, r } = oneAcre(BROCCOLI);
    const costs = r.monthly!.costs;
    expect(costs.reduce((a, b) => a + b, 0)).toBeCloseTo(base + r.costParts.interest, 6);
    expect(costs[10]).toBe(0); // November: nothing spent, and no interest after the October harvest
    expect(costs[11]).toBe(0);
  });

  it('reproduces blackberries and almonds, post-harvest credit included, as the repricer does', () => {
    // Both studies discount post-harvest operations back to the last harvest month with a negative interest charge
    // (almonds p.10, blackberries p.8), and both tools now do too. Almonds 2024, Table 4 p.21: 1 5 6 8 10 12 15 22 through the
    // August harvest (79), then -6 -5 -4 -1, printing 63. Blackberries 2024, Table 7 p.24-25: printed 1,302 at 9 percent.
    for (const [id, printed, tolerance] of [[ALMONDS, 63, 2.5], [BLACKBERRIES, 1302, 0.01 * 1302]] as const) {
      const { s, base, r } = oneAcre(id);
      const m = s.monthly!;
      const rate = s.assumptions.operatingInterestRatePct!.value / 100;
      expect(r.costParts.interest).toBeCloseTo(repricerInterest(m.operatingPerAcre!, m.harvestMonths, base, rate, true), 6);
      expect(Math.abs(r.costParts.interest - printed)).toBeLessThan(tolerance);
    }
  });

  it('charges every month through December when sales run to December', () => {
    const { crop } = oneAcre(BROCCOLI);
    const even = Array.from({ length: 12 }, () => 1 / 12);
    const plan: Plan = { farm: studyFarm(BROCCOLI), crops: [{ ...crop, costMonths: even, revenueMonths: even, price: 0 }], equipment: [], customWork: [] };
    const r = computePlan(plan).crops[0];
    // Revenue weights are all > 0, so the last sale month is December: 1/12 x (1 + 2 + ... + 12) months of cost x 7%/12.
    expect(r.costParts.interest).toBeCloseTo(9738 * (78 / 12) * 0.07 / 12, 6);
  });
});

describe('2. machine repairs are a cost per hour of use', () => {
  it('gives the study\'s printed repairs per hour back, at the study\'s hours and at any other hours', () => {
    // Broccoli 2023, Table 6 p.17: 205HP Crawler, 2,394 hours on broccoli, 2,650 hours a year, Lube & Repairs $20.40 per
    // hour, fuel $64.25 per hour. Price 350,000 (Table 5 p.16).
    const e = studyMachine(BROCCOLI, '205HP Crawler');
    const farm = studyFarm(BROCCOLI);
    expect(e.pricePaid).toBe(350000);
    expect(e.repairsStudyHours).toBe(2650);
    expect(machineRates(e, farm, 2650).repairsPerHour).toBeCloseTo(20.40, 6);
    expect(machineRates(e, farm, 2394).repairsPerHour).toBeCloseTo(20.40, 6);
    expect(machineRates(e, farm, 7).repairsPerHour).toBeCloseTo(20.40, 6); // a small farm's few hours: still the study's rate
    expect(machineRates(e, farm, 2650).fuelLubePerHour).toBeCloseTo(64.25, 6);
    // The rate moves with the farmer's price (ASABE repairs are a share of price).
    expect(repairsPerHourOf(withPricePaid(e, 175000), 100)).toBeCloseTo(10.20, 6);
  });

  it('reproduces the study\'s fuel, lube and repairs columns from the hourly table', () => {
    // Broccoli 2023 on 500 acres (p.3). Every machine in Table 6 (p.17) runs its printed hours on broccoli. Table 1 (p.11)
    // sums to Fuel 456 and Lube & Repairs 229 per acre (Table 2 p.13: diesel 447 + gas 9; lube 68 + repairs 161).
    const s = study(BROCCOLI);
    const acres = 500;
    const equipment = s.hourlyEquipment.map((h, k) => studyMachine(BROCCOLI, h.description, `h${k}`));
    const ops: CropOperation[] = s.hourlyEquipment.map((h, k) => ({ id: `o${k}`, name: h.description, category: 'cultural', enabled: true, machineHoursPerAcre: h.hoursUsedOnCrop / acres,
      operatorHoursPerAcre: 0, mode: 'own', equipmentId: `h${k}`, rentPerHour: 0, hiredMachinePerAcre: 0, handHoursPerAcre: 0, otherLaborPerAcre: 0, materialsPerAcre: 0, customPerAcre: 0, source: 'custom' }));
    const crop = { ...newCropFromStudy(s, acres, 'c'), operations: ops };
    const r = computePlan({ farm: studyFarm(BROCCOLI), crops: [crop], equipment, customWork: [] }).crops[0];
    const fuel = r.machines.reduce((t, m) => t + m.fuelLube, 0) / acres;
    const repairs = r.machines.reduce((t, m) => t + m.repairs, 0) / acres;
    const printed = (k: 'fuel' | 'lubeRepairs') => s.costsPerAcre.operations.reduce((t, o) => t + (o[k] ?? 0), 0);
    expect(printed('fuel')).toBe(456);
    expect(printed('lubeRepairs')).toBe(229);
    expect(Math.abs(fuel - 456)).toBeLessThan(1);
    expect(Math.abs(repairs - 229)).toBeLessThan(1);
  });

  it('reads the study\'s hours back from the citation for a plan saved before repairs were per hour', () => {
    const { repairsStudyHours: _h, ...saved } = studyMachine(BROCCOLI, '205HP Crawler');
    const plan = migratePlan({ ...buildSamplePlan(), equipment: [saved] });
    expect(plan.equipment[0].repairsStudyHours).toBe(2650);
    expect(repairsPerHourOf(plan.equipment[0], 10)).toBeCloseTo(20.40, 6);
  });

  it('keeps a farmer-typed percent as a yearly amount spread over the hours it runs', () => {
    const typed: Equipment = { id: 't', typeId: 'custom', name: 'Tractor', condition: 'used', pricePaid: 10000, yearBought: 2020, keepYears: 5, salvageValue: 2000, fuelLubePerHour: 5, repairsPctPerYear: 0.02, citations: {} };
    expect(repairsPerHourOf(typed, 100)).toBeCloseTo(2, 6);
    expect(repairsPerHourOf(typed, 50)).toBeCloseTo(4, 6);
  });
});

describe('3. capital recovery, insurance, taxes, establishment and labor match the studies and the repricer', () => {
  it('reproduces a whole farm equipment table row', () => {
    // Broccoli 2023, Table 5 p.16: 205HP Crawler, price 350,000, 6 years, salvage 144,313, capital recovery 57,437,
    // taxes 2,472, at 8.50 percent (p.8) and a 1 percent property tax on average value (p.7).
    const o = ownership(studyMachine(BROCCOLI, '205HP Crawler'), studyFarm(BROCCOLI));
    expect(Math.abs(o.capitalRecovery + o.interestOnSalvage - 57437)).toBeLessThan(2);
    expect(o.taxes).toBeCloseTo(2472, 0);
    // Insurance is rate x average value. The study states 0.710 percent (p.7) but its table prints 175, which is 0.071
    // percent: the planner charges the farm's rate, so it shows 1,755 here. Left for the authors; see the calc report.
    expect(o.insurance).toBeCloseTo(0.0071 * (350000 + 144313) / 2, 6);
  });

  it('recovers an orchard establishment cost the way the study and the repricer do', () => {
    // Almonds 2024: accumulated net cash cost 14,894 per acre (p.12), 22 production years, 8.25 percent (p.12);
    // the study prints 1,489 per acre (p.18) and Table 6 p.23 "Establishment Costs-SV" capital recovery 148,907 and taxes
    // 7,447 on 100 acres. The repricer recalculates 1,489.07 and 74.47 per acre.
    const s = study(ALMONDS);
    const crop = newCropFromStudy(s, 100, 'c');
    const r = computePlan({ farm: studyFarm(ALMONDS), crops: [crop], equipment: [], customWork: [] }).crops[0];
    expect(crop.establishment).toMatchObject({ accumulatedNetCostPerAcre: 14894, productionYears: 22 });
    expect(r.establishment!.capitalRecovery / 100).toBeCloseTo(14894 * crf(0.0825, 22), 6);
    expect(r.establishment!.capitalRecovery / 100).toBeCloseTo(1489.07, 2);
    expect(r.establishment!.taxes / 100).toBeCloseTo(74.47, 2);
    // Blackberries 2024 Table 9 p.27: "Blackberry Establishment" capital recovery 71,913 on 15 acres (15,791 over 4 years).
    const b = computePlan({ farm: studyFarm(BLACKBERRIES), crops: [newCropFromStudy(study(BLACKBERRIES), 15, 'b')], equipment: [], customWork: [] }).crops[0];
    expect(Math.abs(b.establishment!.capitalRecovery - 71913)).toBeLessThan(1);
  });

  it('recovers the cost over the years the study charged with, where its text and investment table differ', () => {
    // 2019 SJV South Chardonnay: the text's production years are 22, its investment table's "Vineyard Establishment" row
    // 25 years (p.22); 20,645 per acre (p.15) at 6 percent over 25 years is the printed 1,615 per acre.
    const id = 'grapes-wine-19winegrapessjvsouthchardonnay';
    const crop = newCropFromStudy(study(id), 1, 'c');
    expect(crop.establishment).toMatchObject({ accumulatedNetCostPerAcre: 20645, productionYears: 25 });
    expect(crop.citations.establishment?.page).toBe(15);
    const r = computePlan({ farm: { ...DEFAULT_FARM, interestRate: 0.06 }, crops: [crop], equipment: [], customWork: [] }).crops[0];
    expect(Math.abs(r.establishment!.capitalRecovery - 1615)).toBeLessThan(1);
    // 2009 Intermountain timothy: the 621 total cash costs of the establishment year (p.10) over 5 years at 4.75 percent: 142
    const t = newCropFromStudy(study('timothygrass-timothygrassir09'), 1, 't');
    expect(t.establishment).toMatchObject({ accumulatedNetCostPerAcre: 621, productionYears: 5 });
    const rt = computePlan({ farm: { ...DEFAULT_FARM, interestRate: 0.0475 }, crops: [t], equipment: [], customWork: [] }).crops[0];
    expect(Math.abs(rt.establishment!.capitalRecovery - 142)).toBeLessThan(1);
  });

  it('turns machine labor into operator hours with the study\'s labor factor and wages, as the repricer reads them', () => {
    // Blackberries 2024 p.7: $29.60 per hour for machine operators and $24.42 general labor, "which includes overhead of
    // 48 percent"; labor time is 1.2 x machine time (p.7). Table 5 p.20: Disease Management 3X, 1.71 hours, labor $61.
    const fit = studyLaborFit(study(BLACKBERRIES))!;
    expect(fit).toMatchObject({ machine: 29.6, general: 24.42, ratio: 1.2, overheadPct: null });
    const op = operationsFromStudy(study(BLACKBERRIES)).find(o => o.name === 'Disease Management 3X')!;
    expect(op.operatorHoursPerAcre).toBeCloseTo(1.71 * 1.2, 2);
    expect(Math.abs(op.operatorHoursPerAcre * 29.6 - 61)).toBeLessThan(0.5);
    // Almonds 2024 p.10: $22.00 machine operators, $20.00 non-machine, no overhead stated. Its labor column needs an
    // overhead on top (Mow Middles 5x, Table 3 p.17: 1.30 hours, labor $49), found the repricer's way. Labor beyond the
    // operator is then no longer misread as extra hand hours.
    const a = studyLaborFit(study(ALMONDS))!;
    expect(a.ratio).toBe(1.2);
    expect(a.overheadPct).toBeGreaterThan(0);
    const mow = operationsFromStudy(study(ALMONDS)).find(o => o.name === 'Mow Middles 5x')!;
    expect(mow.operatorHoursPerAcre).toBeCloseTo(1.56, 2);
    expect(mow.handHoursPerAcre).toBe(0);
    expect(Math.abs(1.56 * a.machine - 49)).toBeLessThan(1);
  });

  it('adds payroll overhead once: the example farm takes it out of the study wage that already includes it', () => {
    // Strawberries 2024 p.6: "$29.60 per hour for machine operators and $24.42 for field labor, which includes overhead of
    // 48 percent". The farm's wage is before overhead, so 24.42 / 1.48 = 16.50, and 16.50 x 1.48 = 24.42 per hour paid.
    const farm = buildSamplePlan().farm;
    expect(study(STRAWBERRIES).assumptions.laborNonMachineRate!.value).toBe(24.42);
    expect(farm.hiredLaborRate).toBeCloseTo(16.5, 6);
    expect(farm.payrollOverhead).toBeCloseTo(0.48, 6);
    expect(hiredHourly(farm)).toBeCloseTo(24.42, 6);
  });
});
