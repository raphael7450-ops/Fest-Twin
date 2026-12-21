/**
 * 파일 : src/services/tourApiAdapter.ts
 * 내용 : 한국관광공사 TourAPI 4.0 응답 파싱, 지역별 축제 검색 및 주변 관광 자원 추출 어댑터
 * 수정 : 2026-07-24. 지역 기반 완화 검색, 콘텐츠 ID 상세 조회 및 Fallback 컨텍스트 구축
 */

import { sampleTourismContext } from "../data/sampleTourApi";
import { regionalFestivalCandidateRecords } from "../data/regionalFestivalCandidates";
import { getRepresentativeFestivalImage } from "./festivalImageProvider";
import {
  applyFestivalCorrection,
  getFestivalCorrection,
  isFestivalAvailableForPlanning,
} from "./festivalCorrections";
import type {
  FestivalPlan,
  MetricEvidenceSourceDetail,
  SimilarFestival,
  TourismContext,
  TourismSpot,
} from "../domain/types";
import { clamp } from "./forecast";

interface TourApiOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  selectedCandidate?: FestivalCandidate | null;
  today?: string;
}

export interface FestivalCoordinateMatch {
  contentId: string;
  title: string;
  address: string;
  mapX: string;
  mapY: string;
}

export interface TourApiAreaCode {
  code: string;
  name: string;
}

export interface FestivalCandidate {
  id: string;
  title: string;
  address: string;
  startDate: string;
  endDate: string;
  dateStatus?: "confirmed" | "reported" | "needs-review";
  periodLabel?: string;
  scheduleSourceUrl?: string;
  mapX?: string;
  mapY?: string;
  coordinateSource?: "tourapi" | "vworld";
  imageUrl?: string;
  organizer?: string;
  budgetMillionKrw?: number;
  visitors?: number;
  operatingTimeText?: string;
  openingHour?: number;
  closingHour?: number;
  searchScope: FestivalSearchScope;
  sourceDetails?: MetricEvidenceSourceDetail[];
}

export function sortFestivalCandidatesByDateAsc(
  candidates: FestivalCandidate[],
): FestivalCandidate[] {
  return [...candidates].sort((a, b) =>
    (a.startDate || "").localeCompare(b.startDate || ""),
  );
}

interface TourApiItem {
  dateStatus?: FestivalCandidate["dateStatus"];
  periodLabel?: string;
  scheduleSourceUrl?: string;
  code?: string | number;
  name?: string;
  contentid?: string | number;
  title?: string;
  addr1?: string;
  contenttypeid?: string | number;
  dist?: string | number;
  firstimage?: string;
  eventstartdate?: string;
  eventenddate?: string;
  overview?: string;
  playtime?: string;
  eventplace?: string;
  usetimefestival?: string;
  sponsor1?: string;
  sponsor2?: string;
  mapx?: string | number;
  mapy?: string | number;
  budgetMillionKrw?: number;
  visitors?: number;
}

interface RegionalFestivalApiRecord {
  dateStatus?: FestivalCandidate["dateStatus"];
  searchStartDate?: string;
  searchEndDate?: string;
  correction?: { sourceUrl: string };
  id: string;
  name: string;
  region: string;
  localGovernment?: string;
  venue?: string;
  startDate?: string;
  endDate?: string;
  periodLabel?: string;
  budgetMillionKrw?: number;
  visitors?: number;
  sourceName?: string;
  sourceFile?: string;
}

type TourApiOperation =
  | "area-code"
  | "festivals"
  | "keyword"
  | "detail"
  | "detail-intro"
  | "nearby";

type FestivalSearchScope = "exact-period" | "annual-region" | "regional-supplement";

type ValidFestivalItem = TourApiItem & {
  contentid: string | number;
  title: string;
  addr1: string;
};

type ValidNearbyItem = TourApiItem & {
  contentid: string | number;
  title: string;
  contenttypeid: string | number;
  dist: string | number;
};

const FESTIVAL_SEARCH_ROWS = 50;
const MAX_FESTIVAL_CANDIDATES = 100;
const MAX_FESTIVAL_CANDIDATE_DETAILS = 5;
const MAX_SIMILAR_FESTIVALS = 5;
const MAX_NEARBY_SPOTS = 6;

const SENSITIVE_QUERY_KEYS = new Set([
  "servicekey",
  "clientsecret",
  "authorization",
  "cookie",
]);

function isSecretBearingUrl(value: string) {
  try {
    const url = new URL(value, "http://localhost");
    return Array.from(url.searchParams.keys()).some((key) =>
      SENSITIVE_QUERY_KEYS.has(key.toLowerCase()),
    );
  } catch {
    return false;
  }
}

export function safeQueryFields(params: Record<string, string | number | undefined>) {
  return Object.entries(params)
    .filter(
      ([key, value]) =>
        value !== undefined &&
        !SENSITIVE_QUERY_KEYS.has(key.toLowerCase()) &&
        !(typeof value === "string" && isSecretBearingUrl(value)),
    )
    .map(([label, value]) => ({ label, value: String(value) }));
}

