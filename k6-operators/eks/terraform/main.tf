#############################################
# K6 Loadtest Infrastructure
# - 기존 리소스 참조 (data source)
# - 추가 IRSA만 관리
#############################################

locals {
  name_prefix  = "playball-loadtest"
  cluster_name = "playball-loadtest-eks"

  common_tags = {
    Project     = "playball"
    Environment = "loadtest"
    Owner       = "t4-playball"
    ManagedBy   = "terraform"
  }
}

#############################################
# Data Sources - 기존 리소스 참조
#############################################

data "aws_caller_identity" "current" {}

data "aws_vpc" "main" {
  id = "vpc-04a889ab95e50ae33"
}

data "aws_subnets" "private" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }
  filter {
    name   = "map-public-ip-on-launch"
    values = ["false"]
  }
}

data "aws_subnets" "public" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }
  filter {
    name   = "map-public-ip-on-launch"
    values = ["true"]
  }
}

data "aws_eks_cluster" "this" {
  name = local.cluster_name
}

data "aws_eks_cluster_auth" "this" {
  name = local.cluster_name
}

data "aws_eks_node_group" "infra" {
  cluster_name    = local.cluster_name
  node_group_name = "playball-loadtest-infra-ng"
}

data "aws_eks_node_group" "k6" {
  cluster_name    = local.cluster_name
  node_group_name = "playball-loadtest-k6-2xlarge"
}

# OIDC Provider ARN
data "aws_iam_openid_connect_provider" "eks" {
  url = data.aws_eks_cluster.this.identity[0].oidc[0].issuer
}

#############################################
# k6-controller IRSA
#############################################

module "k6_controller_irsa" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts-eks"
  version = "~> 5.0"

  role_name = "${local.name_prefix}-k6-controller"

  oidc_providers = {
    main = {
      provider_arn               = data.aws_iam_openid_connect_provider.eks.arn
      namespace_service_accounts = ["k6-system:k6-controller"]
    }
  }

  tags = local.common_tags
}

# k6-controller EKS 권한 (노드 스케일링)
resource "aws_iam_role_policy" "k6_controller_eks" {
  name = "${local.name_prefix}-k6-controller-eks"
  role = module.k6_controller_irsa.iam_role_name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "eks:UpdateNodegroupConfig",
          "eks:DescribeNodegroup",
          "eks:ListNodegroups",
          "eks:DescribeCluster"
        ]
        Resource = [
          data.aws_eks_cluster.this.arn,
          "arn:aws:eks:${var.aws_region}:${data.aws_caller_identity.current.account_id}:nodegroup/${local.cluster_name}/*"
        ]
      }
    ]
  })
}

#############################################
# Prometheus Remote Write IRSA (옵션)
#############################################

module "prometheus_irsa" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts-eks"
  version = "~> 5.0"

  role_name = "${local.name_prefix}-prometheus"

  oidc_providers = {
    main = {
      provider_arn               = data.aws_iam_openid_connect_provider.eks.arn
      namespace_service_accounts = ["monitoring:prometheus"]
    }
  }

  tags = local.common_tags
}
