# k6-controller

k6 부하 테스트를 위한 커스텀 대시보드

---

## 1. 로컬 모드 (단일 VU 테스트)

API 동작 확인용. k6를 로컬에서 직접 실행.

```bash
# 의존성 설치
go mod tidy

# k6 설치
brew install k6

# 디렉터리 이동
cd k6-controller
# 실행
make local

# 접속
open http://localhost:6060
```

| 항목 | 값 |
|-----|-----|
| VU | 설정 가능 (단일 머신) |
| Duration | 설정 가능 |
| OAuth | 비활성화 |
| AWS/K8s | 불필요 |

---

## 2. K8s 모드 (분산 부하 테스트)

EKS 클러스터에서 k6-operator를 통해 대규모 부하 테스트.

### 빌드 & 배포

```bash
# GitHub Actions 자동 빌드 (main push 시)
# 또는 수동:
make docker-build
docker push ghcr.io/my-org/k6-controller:latest
```

### ArgoCD 배포

```bash
# App of Apps가 자동 배포
# helm/argocd-apps/templates/k6-controller.yaml
```

| 항목 | 값 |
|-----|-----|
| VU | 1,000 ~ 50,000+ (선택) |
| Duration | 사용자 설정 |
| OAuth | Google OAuth |
| 노드 스케일링 | 자동 (EKS API) |

---

## 환경변수

| 변수 | 설명 | 기본값 |
|-----|------|--------|
| `LOCAL_MODE` | 로컬 모드 활성화 | `false` |
| `PORT` | 서버 포트 | `8080` |
| `DEFAULT_ENVIRONMENT` | UI 기본 대상 환경 | `staging` |
| `TARGET_URL` | 테스트 대상 API | `https://api.staging.example.com` |
| `TARGET_URL_DEV` | 개발 API 대상 | `https://api.dev.dev.example.com` |
| `TARGET_URL_STAGING` | 스테이징 API 대상 | `https://api.staging.example.com` |
| `SWAGGER_URL_DEV` | 개발 Swagger 링크 | `https://swagger.dev.dev.example.com/swagger-ui/index.html` |
| `SWAGGER_URL_STAGING` | 스테이징 Swagger 링크 | `https://swagger.staging.example.com/swagger-ui/index.html` |
| `TARGET_GRAFANA_URL_DEV` | 개발 서비스 Grafana 링크 | `https://grafana.dev.example.com` |
| `TARGET_GRAFANA_URL_STAGING` | 스테이징 서비스 Grafana 링크 | `https://grafana.staging.example.com` |
| `K6_GRAFANA_URL` | k6 전용 Grafana 링크 | `https://grafana.help.example.com` |
| `EKS_CLUSTER_NAME` | EKS 클러스터 이름 | `k6-loadtest-eks` |
| `EKS_NODE_GROUP_NAME` | 노드 그룹 이름 | `k6-loadtest-k6-ng` |
| `K6_NAMESPACE` | k6 TestRun 네임스페이스 | `k6-tests` |
| `PROMETHEUS_URL` | Prometheus 주소 | `http://prom-prometheus.monitoring:9090` |
| `K6_PROMETHEUS_RW_SERVER_URL_DEV` | dev 메트릭 remote write 주소 | `https://prometheus.dev.example.com/api/v1/write` |
| `K6_PROMETHEUS_RW_SERVER_URL_STAGING` | staging 메트릭 remote write 주소 | `https://prometheus.staging.example.com/api/v1/write` |
| `K6_PROMETHEUS_RW_SERVER_URL` | 공통 remote write 주소(우선 적용) | - |
| `GOOGLE_CLIENT_ID` | OAuth Client ID | - |
| `GOOGLE_CLIENT_SECRET` | OAuth Client Secret | - |
| `ALLOWED_EMAILS` | 허용 이메일 (쉼표 구분) | - |

## API Endpoints

| Method | Path | 설명 |
|--------|------|------|
| GET | `/` | 대시보드 UI |
| GET | `/api/services` | 서비스 목록 |
| GET | `/api/instances` | EC2 인스턴스 타입 |
| POST | `/api/calculate` | VU → 노드 계산 |
| GET | `/api/nodes` | 노드 상태 |
| POST | `/api/scale` | 노드 스케일링 |
| POST | `/api/testrun` | 테스트 실행 |
| GET | `/ws` | 실시간 로그 (WebSocket) |

## 디렉토리 구조

```
k6-controller/
├── main.go              # 엔트리포인트
├── handlers/            # HTTP 핸들러
├── services/            # AWS, K8s, Prometheus 클라이언트
├── schemas/             # 서비스별 스키마 정의
├── scripts/             # k6 스크립트 템플릿
├── templates/           # HTML 템플릿
├── Dockerfile
└── Makefile
```
