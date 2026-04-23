#!/bin/bash
set -e

# Disable AWS CLI pager
export AWS_PAGER=""

echo "=========================================="
echo "Installing AWS Load Balancer Controller"
echo "=========================================="

CLUSTER_NAME="${CLUSTER_NAME:-playball-loadtest-eks}"
AWS_REGION="${AWS_REGION:-ap-northeast-1}"
AWS_ACCOUNT_ID="${AWS_ACCOUNT_ID:-444444444444}"
AWS_PROFILE="${AWS_PROFILE:-ktcloud-pentest}"

echo "Cluster: $CLUSTER_NAME"
echo "Region: $AWS_REGION"
echo "Account: $AWS_ACCOUNT_ID"
echo ""

# Check if already installed
if helm list -n kube-system | grep -q aws-load-balancer-controller; then
    echo "AWS Load Balancer Controller already installed. Skipping..."
    exit 0
fi

# Create IAM policy (if not exists)
POLICY_NAME="AWSLoadBalancerControllerIAMPolicy"
POLICY_ARN="arn:aws:iam::${AWS_ACCOUNT_ID}:policy/${POLICY_NAME}"

if ! aws iam get-policy --policy-arn $POLICY_ARN --profile $AWS_PROFILE --no-cli-pager 2>/dev/null; then
    echo "Creating IAM policy..."
    curl -sL https://raw.githubusercontent.com/kubernetes-sigs/aws-load-balancer-controller/v2.7.1/docs/install/iam_policy.json -o /tmp/iam_policy.json
    aws iam create-policy \
        --policy-name $POLICY_NAME \
        --policy-document file:///tmp/iam_policy.json \
        --profile $AWS_PROFILE \
        --no-cli-pager
else
    echo "IAM policy already exists"
fi

# Create service account with IRSA
ROLE_NAME="AmazonEKSLoadBalancerControllerRole"

# Check if role exists
if ! aws iam get-role --role-name $ROLE_NAME --profile $AWS_PROFILE --no-cli-pager 2>/dev/null; then
    echo "Creating IAM role for service account..."

    # Get OIDC provider
    OIDC_PROVIDER=$(aws eks describe-cluster --name $CLUSTER_NAME --region $AWS_REGION --profile $AWS_PROFILE --query "cluster.identity.oidc.issuer" --output text | sed 's|https://||')

    cat > /tmp/trust-policy.json << EOF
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
                    "${OIDC_PROVIDER}:sub": "system:serviceaccount:kube-system:aws-load-balancer-controller"
                }
            }
        }
    ]
}
EOF

    aws iam create-role \
        --role-name $ROLE_NAME \
        --assume-role-policy-document file:///tmp/trust-policy.json \
        --profile $AWS_PROFILE \
        --no-cli-pager

    aws iam attach-role-policy \
        --role-name $ROLE_NAME \
        --policy-arn $POLICY_ARN \
        --profile $AWS_PROFILE \
        --no-cli-pager
else
    echo "IAM role already exists"
fi

ROLE_ARN="arn:aws:iam::${AWS_ACCOUNT_ID}:role/${ROLE_NAME}"

# Create service account
kubectl create serviceaccount aws-load-balancer-controller -n kube-system 2>/dev/null || true
kubectl annotate serviceaccount -n kube-system aws-load-balancer-controller \
    eks.amazonaws.com/role-arn=$ROLE_ARN --overwrite

# Add helm repo
helm repo add eks https://aws.github.io/eks-charts
helm repo update

# Install controller
echo "Installing AWS Load Balancer Controller..."
helm install aws-load-balancer-controller eks/aws-load-balancer-controller \
    -n kube-system \
    --set clusterName=$CLUSTER_NAME \
    --set serviceAccount.create=false \
    --set serviceAccount.name=aws-load-balancer-controller \
    --set region=$AWS_REGION \
    --set vpcId=$(aws eks describe-cluster --name $CLUSTER_NAME --region $AWS_REGION --profile $AWS_PROFILE --query "cluster.resourcesVpcConfig.vpcId" --output text)

echo ""
echo "Waiting for controller to be ready..."
kubectl wait --for=condition=available --timeout=120s deployment/aws-load-balancer-controller -n kube-system

echo ""
echo "AWS Load Balancer Controller installed successfully!"
