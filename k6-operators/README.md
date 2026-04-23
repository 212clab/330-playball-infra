# k6 Distributed Load Testing on EKS

k6-operator를 활용한 분산 부하 테스트 인프라

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                         AWS Cloud                           │
│  ┌───────────────────────────────────────────────────────┐  │
│  │                    VPC (10.100.0.0/16)                │  │
│  │                                                       │  │
│  │  ┌─────────────┐              ┌─────────────────────┐ │  │
│  │  │ Public      │              │ Private Subnets     │ │  │
│  │  │ Subnets     │              │                     │ │  │
│  │  │             │    NAT       │  ┌───────────────┐  │ │  │
│  │  │  ┌─────┐   ├──────────────►│  │  EKS Cluster  │  │ │  │
│  │  │  │ IGW │    │   Gateway    │  │               │  │ │  │
│  │  │  └──┬──┘    │              │  │ ┌───────────┐ │  │ │  │
│  │  │     │       │              │  │ │k6-operator│ │  │ │  │
│  │  └─────┼───────┘              │  │ └─────┬─────┘ │  │ │  │
│  │        │                      │  │       │       │  │ │  │
│  │        ▼                      │  │ ┌─────▼─────┐ │  │ │  │
│  │    Internet                   │  │ │ k6 Pods   │ │  │ │  │
│  │                               │  │ │ (Runners) │ │  │ │  │
│  │                               │  │ └───────────┘ │  │ │  │
│  │                               │  └───────────────┘  │ │  │
│  │                               └─────────────────────┘ │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    ┌─────────────────┐
                    │  Target Server  │
                    │  (SUT)          │
                    └─────────────────┘
```

## Prerequisites

- AWS CLI (프로파일 설정 완료)
- Terraform >= 1.5.0
- kubectl
- helm 3.x

---

## Quick Start (전체 설정 순서)

### Step 1: Terraform으로 인프라 생성

```bash
cd eks/terraform

# config.yaml 설정 (config.yaml.example 참고)
cp config.yaml.example config.yaml
vi config.yaml

# Terraform 실행
terraform init
terraform plan
terraform apply
```

**생성되는 리소스:**
- VPC, Subnets, NAT Gateway
- EKS Cluster + Node Group (Spot)
- Route53 Hosted Zone
- ACM 와일드카드 인증서
- GitHub Actions OIDC Role

### Step 2: 도메인 네임서버 설정

Terraform 완료 후 출력되는 네임서버를 도메인 등록기관에 설정:

```bash
terraform output route53_name_servers
```

1. 도메인 등록기관 로그인 (Porkbun, GoDaddy 등)
2. Nameservers → Custom 선택
3. 출력된 4개 네임서버 입력
4. 저장 (전파까지 수 분 ~ 수 시간)

### Step 3: kubectl 설정

```bash
# Terraform output에서 명령어 확인
terraform output configure_kubectl

# 출력된 명령어 실행
```

### Step 4: Bootstrap으로 K8s 컴포넌트 설치

```bash
cd ../bootstrap

# 환경변수 설정
export AWS_PROFILE=ktcloud-loadtest

# 전체 설치 (ALB Ingress 제외)
make install-all-no-ingress

# 또는 ALB Ingress 포함 전체 설치
make install-all
```

**설치 순서:**
| 순서 | 컴포넌트 | 설명 |
|-----|---------|------|
| 1 | AWS Load Balancer Controller | ALB Ingress 지원 |
| 2 | External-DNS | Route53 자동 DNS 등록 |
| 3 | ArgoCD | GitOps CD |
| 4 | Prometheus + Grafana | 메트릭 수집/시각화 |
| 5 | k6-operator | k6 CRD 컨트롤러 |
| 6 | k6-controller | k6 Web UI |
| 7 | ALB Ingress | HTTPS 인그레스 (선택) |

### Step 5: k6 테스트 실행

```bash
# 테스트 리소스 생성
kubectl apply -f k6-manifests/

# 테스트 상태 확인
kubectl get testrun -n k6-tests -w
kubectl get pods -n k6-tests -w

# 로그 확인
kubectl logs -n k6-tests -l k6_cr=sample-distributed-test -f
```

---

## 접속 URL

### ALB Ingress 설정 후
| 서비스 | URL |
|-------|-----|
| k6 Dashboard | https://k6.{your-domain} |
| Grafana | https://grafana.{your-domain} |
| ArgoCD | https://argocd.{your-domain} |

### Port Forwarding (로컬 접근)
```bash
cd bootstrap

# Grafana (http://localhost:3000)
make port-forward-grafana

# ArgoCD (https://localhost:8080)
make port-forward-argocd

# k6 Dashboard (http://localhost:8081)
make port-forward-k6
```

---

## Configuration (config.yaml)

| 카테고리 | 항목 | 설명 |
|---------|------|------|
| **AWS** | region | AWS 리전 |
| | profile | AWS CLI 프로파일 |
| **DNS** | domain | Route53 도메인 |
| **VPC** | cidr | VPC CIDR 대역 |
| | availability_zones | 가용 영역 (2개 권장) |
| **EKS** | cluster_version | K8s 버전 |
| | public_access | API 퍼블릭 접근 여부 |
| **노드** | instance_types | 인스턴스 타입 |
| | desired_size | 기본 노드 수 |
| | use_spot | Spot 인스턴스 사용 (비용 70% 절감) |

> 상세 설정은 `eks/terraform/config.yaml.example` 참고

---

## Directory Structure

```
.
├── eks/
│   ├── terraform/            # EKS 인프라 Terraform
│   │   ├── config.yaml       # 설정 파일
│   │   ├── main.tf           # 모듈 호출
│   │   ├── modules/
│   │   │   ├── vpc/          # VPC, Subnets, NAT
│   │   │   ├── eks/          # EKS Cluster, Node Group
│   │   │   ├── route53-acm/  # Route53 + ACM 인증서
│   │   │   └── github-oidc/  # GitHub Actions OIDC
│   │   └── outputs.tf
│   └── helm/                 # Helm charts
│       ├── alb-ingress/      # ALB Ingress 설정
│       ├── argocd-apps/      # ArgoCD Application 정의
│       ├── k6-controller/    # k6 Web UI
│       ├── prometheus-stack/ # Prometheus + Grafana
│       └── values/           # Helm values
├── k6-controller/            # Go 웹 앱 (k6 UI)
│   ├── handlers/             # HTTP 핸들러
│   ├── services/             # K8s, AWS 서비스
│   ├── static/               # 프론트엔드
│   └── templates/            # HTML 템플릿
├── bootstrap/
│   ├── Makefile              # 설치 명령어
│   └── scripts/              # 설치 스크립트
├── k6-manifests/             # k6 테스트 매니페스트
└── README.md
```

---

## Cost Optimization

| Resource | Cost Saving |
|----------|-------------|
| **Spot Instances** | 기본 활성화 (70% 절감) |
| **us-east-1 Region** | 가장 저렴한 리전 |
| **Single NAT Gateway** | Multi-AZ 대비 절감 |
| **Minimal Logging** | CloudWatch 비용 절감 |

**테스트 완료 후 반드시 정리:**
```bash
# K8s 리소스 삭제
cd bootstrap
make uninstall-all

# 인프라 삭제
cd ../terraform
terraform destroy
```

---

## Cleanup

```bash
# 1. k6 테스트 리소스 삭제
kubectl delete testrun --all -n k6-tests
kubectl delete ns k6-tests

# 2. Bootstrap 컴포넌트 삭제
cd bootstrap
make uninstall-all

# 3. Terraform 인프라 삭제
cd ../eks/terraform
terraform destroy
```
