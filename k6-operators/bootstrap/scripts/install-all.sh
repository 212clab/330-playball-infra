#!/bin/bash
set -e

# Disable AWS CLI pager
export AWS_PAGER=""

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "=========================================="
echo "K6 Load Test Infrastructure - Full Install"
echo "=========================================="
echo ""
echo "This will install:"
echo "  1. AWS Load Balancer Controller"
echo "  2. External-DNS (Route53 자동 등록)"
echo "  3. ArgoCD"
echo "  4. k6-operator"
echo "  5. k6-controller (Web UI)"
echo "  6. ALB Ingress (optional)"
echo ""
echo "Note: k6 metrics are sent to staging Prometheus via remote write"
echo "      View metrics at: https://grafana.staging.example.com"
echo ""

# Export environment variables
export CLUSTER_NAME="${CLUSTER_NAME:-playball-loadtest-eks}"
export AWS_REGION="${AWS_REGION:-ap-northeast-1}"
export AWS_ACCOUNT_ID="${AWS_ACCOUNT_ID:-444444444444}"
export AWS_PROFILE="${AWS_PROFILE:-ktcloud-pentest}"

echo "Configuration:"
echo "  CLUSTER_NAME: $CLUSTER_NAME"
echo "  AWS_REGION: $AWS_REGION"
echo "  AWS_ACCOUNT_ID: $AWS_ACCOUNT_ID"
echo "  AWS_PROFILE: $AWS_PROFILE"
echo ""

# Parse arguments
SKIP_ALB_INGRESS=false
SKIP_PREREQUISITES=false

for arg in "$@"; do
    case $arg in
        --skip-alb-ingress)
            SKIP_ALB_INGRESS=true
            shift
            ;;
        --skip-prerequisites)
            SKIP_PREREQUISITES=true
            shift
            ;;
    esac
done

# Check prerequisites
if [ "$SKIP_PREREQUISITES" = false ]; then
    echo "Step 0: Checking prerequisites..."
    bash "${SCRIPT_DIR}/00-prerequisites.sh"
    echo ""
fi

# Install components
echo "Step 1: Installing AWS Load Balancer Controller..."
bash "${SCRIPT_DIR}/01-install-alb-controller.sh"
echo ""

echo "Step 2: Installing External-DNS..."
bash "${SCRIPT_DIR}/02-install-external-dns.sh"
echo ""

echo "Step 3: Installing ArgoCD..."
bash "${SCRIPT_DIR}/03-install-argocd.sh"
echo ""

echo "Step 4: Installing k6-operator..."
bash "${SCRIPT_DIR}/05-install-k6-operator.sh"
echo ""

echo "Step 5: Installing k6-controller (Web UI)..."
bash "${SCRIPT_DIR}/06-install-k6-controller.sh"
echo ""

# ALB Ingress (optional)
if [ "$SKIP_ALB_INGRESS" = false ]; then
    echo "Step 6: Installing ALB Ingress..."
    bash "${SCRIPT_DIR}/07-install-alb-ingress.sh" || {
        echo ""
        echo "ALB Ingress installation skipped (ACM certificate not configured)"
        echo "Run the following after configuring ACM certificate:"
        echo "  make install-alb-ingress"
    }
    echo ""
fi

echo "=========================================="
echo "Installation Complete!"
echo "=========================================="
echo ""
echo "Access URLs (after ALB Ingress setup):"
echo "  - k6 Dashboard:  https://loadtest.example.com"
echo "  - ArgoCD:        https://argocd.loadtest.example.com"
echo ""
echo "For local access (port-forward):"
echo "  - k6 Dashboard:  kubectl port-forward svc/k6-controller -n k6-system 8080:8080"
echo "  - ArgoCD:        kubectl port-forward svc/argocd-server -n argocd 8080:443"
echo ""
echo "Metrics Dashboard (staging):"
echo "  - Grafana:       https://grafana.staging.example.com"
echo ""
echo "To create k6 test resources:"
echo "  kubectl apply -f k6-manifests/"
