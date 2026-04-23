#!/bin/bash
set -e

echo "=========================================="
echo "K6 Load Test Infrastructure - Full Uninstall"
echo "=========================================="
echo ""
echo "This will uninstall:"
echo "  1. ALB Ingress"
echo "  2. k6-controller (Web UI)"
echo "  3. k6-operator"
echo "  4. Prometheus + Grafana"
echo "  5. ArgoCD"
echo "  6. AWS Load Balancer Controller"
echo ""

read -p "Are you sure you want to uninstall all components? (y/N) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Aborted."
    exit 1
fi

echo ""

# Uninstall in reverse order
echo "Step 1: Uninstalling ALB Ingress..."
helm uninstall k6-alb-ingress -n istio-system 2>/dev/null || echo "ALB Ingress not installed"

echo ""
echo "Step 2: Uninstalling k6-controller..."
helm uninstall k6-controller -n k6-system 2>/dev/null || echo "k6-controller not installed"
kubectl delete namespace k6-system 2>/dev/null || true

echo ""
echo "Step 3: Uninstalling k6-operator..."
helm uninstall k6-operator -n k6-operator-system 2>/dev/null || echo "k6-operator not installed"

# Delete CRDs
echo "Deleting k6 CRDs..."
kubectl delete crd testruns.k6.io 2>/dev/null || true
kubectl delete crd privateloadzones.k6.io 2>/dev/null || true
kubectl delete namespace k6-operator-system 2>/dev/null || true

# Delete k6-tests namespace
echo "Deleting k6-tests namespace..."
kubectl delete namespace k6-tests 2>/dev/null || true

echo ""
echo "Step 4: Uninstalling Prometheus + Grafana..."
helm uninstall prometheus-stack -n monitoring 2>/dev/null || echo "Prometheus Stack not installed"

# Delete Prometheus CRDs
echo "Deleting Prometheus CRDs..."
kubectl delete crd alertmanagerconfigs.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd alertmanagers.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd podmonitors.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd probes.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd prometheusagents.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd prometheuses.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd prometheusrules.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd scrapeconfigs.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd servicemonitors.monitoring.coreos.com 2>/dev/null || true
kubectl delete crd thanosrulers.monitoring.coreos.com 2>/dev/null || true
kubectl delete namespace monitoring 2>/dev/null || true

echo ""
echo "Step 5: Uninstalling ArgoCD..."
helm uninstall argocd -n argocd 2>/dev/null || echo "ArgoCD not installed"
kubectl delete namespace argocd 2>/dev/null || true

echo ""
echo "Step 6: Uninstalling AWS Load Balancer Controller..."
helm uninstall aws-load-balancer-controller -n kube-system 2>/dev/null || echo "ALB Controller not installed"
kubectl delete serviceaccount aws-load-balancer-controller -n kube-system 2>/dev/null || true

echo ""
echo "=========================================="
echo "Uninstall Complete!"
echo "=========================================="
echo ""
echo "Note: IAM roles and policies are NOT deleted."
echo "Delete manually if needed:"
echo "  aws iam delete-role-policy --role-name AmazonEKSLoadBalancerControllerRole --policy-name AWSLoadBalancerControllerIAMPolicy"
echo "  aws iam delete-role --role-name AmazonEKSLoadBalancerControllerRole"
