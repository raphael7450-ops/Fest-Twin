import { useEffect, useMemo, useState } from "react";
import type { FestivalAnalysisSnapshot } from "../services/analysisSnapshot";
import { compareV2, concurrentLoad, type HistoryRow } from "../services/forecastV2";
import { createLogisticsMetrics } from "../services/impactMetrics";

function format(n: number | undefined, unit: string, decimals = 0) {
  return n === undefined ? "자료 부족" : n.toLocaleString("ko-KR", { maximumFractionDigits: decimals }) + unit;
}

export function ModelComparison({ snapshot }: { snapshot: FestivalAnalysisSnapshot }) {
  const { plan, forecast, metrics, datasets, simulation } = snapshot;
  const [history, setHistory] = useState<HistoryRow[]>();
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState("");
  const [retry, setRetry] = useState(0);
  const [receipt, setReceipt] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    let active = true;
    const query = new URLSearchParams({ region: plan.region, name: plan.name, startDate: plan.startDate });
    fetch("/api/regional-festivals/comparison-history?" + query, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const { records } = await response.json();
        if (!Array.isArray(records)) throw new Error();
        if (active) setHistory(records);
      })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [plan, retry]);

  const v2 = useMemo(() => compareV2(snapshot, history ?? [], manual ? Number(manual) : undefined),
    [snapshot, history, manual]);
  const current = concurrentLoad(plan, forecast);
  const legacy = createLogisticsMetrics(plan, forecast, simulation, datasets.traffic.value);
  const unit = datasets.spending.value?.averageSpendPerVisitorKrw;
  const loading = !history && !failed && !manual;
  const days = (Date.parse(plan.endDate) - Date.parse(plan.startDate)) / 86400000 + 1;
  const rows = [
    ["하루 평균 유입", format(forecast.expectedVisitors, "명"), format(v2?.daily, "명")],
    ["최대 동시 체류", format(current.peakOccupancy, "명"), format(v2?.load.peakOccupancy, "명")],
    ["정원 대비 비율", format(metrics.summary.capacityPressure.displayPercent, "%"), format(v2?.load.pressure, "%", 1)],
    ["주차 수요 / 공급", format(legacy.parkingOccupancyRate, "%"), v2 && v2.load.parkingPressure === undefined
      ? "주차면 입력 필요" : format(v2?.load.parkingPressure, "%", 1)],
    ["흥행 참고 점수", format(forecast.successScore, "점"), format(v2?.score, "점")],
    ["하루 추정 소비", format(metrics.economic.expectedLocalSpendingKrw / 10000, "만원"),
      format(v2?.spend === undefined ? undefined : v2.spend / days / 10000, "만원")],
  ];
  async function capture() {
    if (!v2 || v2.manual) return;
    setReceipt("보관 중");
    try {
      const response = await fetch("/api/forecast-archive", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          festivalId: snapshot.festivalId, plan, modelVersion: v2.version,
          forecast: { ...v2, expectedVisitors: v2.daily, measure: "cumulative_entries",
            scope: "event_total", value: v2.total, pairedValue: forecast.expectedVisitors * days },
          datasets: { pairedModel: snapshot.modelVersion, pairedAnalysis: snapshot.analysisId,
            pairedForecast: forecast, inputs: datasets },
        }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      setReceipt(result.timing === "pre_event_received" ? "행사 전 보관 완료" : "행사 시작 후 보관 · 사전 평가 제외");
    } catch { setReceipt("보관 실패"); }
  }
  return (
    <section className="panel model-comparison" aria-label="예측 모델 비교">
      <div className="panel-heading"><h2>예측 모델 비교</h2><span>v2 실험용 · 정확도 미검증</span></div>
      <p>요약과 보고서는 v1 기준입니다. v1의 하루 유입 대신 같은 예측의 동시 체류 피크를 정원과 비교하면
        {" "}<strong>{format(current.pressure, "%", 1)}</strong>입니다. 구역별 혼잡과는 별개입니다.</p>
      <div className="comparison-body">
        <table>
          <thead><tr><th scope="col">지표</th><th scope="col">v1 운영</th><th scope="col">v2 비교</th></tr></thead>
          <tbody>{rows.map(([label, a, b]) => <tr key={label}>
            <th scope="row">{label}</th><td>{a}</td><td>{loading ? "조회 중" : b}</td>
          </tr>)}</tbody>
        </table>
        <div>
          <label>가정한 하루 평균 유입 (명)
            <input type="number" min="1" max="100000000" value={manual} disabled={receipt === "보관 중"}
              placeholder="비우면 과거 개최계획 기준" onChange={e => { setManual(e.target.value); setReceipt(""); }} />
          </label>
          {failed && <button className="text-button" onClick={() => { setFailed(false); setRetry(r => r + 1); }}>과거 자료 다시 조회</button>}
          <p role="status">{loading ? "과거 개최계획 조회 중" : days > 90 ? "90일을 초과하는 일정은 비교할 수 없습니다." :
            !v2 ? manual ? "1~100,000,000 사이의 인원을 입력하세요." : failed ? "과거 자료 조회 실패" : "비교할 과거 자료가 부족합니다. 유입 인원을 직접 입력할 수 있습니다." :
            v2.manual ? "직접 입력한 가정입니다. 보고서에 반영되지 않습니다." :
            `문체부 ${v2.sources[0].sameName ? "동명" : "유사"} 행사 개최계획 ${v2.sources.length}건 기준 · 실측 아님`}</p>
          {v2 && <>
            {v2.profiles.map(p => <p key={String(p.weekend)}>{p.weekend ? "주말" : "평일"} {p.days}일 · 하루 {format(p.visitors, "명")} 유입
              <br />{p.peak.hour}시 동시 체류 {format(p.peak.occupancy, "명")}</p>)}
            <p>v2 정원·주차는 가장 붐비는 날의 동시 체류 피크 기준입니다. 예상 차량 {format(v2.load.vehicles, "대")} ·
              {" "}해당 시간 최대 격자 밀도 {format(v2.density, "명/㎡", 2)}</p>
          </>}
        </div>
      </div>
      {v2 && <details>
        <summary>v2 산식과 비교 자료</summary>
        <p>개최계획의 방문객 수를 행사 전체로 가정해 일수로 나눈 중앙값 또는 직접 입력값 {format(v2.baseline, "명")} × 관심 보정 {v2.trendFactor.toFixed(2)} × 날씨 보정 {v2.weatherFactor.toFixed(2)}. 주말 유입은 평일의 1.25배로 가정합니다.</p>
        <p>주차 수요는 피크 인원 × 18% ÷ 2.5명입니다. v1 현장 지표는 추정 주차면과 교통 보정값을 사용합니다.</p>
        <p>체류 기준: {v2.busiest.dwell.label} · {v2.busiest.dwell.averageMinutes}분. 아래 시간은 가장 붐비는 날 기준입니다.</p>
        <table>
          <thead><tr><th>시간</th><th>유입</th><th>체류</th><th>이탈</th></tr></thead>
          <tbody>{v2.busiest.flow.map(row => <tr key={row.hour}>
            <th scope="row">{row.hour >= 24 ? "익일 " : ""}{row.hour % 24}시</th>
            <td>{format(row.arrivals, "")}</td><td>{format(row.occupancy, "")}</td><td>{format(row.departures, "")}</td>
          </tr>)}</tbody>
        </table>
        <p>흥행 점수는 확률이 아닙니다. 가용 항목 가중치: {v2.factors.map(f => f.label + " " + f.weight).join(", ") || "없음"}. 2개 미만이면 계산하지 않습니다.</p>
        <p>행사 전체 누적 유입 {format(v2.total, "회")} · 방문 1회당 예산 {format(v2.costPerEntry, "원")} · 전체 추정 소비 {format(v2.spend, "원")} · 총예산 대비 {format(v2.spendRatio, "배", 2)} (수익률 아님)</p>
        <p>소비 단가 {format(unit, "원")} · {datasets.spending.value?.basisLabel ?? "근거 없음"} ·
          {datasets.spending.status === "live" ? "연동 자료" : "저장·보완 자료"} · 중복 방문 포함</p>
        <ul>{v2.sources.map(row => <li key={row.id}>{row.year}년 {row.name} · {format(row.visitors, "명")} / {row.days}일</li>)}</ul>
        {!v2.manual && <button type="button" className="secondary-button" onClick={capture}
          disabled={!!receipt && receipt !== "보관 실패"}>{receipt || "비교 예측 보관"}</button>}
      </details>}
    </section>
  );
}
