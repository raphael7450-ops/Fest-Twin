/**
 * 파일 : server/regionalFestivalRouter.js
 * 내용 : 문화체육관광부 지역축제 정보 DB 조회 API 라우터
 */

import express from "express";
import { regionalFestivalDb } from "./db/regionalFestivalDatabase.js";

function parseKeywords(value) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function sanitizeRecord(record) {
  return {
    id: record.id,
    year: record.year,
    name: record.name,
    region: record.region,
    localGovernment: record.localGovernment,
    type: record.type,
    venue: record.venue,
    startDate: record.startDate,
    endDate: record.endDate,
    periodLabel: record.periodLabel,
    sourcePeriodLabel: record.sourcePeriodLabel,
    dateStatus: record.dateStatus,
    searchStartDate: record.searchStartDate,
    searchEndDate: record.searchEndDate,
    correction: record.correction,
    budgetMillionKrw: record.budgetMillionKrw,
    visitors: record.visitors,
    domesticVisitors: record.domesticVisitors,
    foreignVisitors: record.foreignVisitors,
    sourceName: record.sourceName,
    sourceFile: record.sourceFile,
    matchScore: Math.round(record.matchScore ?? 0),
  };
}

export function createRegionalFestivalRouter(options = {}) {
  const router = express.Router();
  const db = options.db ?? regionalFestivalDb;

  router.get("/comparison-history", (request, response) => {
    const { name, region, startDate } = request.query;
    if (![name, region].every(value => typeof value === "string" && value.trim() && value.length <= 200) ||
        typeof startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
        !Number.isFinite(Date.parse(startDate)) || new Date(startDate).toISOString().slice(0, 10) !== startDate) {
      return response.status(400).json({ error: "INVALID_COMPARISON_QUERY" });
    }
    response.json({ records: db.comparisonHistory({ name, region, startDate }) });
  });

  router.get("/", (request, response) => {
    const query = request.query.q || request.query.query;
    const records = db.searchFestivals({
      query,
      region: request.query.region,
      year: request.query.year,
      startDate: request.query.startDate,
      endDate: request.query.endDate,
      minEndDate: request.query.minEndDate,
      keywords: parseKeywords(request.query.keywords),
      limit: request.query.limit,
      offset: request.query.offset,
    }).map(sanitizeRecord);

    response.json({
      count: records.length,
      summary: db.getSummary(),
      records,
    });
  });

  return router;
}
