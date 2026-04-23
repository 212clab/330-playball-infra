# Bootstrap Scripts

k6 부하 테스트 인프라를 한 번에 설치하는 스크립트입니다.

## 설치 순서

`make install-all` 실행 시 아래 순서로 설치됩니다:

| 순서 | 컴포넌트 | Namespace | 설명 |
|-----|---------|-----------|------|
| 1 | AWS Load Balancer Controller | kube-system | ALB/NLB Ingress 지원 |
| 2 | External-DNS | external-dns | Route53 자동 DNS 등록 |
| 3 | ArgoCD | argocd | GitOps CD |
| 4 | Prometheus + Grafana | monitoring | 메트릭 수집/시각화 |
| 5 | k6-operator | k6-operator-system | k6 TestRun CRD 컨트롤러 |
| 6 | k6-controller | k6-system | k6 Web UI 대시보드 |
| 7 | ALB Ingress | istio-system | HTTPS 인그레스 (선택) |

## Prerequisites

- kubectl (EKS 클러스터 접근 가능)
- helm 3.x
- aws cli (프로파일 설정 완료)

## Quick Start

```bash
cd bootstrap

# 환경변수 설정
export AWS_PROFILE=ktcloud-loadtest

# 전체 설치 (ALB Ingress 제외)
make install-all-no-ingress

# 전체 설치 (ALB Ingress 포함)
make install-all

# 전체 삭제
make uninstall-all
```

## 개별 설치

```bash
make install-alb-controller    # 1. ALB Controller
make install-external-dns      # 2. External-DNS
make install-argocd            # 3. ArgoCD
make install-prometheus-stack  # 4. Prometheus + Grafana
make install-k6-operator       # 5. k6-operator
make install-k6-controller     # 6. k6-controller
make install-alb-ingress       # 7. ALB Ingress
```

## Port Forwarding (Local Access)

ALB Ingress 설정 전 로컬에서 접근:

```bash
# Grafana (http://localhost:3000)
# Username: admin, Password: k6-admin-password
make port-forward-grafana

# ArgoCD (https://localhost:8080)
make port-forward-argocd

# k6 Dashboard (http://localhost:8081)
make port-forward-k6
```

## 접속 URL (ALB Ingress 설정 후)

| 서비스 | URL |
|-------|-----|
| k6 Dashboard | https://k6.{your-domain} |
| Grafana | https://grafana.{your-domain} |
| ArgoCD | https://argocd.{your-domain} |

> 도메인은 `terraform/config.yaml`의 `dns.domain` 값

## Environment Variables

```bash
export CLUSTER_NAME=<your-cluster-name>
export AWS_REGION=<your-region>
export AWS_ACCOUNT_ID=<your-account-id>
export AWS_PROFILE=<your-profile>
export DOMAIN_NAME=<your-domain>
```

> 실제 값은 `terraform output` 또는 `terraform/config.yaml` 참고

## Troubleshooting

### Helm 설치 실패 시
```bash
# 해당 릴리스 삭제 후 재시도
helm uninstall <release-name> -n <namespace>
```

### Namespace 삭제 안될 때
```bash
kubectl delete namespace <namespace> --timeout=60s
```

### AWS CLI pager 문제
```bash
export AWS_PAGER=""
```
