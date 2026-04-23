#!/usr/bin/env bash
set -euo pipefail

# Staging EKS Bootstrap Script
# EKS 클러스터에 ArgoCD + External Secrets 설치
#
# 사전 조건:
# 1. kubectl이 staging EKS 클러스터에 연결되어 있어야 함
# 2. IRSA가 terraform으로 설정되어 있어야 함 (external-secrets-irsa)
#
# Usage:
#   ./staging/scripts/install-all.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STAGING_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# CA Staging 고정값
AWS_PROFILE="${AWS_PROFILE:-ca}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"
CLUSTER_NAME="${CLUSTER_NAME:-playball-staging-eks}"
ESO_IRSA_ROLE_ARN="${ESO_IRSA_ROLE_ARN:-arn:aws:iam::222222222222:role/playball-staging-external-secrets-irsa}"
KARPENTER_ROLE_ARN="${KARPENTER_ROLE_ARN:-arn:aws:iam::222222222222:role/playball-staging-karpenter-controller}"
KARPENTER_QUEUE_NAME="${KARPENTER_QUEUE_NAME:-playball-staging-karpenter-interruption}"
ARGOCD_URL="${ARGOCD_URL:-http://localhost:8080}"

echo "=================================================="
echo "  Staging EKS Bootstrap"
echo "=================================================="
echo ""
echo "ArgoCD URL: $ARGOCD_URL"
echo ""

# kubectl 연결 확인
echo "=== Checking kubectl connection ==="
if ! kubectl cluster-info &>/dev/null; then
  echo "ERROR: kubectl not connected to cluster"
  echo "  Run: aws eks update-kubeconfig --name <cluster-name> --profile <profile>"
  exit 1
fi
kubectl get nodes
echo ""

#############################################
# 1. External Secrets Operator (ESO)
#############################################
echo "=== Installing External Secrets Operator ==="

# helm repo
helm repo add external-secrets https://charts.external-secrets.io 2>/dev/null || true
helm repo update

# namespace
kubectl create namespace external-secrets --dry-run=client -o yaml | kubectl apply -f -

# ESO IRSA (상단에서 고정값 설정됨)
echo "ESO IRSA: $ESO_IRSA_ROLE_ARN"

# ESO 설치 (IRSA 사용)
HELM_ARGS=(
  upgrade --install external-secrets
  external-secrets/external-secrets
  -n external-secrets
  --set installCRDs=true
  --set serviceAccount.create=true
  --set serviceAccount.name=external-secrets
)

if [[ -n "$ESO_IRSA_ROLE_ARN" ]]; then
  echo "Using IRSA: $ESO_IRSA_ROLE_ARN"
  HELM_ARGS+=(--set "serviceAccount.annotations.eks\\.amazonaws\\.com/role-arn=$ESO_IRSA_ROLE_ARN")
fi

helm "${HELM_ARGS[@]}" --wait --timeout=5m

# CRD 대기
echo "Waiting for CRDs..."
kubectl wait --for condition=established --timeout=60s \
  crd/clustersecretstores.external-secrets.io \
  crd/externalsecrets.external-secrets.io

echo "ESO installed."
echo ""

#############################################
# 2. ClusterSecretStore (IRSA 기반)
#############################################
echo "=== Creating ClusterSecretStore ==="

# IRSA 사용시 serviceAccountRef로 설정
cat <<EOF | kubectl apply -f -
apiVersion: external-secrets.io/v1
kind: ClusterSecretStore
metadata:
  name: aws-secrets-manager
spec:
  provider:
    aws:
      service: SecretsManager
      region: ${AWS_REGION}
      auth:
        jwt:
          serviceAccountRef:
            name: external-secrets
            namespace: external-secrets
EOF

# ClusterSecretStore Ready 대기
echo "Waiting for ClusterSecretStore to be ready..."
for i in {1..30}; do
  status=$(kubectl get clustersecretstore aws-secrets-manager -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || echo "")
  if [[ "$status" == "True" ]]; then
    echo "  ClusterSecretStore ready"
    break
  fi
  reason=$(kubectl get clustersecretstore aws-secrets-manager -o jsonpath='{.status.conditions[?(@.type=="Ready")].reason}' 2>/dev/null || echo "Unknown")
  echo "  Waiting... ($i/30) [reason: $reason]"
  sleep 2
done

echo ""

#############################################
# 3. Karpenter (Node Auto Provisioning)
#############################################
echo "=== Installing Karpenter ==="

# namespace
kubectl create namespace karpenter --dry-run=client -o yaml | kubectl apply -f -

# Karpenter 설정 (환경변수로 오버라이드 가능)
KARPENTER_VERSION="${KARPENTER_VERSION:-1.10.0}"
# CLUSTER_NAME은 상단에서 정의됨 (playball-staging-eks)
KARPENTER_ROLE_ARN="${KARPENTER_ROLE_ARN:-}"
KARPENTER_QUEUE_NAME="${KARPENTER_QUEUE_NAME:-}"

