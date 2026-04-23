#!/bin/bash
set -e

# Disable AWS CLI pager
export AWS_PAGER=""

echo "=========================================="
echo "Installing External-DNS"
echo "=========================================="

CLUSTER_NAME="${CLUSTER_NAME:-playball-loadtest-eks}"
AWS_REGION="${AWS_REGION:-ap-northeast-1}"
AWS_ACCOUNT_ID="${AWS_ACCOUNT_ID:-444444444444}"
AWS_PROFILE="${AWS_PROFILE:-ktcloud-pentest}"
DOMAIN_NAME="${DOMAIN_NAME:-loadtest.example.com}"

echo "Cluster: $CLUSTER_NAME"
echo "Region: $AWS_REGION"
echo "Domain: $DOMAIN_NAME"
echo ""

NAMESPACE="external-dns"

# Create namespace
kubectl create namespace $NAMESPACE 2>/dev/null || true

# Check if already installed
if helm list -n $NAMESPACE | grep -q external-dns; then
    echo "External-DNS already installed. Upgrading..."
    HELM_CMD="upgrade"
else
    echo "Installing External-DNS..."
    HELM_CMD="install"
fi

# Create IAM policy for External-DNS
POLICY_NAME="ExternalDNSPolicy"
POLICY_ARN="arn:aws:iam::${AWS_ACCOUNT_ID}:policy/${POLICY_NAME}"

if ! aws iam get-policy --policy-arn $POLICY_ARN --profile $AWS_PROFILE 2>/dev/null; then
    echo "Creating IAM policy for External-DNS..."
    cat > /tmp/external-dns-policy.json << 'EOF'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "route53:ChangeResourceRecordSets"
      ],
      "Resource": [
        "arn:aws:route53:::hostedzone/*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "route53:ListHostedZones",
        "route53:ListResourceRecordSets",
        "route53:ListTagsForResource"
      ],
      "Resource": [
        "*"
      ]
    }
  ]
}
EOF
    aws iam create-policy \
        --policy-name $POLICY_NAME \
        --policy-document file:///tmp/external-dns-policy.json \
        --profile $AWS_PROFILE
else
    echo "IAM policy already exists"
fi

# Create IAM role for External-DNS (IRSA)
ROLE_NAME="ExternalDNSRole"

if ! aws iam get-role --role-name $ROLE_NAME --profile $AWS_PROFILE 2>/dev/null; then
    echo "Creating IAM role for External-DNS..."

    # Get OIDC provider
    OIDC_PROVIDER=$(aws eks describe-cluster --name $CLUSTER_NAME --region $AWS_REGION --profile $AWS_PROFILE --query "cluster.identity.oidc.issuer" --output text | sed 's|https://||')

    cat > /tmp/external-dns-trust-policy.json << EOF
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Effect": "Allow",
            "Principal": {
                "Federated": "arn:aws:iam::${AWS_ACCOUNT_ID}:oidc-provider/${OIDC_PROVIDER}"
            },
            "Action": "sts:AssumeRoleWithWebIdentity",
            "Condition": {
                "StringEquals": {
                    "${OIDC_PROVIDER}:aud": "sts.amazonaws.com",
                    "${OIDC_PROVIDER}:sub": "system:serviceaccount:${NAMESPACE}:external-dns"
                }
            }
        }
    ]
}
EOF

    aws iam create-role \
        --role-name $ROLE_NAME \
        --assume-role-policy-document file:///tmp/external-dns-trust-policy.json \
        --profile $AWS_PROFILE

    aws iam attach-role-policy \
        --role-name $ROLE_NAME \
        --policy-arn $POLICY_ARN \
        --profile $AWS_PROFILE
else
    echo "IAM role already exists"
fi

ROLE_ARN="arn:aws:iam::${AWS_ACCOUNT_ID}:role/${ROLE_NAME}"

# Add helm repo
helm repo add external-dns https://kubernetes-sigs.github.io/external-dns/
helm repo update

# Install External-DNS
echo "Installing External-DNS..."
helm $HELM_CMD external-dns external-dns/external-dns \
    -n $NAMESPACE \
    --set provider=aws \
    --set aws.region=$AWS_REGION \
    --set txtOwnerId=$CLUSTER_NAME \
    --set domainFilters[0]=$DOMAIN_NAME \
    --set policy=sync \
    --set serviceAccount.create=true \
    --set serviceAccount.name=external-dns \
    --set serviceAccount.annotations."eks\.amazonaws\.com/role-arn"=$ROLE_ARN \
    --wait

echo ""
echo "Waiting for External-DNS to be ready..."
kubectl wait --for=condition=available --timeout=120s deployment/external-dns -n $NAMESPACE

echo ""
echo "External-DNS installed successfully!"
echo "DNS records will be automatically created for Ingress resources with external-dns annotations."
