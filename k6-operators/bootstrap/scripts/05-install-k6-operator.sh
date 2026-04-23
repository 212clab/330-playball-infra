#!/bin/bash
set -e

echo "=========================================="
echo "Installing k6-operator"
echo "=========================================="

NAMESPACE="k6-operator-system"

# Check if already installed
if helm list -n $NAMESPACE | grep -q k6-operator; then
    echo "k6-operator already installed. Upgrading..."
    HELM_CMD="upgrade"
else
    echo "Installing k6-operator..."
    HELM_CMD="install"
fi

# Add helm repo
helm repo add grafana https://grafana.github.io/helm-charts
helm repo update

# Install/Upgrade k6-operator
helm $HELM_CMD k6-operator grafana/k6-operator \
    -n $NAMESPACE \
    --create-namespace \
    --wait

echo ""
echo "Waiting for k6-operator to be ready..."
kubectl wait --for=condition=available --timeout=120s deployment/k6-operator-controller-manager -n $NAMESPACE

echo ""
echo "k6-operator installed successfully!"
echo ""
echo "To create a test namespace and sample test:"
echo "  kubectl apply -f k6-manifests/"
