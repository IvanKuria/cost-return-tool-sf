import { describe, expect, it } from 'vitest';
import { migratePlan, DEFAULT_FARM, reducer, switchAreaUnit } from './store';
import type { Citation, Farm, Plan } from './types';

const citation: Citation = { studyId: 's', title: 'T', year: 2015, region: 'Central Coast', url: 'u', page: 6, quote: 'q', field: 'f', value: 9.4 };

describe('migratePlan (v3 to v4)', () => {
  it('turns the single other-overhead figure into one overhead item split by acres', () => {
    const plan = migratePlan({
      farm: { ...DEFAULT_FARM, otherOverheadPerYear: 6000, overheadItems: undefined, overheadBasis: undefined, equipmentBasis: undefined, insuranceRate: undefined, propertyTaxRate: undefined, citations: { otherOverheadPerYear: { ...citation, value: 6000 } } },
      crops: [], equipment: [], customWork: [],
    });
    expect(plan.farm.overheadItems).toHaveLength(1);
    expect(plan.farm.overheadItems[0]).toMatchObject({ amountPerYear: 6000, basis: 'acres' });
    expect(plan.farm.overheadItems[0].citation?.value).toBe(6000);
    expect(plan.farm.overheadBasis).toBe('acres');
    expect(plan.farm.equipmentBasis).toBe('hours');
    expect(plan.farm.insuranceRate).toBeCloseTo(0.0071); // the rate the 2024 studies state (rates.ts)
    expect(plan.farm.propertyTaxRate).toBeCloseTo(0.01);
  });

  it('keeps a v3 running cost whole under fuel and lube with its citation', () => {
    const plan = migratePlan({
      farm: DEFAULT_FARM, crops: [],
      equipment: [{ id: 'e', typeId: 't', name: 'Tractor', condition: 'used', pricePaid: 18500, yearBought: 2019, keepYears: 8, hoursPerYear: 350, salvageValue: 6000,
        operatingCostPerHour: 9.4, citations: { operatingCostPerHour: citation }, missingFields: ['operatingCostPerHour'] }],
    });
    const e = plan.equipment[0];
    expect(e.fuelLubePerHour).toBe(9.4);
    expect(e.repairsPctPerYear).toBe(0);
    expect(e.citations.fuelLubePerHour?.value).toBe(9.4);
    expect(e.missingFields).toEqual([]);
  });

  it('turns repairs per hour and hours per year into a yearly percent of price', () => {
    const plan = migratePlan({
      farm: DEFAULT_FARM, crops: [], customWork: [],
      equipment: [{ id: 'e', typeId: 't', name: 'x', condition: 'new', pricePaid: 10000, yearBought: 2020, keepYears: 5, hoursPerYear: 100, salvageValue: 0, fuelLubePerHour: 1, repairsPerHour: 2, citations: { repairsPerHour: { ...citation, value: 2 } } }],
    });
    const e = plan.equipment[0];
    expect(e.repairsPctPerYear).toBeCloseTo(0.02, 8);
    expect(e.citations.repairsPctPerYear?.value).toBeCloseTo(0.02, 8);
    expect('repairsPerHour' in e).toBe(false);
    expect('hoursPerYear' in e).toBe(false);
  });

  it('leaves a current plan alone', () => {
    const farm = { ...DEFAULT_FARM, overheadItems: [{ id: 'a', name: 'Insurance', amountPerYear: 1200, basis: 'revenue' as const }] };
    const plan = migratePlan({ farm, crops: [], customWork: [], equipment: [{ id: 'e', typeId: 't', name: 'x', condition: 'new', pricePaid: 1, yearBought: 2020, keepYears: 1, salvageValue: 0, fuelLubePerHour: 1, repairsPctPerYear: 0.02, citations: {} }] });
    expect(plan.farm.overheadItems[0].basis).toBe('revenue');
    expect(plan.equipment[0].repairsPctPerYear).toBe(0.02);
  });
});

describe('switching how land is measured keeps the same land', () => {
  const crop = (id: string, area: number) => ({ id, area }) as unknown as Plan['crops'][number];
  const plan = (unit: Farm['areaUnit'], areas: number[]): Plan => ({ farm: { ...DEFAULT_FARM, areaUnit: unit, bedLengthFt: 100, bedWidthIn: 30 }, crops: areas.map((a, i) => crop(`c${i}`, a)), equipment: [], customWork: [] });

  it('converts acres to beds at the current bed size, 2 decimals', () => {
    const p = switchAreaUnit(plan('acres', [2, 0.5]), 'beds');
    expect(p.farm.areaUnit).toBe('beds');
    expect(p.crops.map(c => c.area)).toEqual([348.48, 87.12]); // 43,560 sq ft an acre over 250 sq ft a bed
  });
  it('converts back, and to 100 ft rows', () => {
    expect(switchAreaUnit(plan('beds', [348.48]), 'acres').crops[0].area).toBe(2);
    expect(switchAreaUnit(plan('beds', [10]), 'rows100ft').crops[0].area).toBe(10); // 100 ft beds are 100 ft rows
    expect(switchAreaUnit(plan('rows100ft', [174.24]), 'acres').crops[0].area).toBe(1);
  });
  it('the reducer action converts; the same unit or a zero bed size changes no area', () => {
    const s = reducer({ step: 'farm', plan: plan('acres', [2]) }, { type: 'areaUnit', unit: 'beds' });
    expect(s.plan.crops[0].area).toBe(348.48);
    expect(switchAreaUnit(plan('acres', [2]), 'acres').crops[0].area).toBe(2);
    const zero = { ...plan('acres', [2]), farm: { ...plan('acres', [2]).farm, bedWidthIn: 0 } };
    const z = switchAreaUnit(zero, 'beds');
    expect(z.farm.areaUnit).toBe('beds');
    expect(z.crops[0].area).toBe(2);
    expect(Number.isFinite(z.crops[0].area)).toBe(true);
  });
  it('leaves rent and everything else per acre', () => {
    const p = { ...plan('acres', [2]), farm: { ...plan('acres', [2]).farm, landRentPerAcre: 850 } };
    expect(switchAreaUnit(p, 'beds').farm.landRentPerAcre).toBe(850);
  });
});