function formatTourApiDate(value?: string) {
  if (!value || value.length !== 8) return value ?? "-";
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

function createTourApiSourceDetail({
  sourceId,
  sourceName,
  endpoint,
  query,
  records,
  statusLabel = "실시간 조회 성공",
  note,
}: {
  sourceId: string;
  sourceName: string;
  endpoint: string;
  query: Record<string, string | number | undefined>;
  records: MetricEvidenceSourceDetail["records"];
  statusLabel?: string;
  note?: string;
}): MetricEvidenceSourceDetail {
  return {
    sourceId,
    sourceName,
    sourceType: "tourapi",
    statusLabel,
    retrievedAt: new Date().toISOString(),
    endpoint,
    query: safeQueryFields(query),
    records,
    note,
  };
}

function festivalRecordFields(item: TourApiItem) {
  return [
    { label: "contentid", value: String(item.contentid ?? "-") },
    { label: "title", value: item.title ?? "-" },
    { label: "addr1", value: item.addr1 ?? "-" },
    { label: "eventstartdate", value: formatTourApiDate(item.eventstartdate) },
    { label: "eventenddate", value: formatTourApiDate(item.eventenddate) },
    { label: "playtime", value: item.playtime ?? "-" },
    { label: "mapx/mapy", value: `${item.mapx ?? "-"}, ${item.mapy ?? "-"}` },
  ];
}

function nearbySpotRecordFields(item: TourApiItem) {
  return [
    { label: "contentid", value: String(item.contentid ?? "-") },
    { label: "title", value: item.title ?? "-" },
    { label: "addr1", value: item.addr1 ?? "-" },
    { label: "dist", value: item.dist ? `${item.dist}m` : "-" },
    { label: "mapx/mapy", value: `${item.mapx ?? "-"}, ${item.mapy ?? "-"}` },
  ];
}

function sampleSourceDetails(sourceIds: string[]) {
  return (sampleTourismContext.sourceDetails ?? []).filter((detail) =>
    sourceIds.includes(detail.sourceId),
  );
}

function createFestivalDetailSources(
  sourceIdPrefix: string,
  items: TourApiItem[],
  statuses?: boolean[],
) {
  return items.map((item, index) => {
    const succeeded = statuses?.[index] ?? true;

    return createTourApiSourceDetail({
      sourceId: `${sourceIdPrefix}-${String(item.contentid ?? index)}`,
      sourceName: "TourAPI 축제 상세 조회",
      endpoint: "/api/tour/detail",
      query: { contentId: item.contentid },
      records: [
        {
          label: String(item.title ?? item.contentid ?? "축제 상세"),
          fields: festivalRecordFields(item),
        },
      ],
      statusLabel: succeeded ? "실시간 조회 성공" : "상세 조회 실패: 검색 결과 사용",
      note: succeeded
        ? undefined
        : "상세 조회에 실패해 축제 검색 응답의 공개 필드만 후보에 사용했습니다.",
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasText(value: unknown): value is string | number {
  return (
    (typeof value === "string" && value.trim().length > 0) ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function hasFiniteNumber(value: unknown) {
  return hasText(value) && Number.isFinite(Number(value));
}

function isValidContentItem(
  item: TourApiItem,
): item is TourApiItem & { contentid: string | number; title: string } {
  return hasText(item.contentid) && typeof item.title === "string" && item.title.trim().length > 0;
}

function isValidFestivalItem(item: TourApiItem): item is ValidFestivalItem {
  return isValidContentItem(item) && typeof item.addr1 === "string" && item.addr1.trim().length > 0;
}

function isValidNearbyItem(item: TourApiItem): item is ValidNearbyItem {
  return (
    isValidContentItem(item) &&
    hasText(item.contenttypeid) &&
    hasFiniteNumber(item.dist) &&
    Number(item.dist) >= 0
  );
}

export function getRegionalFallbackNearbySpots(plan: FestivalPlan): TourismSpot[] {
  const text = `${plan.venueAddress || ""} ${plan.region || ""} ${plan.name || ""}`;
  const regionName = plan.region || "지역";

  const rawSpots = (() => {
    if (text.includes("논산")) {
      return [
        { id: "fallback-ns-1", name: "논산 탑정호 출렁다리", category: "관광지", distanceKm: 2.1, appealScore: 92 },
        { id: "fallback-ns-2", name: "관촉사 (은진미륵)", category: "문화재", distanceKm: 3.5, appealScore: 86 },
        { id: "fallback-ns-3", name: "논산시민가족공원", category: "공원", distanceKm: 0.5, appealScore: 80 },
        { id: "fallback-ns-4", name: "계백장군유적지", category: "문화재", distanceKm: 4.2, appealScore: 76 },
      ];
    }

    if (text.includes("보령")) {
      return [
        { id: "fallback-br-1", name: "대천해수욕장 머드광장", category: "관광지", distanceKm: 0.2, appealScore: 94 },
        { id: "fallback-br-2", name: "죽도 보물섬 식물원", category: "관광지", distanceKm: 3.1, appealScore: 85 },
        { id: "fallback-br-3", name: "성주산자연휴양림", category: "휴양", distanceKm: 5.4, appealScore: 78 },
        { id: "fallback-br-4", name: "보령호 수변공원", category: "공원", distanceKm: 4.0, appealScore: 74 },
      ];
    }

    if (text.includes("부산")) {
      return [
        { id: "fallback-bs-1", name: "광안리해수욕장", category: "관광지", distanceKm: 0.1, appealScore: 95 },
        { id: "fallback-bs-2", name: "광안대교 민락수변공원", category: "관광지", distanceKm: 0.8, appealScore: 88 },
        { id: "fallback-bs-3", name: "센텀시티", category: "쇼핑", distanceKm: 2.5, appealScore: 82 },
        { id: "fallback-bs-4", name: "동백섬 산책로", category: "공원", distanceKm: 3.2, appealScore: 78 },
      ];
    }

    if (text.includes("진주")) {
      return [
        { id: "fallback-jj-1", name: "진주성 촉석루", category: "문화재", distanceKm: 0.3, appealScore: 93 },
        { id: "fallback-jj-2", name: "남강 수변공원", category: "관광지", distanceKm: 0.5, appealScore: 86 },
        { id: "fallback-jj-3", name: "국립진주박물관", category: "문화", distanceKm: 0.4, appealScore: 80 },
        { id: "fallback-jj-4", name: "경상남도 수목원", category: "휴양", distanceKm: 6.1, appealScore: 75 },
      ];
    }

    if (text.includes("대전")) {
      return [
        { id: "fallback-dj-1", name: "으능정이 문화의거리", category: "문화", distanceKm: 0.4, appealScore: 90 },
        { id: "fallback-dj-2", name: "대전 중앙로 광장", category: "관광지", distanceKm: 0.2, appealScore: 85 },
        { id: "fallback-dj-3", name: "한밭수목원", category: "공원", distanceKm: 3.8, appealScore: 82 },
        { id: "fallback-dj-4", name: "보문산 사정공원", category: "휴양", distanceKm: 4.5, appealScore: 76 },
      ];
    }

    if (text.includes("세종")) {
      return [
        { id: "fallback-sj-1", name: "세종호수공원", category: "공원", distanceKm: 0.6, appealScore: 91 },
        { id: "fallback-sj-2", name: "국립세종수목원", category: "휴양", distanceKm: 1.8, appealScore: 86 },
        { id: "fallback-sj-3", name: "금강보행교 (이응다리)", category: "관광지", distanceKm: 2.2, appealScore: 80 },
        { id: "fallback-sj-4", name: "세종중앙공원", category: "공원", distanceKm: 1.1, appealScore: 76 },
      ];
    }

    if (text.includes("전주")) {
      return [
        { id: "fallback-jj2-1", name: "전주 한옥마을", category: "관광지", distanceKm: 0.3, appealScore: 94 },
        { id: "fallback-jj2-2", name: "경기전", category: "문화재", distanceKm: 0.5, appealScore: 88 },
        { id: "fallback-jj2-3", name: "전동성당", category: "문화", distanceKm: 0.6, appealScore: 82 },
        { id: "fallback-jj2-4", name: "덕진공원 연꽃지", category: "공원", distanceKm: 3.5, appealScore: 78 },
      ];
    }

    if (text.includes("화천")) {
      return [
        { id: "fallback-hc-1", name: "화천천 수변공원", category: "관광지", distanceKm: 0.1, appealScore: 90 },
        { id: "fallback-hc-2", name: "화천 감성마을", category: "문화", distanceKm: 4.2, appealScore: 82 },
        { id: "fallback-hc-3", name: "산소길 수변산책로", category: "휴양", distanceKm: 1.5, appealScore: 78 },
        { id: "fallback-hc-4", name: "파로호 안보전시관", category: "관광지", distanceKm: 6.0, appealScore: 72 },
      ];
    }

    if (text.includes("안동")) {
      return [
        { id: "fallback-ad-1", name: "안동 하회마을", category: "관광지", distanceKm: 8.5, appealScore: 95 },
        { id: "fallback-ad-2", name: "월영교 수변공원", category: "관광지", distanceKm: 1.2, appealScore: 89 },
        { id: "fallback-ad-3", name: "도산서원", category: "문화재", distanceKm: 12.0, appealScore: 82 },
        { id: "fallback-ad-4", name: "안동민속촌", category: "문화", distanceKm: 1.5, appealScore: 76 },
      ];
    }

    if (text.includes("제주")) {
      return [
        { id: "fallback-jj3-1", name: "성산일출봉", category: "관광지", distanceKm: 5.2, appealScore: 95 },
        { id: "fallback-jj3-2", name: "함덕해수욕장", category: "관광지", distanceKm: 3.8, appealScore: 89 },
        { id: "fallback-jj3-3", name: "중문관광단지", category: "관광지", distanceKm: 10.5, appealScore: 84 },
        { id: "fallback-jj3-4", name: "신창풍차해안도로", category: "관광지", distanceKm: 12.0, appealScore: 80 },
      ];
    }

    if (text.includes("수원")) {
      return [
        { id: "fallback-sw-1", name: "수원화성 방화수류정", category: "문화재", distanceKm: 0.4, appealScore: 94 },
        { id: "fallback-sw-2", name: "행궁동 행리단길", category: "문화", distanceKm: 0.6, appealScore: 88 },
        { id: "fallback-sw-3", name: "수원화성박물관", category: "문화", distanceKm: 0.8, appealScore: 80 },
        { id: "fallback-sw-4", name: "광교호수공원", category: "공원", distanceKm: 4.2, appealScore: 78 },
      ];
    }

    if (text.includes("인천")) {
      return [
        { id: "fallback-ic-1", name: "송도 센트럴파크", category: "공원", distanceKm: 0.5, appealScore: 92 },
        { id: "fallback-ic-2", name: "인천개항장 문화지구", category: "문화재", distanceKm: 2.1, appealScore: 86 },
        { id: "fallback-ic-3", name: "차이나타운 & 동화마을", category: "관광지", distanceKm: 2.5, appealScore: 82 },
        { id: "fallback-ic-4", name: "월미도 해안도로", category: "관광지", distanceKm: 4.0, appealScore: 78 },
      ];
    }

    if (text.includes("광주")) {
      return [
        { id: "fallback-gj-1", name: "5.18민주광장", category: "문화재", distanceKm: 0.3, appealScore: 90 },
        { id: "fallback-gj-2", name: "국립아시아문화전당", category: "문화", distanceKm: 0.5, appealScore: 86 },
        { id: "fallback-gj-3", name: "양림동 역사문화마을", category: "문화", distanceKm: 1.8, appealScore: 80 },
        { id: "fallback-gj-4", name: "무등산 국립공원", category: "휴양", distanceKm: 7.2, appealScore: 76 },
      ];
    }

    if (text.includes("대구")) {
      return [
        { id: "fallback-dg-1", name: "동성로 중앙로", category: "문화", distanceKm: 0.4, appealScore: 90 },
        { id: "fallback-dg-2", name: "김광석 다시그리기길", category: "문화", distanceKm: 1.5, appealScore: 85 },
        { id: "fallback-dg-3", name: "수성못 유원지", category: "공원", distanceKm: 3.8, appealScore: 82 },
        { id: "fallback-dg-4", name: "앞산전망대", category: "관광지", distanceKm: 5.1, appealScore: 78 },
      ];
    }

    if (text.includes("울산")) {
      return [
        { id: "fallback-us-1", name: "태화강 국가정원 십리대숲", category: "공원", distanceKm: 1.2, appealScore: 92 },
        { id: "fallback-us-2", name: "대왕암공원", category: "관광지", distanceKm: 6.5, appealScore: 86 },
        { id: "fallback-us-3", name: "장생포 고래문화마을", category: "관광지", distanceKm: 5.0, appealScore: 80 },
        { id: "fallback-us-4", name: "간절곶", category: "관광지", distanceKm: 15.0, appealScore: 76 },
      ];
    }

    if (text.includes("강남") || text.includes("서울")) {
      return [
        { id: "fallback-seoul-1", name: "코엑스 & 아티움", category: "관광지", distanceKm: 0.1, appealScore: 92 },
        { id: "fallback-seoul-2", name: "스타필드 코엑스몰", category: "쇼핑", distanceKm: 0.3, appealScore: 86 },
        { id: "fallback-seoul-3", name: "봉은사", category: "문화재", distanceKm: 0.8, appealScore: 78 },
        { id: "fallback-seoul-4", name: "무역센터 일대", category: "관광지", distanceKm: 0.4, appealScore: 74 },
      ];
    }

    return [
      { id: "fallback-gen-1", name: `${regionName} 중심가 & 전통시장`, category: "문화", distanceKm: 0.5, appealScore: 85 },
      { id: "fallback-gen-2", name: `${regionName} 수변공원`, category: "공원", distanceKm: 1.2, appealScore: 80 },
      { id: "fallback-gen-3", name: `${regionName} 역사문화관`, category: "문화재", distanceKm: 2.0, appealScore: 75 },
      { id: "fallback-gen-4", name: `${regionName} 시민휴양공원`, category: "휴양", distanceKm: 3.5, appealScore: 70 },
    ];
  })();

  return rawSpots.map((spot) => ({
    ...spot,
    category: spot.category.startsWith(regionName) ? spot.category : `${regionName} ${spot.category}`,
  }));
}

export function getRegionalFallbackNearbySourceDetail(plan: FestivalPlan): MetricEvidenceSourceDetail {
  const spots = getRegionalFallbackNearbySpots(plan);
  return {
    sourceId: "sample-nearby-spots",
    sourceName: "주변 주요 관광지 보강 데이터",
    sourceType: "sample",
    statusLabel: "지역 기반 주변 데이터",
    records: spots.map((spot) => ({
      label: spot.name,
      fields: [{ label: "매력도 점수", value: `${spot.appealScore}점` }],
    })),
    note: `${plan.region} 및 ${plan.venueAddress || plan.name} 주변 주요 관광 정보 기반 보강 데이터입니다.`,
  };
}

export function createFallbackTourismContext(
  plan: FestivalPlan,
  reason: string,
): TourismContext {
  const nearbySpots = getRegionalFallbackNearbySpots(plan);
  const nearbySource = getRegionalFallbackNearbySourceDetail(plan);

  return {
    ...sampleTourismContext,
    provenance: {
      ...sampleTourismContext.provenance,
      sourceStatus: "sample-fallback",
      basisText: `${plan.region} 지역 및 축제 메타데이터 기반 추정 수요 프록시와 주요 주변 관광 정보 샘플을 사용합니다.`,
      fallbackReason: reason,
      retrievedAt: new Date().toISOString(),
    },
    nearbySpots,
    sourceDetails: [
      nearbySource,
      ...(sampleTourismContext.sourceDetails ?? []).filter((s) => s.sourceId !== "sample-nearby-spots"),
    ],
  };
}

function createTourApiUrl(
  operation: TourApiOperation,
  params: Record<string, string | number | undefined>,
) {
  const url = new URL(`/api/tour/${operation}`, window.location.origin);

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== "") {
      url.searchParams.set(key, String(value));
    }
  });

  return `${url.pathname}${url.search}`;
}

function formatDateForTourApi(date: string) {
  return date.replace(/-/g, "");
}

function formatTourApiDateForInput(date: string | number | undefined) {
  const value = String(date ?? "");

  if (!/^\d{8}$/.test(value)) return "";

  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

function parseOperatingHoursFromText(value?: string) {
  if (!value) return undefined;

  const normalized = value.replace(/[：]/g, ":").replace(/\s+/g, " ").trim();
  const tokens: number[] = [];
  const regex = /(?:(오전|오후|AM|PM|am|pm)\s*)?(\d{1,2})(?::(\d{2})|시)?/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(normalized)) !== null) {
    const ampm = match[1];
    let hour = Number(match[2]);

    if (!Number.isFinite(hour) || hour < 0 || hour > 24) continue;

    if (ampm) {
      const isPm = /오후|PM|pm/i.test(ampm);
      const isAm = /오전|AM|am/i.test(ampm);
      if (isPm && hour < 12) hour += 12;
      if (isAm && hour === 12) hour = 0;
    }
    tokens.push(hour);
  }

  if (tokens.length < 2) return undefined;

  let openingHour = Math.floor(tokens[0]);
  let closingHour = Math.floor(tokens[1]);

  if (closingHour <= openingHour && closingHour >= 1 && closingHour <= 8 && openingHour >= 8) {
    closingHour += 12;
  }

  if (closingHour <= openingHour || openingHour < 6 || closingHour > 24) {
    return undefined;
  }

  return { openingHour, closingHour };
}

function parseTourApiDate(value: string | number | undefined) {
  const normalized = String(value ?? "").replace(/-/g, "");
  if (!/^\d{8}$/.test(normalized)) return undefined;

  const year = Number(normalized.slice(0, 4));
  const month = Number(normalized.slice(4, 6)) - 1;
  const day = Number(normalized.slice(6, 8));
  const timestamp = Date.UTC(year, month, day);

  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function dateOverlapDays(
  startA: string | number | undefined,
  endA: string | number | undefined,
  startB: string,
  endB: string,
) {
  const aStart = parseTourApiDate(startA);
  const aEnd = parseTourApiDate(endA);
  const bStart = parseTourApiDate(startB);
  const bEnd = parseTourApiDate(endB);

  if (aStart === undefined || aEnd === undefined || bStart === undefined || bEnd === undefined) {
    return 0;
  }

  const overlapStart = Math.max(aStart, bStart);
  const overlapEnd = Math.min(aEnd, bEnd);

  if (overlapEnd < overlapStart) return 0;

  return Math.floor((overlapEnd - overlapStart) / 86_400_000) + 1;
}

function formatLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function festivalItemEndsOnOrAfter(item: TourApiItem, minEndDate: string) {
  const endDate = formatTourApiDateForInput(item.eventenddate) || formatTourApiDateForInput(item.eventstartdate);
  return Boolean(endDate && endDate >= minEndDate);
}

function festivalItemEndsOnOrBefore(item: TourApiItem, maxEndDate: string) {
  const endDate = formatTourApiDateForInput(item.eventstartdate);
  return Boolean(endDate && endDate <= maxEndDate);
}

function candidateYearEnd(today: string) {
  return `${today.slice(0, 4)}-12-31`;
}

function sortFestivalItemsForPlan(items: TourApiItem[], plan: FestivalPlan) {
  return [...items].sort((left, right) => {
    const planSearchTitle = plan.name ? normalizeFestivalLookupTitle(plan.name) : "";
    if (planSearchTitle && planSearchTitle.length >= 2) {
      const leftTitle = normalizeFestivalLookupTitle(left.title ?? "");
      const rightTitle = normalizeFestivalLookupTitle(right.title ?? "");
      const leftMatch = leftTitle.includes(planSearchTitle) || planSearchTitle.includes(leftTitle);
      const rightMatch = rightTitle.includes(planSearchTitle) || planSearchTitle.includes(rightTitle);
      if (leftMatch && !rightMatch) return -1;
      if (!leftMatch && rightMatch) return 1;
    }

    const planStart = parseTourApiDate(plan.startDate);
    const planEnd = parseTourApiDate(plan.endDate);
    const leftStart = parseTourApiDate(left.eventstartdate);
    const rightStart = parseTourApiDate(right.eventstartdate);
    const leftStartsInside =
      planStart !== undefined &&
      planEnd !== undefined &&
      leftStart !== undefined &&
      leftStart >= planStart &&
      leftStart <= planEnd;
    const rightStartsInside =
      planStart !== undefined &&
      planEnd !== undefined &&
      rightStart !== undefined &&
      rightStart >= planStart &&
      rightStart <= planEnd;
    if (leftStartsInside && !rightStartsInside) return -1;
    if (!leftStartsInside && rightStartsInside) return 1;

    const leftVisitors = Number(left.visitors || 0);
    const rightVisitors = Number(right.visitors || 0);
    const leftTier = Math.floor(leftVisitors / 100000);
    const rightTier = Math.floor(rightVisitors / 100000);
    if (rightTier !== leftTier) return rightTier - leftTier;

    const overlapDifference =
      dateOverlapDays(right.eventstartdate, right.eventenddate, plan.startDate, plan.endDate) -
      dateOverlapDays(left.eventstartdate, left.eventenddate, plan.startDate, plan.endDate);
    if (overlapDifference !== 0) return overlapDifference;

    const lStart = leftStart ?? Number.MAX_SAFE_INTEGER;
    const rStart = rightStart ?? Number.MAX_SAFE_INTEGER;
    if (lStart !== rStart) return lStart - rStart;

    const titleDifference = String(left.title ?? "").localeCompare(String(right.title ?? ""), "ko");
    if (titleDifference !== 0) return titleDifference;

    return String(left.contentid ?? "").localeCompare(String(right.contentid ?? ""));
  });
}

const KNOWN_METRO_REGIONS: Record<string, string[]> = {
  서울: ["서울", "서울특별시", "seoul"],
  부산: ["부산", "부산광역시", "busan"],
  대구: ["대구", "대구광역시", "daegu"],
  인천: ["인천", "인천광역시", "incheon"],
  광주: ["광주", "광주광역시", "gwangju"],
  대전: ["대전", "대전광역시", "daejeon"],
  울산: ["울산", "울산광역시", "ulsan"],
  세종: ["세종", "세종특별자치시", "sejong"],
  경기: ["경기", "경기도", "gyeonggi"],
  강원: ["강원", "강원도", "강원특별자치도", "gangwon"],
  충북: ["충북", "충청북", "충청북도", "chungbuk", "chungcheongbuk"],
  충남: ["충남", "충청남", "충청남도", "chungnam", "chungcheongnam"],
  전북: ["전북", "전라북", "전라북도", "전북특별자치도", "jeonbuk", "jeollabuk"],
  전남: ["전남", "전라남", "전라남도", "jeonnam", "jeollanam"],
  경북: ["경북", "경상북", "경상북도", "gyeongbuk", "gyeongsangbuk"],
  경남: ["경남", "경상남", "gyeongnam", "gyeongsangnam"],
  제주: ["제주", "제주도", "제주특별자치도", "jeju"],
};

function canonicalRegion(value: string | undefined): string {
  if (!value) return "";
  const text = String(value).trim().replace(/^대한민국\s*|^한국\s*/, "").replace(/\s+/g, "");
  const lower = text.toLowerCase();

  for (const [canonical, aliases] of Object.entries(KNOWN_METRO_REGIONS)) {
    for (const alias of aliases) {
      if (lower === alias || lower.startsWith(alias) || text.startsWith(alias)) {
        return canonical;
      }
    }
  }

  return text.replace(/특별자치도|특별자치시|광역시|특별시|자치도|도$/g, "");
}

function regionMatches(planRegion: string, candidateRegion: string): boolean {
  if (!planRegion) return true;
  const canonPlan = canonicalRegion(planRegion);
  const canonCandidate = canonicalRegion(candidateRegion);

  if (canonPlan in KNOWN_METRO_REGIONS) {
    return canonCandidate === canonPlan;
  }

  const reqLower = String(planRegion).replace(/\s+/g, "").toLowerCase();
  const candLower = String(candidateRegion).replace(/\s+/g, "").toLowerCase();
  return candLower.includes(reqLower);
}

function createRegionalSupplementSourceDetail(items: TourApiItem[]): MetricEvidenceSourceDetail {
  return {
    sourceId: "regional-festival-candidate-supplement",
    sourceName: "지역축제 공식/표준 후보 보강 데이터",
    sourceType: "sample",
    statusLabel: "TourAPI 후보 보강",
    retrievedAt: new Date().toISOString(),
    endpoint: "regional-festival-candidates",
    records: items.map((item) => ({
      label: String(item.title ?? item.contentid ?? "지역축제 후보"),
      fields: [
        { label: "contentid", value: String(item.contentid ?? "-") },
        { label: "title", value: item.title ?? "-" },
        { label: "addr1", value: item.addr1 ?? "-" },
        { label: "eventstartdate", value: formatTourApiDate(item.eventstartdate) },
        { label: "eventenddate", value: formatTourApiDate(item.eventenddate) },
        { label: "source", value: item.overview ?? "-" },
      ],
    })),
    note:
      "TourAPI searchFestival2가 특정 지역/기간 후보를 충분히 반환하지 않는 경우 공식 지역축제 정보를 후보 탐색용으로 보강합니다.",
  };
}

function getRegionalSupplementFestivalItems(plan: FestivalPlan): TourApiItem[] {
  return regionalFestivalCandidateRecords
    .filter((record) => regionMatches(plan.region, record.region))
    .filter((record) => dateOverlapDays(record.startDate, record.endDate, plan.startDate, plan.endDate) > 0)
    .map((record) => ({
      contentid: record.id,
      title: record.title,
      addr1: record.address,
      eventstartdate: record.startDate.replace(/-/g, ""),
      eventenddate: record.endDate.replace(/-/g, ""),
      overview: `${record.sourceName} (${record.sourceUrl})`,
    }));
}

function planRangeDays(plan: FestivalPlan) {
  const start = Date.parse(`${plan.startDate}T00:00:00.000Z`);
  const end = Date.parse(`${plan.endDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.floor((end - start) / 86400000) + 1;
}

function festivalItemOverlapsPlanRange(item: TourApiItem, plan: FestivalPlan) {
  return dateOverlapDays(item.eventstartdate, item.eventenddate, plan.startDate, plan.endDate) > 0;
}

function shouldFetchRegionalSupplement(plan: FestivalPlan, festivalItems: TourApiItem[]) {
  return (
    festivalItems.length === 0 ||
    planRangeDays(plan) >= 30 ||
    !festivalItems.some((item) => festivalItemOverlapsPlanRange(item, plan))
  );
}

function normalizeFestivalTitleKey(value: string | number | undefined) {
  return String(value ?? "")
    .replace(/20\d{2}년?/g, "")
    .replace(/제\s*\d+\s*회/g, "")
    .replace(/\d+\s*회/g, "")
    .replace(/[()[\]{}·ㆍ.,/\\\-_:]/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function hasFestivalEditionNumber(value: string | number | undefined) {
  return /제\s*\d+\s*회|\d+\s*회/.test(String(value ?? ""));
}

function applyFestivalCorrectionToTourApiItem(item: TourApiItem): TourApiItem {
  const corrected = applyFestivalCorrection({
    ...item,
    region: item.addr1,
    sourceRecordYear: String(item.eventstartdate ?? item.eventenddate ?? "").slice(0, 4),
    startDate: formatTourApiDateForInput(item.eventstartdate),
    endDate: formatTourApiDateForInput(item.eventenddate),
  });
  const correction = getFestivalCorrection(corrected);

  return {
    ...item,
    ...(correction?.officialStartDate && correction?.officialEndDate ? {
      dateStatus: "confirmed" as const,
      periodLabel: `${correction.officialStartDate} ~ ${correction.officialEndDate}`,
      scheduleSourceUrl: correction.sourceUrl,
    } : {}),
    eventstartdate: corrected.startDate?.replace(/-/g, "") ?? item.eventstartdate,
    eventenddate: corrected.endDate?.replace(/-/g, "") ?? item.eventenddate,
  };
}

function laterFestivalDate(left: string | number | undefined, right: string | number | undefined) {
  const leftDate = parseTourApiDate(left);
  const rightDate = parseTourApiDate(right);
  if (leftDate === undefined) return right === undefined ? undefined : String(right);
  if (rightDate === undefined) return left === undefined ? undefined : String(left);
  return String(rightDate > leftDate ? right : left);
}

function earlierFestivalDate(left: string | number | undefined, right: string | number | undefined) {
  const leftDate = parseTourApiDate(left);
  const rightDate = parseTourApiDate(right);
  if (leftDate === undefined) return right === undefined ? undefined : String(right);
  if (rightDate === undefined) return left === undefined ? undefined : String(left);
  return String(rightDate < leftDate ? right : left);
}

function mergeDuplicateFestivalItems(items: TourApiItem[]) {
  const map = new Map<string, TourApiItem>();

  for (const item of items) {
    const titleKey = normalizeFestivalTitleKey(item.title);
    // Annual editions must not become one continuous multi-year schedule.
    const year = String(item.eventstartdate ?? "").slice(0, 4);
    const identity = titleKey && /^\d{4}$/.test(year)
      ? `${titleKey}|${year}`
      : String(item.contentid ?? titleKey);
    const key = identity;
    const existing = map.get(key);

    if (!existing) {
      map.set(key, item);
      continue;
    }

    const preferredTitle =
      hasFestivalEditionNumber(item.title) && !hasFestivalEditionNumber(existing.title)
        ? item.title
        : existing.title ?? item.title;
    const scheduleRank = (value: TourApiItem) => value.dateStatus === "confirmed" ? 2 : value.dateStatus === "needs-review" ? 0 : 1;
    const schedule = scheduleRank(item) > scheduleRank(existing) ? item : existing;

    map.set(key, {
      ...item,
      ...existing,
      contentid: existing.contentid ?? item.contentid,
      title: preferredTitle,
      addr1: existing.addr1 ?? item.addr1,
      mapx: existing.mapx ?? item.mapx,
      mapy: existing.mapy ?? item.mapy,
      firstimage: existing.firstimage ?? item.firstimage,
      eventstartdate: schedule.eventstartdate,
      eventenddate: schedule.eventenddate,
      dateStatus: schedule.dateStatus,
      periodLabel: schedule.periodLabel,
      scheduleSourceUrl: schedule.scheduleSourceUrl,
      budgetMillionKrw: item.budgetMillionKrw ?? existing.budgetMillionKrw,
      visitors: item.visitors ?? existing.visitors,
      overview: item.overview ?? existing.overview,
    });
  }

  return Array.from(map.values());
}

function buildRegionalFestivalSupplementUrl(
  plan: FestivalPlan,
  minEndDate: string,
  options: { includeKeywords?: boolean } = {},
) {
  const params = new URLSearchParams();
  params.set("region", plan.region);
  params.set("startDate", plan.startDate);
  params.set("endDate", plan.endDate);
  if (minEndDate) params.set("minEndDate", minEndDate);
  params.set("keywords", options.includeKeywords ? plan.keywords.join(",") : "");
  params.set("limit", String(MAX_FESTIVAL_CANDIDATES));
  return `/api/regional-festivals?${params.toString()}`;
}

function regionalFestivalRecordToTourApiItem(record: RegionalFestivalApiRecord): TourApiItem {
  return {
    contentid: record.id,
    title: record.name,
    addr1: [record.region, record.localGovernment, record.venue].filter(Boolean).join(" "),
    eventstartdate: (record.startDate ?? record.searchStartDate)?.replace(/-/g, ""),
    eventenddate: (record.endDate ?? record.searchEndDate)?.replace(/-/g, ""),
    dateStatus: record.dateStatus,
    periodLabel: record.periodLabel,
    scheduleSourceUrl: record.correction?.sourceUrl,
    budgetMillionKrw: record.budgetMillionKrw,
    visitors: record.visitors,
    overview: `${record.sourceName ?? "문화체육관광부_지역축제 정보"}${
      record.sourceFile ? ` (${record.sourceFile})` : ""
    }`,
  };
}

async function fetchRegionalSupplementFestivalItems(
  plan: FestivalPlan,
  fetchImpl: typeof fetch,
  minEndDate: string,
  options: { includeKeywords?: boolean } = {},
  signal?: AbortSignal,
): Promise<TourApiItem[]> {
  try {
    const records: RegionalFestivalApiRecord[] = [];
    for (let page = 0; page < 100; page += 1) {
      const url = `${buildRegionalFestivalSupplementUrl(plan, minEndDate, options)}&offset=${page * MAX_FESTIVAL_CANDIDATES}`;
      const response = await fetchImpl(url, { signal });
      if (!response.ok) throw new Error(`Regional festival DB HTTP ${response.status}`);
      const payload = (await response.json()) as { records?: RegionalFestivalApiRecord[] };
      const batch = Array.isArray(payload?.records) ? payload.records : [];
      records.push(...batch);
      if (batch.length < MAX_FESTIVAL_CANDIDATES) {
        return records.length > 0 ? records.map(regionalFestivalRecordToTourApiItem) : getRegionalSupplementFestivalItems(plan);
      }
    }
    throw new Error("Regional festival pagination did not terminate");
  } catch (error) {
    if (
      signal?.aborted ||
      (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError")
    ) {
      throw error;
    }
    throw error;
  }
}

function mergeMatchingFestivalDetail(searchItem: TourApiItem, detailItem: TourApiItem | undefined) {
  if (
    !detailItem ||
    String(detailItem.contentid ?? "") !== String(searchItem.contentid ?? "")
  ) {
    return searchItem;
  }

  return {
    ...searchItem,
    ...detailItem,
    contentid: searchItem.contentid,
  };
}

function mergeMatchingFestivalIntro(searchItem: TourApiItem, introItem: TourApiItem | undefined) {
  if (!introItem) return searchItem;

  return {
    ...searchItem,
    playtime: introItem.playtime ?? searchItem.playtime,
    eventplace: introItem.eventplace ?? searchItem.eventplace,
    usetimefestival: introItem.usetimefestival ?? searchItem.usetimefestival,
  };
}

function buildExactFestivalSearchParams(plan: FestivalPlan, areaCode: string | number) {
  return {
    numOfRows: FESTIVAL_SEARCH_ROWS,
    pageNo: 1,
    arrange: "A",
    areaCode,
    eventStartDate: formatDateForTourApi(plan.startDate),
    eventEndDate: formatDateForTourApi(plan.endDate),
  };
}

function buildAnnualFestivalSearchParams(plan: FestivalPlan, areaCode: string | number) {
  const year = plan.startDate.slice(0, 4);

  return {
    numOfRows: FESTIVAL_SEARCH_ROWS,
    pageNo: 1,
    arrange: "A",
    areaCode,
    eventStartDate: `${year}0101`,
    eventEndDate: `${year}1231`,
  };
}

function validateItem(operation: TourApiOperation, value: unknown): TourApiItem {
  if (!isRecord(value)) {
    throw new Error(`TourAPI ${operation} item shape is invalid`);
  }

  const item = value as TourApiItem;

  if (operation === "area-code") {
    if (!hasText(item.code) || !hasText(item.name)) {
      throw new Error(`TourAPI ${operation} item is missing code or name`);
    }
    return item;
  }

  if (operation === "detail-intro") {
    return item;
  }

  if (!isValidContentItem(item)) {
    throw new Error(`TourAPI ${operation} item is missing contentid or title`);
  }

  if (operation === "nearby") {
    if (!isValidNearbyItem(item)) {
      throw new Error(`TourAPI ${operation} item is missing content type or distance`);
    }
  } else if (!isValidFestivalItem(item)) {
    throw new Error(`TourAPI ${operation} item is missing an address`);
  }

  return item;
}

function normalizeItems(operation: TourApiOperation, payload: unknown): TourApiItem[] {
  if (!isRecord(payload) || !isRecord(payload.response)) {
    throw new Error(`TourAPI ${operation} response shape is invalid`);
  }

  const { header, body } = payload.response;
  if (!isRecord(header) || header.resultCode !== "0000") {
    throw new Error(`TourAPI ${operation} returned an invalid result code`);
  }
  if (!isRecord(body) || !hasFiniteNumber(body.totalCount) || Number(body.totalCount) < 0) {
    throw new Error(`TourAPI ${operation} body shape is invalid`);
  }

  const totalCount = Number(body.totalCount);
  if (totalCount === 0) {
    const emptyItemsObject =
      isRecord(body.items) &&
      (body.items.item === undefined ||
        (Array.isArray(body.items.item) && body.items.item.length === 0));
    const validEmptyItems =
      body.items === "" ||
      body.items === null ||
      body.items === undefined ||
      emptyItemsObject;
    if (!validEmptyItems) {
      throw new Error(`TourAPI ${operation} empty items shape is invalid`);
    }
    return [];
  }

  if (!isRecord(body.items)) {
    throw new Error(`TourAPI ${operation} items shape is invalid`);
  }

  const rawItems = body.items.item;
  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  if (items.length === 0 || items.some((item) => item === undefined)) {
    throw new Error(`TourAPI ${operation} items are missing`);
  }

  return items.map((item) => validateItem(operation, item));
}

async function fetchTourApiItems(
  operation: TourApiOperation,
  params: Record<string, string | number | undefined>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const response = await fetchImpl(createTourApiUrl(operation, params), { signal });

  if (!response.ok) {
    throw new Error(`TourAPI ${operation} HTTP ${response.status}`);
  }

  return normalizeItems(operation, await response.json());
}

function buildFestivalKeyword(value: string) {
  return value
    .normalize("NFKC")
    .replace(/\b20\d{2}년?\s*/gi, "")
    .replace(/제\s*\d+\s*회\s*/gi, "")
    .replace(/\d+\s*회\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeFestivalLookupTitle(value: string) {
  return buildFestivalKeyword(value)
    .replace(/[^0-9a-z가-힣]/gi, "")
    .toLowerCase();
}

function hasValidKoreanCoordinates(item: TourApiItem) {
  const longitude = Number(item.mapx);
  const latitude = Number(item.mapy);
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= 124 &&
    longitude <= 132 &&
    latitude >= 33 &&
    latitude <= 39
  );
}

async function lookupLandmark(address: string, region: string, options: TourApiOptions) {
  // For multi-site events only the first named landmark represents the venue.
  const name = address.match(/(?:^|[\s(,])([가-힣0-9A-Za-z]+(?:광장|공원|해수욕장|경기장|컨벤션센터))(?=$|[\s),·/])/)?.[1];
  if (!name || !region) return null;
  const district = address.match(/(?:^|\s)([가-힣]+[구군])(?=\s|$)/)?.[1];
  const items = await fetchTourApiItems("keyword", {
    numOfRows: 30, pageNo: 1, arrange: "A", keyword: name, contentTypeId: 12,
  }, options.fetchImpl ?? fetch, options.signal);
  if (items.length >= 30) return null;
  const matches = items.filter(item =>
    item.contentid && String(item.contenttypeid) === "12" && hasValidKoreanCoordinates(item) &&
    item.title?.replace(/\s/g, "") === name && item.addr1 && regionMatches(region, item.addr1) &&
    (!district || item.addr1.split(/\s+/).includes(district)));
  return matches.length === 1 ? matches[0] : null;
}

export async function resolveFestivalCoordinatesByKeyword(
  festival: { title: string; region: string; address?: string },
  options: TourApiOptions = {},
): Promise<FestivalCoordinateMatch | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const requestedTitle = normalizeFestivalLookupTitle(festival.title);
  const items = await fetchTourApiItems(
    "keyword",
    {
      numOfRows: 10,
      pageNo: 1,
      arrange: "A",
      keyword: buildFestivalKeyword(festival.title),
      contentTypeId: 15,
    },
    fetchImpl,
    options.signal,
  );

  const festivalMatch = items
    .filter(hasValidKoreanCoordinates)
    .filter((item) => {
      const itemTitle = normalizeFestivalLookupTitle(item.title ?? "");
      return itemTitle && requestedTitle && (
        itemTitle === requestedTitle ||
        itemTitle.includes(requestedTitle) ||
        requestedTitle.includes(itemTitle)
      );
    })
    .find((item) => regionMatches(festival.region, item.addr1 ?? ""));

  const matched = festivalMatch ?? await lookupLandmark(festival.address ?? "", festival.region, options);
  if (!matched?.contentid || !matched.title || !matched.addr1) return null;

  return {
    contentId: String(matched.contentid),
    title: matched.title,
    address: matched.addr1,
    mapX: String(matched.mapx),
    mapY: String(matched.mapy),
  };
}

function contentTypeLabel(contentTypeId: string | number) {
  const labels: Record<string, string> = {
    "12": "관광지",
    "14": "문화시설",
    "15": "축제·공연·행사",
    "28": "레포츠",
    "38": "쇼핑",
    "39": "음식점",
  };

  return labels[String(contentTypeId)] ?? "기타";
}

function distanceToKm(distance: string | number) {
  const meters = Number(distance);
  return Math.round((meters / 1000) * 10) / 10;
}

function textIncludesAnyKeyword(text: string, keywords: string[]) {
  return keywords.filter((keyword) => text.includes(keyword)).length;
}

function estimateVisitors(item: TourApiItem, nearbyCount: number) {
  const hasImageBonus = item.firstimage ? 6000 : 0;
  const hasOverviewBonus = item.overview ? 5000 : 0;
  const durationBonus =
    item.eventstartdate && item.eventenddate && item.eventstartdate !== item.eventenddate
      ? 8000
      : 3000;

  return 18000 + hasImageBonus + hasOverviewBonus + durationBonus + nearbyCount * 1200;
}

function mapNearbySpot(item: ValidNearbyItem): TourismSpot {
  const distanceKm = distanceToKm(item.dist);

  return {
    id: String(item.contentid),
    name: item.title,
    category: contentTypeLabel(item.contenttypeid),
    distanceKm,
    appealScore: Math.round(
      clamp(86 - distanceKm * 7 + (item.firstimage ? 8 : 0), 40, 95),
    ),
  };
}

function mapSimilarFestival(
  plan: FestivalPlan,
  item: ValidFestivalItem,
  nearbyCount: number,
): SimilarFestival {
  const text = `${item.title} ${item.overview ?? ""}`;
  const matchedKeywords = textIncludesAnyKeyword(text, plan.keywords);
  const themeOverlap = clamp(0.35 + matchedKeywords * 0.18, 0.35, 0.95);

  return {
    id: String(item.contentid ?? item.code ?? Math.random()),
    name: item.title ?? "축제 명칭 미상",
    region: item.addr1 ?? plan.region,
    visitors: estimateVisitors(item, nearbyCount),
    themeOverlap: Math.round(themeOverlap * 100) / 100,
  };
}

export function mapTourApiItemsToTourismContext(
  plan: FestivalPlan,
  festivalItems: TourApiItem[],
  nearbyItems: TourApiItem[],
  retrievedAt: string,
  options: {
    festivalSearchScope?: FestivalSearchScope;
    sourceDetails?: MetricEvidenceSourceDetail[];
  } = {},
): TourismContext {
  const nearbySpots = nearbyItems
    .filter(isValidNearbyItem)
    .slice(0, MAX_NEARBY_SPOTS)
    .map(mapNearbySpot);
  const similarFestivals = festivalItems
    .filter(isValidFestivalItem)
    .slice(0, MAX_SIMILAR_FESTIVALS)
    .map((item) => mapSimilarFestival(plan, item, nearbySpots.length));

  if (nearbySpots.length === 0 && similarFestivals.length === 0) {
    const fallback = createFallbackTourismContext(
      plan,
      "TourAPI 응답에 유효한 관광지와 축제 데이터가 없어 샘플 데이터를 사용합니다.",
    );
    return {
      ...fallback,
      provenance: {
        ...fallback.provenance,
        retrievedAt,
      },
    };
  }

  if (nearbySpots.length === 0 || similarFestivals.length === 0) {
    const fallbackReason =
      options.festivalSearchScope === "annual-region"
        ? "입력 기간 직접 일치 결과가 없어 같은 지역의 연간 TourAPI 축제 데이터를 참고했으며, 부족한 관광지 또는 축제 데이터는 샘플로 보완했습니다."
        : "TourAPI 응답 일부 부족";

    return {
      ...createFallbackTourismContext(
        plan,
        "TourAPI 응답에 예측에 필요한 관광지 또는 축제 데이터가 부족해 샘플을 보완했습니다.",
      ),
      provenance: {
        ...sampleTourismContext.provenance,
        sourceName: "한국관광공사 TourAPI + 샘플 보완",
        sourceStatus: "partial-fallback",
        basisText:
          "실제 TourAPI 조회 결과 일부와 샘플 공공데이터를 함께 사용하며 축제 수요는 메타데이터 기반 추정 프록시입니다.",
        fallbackText:
          "TourAPI 응답이 부족한 항목은 기존 샘플 데이터로 보완합니다.",
        fallbackReason,
        retrievedAt,
      },
      nearbySpots: nearbySpots.length > 0 ? nearbySpots : getRegionalFallbackNearbySpots(plan),
      similarFestivals:
        similarFestivals.length > 0
          ? similarFestivals
          : sampleTourismContext.similarFestivals,
      sourceDetails: [
        ...(options.sourceDetails ?? []),
        ...(nearbySpots.length === 0 ? [getRegionalFallbackNearbySourceDetail(plan)] : []),
        ...sampleSourceDetails([
          ...(similarFestivals.length === 0 ? ["sample-similar-festivals"] : []),
        ]),
      ],
    };
  }

  if (options.festivalSearchScope === "annual-region") {
    return {
      provenance: {
        sourceName: "한국관광공사 TourAPI + 기간 완화 검색",
        sourceType: "public-data",
        sourceStatus: "partial-fallback",
        basisText:
          "입력 기간 직접 일치 결과가 없어 같은 지역의 연간 TourAPI 축제 데이터를 참고하며 축제 수요는 메타데이터 기반 추정 프록시입니다.",
        fallbackText:
          "입력 기간과 직접 일치하지 않는 항목은 같은 지역의 연간 축제 데이터와 기존 샘플 데이터로 보완합니다.",
        fallbackReason:
          "입력 기간 직접 일치 결과가 없어 같은 지역의 연간 TourAPI 축제 데이터를 참고했습니다.",
        retrievedAt,
        collectedPersonalData: false,
      },
      nearbySpots,
      similarFestivals,
      sourceDetails: options.sourceDetails,
    };
  }

  return {
    provenance: {
      sourceName: "한국관광공사 TourAPI",
      sourceType: "public-data",
      sourceStatus: "live",
      basisText:
        "TourAPI 행사정보와 위치기반 관광정보를 실제 조회하며 축제 수요는 메타데이터 기반 추정 프록시로 사용합니다.",
      fallbackText:
        "호출 실패 또는 응답 부족 시 TourAPI 형태의 샘플 데이터를 사용합니다.",
      retrievedAt,
      collectedPersonalData: false,
    },
    nearbySpots,
    similarFestivals,
    sourceDetails: options.sourceDetails,
  };
}

const FALLBACK_AREA_CODES: Record<string, string> = {
  서울: "1",
  인천: "2",
  대전: "3",
  대구: "4",
  광주: "5",
  부산: "6",
  울산: "7",
  세종: "8",
  경기: "31",
  강원: "32",
  충북: "33",
  충남: "34",
  전북: "35",
  전남: "36",
  경북: "37",
  경남: "38",
  제주: "39",
};

export const DEFAULT_TOUR_API_AREA_CODES: TourApiAreaCode[] = [
  { code: "1", name: "서울" },
  { code: "2", name: "인천" },
  { code: "3", name: "대전" },
  { code: "4", name: "대구" },
  { code: "5", name: "광주" },
  { code: "6", name: "부산" },
  { code: "7", name: "울산" },
  { code: "8", name: "세종특별자치시" },
  { code: "31", name: "경기도" },
  { code: "32", name: "강원특별자치도" },
  { code: "33", name: "충청북도" },
  { code: "34", name: "충청남도" },
  { code: "35", name: "전북특별자치도" },
  { code: "36", name: "전라남도" },
  { code: "37", name: "경상북도" },
  { code: "38", name: "경상남도" },
  { code: "39", name: "제주도" },
];

async function resolveAreaCode(
  plan: FestivalPlan,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const items = await fetchTourApiItems(
    "area-code",
    { numOfRows: 50, pageNo: 1 },
    fetchImpl,
    signal,
  );

  return items.find((item) => item.name && regionMatches(plan.region, String(item.name)))?.code;
}

export async function getTourApiAreaCodes(
  options: TourApiOptions = {},
): Promise<TourApiAreaCode[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const items = await fetchTourApiItems(
    "area-code",
    { numOfRows: 50, pageNo: 1 },
    fetchImpl,
    options.signal,
  );

  return items
    .filter((item) => hasText(item.code) && hasText(item.name))
    .map((item) => ({
      code: String(item.code),
      name: String(item.name),
    }));
}

function mapFestivalCandidate(
  item: TourApiItem,
  searchScope: FestivalSearchScope,
  sourceDetails: MetricEvidenceSourceDetail[],
  excludedImageUrls?: ReadonlySet<string>,
): FestivalCandidate | undefined {
  if (!isValidContentItem(item)) return undefined;
  const operatingTimeText =
    (typeof item.playtime === "string" && item.playtime.trim().length > 0 ? item.playtime.trim() : undefined) ??
    (typeof item.usetimefestival === "string" && item.usetimefestival.trim().length > 0 ? item.usetimefestival.trim() : undefined);

  const operatingHours =
    parseOperatingHoursFromText(operatingTimeText) ??
    parseOperatingHoursFromText(typeof item.overview === "string" ? item.overview : undefined);

  const address =
    (typeof item.addr1 === "string" && item.addr1.trim().length > 0)
      ? item.addr1.trim()
      : (typeof item.overview === "string" && item.overview.trim().length > 0)
        ? item.overview.trim()
        : "주소 정보 미기재";

  const organizer =
    [item.sponsor1, item.sponsor2].filter((s) => typeof s === "string" && s.trim().length > 0).join(" / ") ||
    undefined;

  return {
    id: String(item.contentid ?? item.code ?? Math.random()),
    title: item.title ?? "축제 명칭 미상",
    address,
    startDate: item.dateStatus === "needs-review" ? "" : formatTourApiDateForInput(item.eventstartdate),
    endDate: item.dateStatus === "needs-review" ? "" : formatTourApiDateForInput(item.eventenddate),
    dateStatus: item.dateStatus,
    periodLabel: item.periodLabel,
    scheduleSourceUrl: item.scheduleSourceUrl,
    mapX: hasFiniteNumber(item.mapx) ? String(item.mapx) : undefined,
    mapY: hasFiniteNumber(item.mapy) ? String(item.mapy) : undefined,
    imageUrl: getRepresentativeFestivalImage({
      title: item.title,
      address,
      existingImageUrl: item.firstimage ?? undefined,
      candidateKey: String(item.contentid ?? item.code ?? item.title ?? ""),
      excludedImageUrls,
    }),
    organizer,
    budgetMillionKrw: hasFiniteNumber(item.budgetMillionKrw)
      ? Number(item.budgetMillionKrw)
      : undefined,
    visitors: hasFiniteNumber(item.visitors) ? Number(item.visitors) : undefined,
    operatingTimeText,
    ...operatingHours,
    searchScope,
    sourceDetails,
  };
}

function selectedCandidateToTourApiItem(candidate: FestivalCandidate): TourApiItem {
  return {
    contentid: candidate.id,
    title: candidate.title,
    addr1: candidate.address,
    eventstartdate: candidate.startDate.replace(/-/g, ""),
    eventenddate: candidate.endDate.replace(/-/g, ""),
    mapx: candidate.mapX,
    mapy: candidate.mapY,
  };
}

async function getSelectedFestivalTourismContext(
  plan: FestivalPlan,
  selectedCandidate: FestivalCandidate,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const fallbackItem = selectedCandidateToTourApiItem(selectedCandidate);
  let selectedItem = fallbackItem;
  let detailSucceeded = false;

  const isNumericContentId = /^\d+$/.test(String(selectedCandidate.id).trim());

  if (isNumericContentId) {
    try {
      const detailItems = await fetchTourApiItems(
        "detail",
        { contentId: selectedCandidate.id },
        fetchImpl,
        signal,
      );
      const detailItem = detailItems.find((item) =>
        String(item.contentid) === selectedCandidate.id && isValidFestivalItem(item),
      );
      if (!detailItem) throw new Error("선택 축제와 일치하는 유효한 상세 정보 없음");
      selectedItem = {
        ...fallbackItem,
        ...detailItem,
        contentid: selectedCandidate.id,
        title: detailItem.title ?? selectedCandidate.title,
        addr1: detailItem.addr1 ?? selectedCandidate.address,
        mapx: detailItem.mapx ?? selectedCandidate.mapX,
        mapy: detailItem.mapy ?? selectedCandidate.mapY,
      };
      detailSucceeded = true;
    } catch {
      selectedItem = fallbackItem;
    }
  }

  const nearbyQueryParams =
    selectedItem.mapx && selectedItem.mapy
      ? {
          numOfRows: 10,
          pageNo: 1,
          arrange: "E",
          mapX: selectedItem.mapx,
          mapY: selectedItem.mapy,
          radius: 5000,
        }
      : {};
  let nearbyItems: TourApiItem[] = [];
  let nearbySucceeded = false;
  if (selectedItem.mapx && selectedItem.mapy) {
    try {
      nearbyItems = await fetchTourApiItems("nearby", nearbyQueryParams, fetchImpl, signal);
      nearbySucceeded = true;
    } catch {
      nearbyItems = [];
    }
  }
  const selectedNearbyItems = nearbyItems
    .filter(isValidNearbyItem)
    .slice(0, MAX_NEARBY_SPOTS);
  const detailSource = createTourApiSourceDetail({
    sourceId: `tourapi-selected-tourism-detail-${selectedCandidate.id}`,
    sourceName: "TourAPI 선택 축제 상세 조회",
    endpoint: "/api/tour/detail",
    query: { contentId: selectedCandidate.id },
    records: [
      {
        label: selectedCandidate.title,
        fields: festivalRecordFields(selectedItem),
      },
    ],
    statusLabel: detailSucceeded
      ? "실시간 조회 성공"
      : "상세 조회 실패: 선택 후보 메타데이터 사용",
    note: detailSucceeded
      ? undefined
      : "선택 후보의 contentId, 주소, 기간, 좌표를 현재 관광 컨텍스트 기준으로 사용했습니다.",
  });
  const nearbySource = createTourApiSourceDetail({
    sourceId: "tourapi-selected-tourism-nearby",
    sourceName: "TourAPI 선택 축제 주변 관광지 조회",
    endpoint: "/api/tour/nearby",
    query: nearbyQueryParams,
    records: selectedNearbyItems.map((item) => ({
      label: String(item.title ?? item.contentid ?? "주변 관광지"),
      fields: nearbySpotRecordFields(item),
    })),
    statusLabel:
      selectedItem.mapx && selectedItem.mapy
        ? nearbySucceeded ? "실시간 조회 성공" : "조회 실패: 주변 관광지 보완 데이터 사용"
        : "조회하지 않음: 선택 축제 좌표 없음",
    note:
      selectedItem.mapx && selectedItem.mapy
        ? "선택한 TourAPI 축제 후보의 좌표를 기준으로 주변 관광지를 조회했습니다."
        : "선택 축제 후보에 좌표가 없어 주변 관광지 조회를 생략했습니다.",
  });

  const context = mapTourApiItemsToTourismContext(
    plan,
    [selectedItem],
    nearbyItems,
    new Date().toISOString(),
    {
      festivalSearchScope: selectedCandidate.searchScope,
      sourceDetails: [detailSource, nearbySource],
    },
  );
  if (!detailSucceeded) {
    context.provenance = {
      ...context.provenance,
      sourceStatus: "partial-fallback",
      sourceName: "선택 축제 메타데이터 + 관광정보 보완",
      fallbackReason: "선택 축제 상세의 실시간 확인 없이 기획 후보 메타데이터를 사용했습니다.",
    };
  }
  return context;
}

export async function getFestivalCandidates(
  plan: FestivalPlan,
  options: TourApiOptions = {},
): Promise<FestivalCandidate[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const today = options.today ?? formatLocalDate();
  const candidateMinEndDate = today;
  const candidateMaxEndDate = candidateYearEnd(today);
  let areaCode: string | number | undefined;
  try {
    areaCode = await resolveAreaCode(plan, fetchImpl, options.signal);
  } catch {
    areaCode = undefined;
  }

  let festivalSearchScope: FestivalSearchScope = "exact-period";
  let festivalQueryParams = buildExactFestivalSearchParams(plan, areaCode ?? "");
  let festivalItems: TourApiItem[] = [];
  if (areaCode) {
    try {
      festivalItems = await fetchTourApiItems(
        "festivals",
        festivalQueryParams,
        fetchImpl,
        options.signal,
      );
    } catch {
      festivalItems = [];
    }

    if (festivalItems.length === 0) {
      festivalSearchScope = "annual-region";
      festivalQueryParams = buildAnnualFestivalSearchParams(plan, areaCode);
      try {
        festivalItems = await fetchTourApiItems(
          "festivals",
          festivalQueryParams,
          fetchImpl,
          options.signal,
        );
      } catch {
        festivalItems = [];
      }
    }
  }

  const supplementalItems = await fetchRegionalSupplementFestivalItems(
        plan,
        fetchImpl,
        candidateMinEndDate,
        { includeKeywords: false },
        options.signal,
      );
  const mergedFestivalItems = mergeDuplicateFestivalItems(
    [...festivalItems, ...supplementalItems].map(applyFestivalCorrectionToTourApiItem),
  );
  const regionMatchedItems = mergedFestivalItems.filter(
    (item) =>
      (!item.addr1 || regionMatches(plan.region, item.addr1)) &&
      (!candidateMinEndDate || festivalItemEndsOnOrAfter(item, candidateMinEndDate)) &&
      festivalItemEndsOnOrBefore(item, candidateMaxEndDate) &&
      isFestivalAvailableForPlanning({
        title: item.title,
        region: item.addr1,
        sourceRecordYear: String(item.eventstartdate ?? item.eventenddate ?? "").slice(0, 4),
        startDate: formatTourApiDateForInput(item.eventstartdate),
        endDate: formatTourApiDateForInput(item.eventenddate),
      }),
  );

  const overlappingItems = regionMatchedItems.filter((item) =>
    festivalItemOverlapsPlanRange(item, plan),
  );

  const candidatePool = overlappingItems;
  const candidateItems = sortFestivalItemsForPlan(
    candidatePool,
    plan,
  );
  const detailCandidateItems = candidateItems.slice(0, MAX_FESTIVAL_CANDIDATE_DETAILS);
  const detailLookups = await Promise.all(
    detailCandidateItems.map((item) => {
      const isNumericContentId =
        typeof item.contentid === "number" ||
        (typeof item.contentid === "string" && /^\d+$/.test(item.contentid.trim()));

      if (!isNumericContentId) {
        return Promise.resolve({
          item,
          succeeded: true,
        });
      }

      return Promise.allSettled([
        fetchTourApiItems(
          "detail",
          { contentId: item.contentid },
          fetchImpl,
          options.signal,
        ),
        fetchTourApiItems(
          "detail-intro",
          { contentId: item.contentid, contentTypeId: 15 },
          fetchImpl,
          options.signal,
        ),
      ]).then(([detailResult, introResult]) => {
        const detailItem = detailResult.status === "fulfilled" ? detailResult.value[0] : undefined;
        const introItem = introResult.status === "fulfilled" ? introResult.value[0] : undefined;

        return {
          item: applyFestivalCorrectionToTourApiItem(mergeMatchingFestivalIntro(mergeMatchingFestivalDetail(item, detailItem), introItem)),
          succeeded: detailResult.status === "fulfilled" || introResult.status === "fulfilled",
        };
      });
    }),
  );
  const detailItems = [
    ...detailLookups.map((lookup) => lookup.item),
    ...candidateItems.slice(MAX_FESTIVAL_CANDIDATE_DETAILS),
  ];

  const searchSourceDetail = createTourApiSourceDetail({
    sourceId: "tourapi-festival-candidates",
    sourceName: "TourAPI 축제 정보 조회",
    endpoint: "/api/tour/festivals",
    query: festivalQueryParams,
    records: candidateItems.map((item) => ({
      label: String(item.title ?? item.contentid ?? "축제 정보"),
      fields: festivalRecordFields(item),
    })),
  });
  const detailSourceDetails = createFestivalDetailSources(
    "tourapi-festival-candidate-detail",
    detailLookups.map((lookup) => lookup.item),
    detailLookups.map((lookup) => lookup.succeeded),
  );
  const supplementSourceDetails =
    supplementalItems.length > 0
      ? [createRegionalSupplementSourceDetail(supplementalItems)]
      : [];
  const sourceDetails = [searchSourceDetail, ...supplementSourceDetails, ...detailSourceDetails];

  const supplementalContentIds = new Set(supplementalItems.map((item) => String(item.contentid ?? "")));
  const supplementalTitleKeys = new Set(
    supplementalItems.map((item) => normalizeFestivalTitleKey(item.title)),
  );

  const usedFallbackImageUrls = new Set<string>();

  return detailItems
    .map((item) => {
      const candidate = mapFestivalCandidate(
        item,
        supplementalContentIds.has(String(item.contentid ?? "")) ||
          supplementalTitleKeys.has(normalizeFestivalTitleKey(item.title))
          ? "regional-supplement"
          : festivalSearchScope,
        sourceDetails,
        usedFallbackImageUrls,
      );

      if (!item.firstimage && candidate?.imageUrl) {
        usedFallbackImageUrls.add(candidate.imageUrl);
      }

      return candidate;
    })
    .filter((item): item is FestivalCandidate => Boolean(item))
    .sort((a, b) => (a.startDate || "").localeCompare(b.startDate || ""));
}

export async function getTourismContext(
  plan: FestivalPlan,
  options: TourApiOptions = {},
): Promise<TourismContext> {
  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    if (options.selectedCandidate) {
      return await getSelectedFestivalTourismContext(
        plan,
        options.selectedCandidate,
        fetchImpl,
        options.signal,
      );
    }

    const areaCode = await resolveAreaCode(plan, fetchImpl, options.signal);

    if (!areaCode) {
      return createFallbackTourismContext(
        plan,
        "TourAPI 지역 코드 매핑에 실패해 샘플 데이터를 사용합니다.",
      );
    }

    let festivalSearchScope: FestivalSearchScope = "exact-period";
    let festivalQueryParams = buildExactFestivalSearchParams(plan, areaCode);
    let festivalItems = await fetchTourApiItems(
      "festivals",
      festivalQueryParams,
      fetchImpl,
      options.signal,
    );

    if (festivalItems.length === 0) {
      festivalSearchScope = "annual-region";
      festivalQueryParams = buildAnnualFestivalSearchParams(plan, areaCode);
      festivalItems = await fetchTourApiItems(
        "festivals",
        festivalQueryParams,
        fetchImpl,
        options.signal,
      );
    }

    const usedFestivalItems = festivalItems.slice(0, MAX_SIMILAR_FESTIVALS);
    const detailItems = await Promise.all(
      usedFestivalItems.map((item) =>
        fetchTourApiItems(
          "detail",
          {
            contentId: item.contentid,
          },
          fetchImpl,
          options.signal,
        ).then((items) => mergeMatchingFestivalDetail(item, items[0])),
      ),
    );
    const firstLocatedItem = detailItems.find((item) => item.mapx && item.mapy);
    const nearbyQueryParams = firstLocatedItem
      ? {
          numOfRows: 10,
          pageNo: 1,
          arrange: "E",
          mapX: firstLocatedItem.mapx,
          mapY: firstLocatedItem.mapy,
          radius: 5000,
        }
      : {};
    const nearbyItems = firstLocatedItem
      ? await fetchTourApiItems(
          "nearby",
          nearbyQueryParams,
          fetchImpl,
          options.signal,
        )
      : [];
    const festivalDetailSource = createTourApiSourceDetail({
      sourceId: "tourapi-tourism-festivals",
      sourceName: "TourAPI 축제 정보 조회",
      endpoint: "/api/tour/festivals",
      query: festivalQueryParams,
      records: usedFestivalItems.map((item) => ({
        label: String(item.title ?? item.contentid ?? "축제 정보"),
        fields: festivalRecordFields(item),
      })),
    });
    const festivalDetailSources = createFestivalDetailSources(
      "tourapi-tourism-detail",
      detailItems,
    );
    const usedNearbyItems = nearbyItems
      .filter(isValidNearbyItem)
      .slice(0, MAX_NEARBY_SPOTS);
    const nearbyLocationSource = createTourApiSourceDetail({
      sourceId: "tourapi-tourism-nearby",
      sourceName: "TourAPI 주변 관광지 조회",
      endpoint: "/api/tour/nearby",
      query: nearbyQueryParams,
      records: usedNearbyItems.map((item) => ({
        label: String(item.title ?? item.contentid ?? "주변 관광지"),
        fields: nearbySpotRecordFields(item),
      })),
      statusLabel: firstLocatedItem
        ? undefined
        : "조회하지 않음: 축제 좌표 없음",
      note: firstLocatedItem
        ? undefined
        : "축제 상세 응답에 좌표가 없어 주변 관광지 조회를 요청하지 않았습니다.",
    });

    return mapTourApiItemsToTourismContext(
      plan,
      detailItems,
      nearbyItems,
      new Date().toISOString(),
      {
        festivalSearchScope,
        sourceDetails: [
          festivalDetailSource,
          ...festivalDetailSources,
          nearbyLocationSource,
        ],
      },
    );
  } catch (error) {
    if (
      options.signal?.aborted ||
      (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError")
    ) {
      throw error;
    }
    return createFallbackTourismContext(
      plan,
      "TourAPI 호출 실패로 샘플 데이터를 사용합니다.",
    );
  }
}
