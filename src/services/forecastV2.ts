import type { FestivalPlan, ForecastResult } from "../domain/types";
import type { FestivalAnalysisSnapshot } from "./analysisSnapshot";
import { allocateHourlyArrivals, calculateDayTypeCounts, clamp, createFestivalTimePattern,
  highestDrawProgramEndHour, normalizedOperatingHours } from "./forecast";
import { buildVisitorFlow, selectDwellProfile, summarizeVisitorFlow } from "./visitorOccupancy";
import { calculateInfrastructureCapacityForecast } from "./capacityAndSafetyForecast";
import { createSimulation } from "./simulation";

export const COMPARISON_VERSION = "v2-preview.1";

export interface HistoryRow {
  id: string;
  name: string;
  type: string;
  year: number;
  visitors: number;
  days: number;
  sameName: boolean;
  monthGap: number;
}

export function concurrentLoad(plan: FestivalPlan, forecast: ForecastResult) {
  const { peakOccupancy, peakOccupancyHour } = summarizeVisitorFlow(forecast);
  const parking = calculateInfrastructureCapacityForecast(plan, forecast);
  return {
    peakOccupancy, peakOccupancyHour,
    pressure: plan.expectedCapacity > 0 ? 100 * peakOccupancy / plan.expectedCapacity : undefined,
    vehicles: parking.estimatedVehicles,
    parkingPressure: parking.parkingPeakOccupancyRate,
  };
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function references(plan: FestivalPlan, rows: HistoryRow[], days: number) {
  const valid = rows.filter(row => row.year < Number(plan.startDate.slice(0, 4)) &&
    row.days > 0 && row.visitors > 0 && Number.isFinite(row.visitors));
  const history = valid.filter(row => row.sameName).sort((a, b) => b.year - a.year);
  if (history.length) return history.slice(0, 3);
  const name = plan.name;
  const type = /빛|음악|불꽃|문화|예술|공연|미디어|영화|윈터페스타/.test(name) ? /문화예술/ :
    /꽃|생태|자연|단풍/.test(name) ? /생태자연/ : /역사|전통/.test(name) ? /전통역사/ : null;
  const peers = valid.filter(row => (!name.includes("불꽃") || row.name.includes("불꽃")) &&
    row.monthGap <= 1 && row.days >= days / 2 &&
    row.days <= days * 2 && (!type || type.test(row.type)));
  return peers.length >= 3 ? peers : [];
}

function hourlyProfile(plan: FestivalPlan, visitors: number, weekend: boolean) {
  const hours = normalizedOperatingHours(plan.operatingHours);
  const pattern = createFestivalTimePattern(plan);
  const dwell = selectDwellProfile(plan);
  const weights = hours.map(hour => {
    const draw = plan.programs.reduce((sum, program) => {
      const strength = clamp(program.expectedDraw, 0, 100) / 100;
      if (hour === program.startHour - 1) return sum + strength * 0.5;
      if (hour >= program.startHour && hour <= program.endHour) return sum + strength;
      return sum;
    }, 0);
    return pattern.weightForHour(hour) * (1 + draw) * (weekend && hour < 17 ? 1.15 : 1);
  });
  // Normalize before allocation, including a single hour whose raw weight is below one.
  const total = weights.reduce((sum, value) => sum + value, 0);
  const arrivals = allocateHourlyArrivals(hours, weights.map(w => w / total), visitors);
  let previous = 0;
  const flow = buildVisitorFlow(arrivals, dwell, highestDrawProgramEndHour(plan)).map(row => {
    const occupancy = Math.min(previous + row.arrivals, row.occupancy);
    const departures = previous + row.arrivals - occupancy;
    previous = occupancy;
    return { ...row, occupancy, departures };
  });
  const peak = flow.reduce((best, row) => row.occupancy > best.occupancy ? row : best);
  return { visitors, flow, peak, dwell };
}

export function compareV2(snapshot: FestivalAnalysisSnapshot, rows: HistoryRow[], manualDaily?: number) {
  const { plan, datasets } = snapshot;
  const counts = calculateDayTypeCounts(plan.startDate, plan.endDate);
  const days = (Date.parse(plan.endDate) - Date.parse(plan.startDate)) / 86400000 + 1;
  if (days !== counts.totalDays || days < 1) return null;
  const manual = manualDaily !== undefined;
  const sources = manual ? [] : references(plan, rows, days);
  if (!manual && !sources.length) return null;
  const referenceDaily = sources.map(row => row.visitors / row.days);
  const baseline = manualDaily ?? median(referenceDaily);
  if (!Number.isFinite(baseline) || baseline <= 0 || baseline > 100_000_000 ||
      (manual && !Number.isInteger(baseline))) return null;

  const trends = datasets.trends;
  const interest = trends.status === "live" ? trends.value?.searchInterestScore : undefined;
  const weather = datasets.weather.status === "live" ? datasets.weather.value?.attractivenessMultiplier : undefined;
  const trendFactor = 1 + (clamp(interest ?? 50, 0, 100) - 50) / 500;
  const weatherFactor = clamp(weather ?? 1, 0.7, 1.15);
  const daily = manual ? baseline : baseline * trendFactor * weatherFactor;
  const dayFactor = days / (counts.weekdayDays + 1.25 * counts.weekendDays);
  const profiles = [
    { days: counts.weekdayDays, weekend: false, weight: 1 },
    { days: counts.weekendDays, weekend: true, weight: 1.25 },
  ].filter(day => day.days > 0).map(day => ({
    ...day,
    ...hourlyProfile(plan, Math.max(1, Math.round(daily * dayFactor * day.weight)), day.weekend),
  }));
  const total = profiles.reduce((sum, profile) => sum + profile.days * profile.visitors, 0);
  const busiest = profiles.reduce((best, p) => p.peak.occupancy > best.peak.occupancy ? p : best);
  const occupancy = busiest.flow.map(row => ({ hour: row.hour, visitors: row.occupancy }));
  const spending = datasets.spending.value;
  const unit = spending?.averageSpendPerVisitorKrw;
  const spend = unit !== undefined && Number.isFinite(unit) && unit > 0 ? total * unit : undefined;
  const budget = plan.totalBudgetMillionKrw * 1_000_000;
  const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b) / values.length : undefined;
  const appeal = datasets.tourism.status === "live"
    ? average(datasets.tourism.value?.nearbySpots.map(spot => spot.appealScore) ?? []) : undefined;
  const program = average(plan.programs.map(p => clamp(p.expectedDraw, 0, 100)));
  const access = datasets.traffic.status === "live" ? datasets.traffic.value?.riskScore : undefined;
  // Only available inputs contribute. A plan is not a measured success outcome.
  const factors = [
    { label: "관광 매력", weight: 15, value: appeal },
    { label: "검색 관심", weight: 15, value: interest },
    { label: "프로그램", weight: 10, value: program },
    { label: "교통 접근", weight: 10, value: access === undefined ? undefined : 100 - access },
    { label: "날씨", weight: 5, value: weather === undefined ? undefined : 50 + (weather - 1) * 100 },
  ].filter(f => Number.isFinite(f.value));
  const score = factors.length < 2 ? undefined : Math.round(
    factors.reduce((sum, f) => sum + f.weight * clamp(f.value!, 0, 100), 0) /
    factors.reduce((sum, f) => sum + f.weight, 0));
  const peakForecast: ForecastResult = {
    expectedVisitors: busiest.visitors, visitorsByHour: occupancy, occupancyByHour: occupancy,
    peakHour: busiest.peak.hour, successScore: score ?? 0, confidence: "low", reasons: [],
  };
  const density = (plan.venueAreaSquareMeters ?? 0) > 0 && plan.expectedCapacity > 0
    ? createSimulation(plan, peakForecast, busiest.peak.hour).maxDensityPerSqm : undefined;
  return { version: COMPARISON_VERSION, sources, baseline, manual, profiles, total, daily: total / days,
    trendFactor: manual ? 1 : trendFactor, weatherFactor: manual ? 1 : weatherFactor,
    busiest, load: concurrentLoad(plan, peakForecast), density, spend, score, factors,
    costPerEntry: budget > 0 ? budget / total : undefined,
    spendRatio: spend !== undefined && budget > 0 ? spend / budget : undefined };
}
