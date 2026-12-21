// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createTestAnalysisSnapshot } from "../test/analysisSnapshotFixture";
import { FESTIVAL_PRESETS } from "../data/festivalPresets";
import { compareV2, concurrentLoad, type HistoryRow } from "./forecastV2";
import { createFestivalAnalysisSnapshot } from "./analysisSnapshot";

const base = createTestAnalysisSnapshot({ selectedFestivalBasis: null });
const row: HistoryRow = { id: "a", name: "축제", year: 2024, visitors: 14000, days: 14,
  type: "문화예술", sameName: true, monthGap: 0 };

describe("v2 comparison", () => {
  it("separates concurrent load and parking demand from daily attendance", () => {
    const plan = { ...base.plan, expectedCapacity: 45000, parkingCapacityVehicles: 1000 };
    const load = concurrentLoad(plan, { ...base.forecast, expectedVisitors: 65250,
      occupancyByHour: [{ hour: 21, visitors: 33665 }] });
    expect(load.pressure).toBeCloseTo(74.81);
    expect(load.vehicles).toBe(2424);
    expect(load.parkingPressure).toBeCloseTo(242.4);
    expect(concurrentLoad(base.plan, base.forecast).parkingPressure).toBeUndefined();
  });

  it("has no v1 floor or capacity cap and does not mutate v1", () => {
    const original = JSON.stringify(base);
    for (const count of [1, 350, 150000]) {
      const v2 = compareV2(base, [], count)!;
      expect(v2.daily).toBeCloseTo(count, 0);
      expect(compareV2({ ...base, plan: { ...base.plan, expectedCapacity: 300 } }, [], count)?.daily).toBe(v2.daily);
    }
    expect(JSON.stringify(base)).toBe(original);
  });

  it("excludes same-year plans and takes a median of per-day values", () => {
    expect(compareV2(base, [{ ...row, year: 2026 }])).toBeNull();
    const v2 = compareV2(base, [row, { ...row, year: 2023, days: 7 }, { ...row, year: 2022, visitors: 9e6 }])!;
    expect(v2.baseline).toBe(2000);
    expect(v2.costPerEntry! * v2.total).toBeCloseTo(base.plan.totalBudgetMillionKrw * 1e6);
    expect(v2.spend).toBe(v2.total * base.datasets.spending.value!.averageSpendPerVisitorKrw);
  });

  it("withholds unsupported estimates", () => {
    expect(compareV2(base, [])).toBeNull();
    expect(compareV2(base, [{ ...row, sameName: false }])).toBeNull();
    expect(compareV2(base, [], -1)).toBeNull();
    const plan = { ...base.plan, venueAreaSquareMeters: undefined, expectedCapacity: 0 };
    const v2 = compareV2({ ...base, plan }, [], 1000)!;
    expect(v2.density).toBeUndefined();
    expect(v2.load.pressure).toBeUndefined();
  });

  it.each(FESTIVAL_PRESETS)("balances all hourly flows for $name", preset => {
    const snapshot = createFestivalAnalysisSnapshot({ plan: preset.plan, datasets: base.datasets,
      selectedHour: preset.plan.operatingHours[0], now: new Date(base.createdAt) });
    const result = compareV2(snapshot, [], 15000)!;
    expect(result.load.peakOccupancy).toBeGreaterThan(0);
    for (const profile of result.profiles) {
      let balance = 0;
      for (const hour of profile.flow) {
        balance += hour.arrivals - hour.departures;
        expect(hour.occupancy).toBe(balance);
        expect(hour.departures).toBeGreaterThanOrEqual(0);
      }
      expect(balance).toBe(0);
      expect(profile.flow.at(-1)?.cumulativeArrivals).toBe(profile.visitors);
    }
  });
});
