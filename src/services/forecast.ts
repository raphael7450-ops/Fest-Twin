import type {
  DayTypeCounts,
  DemandBackdataContext,
  FestivalPlan,
  ForecastResult,
  RiskLevel,
  TourismContext,
  TrendContext,
} from "../domain/types";
import { buildVisitorFlow, selectDwellProfile } from "./visitorOccupancy";

export function calculateDayTypeCounts(
  startDateStr?: string,
  endDateStr?: string,
): DayTypeCounts {
  if (!startDateStr || !endDateStr) {
    return { totalDays: 3, weekdayDays: 2, weekendDays: 1 };
  }

  try {
    const cleanStart = startDateStr.replace(/-/g, "").trim();
    const cleanEnd = endDateStr.replace(/-/g, "").trim();

    if (cleanStart.length < 8 || cleanEnd.length < 8) {
      return { totalDays: 3, weekdayDays: 2, weekendDays: 1 };
    }

    const startYear = parseInt(cleanStart.substring(0, 4), 10);
    const startMonth = parseInt(cleanStart.substring(4, 6), 10) - 1;
    const startDay = parseInt(cleanStart.substring(6, 8), 10);

    const endYear = parseInt(cleanEnd.substring(0, 4), 10);
    const endMonth = parseInt(cleanEnd.substring(4, 6), 10) - 1;
    const endDay = parseInt(cleanEnd.substring(6, 8), 10);

    const curr = new Date(startYear, startMonth, startDay);
    const end = new Date(endYear, endMonth, endDay);

    if (isNaN(curr.getTime()) || isNaN(end.getTime()) || curr > end) {
      return { totalDays: 3, weekdayDays: 2, weekendDays: 1 };
    }

    let weekdayDays = 0;
    let weekendDays = 0;
    let iterations = 0;

    while (curr <= end && iterations < 90) {
      const dayOfWeek = curr.getDay();
      if (dayOfWeek === 0 || dayOfWeek === 6) {
        weekendDays += 1;
      } else {
        weekdayDays += 1;
      }
      curr.setDate(curr.getDate() + 1);
      iterations += 1;
    }

    const totalDays = weekdayDays + weekendDays;
    return totalDays > 0
      ? { totalDays, weekdayDays, weekendDays }
      : { totalDays: 3, weekdayDays: 2, weekendDays: 1 };
  } catch {
    return { totalDays: 3, weekdayDays: 2, weekendDays: 1 };
  }
}

export function clamp(value: number, min: number, max: number) {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : safeMin;
  const orderedMin = Math.min(safeMin, safeMax);
  const orderedMax = Math.max(safeMin, safeMax);
  const safeValue = Number.isFinite(value) ? value : orderedMin;
  return Math.min(Math.max(safeValue, orderedMin), orderedMax);
}

function average(values: number[]) {
  const finiteValues = values.filter((value) => Number.isFinite(value));
  return finiteValues.length === 0
    ? 0
    : finiteValues.reduce((sum, value) => sum + value, 0) / finiteValues.length;
}

function positiveNumber(value: number, fallback: number) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function normalizedOperatingHours(hours: number[]) {
  const normalized = Array.from(
    new Set(
      hours
        .filter((hour) => Number.isFinite(hour))
        .map((hour) => Math.round(clamp(hour, 0, 24))),
    ),
  ).sort((a, b) => a - b);

  return normalized.length > 0 ? normalized : [18];
}

function operatingHourFlowMultiplier(hour: number, operatingHours: number[]) {
  const firstHour = operatingHours[0] ?? hour;
  const lastHour = operatingHours[operatingHours.length - 1] ?? hour;
  const progress = clamp((hour - firstHour) / Math.max(lastHour - firstHour, 1), 0, 1);
  const arrivalRamp = 0.86 + progress * 0.26;
  const lunchDwell = hour >= 12 && hour <= 13 ? 1.03 : 1;
  const eveningDwell = hour >= 17 && hour <= 19 ? 1.04 : 1;
  const hourTexture = 1 + ((((hour * 37) % 7) - 3) * 0.012);

  return clamp(arrivalRamp * lunchDwell * eveningDwell * hourTexture, 0.82, 1.16);
}

