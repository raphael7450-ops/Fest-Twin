// @vitest-environment node
import { expect, it } from "vitest";
import { RegionalFestivalDatabase } from "./regionalFestivalDatabase.js";

it("excludes future years, ambiguous schedules, duplicates and unrelated regions", () => {
  const db = new RegionalFestivalDatabase();
  const record = { id: "one", year: 2025, region: "강원특별자치도", name: "제3회 여름축제",
    sourceName: "문화체육관광부_지역축제 정보", visitors: 300, startDate: "2025-07-12", endDate: "2025-07-14" };
  db.records = [record, { ...record, year: 2026 }, { ...record, region: "서울" },
    { ...record, dateStatus: "needs-review" }, { ...record, visitors: 0 }];
  const input = { region: "강원", name: "2026 여름축제", startDate: "2026-07-01" };
  expect(db.comparisonHistory(input)).toMatchObject([{ id: "one", sameName: true, days: 3 }]);
  db.records.push({ ...record, id: "duplicate" });
  expect(db.comparisonHistory(input)).toEqual([]);
});
