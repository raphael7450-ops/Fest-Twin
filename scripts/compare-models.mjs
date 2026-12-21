import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import { regionalFestivalDb } from "../server/db/regionalFestivalDatabase.js";
import { evaluateVisitors } from "../server/validation/visitorEvaluation.js";

const vite = await createServer({ configFile: false, server: { middlewareMode: true },
  appType: "custom", optimizeDeps: { noDiscovery: true, include: [] }, logLevel: "error" });
try {
  const { FESTIVAL_PRESETS } = await vite.ssrLoadModule("/src/data/festivalPresets.ts");
  const { sampleFestivalPlan } = await vite.ssrLoadModule("/src/data/sampleFestivalPlan.ts");
  const { createTestAnalysisSnapshot } = await vite.ssrLoadModule("/src/test/analysisSnapshotFixture.ts");
  const { createFestivalAnalysisSnapshot } = await vite.ssrLoadModule("/src/services/analysisSnapshot.ts");
  const { compareV2, concurrentLoad } = await vite.ssrLoadModule("/src/services/forecastV2.ts");
  const { datasets } = createTestAnalysisSnapshot({ statuses: { tourism: "supplemented" } });
  const scenarios = [sampleFestivalPlan, ...FESTIVAL_PRESETS.map(p => p.plan)].map(plan => {
    const snapshot = createFestivalAnalysisSnapshot({ plan, selectedHour: plan.operatingHours[0],
      datasets, now: new Date("2026-01-01T00:00:00Z") });
    const v2 = compareV2(snapshot, regionalFestivalDb.comparisonHistory(plan));
    return { name: plan.name, v1: snapshot.forecast.expectedVisitors,
      dailyPressure: snapshot.metrics.summary.capacityPressure.displayPercent,
      concurrentPressure: concurrentLoad(plan, snapshot.forecast).pressure?.toFixed(1),
      references: v2?.sources.length ?? 0, v2: v2 ? Math.round(v2.daily) : null,
      v2Peak: v2?.load.peakOccupancy ?? null };
  });
  const evidence = JSON.parse(await readFile(new URL("../data/visitor_evaluation.json", import.meta.url), "utf8"));
  const { modelComparison } = evaluateVisitors(evidence);
  console.log(JSON.stringify({ notice: "공통 샘플 입력을 사용한 산식 비교이며 실측 정확도가 아닙니다.",
    scenarios, pairedPreEventHoldouts: modelComparison, automaticPromotion: false }, null, 2));
} finally {
  await vite.close();
}