function confidenceFromEvidence(
  tourism: TourismContext,
  trends: TrendContext,
): RiskLevel {
  const tourismCount = tourism.nearbySpots.length;
  const trendCount = trends.signals.length;
  const reliableProvenance =
    tourism.provenance.sourceStatus === "live" &&
    trends.provenance.sourceType !== "trend-sample" &&
    trends.provenance.sourceStatus !== "sample-fallback" &&
    trends.provenance.sourceStatus !== "partial-fallback";

  if (tourismCount >= 3 && trendCount >= 4 && reliableProvenance) return "high";
  if (tourismCount >= 2 && trendCount >= 2) return "medium";
  return "low";
}

function weightedDemandBackdataAverage(demandBackdata?: DemandBackdataContext) {
  const festivals =
    demandBackdata?.similarFestivalBaselines.filter((festival) => festival.visitors) ?? [];
  const totalWeight = festivals.reduce((sum, festival) => sum + festival.similarityScore, 0);

  if (festivals.length === 0 || totalWeight === 0) return 0;

  return festivals.reduce(
    (sum, festival) => sum + (festival.visitors ?? 0) * festival.similarityScore,
    0,
  ) / totalWeight;
}

function similarDemandFromTourism(tourism: TourismContext) {
  return average(
    tourism.similarFestivals.map(
      (festival) => festival.visitors * festival.themeOverlap,
    ),
  );
}

function searchTrendMultiplier(trends: TrendContext, socialInterest: number) {
  const searchInterestScore = trends.searchInterestScore ?? socialInterest;
  const trendAcceleration = trends.trendAcceleration ?? 0;
  const interestCorrection = clamp(((searchInterestScore - 50) / 100) * 0.18, -0.08, 0.18);
  const accelerationCorrection = clamp((trendAcceleration / 100) * 0.12, -0.05, 0.12);

  return 1 + interestCorrection + accelerationCorrection;
}

function normalizeText(value: string) {
  return value.replace(/\s+/g, "").toLowerCase();
}

function hasAny(text: string, keywords: string[]) {
  return keywords.some((keyword) => text.includes(normalizeText(keyword)));
}

