#!/bin/bash
set -e

echo "=========================================="
echo "Installing ArgoCD"
echo "=========================================="

NAMESPACE="argocd"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VALUES_FILE="${SCRIPT_DIR}/../../helm/values/values-argocd.yaml"

# Create namespace
kubectl create namespace $NAMESPACE 2>/dev/null || true

# Check if already installed
if helm list -n $NAMESPACE | grep -q argocd; then
    echo "ArgoCD already installed. Upgrading..."
    HELM_CMD="upgrade"
else
    echo "Installing ArgoCD..."
    HELM_CMD="install"
fi

# Add helm repo
helm repo add argo https://argoproj.github.io/argo-helm
helm repo update

# Install/Upgrade ArgoCD
if [ -f "$VALUES_FILE" ]; then
    helm $HELM_CMD argocd argo/argo-cd \
        -n $NAMESPACE \
        -f "$VALUES_FILE" \
        --wait
else
    echo "Warning: values-argocd.yaml not found. Installing with defaults..."
    helm $HELM_CMD argocd argo/argo-cd \
        -n $NAMESPACE \
        --set server.service.type=ClusterIP \
        --wait
fi

echo ""
echo "Waiting for ArgoCD server to be ready..."
kubectl wait --for=condition=available --timeout=300s deployment/argocd-server -n $NAMESPACE

echo ""
echo "ArgoCD installed successfully!"
echo ""
echo "To get the admin password:"
echo "  kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath=\"{.data.password}\" | base64 -d"
echo ""
echo "To port-forward (for local access):"
echo "  kubectl port-forward svc/argocd-server -n argocd 8080:443"
