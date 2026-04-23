# PlayBall Infrastructure

> 고트래픽 티케팅 시스템을 위한 Cloud Native 인프라

AWS EKS + Istio Service Mesh 기반의 고가용성 Kubernetes 인프라입니다.
[my-org](https://github.com/my-org) 조직의 비공개 인프라 레포지토리들을 sanitize하여 통합한 포트폴리오용 공개 버전입니다.

**Author**: [@212clab](https://github.com/212clab)

---

## Architecture

```
                                    ┌─────────────────────────────────────────────┐
                                    │              AWS Cloud                       │
┌──────────┐    ┌──────────────┐   │  ┌─────────┐    ┌──────────────────────────┐ │
│  Users   │───>│  CloudFront  │───┼─>│   ALB   │───>│      EKS Cluster         │ │
└──────────┘    │  (CDN + TLS) │   │  └─────────┘    │  ┌──────────────────────┐ │ │
                └──────────────┘   │                 │  │ Istio IngressGateway │ │ │
                                   │                 │  └──────────┬───────────┘ │ │
                                   │                 │             │ mTLS        │ │
                                   │                 │  ┌──────────▼───────────┐ │ │
                                   │                 │  │   Application Pods   │ │ │
                                   │                 │  │  (Auth, Order, Seat) │ │ │
                                   │                 │  └──────────┬───────────┘ │ │
                                   │                 │             │             │ │
                                   │                 └─────────────┼─────────────┘ │
                                   │  ┌─────────────┐              │               │
                                   │  │     RDS     │<─────────────┤               │
                                   │  │ PostgreSQL  │              │               │
                                   │  └─────────────┘              │               │
                                   │  ┌─────────────┐              │               │
                                   │  │ ElastiCache │<─────────────┘               │
                                   │  │    Redis    │                              │
                                   │  └─────────────┘                              │
                                   └───────────────────────────────────────────────┘
```

---

## Tech Stack

| Category | Technologies |
|----------|-------------|
| **IaC** | Terraform 1.12 (모듈화, 환경별 분리) |
| **Container Orchestration** | AWS EKS 1.35, kubeadm 1.35 (홈랩) |
| **Service Mesh** | Istio 1.29.1, Kiali 2.23.0 |
| **CNI** | Cilium 1.17.3 (eBPF), Hubble |
| **CI/CD** | TeamCity (GCP), ECR, ArgoCD 2.14 (ApplicationSet, App-of-Apps) |
| **Observability** | Prometheus (kube-prometheus-stack 82.x), Grafana 8.14, Loki 6.55, Tempo 1.24, OpenTelemetry Collector 0.147 |
| **Policy Engine** | Kyverno 3.7.1 (ValidatingPolicy) |
| **Runtime Security** | Tetragon 1.3.0 (eBPF-based threat detection) |
| **Secrets Management** | External Secrets Operator 2.1 + AWS Secrets Manager |
| **Load Testing** | k6-operator 4.3, Go-based k6-controller |

---

## Repository Structure

```
playball-infra/
├── terraform/           # AWS 인프라 IaC
│   ├── environments/    # dev, staging, prod 환경별 구성
│   ├── modules/         # VPC, EKS, RDS, Bastion, WAF 등 재사용 모듈
│   ├── stacks/          # 환경별 Terraform 스택
│   └── scripts/         # 운영 스크립트
│
├── k8s-bootstrap/       # 클러스터 초기화 스크립트
│   └── environments/    # dev, staging, prod 환경별 부트스트랩
│
├── k8s-helm/            # Helm 차트 & ArgoCD 설정
│   ├── common-charts/   # 공통 차트 (apps, infra)
│   ├── dev/             # dev 환경 values
│   ├── ca-staging/      # staging 환경 values
│   └── ca-prod/         # prod 환경 values
│
└── k6-operators/        # 부하 테스트 플랫폼 (별도 EKS 클러스터)
    ├── k6-controller/   # Go 기반 웹 컨트롤러
    ├── eks/             # k6 전용 EKS 인프라
    └── k6-manifests/    # k6 테스트 매니페스트
```

---

## Key Features

### Multi-Environment GitOps
- **ArgoCD ApplicationSet**: 환경별 자동 배포
- **common-charts 패턴**: 공통 Helm 차트 + 환경별 values 오버라이드
- **App-of-Apps**: 루트 Application으로 전체 인프라 관리

### Service Mesh Security
- **Istio mTLS STRICT**: 서비스 간 암호화 통신
- **AuthorizationPolicy**: L7 접근 제어 (경로별 허용/차단 정책)
- **EnvoyFilter**: CORS 정책, Rate Limiting
- **DestinationRule/PeerAuthentication**: 트래픽 정책 세분화

### Network Observability (eBPF)
- **Cilium CNI**: eBPF 기반 고성능 네트워킹
- **Hubble**: 실시간 네트워크 플로우 가시화 (트래픽 감지/분석)
- **Tetragon**: 런타임 위협 탐지 (프로세스, 파일, 네트워크 이벤트 수집)

### Observability Stack
- **Metrics**: Prometheus + Grafana (팀별 대시보드, CloudWatch 연동)
- **Logs**: Loki + Promtail (구조화된 로그 수집)
- **Traces**: Tempo + OpenTelemetry + Kiali (분산 추적)
- **Frontend**: Grafana Faro (RUM)
- **Dashboard 관리**: Sidecar 패턴 (ConfigMap 기반 자동 프로비저닝)

### Terraform Modules
- **VPC**: Multi-AZ 네트워크 구성
- **EKS**: Karpenter Spot 기반 오토스케일링
- **RDS**: PostgreSQL 데이터베이스
- **ElastiCache**: Redis 클러스터
- **WAF**: AWS WAF 룰셋
- **CDN**: CloudFront 배포
- **Observability IRSA**: 모니터링 서비스 IAM 역할

### Load Testing Platform
- **k6-operator**: Kubernetes-native 부하 테스트
- **k6-controller**: Go 기반 웹 UI, EKS 노드 스케일링 자동화
- **Prometheus Remote Write**: 실시간 메트릭 수집

---

## Environments

| Environment | Infrastructure | Purpose |
|-------------|---------------|---------|
| **dev** | kubeadm 2-node 홈랩 | 개발/테스트, 비용 최소화 |
| **staging** | AWS EKS (Multi-AZ) | Production-like 검증 |
| **prod** | AWS EKS (Multi-AZ) | 운영 환경 |
| **k6** | AWS EKS (us-east-1) | 부하 테스트 전용, Spot 인스턴스 |

---

## License

MIT License