# Karpenter (상단에서 고정값 설정됨)
echo "Karpenter IRSA: $KARPENTER_ROLE_ARN"
echo "Karpenter Queue: $KARPENTER_QUEUE_NAME"

# Karpenter 설치 (Public ECR 사용)
if [[ -n "$KARPENTER_ROLE_ARN" && -n "$KARPENTER_QUEUE_NAME" ]]; then
  # Public ECR 로그인
  aws ecr-public get-login-password --region us-east-1 | \
    helm registry login --username AWS --password-stdin public.ecr.aws

  helm upgrade --install karpenter "oci://public.ecr.aws/karpenter/karpenter" \
    -n karpenter \
    --version "$KARPENTER_VERSION" \
    --set "settings.clusterName=$CLUSTER_NAME" \
    --set "settings.interruptionQueue=$KARPENTER_QUEUE_NAME" \
    --set "serviceAccount.annotations.eks\\.amazonaws\\.com/role-arn=$KARPENTER_ROLE_ARN" \
    --set replicas=1 \
    --set controller.resources.requests.cpu=100m \
    --set controller.resources.requests.memory=256Mi \
    --set controller.resources.limits.cpu=500m \
    --set controller.resources.limits.memory=512Mi \
    --wait --timeout=5m

  echo "Karpenter controller installed."
  echo "NodePool/EC2NodeClass will be deployed by ArgoCD."
else
  echo "SKIPPING Karpenter installation - missing required environment variables"
  echo "  Required: KARPENTER_ROLE_ARN, KARPENTER_QUEUE_NAME"
fi

echo ""

#############################################
# 4. ArgoCD
#############################################
echo "=== Installing ArgoCD ==="

# helm repo
helm repo add argo https://argoproj.github.io/argo-helm 2>/dev/null || true
helm repo update

# namespace
kubectl create namespace argocd --dry-run=client -o yaml | kubectl apply -f -

# Values 파일 다운로드 (k8s-helm 레포)
HELM_VALUES_URL="https://raw.githubusercontent.com/my-org/k8s-helm/main/staging/values/core/values-argocd-install.yaml"
ARGOCD_VALUES_FILE="/tmp/argocd-values.yaml"

echo "Downloading ArgoCD values from helm repo..."
if curl -sSfL "$HELM_VALUES_URL" -o "$ARGOCD_VALUES_FILE"; then
  echo "  Values file downloaded"
else
  echo "  WARNING: Could not download values file, using defaults"
  cat > "$ARGOCD_VALUES_FILE" << 'VALUESEOF'
server:
  extraArgs:
    - --insecure
  service:
    type: ClusterIP
configs:
  cm:
    url: https://argocd.staging.localhost:8080
VALUESEOF
fi

# Webhook secret (optional)
AWS_PROFILE="${AWS_PROFILE:-ca}"

WEBHOOK_SECRET=""
if command -v aws &>/dev/null; then
  WEBHOOK_SECRET=$(aws secretsmanager get-secret-value \
    --secret-id staging/argocd \
    --query 'SecretString' --output text \
    --profile "$AWS_PROFILE" --region "$AWS_REGION" 2>/dev/null || echo "")
fi

# ArgoCD 설치 (values 파일 사용)
HELM_ARGS=(
  upgrade --install argocd argo/argo-cd
  -n argocd
  --create-namespace
  -f "$ARGOCD_VALUES_FILE"
  --set "global.nodeSelector.role=infra"
  --set "global.tolerations[0].key=role"
  --set "global.tolerations[0].value=infra"
  --set "global.tolerations[0].effect=NoSchedule"
)

if [[ -n "$WEBHOOK_SECRET" ]]; then
  echo "GitHub webhook secret found"
  HELM_ARGS+=(--set "configs.secret.extra.webhook\.github\.secret=$WEBHOOK_SECRET")
fi

helm "${HELM_ARGS[@]}" --wait --timeout=5m

rm -f "$ARGOCD_VALUES_FILE"

# ArgoCD CRD 대기
echo "Waiting for ArgoCD CRDs..."
kubectl wait --for=condition=Established crd/applications.argoproj.io --timeout=60s

echo "ArgoCD installed."
echo ""

#############################################
# 5. GitHub SSH Key (ExternalSecret)
#############################################
echo "=== Setting up GitHub SSH Key ==="

kubectl apply -f "$STAGING_DIR/argo-init/external-secret-github.yaml"

# Secret 생성 대기
echo "Waiting for repo-playball-helm secret..."
for i in {1..30}; do
  if kubectl get secret repo-playball-helm -n argocd &>/dev/null; then
    if kubectl get secret repo-playball-helm -n argocd -o jsonpath='{.data.sshPrivateKey}' 2>/dev/null | grep -q "."; then
      echo "  GitHub SSH secret ready"
      break
    fi
  fi
  es_status=$(kubectl get externalsecret repo-playball-helm -n argocd -o jsonpath='{.status.conditions[?(@.type=="Ready")].reason}' 2>/dev/null || echo "")
  echo "  Waiting... ($i/30) [status: $es_status]"
  sleep 2
