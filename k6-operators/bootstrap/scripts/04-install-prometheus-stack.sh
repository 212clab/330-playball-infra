#!/bin/bash
set -e

echo "=========================================="
echo "Installing Prometheus Stack (Grafana + Prometheus)"
echo "=========================================="

NAMESPACE="monitoring"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VALUES_FILE="${SCRIPT_DIR}/../../helm/values/values-prometheus-stack.yaml"

# Create namespace
kubectl create namespace $NAMESPACE 2>/dev/null || true

# Check if already installed
if helm list -n $NAMESPACE | grep -q prometheus-stack; then
    echo "Prometheus Stack already installed. Upgrading..."
    HELM_CMD="upgrade"
else
    echo "Installing Prometheus Stack..."
    HELM_CMD="install"
fi

# Add helm repo
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

# Install/Upgrade Prometheus Stack
if [ -f "$VALUES_FILE" ]; then
    helm $HELM_CMD prometheus-stack prometheus-community/kube-prometheus-stack \
        -n $NAMESPACE \
        -f "$VALUES_FILE" \
        --wait --timeout 10m
else
    echo "Warning: values-prometheus-stack.yaml not found. Installing with defaults..."
    helm $HELM_CMD prometheus-stack prometheus-community/kube-prometheus-stack \
        -n $NAMESPACE \
        --set prometheus.prometheusSpec.enableRemoteWriteReceiver=true \
        --set grafana.adminPassword="k6-admin-password" \
        --set alertmanager.enabled=false \
        --wait --timeout 10m
fi

echo ""
echo "Waiting for Grafana to be ready..."
kubectl wait --for=condition=available --timeout=300s deployment/prometheus-stack-grafana -n $NAMESPACE 2>/dev/null || \
kubectl wait --for=condition=available --timeout=300s deployment/prom-grafana -n $NAMESPACE 2>/dev/null || true

echo ""
echo "Prometheus Stack installed successfully!"
echo ""
echo "Grafana credentials:"
echo "  Username: admin"
echo "  Password: k6-admin-password"
echo ""
echo "To port-forward Grafana (for local access):"
echo "  kubectl port-forward svc/prom-grafana -n monitoring 3000:80"
echo ""
echo "To port-forward Prometheus (for local access):"
echo "  kubectl port-forward svc/prom-prometheus -n monitoring 9090:9090"
