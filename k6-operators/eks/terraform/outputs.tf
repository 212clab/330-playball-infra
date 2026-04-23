#############################################
# Outputs
#############################################

output "cluster_name" {
  description = "EKS cluster name"
  value       = data.aws_eks_cluster.this.name
}

output "cluster_endpoint" {
  description = "EKS cluster endpoint"
  value       = data.aws_eks_cluster.this.endpoint
}

output "cluster_version" {
  description = "EKS cluster version"
  value       = data.aws_eks_cluster.this.version
}

output "vpc_id" {
  description = "VPC ID"
  value       = data.aws_vpc.main.id
}

output "vpc_cidr" {
  description = "VPC CIDR"
  value       = data.aws_vpc.main.cidr_block
}

output "private_subnet_ids" {
  description = "Private subnet IDs"
  value       = data.aws_subnets.private.ids
}

output "public_subnet_ids" {
  description = "Public subnet IDs"
  value       = data.aws_subnets.public.ids
}

output "infra_nodegroup" {
  description = "Infra node group info"
  value = {
    name           = data.aws_eks_node_group.infra.node_group_name
    instance_types = data.aws_eks_node_group.infra.instance_types
    scaling_config = data.aws_eks_node_group.infra.scaling_config
  }
}

output "k6_nodegroup" {
  description = "K6 node group info"
  value = {
    name           = data.aws_eks_node_group.k6.node_group_name
    instance_types = data.aws_eks_node_group.k6.instance_types
    scaling_config = data.aws_eks_node_group.k6.scaling_config
  }
}

output "k6_controller_role_arn" {
  description = "k6-controller IRSA role ARN"
  value       = module.k6_controller_irsa.iam_role_arn
}

output "prometheus_role_arn" {
  description = "Prometheus IRSA role ARN"
  value       = module.prometheus_irsa.iam_role_arn
}

output "kubeconfig_command" {
  description = "Command to update kubeconfig"
  value       = "aws eks update-kubeconfig --name ${data.aws_eks_cluster.this.name} --region ${var.aws_region} --profile ${var.aws_profile}"
}