export function createFestivalTimePattern(plan: FestivalPlan, demandBackdata?: DemandBackdataContext) {
  const bestBackdata = demandBackdata?.similarFestivalBaselines[0];
  const evidenceText = normalizeText(
    `${bestBackdata?.type ?? ""} ${bestBackdata?.periodLabel ?? ""} ${bestBackdata?.name ?? ""} ${plan.name} ${plan.keywords.join(" ")}`,
  );

  if (
    hasAny(evidenceText, [
      "카운트다운",
      "countdown",
      "새해",
      "연말",
      "타종",
      "제야",
      "해맞이",
      "midnight",
      "newyear",
    ])
  ) {
    return {
      label: bestBackdata?.type ?? "야간 카운트다운형",
      sourceLabel: bestBackdata
        ? `${bestBackdata.sourceName} ${bestBackdata.type}`
        : "축제명 키워드",
      weightForHour: (hour: number) => {
        if (hour === 24 || hour === 0) return 2.2;
        if (hour === 23) return 1.55;
        if (hour === 22) return 1.28;
        if (hour >= 18 && hour <= 21) return 1.08;
        return 0.78;
      },
    };
  }

  if (
    hasAny(evidenceText, [
      "먹거리",
      "음식",
      "푸드",
      "미식",
      "커피",
      "맥주",
      "와인",
      "수산물",
      "축산물",
      "농산물",
      "한우",
      "김치",
      "막걸리",
      "초콜릿",
      "빵",
      "디저트",
      "해산물",
      "굴",
      "전어",
      "사과",
      "배",
      "감",
      "곶감",
      "딸기",
      "유자",
      "마늘",
      "인삼",
      "산나물",
    ])
  ) {
    return {
      label: bestBackdata?.type ?? "먹거리·특산물형",
      sourceLabel: bestBackdata
        ? `${bestBackdata.sourceName} ${bestBackdata.type}`
        : "축제명 키워드",
      weightForHour: (hour: number) => {
        if (hour >= 12 && hour <= 13) return 1.35;
        if (hour >= 18 && hour <= 19) return 1.35;
        if (hour >= 14 && hour <= 16) return 0.95;
        return 1.0;
      },
    };
  }

  if (
    hasAny(evidenceText, [
      "야간",
      "밤",
      "빛",
      "라이트",
      "미디어",
      "조명",
      "드론",
      "불꽃",
      "야시",
      "달빛",
      "별빛",
      "야행",
      "야경",
      "나이트",
      "일루미네이션",
    ])
  ) {
    return {
      label: bestBackdata?.type ?? "야간 미디어·경관형",
      sourceLabel: bestBackdata
        ? `${bestBackdata.sourceName} ${bestBackdata.type}`
        : "축제명 키워드",
      weightForHour: (hour: number) => {
        if (hour === 20) return 1.45;
        if (hour >= 19 && hour <= 21) return 1.3;
        if (hour >= 17 && hour <= 18) return 1.1;
        if (hour <= 16) return 0.7;
        return 0.9;
      },
    };
  }

  const firstHour = plan.operatingHours[0] ?? 10;
  const isNightPlan = firstHour >= 16;

  if (isNightPlan) {
    return {
      label: bestBackdata?.type ?? "야간 대표 축제형",
      sourceLabel: bestBackdata ? `${bestBackdata.sourceName} ${bestBackdata.type}` : "운영시간표",
      weightForHour: (hour: number) => {
        if (hour === 20) return 1.4;
        if (hour >= 19 && hour <= 21) return 1.25;
        return 0.9;
      },
    };
  }

  return {
    label: bestBackdata?.type ?? "주간 대표 축제형",
    sourceLabel: bestBackdata ? `${bestBackdata.sourceName} ${bestBackdata.type}` : "운영시간표",
    weightForHour: (hour: number) => {
      if (hour >= 14 && hour <= 15) return 1.42;
      if (hour >= 13 && hour <= 16) return 1.25;
      if (hour >= 11 && hour <= 12) return 1.05;
      if (hour >= 17 && hour <= 18) return 0.8;
      return 0.65;
    },
  };
}

export function allocateHourlyArrivals(
  operatingHours: number[],
  hourWeights: number[],
  expectedVisitors: number,
) {
  const totalWeight = Math.max(hourWeights.reduce((sum, weight) => sum + weight, 0), 1);
  const allocations = operatingHours.map((hour, index) => ({
    hour,
    weight: hourWeights[index] ?? 0,
    visitors: Math.floor((expectedVisitors * (hourWeights[index] ?? 0)) / totalWeight),
  }));
  const allocatedVisitors = allocations.reduce((sum, allocation) => sum + allocation.visitors, 0);
  const residualVisitors = Math.max(0, expectedVisitors - allocatedVisitors);
  const priority = [...allocations].sort(
    (left, right) => right.weight - left.weight || left.hour - right.hour,
  );

  for (let index = 0; index < residualVisitors; index += 1) {
    const allocation = priority[index % priority.length];
    if (allocation) allocation.visitors += 1;
  }

  return allocations.map(({ hour, visitors }) => ({ hour, visitors }));
}

export function highestDrawProgramEndHour(plan: FestivalPlan) {
  const anchorProgram = plan.programs.reduce<FestivalPlan["programs"][number] | undefined>(
    (highestDrawProgram, program) => {
      if (!highestDrawProgram) return program;
      if (program.expectedDraw > highestDrawProgram.expectedDraw) return program;
      if (
        program.expectedDraw === highestDrawProgram.expectedDraw &&
        program.endHour > highestDrawProgram.endHour
      ) {
        return program;
      }
      return highestDrawProgram;
    },
    undefined,
  );

  return anchorProgram?.endHour;
}

function visitorSeries(
  flow: ReturnType<typeof buildVisitorFlow>,
  measure: "arrivals" | "occupancy" | "departures" | "cumulativeArrivals",
) {
  return flow.map((point) => ({ hour: point.hour, visitors: point[measure] }));
}

