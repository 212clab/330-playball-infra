#############################################
# Variables
#############################################

variable "aws_region" {
  description = "AWS Region"
  type        = string
  default     = "ap-northeast-1"
}

variable "aws_profile" {
  description = "AWS Profile"
  type        = string
  default     = "ktcloud-loadtest"
}