done

if ! kubectl get secret repo-playball-helm -n argocd &>/dev/null; then
  echo ""
  echo "ERROR: GitHub SSH secret not created!"
  echo ""
  echo "Debug:"
  kubectl get clustersecretstore aws-secrets-manager -o yaml 2>/dev/null | grep -A10 "status:" || true
  kubectl get externalsecret repo-playball-helm -n argocd -o yaml 2>/dev/null | grep -A10 "status:" || true
  echo ""
  echo "Check:"
  echo "  aws secretsmanager get-secret-value --secret-id staging/argocd --profile ca --region ap-northeast-2"
  exit 1
fi

echo ""

#############################################
# 6. ArgoCD RBAC ConfigMap (ESO → ConfigMap)
#############################################
echo "=== Setting up ArgoCD RBAC ==="

# RBAC ExternalSecret 생성
kubectl apply -f "$STAGING_DIR/argo-init/external-secret-rbac.yaml"

# ExternalSecret 강제 새로고침
kubectl annotate externalsecret argocd-rbac-eso -n argocd \
  force-sync="$(date +%s)" --overwrite 2>/dev/null || true

# ESO가 생성한 RBAC Secret 대기
echo "Waiting for argocd-rbac-eso secret..."
RBAC_SYNCED=false
for i in {1..30}; do
  if kubectl get secret argocd-rbac-eso -n argocd &>/dev/null; then
    policy=$(kubectl get secret argocd-rbac-eso -n argocd -o jsonpath='{.data.policy_csv}' 2>/dev/null | base64 -d || echo "")
    if [[ -n "$policy" ]]; then
      echo "  RBAC secret ready"
      RBAC_SYNCED=true
      break
    fi
  fi
  echo "  Waiting... ($i/30)"
  sleep 2
done

# RBAC ConfigMap 적용
if [[ "$RBAC_SYNCED" == "true" ]]; then
  echo "Applying RBAC ConfigMap..."
  echo "  Policy:"
  echo "$policy" | sed 's/^/    /'

  # ConfigMap 생성/업데이트 (ArgoCD가 읽는 형식)
  kubectl create configmap argocd-rbac-cm -n argocd \
    --from-literal="policy.csv=$policy" \
    --from-literal="policy.default=role:none" \
    --from-literal="scopes=[email]" \
    --dry-run=client -o yaml | kubectl apply -f -

  # ConfigMap 라벨 추가 (ArgoCD가 인식하도록)
  kubectl label configmap argocd-rbac-cm -n argocd \
    app.kubernetes.io/name=argocd-rbac-cm \
    app.kubernetes.io/part-of=argocd \
    --overwrite

  echo "  RBAC ConfigMap applied"

  # ArgoCD server 재시작
  echo "Restarting ArgoCD server to apply RBAC..."
  kubectl rollout restart deployment argocd-server -n argocd
  kubectl rollout status deployment argocd-server -n argocd --timeout=60s

  echo "  RBAC setup complete"
else
  echo "WARNING: RBAC secret not synced within timeout"
  echo "  Run manually after install: ./staging/scripts/sync-rbac.sh"
fi

echo ""

#############################################
# 7. Root Application
#############################################
echo "=== Deploying Root Application ==="

kubectl apply -f "$STAGING_DIR/argo-init/root-application.yaml"

echo "Waiting for root-staging app..."
sleep 5

# Refresh trigger
kubectl annotate application root-staging -n argocd argocd.argoproj.io/refresh=normal --overwrite 2>/dev/null || true

# App 상태 확인
for i in {1..12}; do
  health=$(kubectl get application root-staging -n argocd -o jsonpath='{.status.health.status}' 2>/dev/null || echo "")
  sync=$(kubectl get application root-staging -n argocd -o jsonpath='{.status.sync.status}' 2>/dev/null || echo "")
  echo "  Checking... ($i/12) [sync=$sync, health=$health]"
  if [[ "$sync" == "Synced" ]]; then
    break
  fi
  sleep 10
done

echo ""

#############################################
# 8. ExternalSecret 리프레시
#############################################
echo "=== Refreshing ExternalSecrets ==="

sleep 10  # ArgoCD sync 대기

for ns in staging-webs staging-ai monitoring messaging data argocd; do
  count=$(kubectl get externalsecret -n "$ns" --no-headers 2>/dev/null | wc -l)
  if [[ "$count" -gt 0 ]]; then
    kubectl annotate externalsecret --all -n "$ns" force-sync="$(date +%s)" --overwrite 2>/dev/null
    echo "  $ns: ${count} ExternalSecrets refreshed"
  fi
done

echo ""

#############################################
# Done
#############################################
echo "=================================================="
echo "  Bootstrap Complete!"
echo "=================================================="
echo ""
echo "ArgoCD UI: $ARGOCD_URL"
echo ""
echo "Admin password:"
echo "  kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d && echo"
echo ""
echo "Applications:"
kubectl get app -n argocd 2>/dev/null || echo "  (none yet, wait for sync)"
echo ""
