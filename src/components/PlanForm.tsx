import type { DwellProfile, FestivalPlan } from "../domain/types";
import type { TourApiAreaCode } from "../services/tourApiAdapter";
import { updatePlanDates, updatePlanRegion } from "../services/festivalSelection";
import { VenueAreaReference } from "./VenueAreaReference";

interface PlanFormProps {
  plan: FestivalPlan;
  onPlanChange: (plan: FestivalPlan) => void;
  areaCodes: TourApiAreaCode[];
  isAreaLoading: boolean;
  isCandidateLoading: boolean;
  candidateCount: number;
  selectedCandidateTitle?: string;
  onOpenCandidates: () => void;
  onOpenOverview?: () => void;
  needsArea?: boolean;
  invalidDates?: boolean;
  dwellProfile: DwellProfile;
}

export function PlanForm({
  plan,
  onPlanChange,
  areaCodes,
  isAreaLoading,
  isCandidateLoading,
  candidateCount,
  selectedCandidateTitle,
  onOpenCandidates,
  onOpenOverview,
  needsArea,
  invalidDates,
  dwellProfile,
}: PlanFormProps) {
  const regionOptions = areaCodes.some((area) => area.name === plan.region)
    ? areaCodes
    : [{ code: "selected-current-region", name: plan.region }, ...areaCodes];

  const candidateStatus = isCandidateLoading
    ? "TourAPI 후보 조회 중"
    : candidateCount > 0
      ? `TourAPI 후보 ${candidateCount}건`
      : "조회된 후보 없음";

  const hasOverrides =
    plan.averageDwellMinutes !== undefined ||
    plan.parkingCapacityVehicles !== undefined ||
    plan.restroomFixtureCount !== undefined;

  return (
    <section className="panel planning-form">
      <div className="panel-heading">
        <h2>축제 기획안 입력</h2>
        <span>지역 우선 조회</span>
      </div>

      <div className="form-grid">
        <label>
          개최 지역
          {regionOptions.length > 0 ? (
            <select
              value={plan.region}
              onChange={(event) =>
                onPlanChange(updatePlanRegion(plan, event.target.value))
              }
            >
              {regionOptions.map((area) => (
                <option key={area.code} value={area.name}>
                  {area.name}
                </option>
              ))}
            </select>
          ) : (
            <input
              value={plan.region}
              onChange={(event) =>
                onPlanChange(updatePlanRegion(plan, event.target.value))
              }
            />
          )}
        </label>

        <label>
          시작일
          <input
            type="date"
            value={plan.startDate}
            onChange={(event) =>
              onPlanChange(updatePlanDates(plan, event.target.value, plan.endDate))
            }
          />
        </label>

        <label>
          종료일
          <input
            type="date"
            value={plan.endDate}
            min={plan.startDate}
            onChange={(event) =>
              onPlanChange(updatePlanDates(plan, plan.startDate, event.target.value))
            }
          />
        </label>

        <div className="candidate-lookup-card">
          <span>{isAreaLoading ? "지역 코드 조회 중" : candidateStatus}</span>
          <strong>{selectedCandidateTitle ?? "선택된 후보 없음"}</strong>
          <button className="secondary-button" type="button" onClick={onOpenCandidates} disabled={invalidDates}>
            TourAPI 후보 보기
          </button>
        </div>
        {selectedCandidateTitle && <p className="planning-note">수용 정원과 예산은 기존 입력값입니다. 선택한 축제의 운영 계획과 일치하는지 확인하세요.</p>}

        <label>
          신규/선택 축제명
          <input
            value={plan.name}
            onChange={(event) => onPlanChange({ ...plan, name: event.target.value })}
          />
        </label>

        <label>
          행사장 주소
          <input
            value={plan.venueAddress}
            onChange={(event) =>
              onPlanChange({
                ...plan,
                venueAddress: event.target.value,
                venueAreaSquareMeters: undefined,
                venueAreaProvenance: undefined,
              })
            }
          />
        </label>

        <VenueAreaReference plan={plan} onPlanChange={onPlanChange} />

        {selectedCandidateTitle && (
          <div className="candidate-confirmation-card">
            <strong role="status">{needsArea ? "행사장 면적을 입력하세요." : "행사장 면적을 확인하세요."}</strong>
            <span>
              {plan.venueAreaSquareMeters
                ? `${plan.venueAreaSquareMeters.toLocaleString("ko-KR")}m² 기준으로 분석합니다.`
                : "면적이 없으면 행사 운영 면적을 입력해야 혼잡도와 안전 지표가 안정적으로 계산됩니다."}
            </span>
          </div>
        )}

        <label>
          총 예산(백만원)
          <input
            min="1"
            type="number"
            value={plan.totalBudgetMillionKrw}
            onChange={(event) =>
              onPlanChange({
                ...plan,
                totalBudgetMillionKrw: Number(event.target.value),
              })
            }
          />
        </label>

        <label>
          행사장 동시 수용 정원 (통제 구역)
          <input
            min="1"
            type="number"
            value={plan.expectedCapacity}
            onChange={(event) =>
              onPlanChange({ ...plan, expectedCapacity: Number(event.target.value) })
            }
          />
          <small style={{ fontSize: "0.75rem", color: "var(--text-secondary, #64748b)", display: "block", marginTop: "2px" }}>
            행사장 펜스 통제 구역 내 안전 정원 (광역 인파 대비 현장 관리 규모)
          </small>
        </label>
      </div>

      <details className="planning-options">
        <summary>체류·시설 가정</summary>
      <div className="form-grid">
        <div style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <span>체류 프로필:</span>
          <strong>{dwellProfile.label}</strong>
          <span style={{ fontSize: "0.85em", color: "var(--text-secondary, #888)" }}>
            ({dwellProfile.sourceName})
          </span>
          {hasOverrides && (
            <button
              type="button"
              className="secondary-button"
              aria-label="자동값 복원"
              onClick={() =>
                onPlanChange({
                  ...plan,
                  averageDwellMinutes: undefined,
                  parkingCapacityVehicles: undefined,
                  restroomFixtureCount: undefined,
                })
              }
            >
              자동값 복원
            </button>
          )}
        </div>

        <label htmlFor="plan-dwell-minutes">
          평균 체류시간 (분)
          <input
            id="plan-dwell-minutes"
            type="number"
            min={30}
            max={720}
            step={30}
            value={plan.averageDwellMinutes ?? ""}
            placeholder={String(dwellProfile.averageMinutes)}
            onChange={(event) => {
              const raw = event.target.value;
              onPlanChange({
                ...plan,
                averageDwellMinutes: raw === "" ? undefined : Number(raw),
              });
            }}
          />
        </label>

        <label htmlFor="plan-parking-capacity">
          주차 수용 차량 수
          <input
            id="plan-parking-capacity"
            type="number"
            min={1}
            step={1}
            value={plan.parkingCapacityVehicles ?? ""}
            placeholder="미입력 시 기획 입력 필요"
            onChange={(event) => {
              const raw = event.target.value;
              onPlanChange({
                ...plan,
                parkingCapacityVehicles: raw === "" ? undefined : Number(raw),
              });
            }}
          />
        </label>

        <label htmlFor="plan-restroom-count">
          화장실 변기 수
          <input
            id="plan-restroom-count"
            type="number"
            min={1}
            step={1}
            value={plan.restroomFixtureCount ?? ""}
            placeholder="미입력 시 기획 입력 필요"
            onChange={(event) => {
              const raw = event.target.value;
              onPlanChange({
                ...plan,
                restroomFixtureCount: raw === "" ? undefined : Number(raw),
              });
            }}
          />
        </label>
      </div>
      </details>
      {onOpenOverview && (
        <div className="analysis-submit">
          <button className="secondary-button" type="button" disabled={needsArea || invalidDates} onClick={onOpenOverview}>
            분석 시작
          </button>
        </div>
      )}
    </section>
  );
}
