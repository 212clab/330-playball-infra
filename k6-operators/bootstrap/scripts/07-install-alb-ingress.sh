#!/bin/bash
set -e

echo "=========================================="
echo "Installing ALB Ingress"
echo "=========================================="

NAMESPACE="istio-system"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHART_DIR="${SCRIPT_DIR}/../../helm/alb-ingress"

# Create namespace
kubectl create namespace $NAMESPACE 2>/dev/null || true

# Check ACM Certificate ARN
VALUES_FILE="${CHART_DIR}/values.yaml"
CERT_ARN=$(grep certificateArn "$VALUES_FILE" | grep -v "^#" | awk -F'"' '{print $2}')

if [[ "$CERT_ARN" == *"REPLACE_ME"* ]]; then
    echo ""
    echo "========================================"
    echo "WARNING: ACM Certificate ARN not configured!"
    echo "========================================"
    echo ""
    echo "Please update the certificate ARN in:"
    echo "  ${VALUES_FILE}"
    echo ""
    echo "Get the ARN from terraform output:"
    echo "  cd ../terraform && terraform output acm_certificate_arn"
    echo ""
    exit 1
fi

# Check if already installed
if helm list -n $NAMESPACE | grep -q k6-alb-ingress; then
    echo "ALB Ingress already installed. Upgrading..."
    HELM_CMD="upgrade"
else
    echo "Installing ALB Ingress..."
    HELM_CMD="install"
fi

# Install/Upgrade ALB Ingress
helm $HELM_CMD k6-alb-ingress "$CHART_DIR" \
    -n $NAMESPACE \
    --wait

echo ""
echo "ALB Ingress installed successfully!"
echo ""
echo "Checking Ingress status..."
kubectl get ingress -n $NAMESPACE

echo ""
echo "To get the ALB DNS name:"
echo "  kubectl get ingress k6-alb-ingress -n $NAMESPACE -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'"
echo ""
echo "External-DNS will automatically create Route53 records for:"
echo "  - loadtest.example.com"
echo "  - argocd.loadtest.example.com"
