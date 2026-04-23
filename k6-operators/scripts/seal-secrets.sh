#!/bin/bash
# Seal OAuth secrets for k6-loadtest cluster
# Prerequisites:
#   - kubeseal CLI installed: brew install kubeseal
#   - kubectl configured for k6-loadtest cluster
#   - sealed-secrets-controller deployed in kube-system namespace

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
OUTPUT_DIR="$REPO_ROOT/helm/sealed-secrets/templates"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo -e "${YELLOW}=== k6-loadtest OAuth Secrets Sealer ===${NC}"
echo ""

# Check kubeseal
if ! command -v kubeseal &> /dev/null; then
    echo -e "${RED}Error: kubeseal not installed${NC}"
    echo "Install with: brew install kubeseal"
    exit 1
fi

# Check kubectl connection
if ! kubectl cluster-info &> /dev/null; then
    echo -e "${RED}Error: kubectl not connected to cluster${NC}"
    exit 1
fi

# Check sealed-secrets controller
if ! kubectl get deployment sealed-secrets-controller -n kube-system &> /dev/null; then
    echo -e "${RED}Error: sealed-secrets-controller not found${NC}"
    echo "Deploy sealed-secrets first via ArgoCD"
    exit 1
fi

echo -e "${GREEN}Connected to cluster and sealed-secrets-controller found${NC}"
echo ""

# Get credentials from environment or prompt
if [ -z "$GOOGLE_CLIENT_ID" ]; then
    read -p "Enter Google Client ID: " GOOGLE_CLIENT_ID
fi

if [ -z "$GOOGLE_CLIENT_SECRET" ]; then
    read -s -p "Enter Google Client Secret: " GOOGLE_CLIENT_SECRET
    echo ""
fi

if [ -z "$ALLOWED_EMAILS" ]; then
    echo "Enter allowed emails (comma-separated):"
    read ALLOWED_EMAILS
fi

echo ""
echo -e "${YELLOW}Creating sealed secrets...${NC}"

# Create namespaces if they don't exist
kubectl create namespace k6-system --dry-run=client -o yaml | kubectl apply -f - 2>/dev/null || true
kubectl create namespace monitoring --dry-run=client -o yaml | kubectl apply -f - 2>/dev/null || true
kubectl create namespace argocd --dry-run=client -o yaml | kubectl apply -f - 2>/dev/null || true

# Function to create and seal a secret
seal_secret() {
    local name=$1
    local namespace=$2
    local data=$3
    local output_file=$4

    echo "  Sealing $name in $namespace..."

    echo "$data" | kubectl create secret generic "$name" \
        --namespace="$namespace" \
        --dry-run=client \
        -o yaml \
        --from-env-file=/dev/stdin | \
    kubeseal --format yaml \
        --controller-name=sealed-secrets-controller \
        --controller-namespace=kube-system > "$output_file"
}

# k6-controller secret
cat > /tmp/k6-oauth.env << EOF
GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET=$GOOGLE_CLIENT_SECRET
ALLOWED_EMAILS=$ALLOWED_EMAILS
EOF

kubectl create secret generic k6-controller-oauth \
    --namespace=k6-system \
    --dry-run=client \
    -o yaml \
    --from-env-file=/tmp/k6-oauth.env | \
kubeseal --format yaml \
    --controller-name=sealed-secrets-controller \
    --controller-namespace=kube-system > "$OUTPUT_DIR/k6-controller-oauth.yaml"

echo -e "  ${GREEN}Created: $OUTPUT_DIR/k6-controller-oauth.yaml${NC}"

# Grafana secret
cat > /tmp/grafana-oauth.env << EOF
GF_AUTH_GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID
GF_AUTH_GOOGLE_CLIENT_SECRET=$GOOGLE_CLIENT_SECRET
GF_AUTH_GOOGLE_ALLOWED_EMAILS=${ALLOWED_EMAILS// /}
EOF

kubectl create secret generic grafana-oauth-secret \
    --namespace=monitoring \
    --dry-run=client \
    -o yaml \
    --from-env-file=/tmp/grafana-oauth.env | \
kubeseal --format yaml \
    --controller-name=sealed-secrets-controller \
    --controller-namespace=kube-system > "$OUTPUT_DIR/grafana-oauth.yaml"

echo -e "  ${GREEN}Created: $OUTPUT_DIR/grafana-oauth.yaml${NC}"

# ArgoCD secret
cat > /tmp/argocd-oauth.env << EOF
clientId=$GOOGLE_CLIENT_ID
clientSecret=$GOOGLE_CLIENT_SECRET
EOF

kubectl create secret generic argocd-google-oauth \
    --namespace=argocd \
    --dry-run=client \
    -o yaml \
    --from-env-file=/tmp/argocd-oauth.env | \
kubeseal --format yaml \
    --controller-name=sealed-secrets-controller \
    --controller-namespace=kube-system > "$OUTPUT_DIR/argocd-oauth.yaml"

echo -e "  ${GREEN}Created: $OUTPUT_DIR/argocd-oauth.yaml${NC}"

# Cleanup
rm -f /tmp/k6-oauth.env /tmp/grafana-oauth.env /tmp/argocd-oauth.env

echo ""
echo -e "${GREEN}=== Done! ===${NC}"
echo ""
echo "Sealed secrets created in: $OUTPUT_DIR"
echo ""
echo "Next steps:"
echo "  1. Review the generated files"
echo "  2. Commit and push to git"
echo "  3. ArgoCD will deploy the secrets"
echo ""
echo -e "${YELLOW}Note: These sealed secrets are cluster-specific!${NC}"
echo "If you recreate the cluster, you must re-seal the secrets."