import type { WeatherContext } from "./weatherAdapter";

export function createForecast(
  plan: FestivalPlan,
  tourism: TourismContext,
  trends: TrendContext,
  demandBackdata?: DemandBackdataContext,
  weather?: WeatherContext,
): ForecastResult {
  const safeExpectedCapacity = positiveNumber(plan.expectedCapacity, 5000);
  const safeBudgetMillionKrw = Math.max(Number.isFinite(plan.totalBudgetMillionKrw) ? plan.totalBudgetMillionKrw : 0, 0);
  const operatingHours = normalizedOperatingHours(plan.operatingHours);
  const regionalAttractiveness = average(
    tourism.nearbySpots.map((spot) => spot.appealScore),
  );
  const demandBackdataBaseline = weightedDemandBackdataAverage(demandBackdata);
  const similarDemand =
    demandBackdataBaseline > 0 ? demandBackdataBaseline : similarDemandFromTourism(tourism);
  const socialInterest = average(
    trends.signals.map((signal) => signal.interestScore),
  );
  const trendMultiplier = searchTrendMultiplier(trends, socialInterest);
  const rawProgramScore = average(
    plan.programs.map((program) => program.expectedDraw),
  );
  const programScore = clamp(
    rawProgramScore > 100 ? Math.round(rawProgramScore / 500) : rawProgramScore,
    0,
    100,
  );
  const budgetScale = clamp(safeBudgetMillionKrw / 700, 0.75, 1.35);
  const entranceFactor = plan.facilities.filter((item) => item.type === "entrance")
    .length >= 2
    ? 1.08
    : 0.92;
  const timePattern = createFestivalTimePattern(plan, demandBackdata);
  const weatherMultiplier = weather?.attractivenessMultiplier ?? 1.0;
  const baseDemand =
    (similarDemand * 0.52 + safeExpectedCapacity * 0.28 + regionalAttractiveness * 180) *
    (0.75 + socialInterest / 300) *
    trendMultiplier *
    weatherMultiplier *
    (0.8 + programScore / 400) *
    budgetScale *
    entranceFactor;
  const regionalPotentialDemand = Math.round(
    similarDemand > 0 ? similarDemand : Math.max(baseDemand, safeExpectedCapacity),
  );
  const expectedVisitors = Math.round(
    clamp(baseDemand, 5000, Math.max(5000, safeExpectedCapacity * 1.45)),
  );
  const hourWeights = operatingHours.map((hour) => {
    const programDraw = plan.programs
      .filter((program) => hour >= program.startHour && hour <= program.endHour)
      .reduce(
        (sum, program) => sum + (Number.isFinite(program.expectedDraw) ? program.expectedDraw : 0),
        0,
      );
    const typePatternBoost = timePattern.weightForHour(hour);
    const flowMultiplier = operatingHourFlowMultiplier(hour, operatingHours);

    return Math.max(0.7, 0.8 + programDraw / 180) * typePatternBoost * flowMultiplier;
  });
  const dwellProfile = selectDwellProfile(plan, demandBackdata);
  const anchorEndHour = highestDrawProgramEndHour(plan);
  const arrivalsByHour = allocateHourlyArrivals(operatingHours, hourWeights, expectedVisitors);
  const flow = buildVisitorFlow(arrivalsByHour, dwellProfile, anchorEndHour);
  const occupancyByHour = visitorSeries(flow, "occupancy");
  const departuresByHour = visitorSeries(flow, "departures");
  const cumulativeArrivalsByHour = visitorSeries(flow, "cumulativeArrivals");
  const visitorsByHour = occupancyByHour;
  const peak = occupancyByHour.reduce((max, item) =>
    item.visitors > max.visitors ? item : max,
  );
  const successScore = Math.round(
    clamp(
      regionalAttractiveness * 0.28 +
        socialInterest * 0.3 +
        programScore * 0.28 +
        Math.min(similarDemand / 900, 100) * 0.14,
      0,
      100,
    ),
  );

  const dayTypeCounts = calculateDayTypeCounts(plan.startDate, plan.endDate);
  const { totalDays, weekdayDays, weekendDays } = dayTypeCounts;

  let weekdayRatio = 0.8;
  let weekendRatio = 1.4;

  if (totalDays > 0) {
    if (weekendDays === 0) {
      weekdayRatio = 1.0;
      weekendRatio = 1.35;
    } else if (weekdayDays === 0) {
      weekdayRatio = 0.8;
      weekendRatio = 1.0;
    } else {
      weekdayRatio = 0.8;
      weekendRatio = (totalDays - weekdayDays * weekdayRatio) / weekendDays;
      weekendRatio = clamp(weekendRatio, 1.15, 1.65);
    }
  }

  const weekdayHourWeights = operatingHours.map((hour, index) => {
    const baseWeight = hourWeights[index] ?? 1.0;
    // 평일: 주간 시간대(10~16시) 유입 완만, 퇴근 직후(17~20시) 유입 급증
    if (hour < 16) {
      return baseWeight * 0.62;
    } else if (hour >= 17 && hour <= 20) {
      return baseWeight * 1.48;
    }
    return baseWeight * 1.05;
  });

  const weekendHourWeights = operatingHours.map((hour, index) => {
    const baseWeight = hourWeights[index] ?? 1.0;
    // 주말: 축제 시작(10~12시)부터 가족/나들이객 높은 유입 지속, 오후(13~18시) 전일 고른 유입 유지
    if (hour <= 12) {
      return baseWeight * 1.38;
    } else if (hour >= 13 && hour <= 17) {
      return baseWeight * 1.28;
    }
    return baseWeight * 1.12;
  });

  const weekdayExpectedVisitors = Math.round(expectedVisitors * weekdayRatio);
  const weekdayArrivalsByHour = allocateHourlyArrivals(
    operatingHours,
    weekdayHourWeights,
    weekdayExpectedVisitors,
  );
  const weekdayFlow = buildVisitorFlow(weekdayArrivalsByHour, dwellProfile, anchorEndHour);
  const weekdayOccupancyByHour = visitorSeries(weekdayFlow, "occupancy");
  const weekdayDeparturesByHour = visitorSeries(weekdayFlow, "departures");
  const weekdayCumulativeArrivalsByHour = visitorSeries(weekdayFlow, "cumulativeArrivals");
  const weekdayPeak = weekdayOccupancyByHour.reduce((max, item) =>
    item.visitors > max.visitors ? item : max,
  );

  const weekendExpectedVisitors = Math.round(expectedVisitors * weekendRatio);
  const weekendArrivalsByHour = allocateHourlyArrivals(
    operatingHours,
    weekendHourWeights,
    weekendExpectedVisitors,
  );
  const weekendFlow = buildVisitorFlow(weekendArrivalsByHour, dwellProfile, anchorEndHour);
  const weekendOccupancyByHour = visitorSeries(weekendFlow, "occupancy");
  const weekendDeparturesByHour = visitorSeries(weekendFlow, "departures");
  const weekendCumulativeArrivalsByHour = visitorSeries(weekendFlow, "cumulativeArrivals");
  const weekendPeak = weekendOccupancyByHour.reduce((max, item) =>
    item.visitors > max.visitors ? item : max,
  );

  const dayTypeProfiles = {
    summary: {
      dayType: "summary" as const,
      label: "전체 평균",
      expectedDailyVisitors: expectedVisitors,
      peakHour: peak.hour,
      peakVisitors: peak.visitors,
      visitorsByHour,
      arrivalsByHour,
      occupancyByHour,
      departuresByHour,
      cumulativeArrivalsByHour,
      dwellProfile,
      dayRatio: 1.0,
    },
    weekday: {
      dayType: "weekday" as const,
      label: "평일 평균",
      expectedDailyVisitors: weekdayExpectedVisitors,
      peakHour: weekdayPeak.hour,
      peakVisitors: weekdayPeak.visitors,
      visitorsByHour: weekdayOccupancyByHour,
      arrivalsByHour: weekdayArrivalsByHour,
      occupancyByHour: weekdayOccupancyByHour,
      departuresByHour: weekdayDeparturesByHour,
      cumulativeArrivalsByHour: weekdayCumulativeArrivalsByHour,
      dwellProfile,
      dayRatio: Number(weekdayRatio.toFixed(2)),
    },
    weekend: {
      dayType: "weekend" as const,
      label: "주말 피크",
      expectedDailyVisitors: weekendExpectedVisitors,
      peakHour: weekendPeak.hour,
      peakVisitors: weekendPeak.visitors,
      visitorsByHour: weekendOccupancyByHour,
      arrivalsByHour: weekendArrivalsByHour,
      occupancyByHour: weekendOccupancyByHour,
      departuresByHour: weekendDeparturesByHour,
      cumulativeArrivalsByHour: weekendCumulativeArrivalsByHour,
      dwellProfile,
      dayRatio: Number(weekendRatio.toFixed(2)),
    },
  };

  return {
    expectedVisitors,
    regionalPotentialDemand,
    visitorsByHour,
    arrivalsByHour,
    occupancyByHour,
    departuresByHour,
    cumulativeArrivalsByHour,
    dwellProfile,
    peakHour: peak.hour,
    successScore,
    confidence: confidenceFromEvidence(tourism, trends),
    dayTypeProfiles,
    dayTypeCounts,
    reasons: [
      {
        label: "Naver DataLab 검색량 보정",
        impact: Math.round((trendMultiplier - 1) * 100),
        description:
          "기간별 검색량 평균과 최근 상승률을 제한된 계수로 반영해 사전 관심도 급등 또는 둔화를 보정합니다.",
      },
      {
        label: "TourAPI 주변 관광 매력도",
        impact: Math.round(regionalAttractiveness),
        description: "주변 관광지 흡인력을 수요 예측 근거로 반영했습니다.",
      },
      {
        label:
          demandBackdataBaseline > 0
            ? "지역축제 방문객 기준선"
            : "유사 축제 추정 수요 프록시",
        impact: Math.round(similarDemand),
        description:
          demandBackdataBaseline > 0
            ? "문화체육관광부 지역축제 정보의 방문객, 예산, 유형 유사도를 수요 기준선으로 반영했습니다."
            : tourism.provenance.sourceStatus === "live"
            ? "TourAPI 행사 메타데이터로 산정한 추정 프록시이며 실제 방문객 집계값은 아닙니다."
            : "샘플 축제 메타데이터로 산정한 추정 프록시이며 실제 방문객 집계값은 아닙니다.",
      },
      {
        label:
          trends.provenance.sourceType === "trend-sample"
            ? "샘플 트렌드 관심도 프록시"
            : "트렌드 관심도 프록시",
        impact: Math.round(socialInterest),
        description:
          trends.provenance.sourceType === "trend-sample"
            ? "사전 정의한 비개인 샘플 관심도이며 실시간 소셜 트렌드는 아닙니다."
            : "비개인 키워드 관심도 프록시를 수요 보정에 반영했습니다.",
      },
      {
        label: "프로그램 매력도",
        impact: Math.round(programScore),
        description: "프로그램 집객력을 시간대별 방문객 분포에 반영했습니다.",
      },
      {
        label: "축제 유형별 시간대 패턴",
        impact: Math.round((Math.max(...hourWeights) / average(hourWeights) - 1) * 100),
        description:
          `${timePattern.sourceLabel} 기준의 ${timePattern.label} 시간대 분포를 적용했습니다. ` +
          "실측 시간대 방문객 집계가 아닌 사전 시뮬레이션 분포입니다.",
      },
      ...(weather
        ? [
            {
              label: "기상청 기후·예보 보정",
              impact: Math.round((weatherMultiplier - 1) * 100),
              description: `${weather.provenance.sourceType === "kma-forecast" ? "기상청 실시간 예보" : "동계/하계 평년 기후 샘플"} (${weather.weather.conditionText}, 기온 ${weather.weather.temperatureCelsius}°C, 강수확률 ${weather.weather.precipitationProbabilityPercent}%)를 수요 보정에 반영했습니다.`,
            },
          ]
        : []),
    ],
  };
}
