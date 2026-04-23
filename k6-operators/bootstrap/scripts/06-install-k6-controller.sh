#!/bin/bash
set -e

echo "=========================================="
echo "Installing k6-controller (Web UI)"
echo "=========================================="

NAMESPACE="k6-system"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHART_DIR="${SCRIPT_DIR}/../../helm/k6-controller"
VALUES_FILE="${SCRIPT_DIR}/../../helm/values/values-k6-controller.yaml"

# Create namespace
kubectl create namespace $NAMESPACE 2>/dev/null || true

# Check if already installed
if helm list -n $NAMESPACE | grep -q k6-controller; then
    echo "k6-controller already installed. Upgrading..."
    HELM_CMD="upgrade"
else
    echo "Installing k6-controller..."
    HELM_CMD="install"
fi

# Install/Upgrade k6-controller
if [ -f "$VALUES_FILE" ]; then
    helm $HELM_CMD k6-controller "$CHART_DIR" \
        -n $NAMESPACE \
        -f "$VALUES_FILE" \
        --wait
else
    echo "Warning: values-k6-controller.yaml not found. Installing with chart defaults..."
    helm $HELM_CMD k6-controller "$CHART_DIR" \
        -n $NAMESPACE \
        --wait
fi

echo ""
echo "Waiting for k6-controller to be ready..."
kubectl wait --for=condition=available --timeout=120s deployment/k6-controller -n $NAMESPACE

echo ""
echo "k6-controller installed successfully!"
echo ""
echo "To port-forward (for local access):"
echo "  kubectl port-forward svc/k6-controller -n k6-system 8080:8080"
