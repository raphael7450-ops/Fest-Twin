# Fest-Twin 배포 및 CI/CD 파이프라인 가이드

## 1. 개발 및 검증

Node.js 20 이상에서 `npm ci`, `npm test`, `npm run build` 순으로 확인한다.
`npm run validate:visitors`는 집계 방식과 범위, 사전 예측 기록이 확인된 자료만 비교한다.
취소 행사는 방문객 0명으로 평가하지 않는다. 증거 부족은 정확도 0%가 아니다.

## 2. 운영 서버 배포

- 대상: cwuser 계정, 기본 주소 192.168.55.223, 포트 18080. 기존 운영 서버 갱신 전용이다.
- SSH 키 인증과 검증된 known_hosts 항목이 필요하다. 비밀번호는 명령행이나 저장소에 넣지 않는다.
- 서버의 ~/.config/fest-twin/runtime.env와 forecast-archive.key를 보존한다. 지도 키를 별도로 지정하려면 같은 경로의 vworld.key를 사용한다. 지도 키는 브라우저에 공개되므로 등록 도메인을 제한한다.
- `npm run deploy:remote`는 작업 폴더가 아닌 HEAD의 파일을 전송한다. 배포 후 `npm run deploy:check`로 공개 주소를 확인한다.
- 이미지 빌드 후 컨테이너 교체 중 잠시 접속이 중단된다. 시나리오 파일은 교체 직전에 별도 백업하고 예측 기록과 인증 파일은 기존 경로에 유지한다.
- 새 컨테이너 시작이나 내부 점검 실패 시 직전 컨테이너로 복구한다. 실패한 버전의 디렉터리와 로그를 확인한 후 새 수정 커밋으로 재시도한다.

## 3. GitHub Actions

main 푸시와 PR에서 테스트와 빌드를 수행한다. 자동 배포는 기본적으로 비활성화한다.
SSH와 공개 주소에 모두 연결 가능한 실행 환경에서만 REMOTE_HOST, SSH_PRIVATE_KEY, SSH_KNOWN_HOSTS 시크릿을 등록하고 저장소 변수 FEST_TWIN_DEPLOY_ENABLED를 true로 지정한다.
사설망에 연결할 수 없는 GitHub 호스팅 러너에서는 수동 배포를 사용한다. CI 빌드의 VWORLD_API_KEY와 서버 지도 키는 동일하게 관리한다.
