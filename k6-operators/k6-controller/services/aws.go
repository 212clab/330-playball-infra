package services

import (
	"context"
	"fmt"
	"os"
	"sort"
	"strings"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/ec2"
	ec2types "github.com/aws/aws-sdk-go-v2/service/ec2/types"
	"github.com/aws/aws-sdk-go-v2/service/eks"
	ekstypes "github.com/aws/aws-sdk-go-v2/service/eks/types"
)

type AWSService struct {
	eksClient     *eks.Client
	ec2Client     *ec2.Client
	clusterName   string
	nodeGroupName string
	region        string
	localMode     bool
}

type InstanceTypeInfo struct {
	Type         string `json:"type"`
	Architecture string `json:"architecture"` // x86_64 or arm64
	VCPU         int    `json:"vcpu"`
	MemoryMiB    int    `json:"memoryMiB"`
	MemoryGB     string `json:"memoryGB"`
	VUCapacity   int    `json:"vuCapacity"`
	Category     string `json:"category"` // general, compute, memory
	IsGraviton   bool   `json:"isGraviton"`
}

func NewAWSService(localMode bool) *AWSService {
	region := os.Getenv("AWS_REGION")
	if region == "" {
		region = "ap-northeast-2"
	}

	clusterName := os.Getenv("EKS_CLUSTER_NAME")
	if clusterName == "" {
		clusterName = "k6-loadtest-eks"
	}

	nodeGroupName := os.Getenv("EKS_NODE_GROUP_NAME")
	if nodeGroupName == "" {
		nodeGroupName = "playball-loadtest-k6-2xlarge"
	}

	// Local mode - no AWS connection needed
	if localMode {
		return &AWSService{
			clusterName:   clusterName,
			nodeGroupName: nodeGroupName,
			region:        region,
			localMode:     true,
		}
	}

	cfg, err := config.LoadDefaultConfig(context.TODO(), config.WithRegion(region))
	if err != nil {
		return &AWSService{
			clusterName:   clusterName,
			nodeGroupName: nodeGroupName,
			region:        region,
			localMode:     false,
		}
	}

	return &AWSService{
		eksClient:     eks.NewFromConfig(cfg),
		ec2Client:     ec2.NewFromConfig(cfg),
		clusterName:   clusterName,
		nodeGroupName: nodeGroupName,
		region:        region,
		localMode:     false,
	}
}

func (s *AWSService) ScaleNodeGroup(desiredSize int) error {
	if s.localMode {
		// Local mode: just log and return success
		fmt.Printf("[LOCAL_MODE] Would scale node group to %d nodes\n", desiredSize)
		return nil
	}

	if s.eksClient == nil {
		return fmt.Errorf("AWS EKS client not initialized")
	}

	input := &eks.UpdateNodegroupConfigInput{
		ClusterName:   &s.clusterName,
		NodegroupName: &s.nodeGroupName,
		ScalingConfig: &ekstypes.NodegroupScalingConfig{
			DesiredSize: int32Ptr(int32(desiredSize)),
		},
	}

	_, err := s.eksClient.UpdateNodegroupConfig(context.TODO(), input)
	return err
}

func (s *AWSService) GetNodeGroupStatus() (string, int, error) {
	if s.localMode {
		// Local mode: return mock status (1 node for local testing)
		return "ACTIVE", 1, nil
	}

	if s.eksClient == nil {
		return "unknown", 0, fmt.Errorf("AWS EKS client not initialized")
	}

	input := &eks.DescribeNodegroupInput{
		ClusterName:   &s.clusterName,
		NodegroupName: &s.nodeGroupName,
	}

	result, err := s.eksClient.DescribeNodegroup(context.TODO(), input)
	if err != nil {
		return "", 0, err
	}

	status := string(result.Nodegroup.Status)
	desiredSize := 0
	if result.Nodegroup.ScalingConfig != nil && result.Nodegroup.ScalingConfig.DesiredSize != nil {
		desiredSize = int(*result.Nodegroup.ScalingConfig.DesiredSize)
	}

	return status, desiredSize, nil
}

// NodeGroupDetailedStatus contains detailed information about node group scaling
type NodeGroupDetailedStatus struct {
	Status        string `json:"status"`
	DesiredSize   int    `json:"desiredSize"`
	MinSize       int    `json:"minSize"`
	MaxSize       int    `json:"maxSize"`
	CurrentSize   int    `json:"currentSize"`
	IsScaling     bool   `json:"isScaling"`
	ScalingAction string `json:"scalingAction"` // "scaling_up", "scaling_down", "none"
	InstanceType  string `json:"instanceType"`
	Message       string `json:"message"`
}

// GetDetailedNodeGroupStatus returns detailed status including scaling activity
func (s *AWSService) GetDetailedNodeGroupStatus() (*NodeGroupDetailedStatus, error) {
	if s.localMode {
		return &NodeGroupDetailedStatus{
			Status:        "ACTIVE",
			DesiredSize:   1,
			MinSize:       1,
			MaxSize:       1,
			CurrentSize:   1,
			IsScaling:     false,
			ScalingAction: "none",
			InstanceType:  "local",
			Message:       "Local mode - single node",
		}, nil
	}

	if s.eksClient == nil {
		return nil, fmt.Errorf("AWS EKS client not initialized")
	}

	input := &eks.DescribeNodegroupInput{
		ClusterName:   &s.clusterName,
		NodegroupName: &s.nodeGroupName,
	}

	result, err := s.eksClient.DescribeNodegroup(context.TODO(), input)
	if err != nil {
		return nil, err
	}

	ng := result.Nodegroup
	status := &NodeGroupDetailedStatus{
		Status: string(ng.Status),
	}

	// Scaling config
	if ng.ScalingConfig != nil {
		if ng.ScalingConfig.DesiredSize != nil {
			status.DesiredSize = int(*ng.ScalingConfig.DesiredSize)
		}
		if ng.ScalingConfig.MinSize != nil {
			status.MinSize = int(*ng.ScalingConfig.MinSize)
		}
		if ng.ScalingConfig.MaxSize != nil {
			status.MaxSize = int(*ng.ScalingConfig.MaxSize)
		}
	}

	// Instance type
	if len(ng.InstanceTypes) > 0 {
		status.InstanceType = ng.InstanceTypes[0]
	}

	// Count running instances from ASG or use health info
	// For now, estimate from status
	if ng.Health != nil && len(ng.Health.Issues) > 0 && ng.Health.Issues[0].Message != nil {
		status.Message = *ng.Health.Issues[0].Message
	}

	// Determine scaling state
	switch ng.Status {
	case ekstypes.NodegroupStatusUpdating:
		status.IsScaling = true
		status.Message = "Updating node group configuration..."
	case ekstypes.NodegroupStatusCreating:
		status.IsScaling = true
		status.ScalingAction = "scaling_up"
		status.Message = "Creating node group..."
	case ekstypes.NodegroupStatusDeleting:
		status.IsScaling = true
		status.ScalingAction = "scaling_down"
		status.Message = "Deleting node group..."
	case ekstypes.NodegroupStatusActive:
		status.IsScaling = false
		status.ScalingAction = "none"
		status.Message = "Node group is active"
	default:
		status.ScalingAction = "none"
	}

	// Get actual node count from k8s (if available)
	// For now, set current size = desired when active
	if !status.IsScaling {
		status.CurrentSize = status.DesiredSize
	}

	return status, nil
}

func int32Ptr(i int32) *int32 {
	return &i
}

// GetInstanceTypes returns available EC2 instance types for k6 load testing
func (s *AWSService) GetInstanceTypes(architecture string) ([]InstanceTypeInfo, error) {
	if s.ec2Client == nil {
		return s.getDefaultInstanceTypes(architecture), nil
	}

	// Filter by families suitable for k6 load testing
	instanceFamilies := []string{"t3", "t3a", "t4g", "m5", "m6i", "m6g", "m7g", "c5", "c6i", "c6g", "c7g"}
	var filters []ec2types.Filter

	// Architecture filter
	if architecture == "arm64" || architecture == "graviton" {
		filters = append(filters, ec2types.Filter{
			Name:   strPtr("processor-info.supported-architecture"),
			Values: []string{"arm64"},
		})
	} else if architecture == "x86_64" || architecture == "amd64" {
		filters = append(filters, ec2types.Filter{
			Name:   strPtr("processor-info.supported-architecture"),
			Values: []string{"x86_64"},
		})
	}

	// Current generation only
	filters = append(filters, ec2types.Filter{
		Name:   strPtr("current-generation"),
		Values: []string{"true"},
	})

	input := &ec2.DescribeInstanceTypesInput{
		Filters: filters,
	}

	var instanceTypes []InstanceTypeInfo

	paginator := ec2.NewDescribeInstanceTypesPaginator(s.ec2Client, input)
	for paginator.HasMorePages() {
		page, err := paginator.NextPage(context.TODO())
		if err != nil {
			return s.getDefaultInstanceTypes(architecture), nil
		}

		for _, it := range page.InstanceTypes {
			typeName := string(it.InstanceType)

			// Filter by families
			matched := false
			for _, family := range instanceFamilies {
				if strings.HasPrefix(typeName, family+".") {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}

			vcpu := 0
			if it.VCpuInfo != nil && it.VCpuInfo.DefaultVCpus != nil {
				vcpu = int(*it.VCpuInfo.DefaultVCpus)
			}

			memoryMiB := 0
			if it.MemoryInfo != nil && it.MemoryInfo.SizeInMiB != nil {
				memoryMiB = int(*it.MemoryInfo.SizeInMiB)
			}

			arch := "x86_64"
			isGraviton := false
			if it.ProcessorInfo != nil && len(it.ProcessorInfo.SupportedArchitectures) > 0 {
				arch = string(it.ProcessorInfo.SupportedArchitectures[0])
				// Graviton processors
				if arch == "arm64" {
					isGraviton = true
				}
			}

			category := getCategoryFromType(typeName)
			vuCapacity := calculateVUCapacity(vcpu, memoryMiB)

			instanceTypes = append(instanceTypes, InstanceTypeInfo{
				Type:         typeName,
				Architecture: arch,
				VCPU:         vcpu,
				MemoryMiB:    memoryMiB,
				MemoryGB:     fmt.Sprintf("%.1f GB", float64(memoryMiB)/1024),
				VUCapacity:   vuCapacity,
				Category:     category,
				IsGraviton:   isGraviton,
			})
		}
	}

	// Sort by VU capacity
	sort.Slice(instanceTypes, func(i, j int) bool {
		return instanceTypes[i].VUCapacity < instanceTypes[j].VUCapacity
	})

	return instanceTypes, nil
}

func (s *AWSService) getDefaultInstanceTypes(architecture string) []InstanceTypeInfo {
	defaults := []InstanceTypeInfo{
		// x86_64
		{Type: "t3.medium", Architecture: "x86_64", VCPU: 2, MemoryMiB: 4096, MemoryGB: "4 GB", VUCapacity: 1000, Category: "general", IsGraviton: false},
		{Type: "t3.large", Architecture: "x86_64", VCPU: 2, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 2000, Category: "general", IsGraviton: false},
		{Type: "t3.xlarge", Architecture: "x86_64", VCPU: 4, MemoryMiB: 16384, MemoryGB: "16 GB", VUCapacity: 3500, Category: "general", IsGraviton: false},
		{Type: "m5.large", Architecture: "x86_64", VCPU: 2, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 2000, Category: "general", IsGraviton: false},
		{Type: "m5.xlarge", Architecture: "x86_64", VCPU: 4, MemoryMiB: 16384, MemoryGB: "16 GB", VUCapacity: 4000, Category: "general", IsGraviton: false},
		{Type: "m5.2xlarge", Architecture: "x86_64", VCPU: 8, MemoryMiB: 32768, MemoryGB: "32 GB", VUCapacity: 8000, Category: "general", IsGraviton: false},
		{Type: "c5.large", Architecture: "x86_64", VCPU: 2, MemoryMiB: 4096, MemoryGB: "4 GB", VUCapacity: 1500, Category: "compute", IsGraviton: false},
		{Type: "c5.xlarge", Architecture: "x86_64", VCPU: 4, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 3000, Category: "compute", IsGraviton: false},
		// ARM64 (Graviton)
		{Type: "t4g.medium", Architecture: "arm64", VCPU: 2, MemoryMiB: 4096, MemoryGB: "4 GB", VUCapacity: 1200, Category: "general", IsGraviton: true},
		{Type: "t4g.large", Architecture: "arm64", VCPU: 2, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 2400, Category: "general", IsGraviton: true},
		{Type: "t4g.xlarge", Architecture: "arm64", VCPU: 4, MemoryMiB: 16384, MemoryGB: "16 GB", VUCapacity: 4200, Category: "general", IsGraviton: true},
		{Type: "m6g.large", Architecture: "arm64", VCPU: 2, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 2400, Category: "general", IsGraviton: true},
		{Type: "m6g.xlarge", Architecture: "arm64", VCPU: 4, MemoryMiB: 16384, MemoryGB: "16 GB", VUCapacity: 4800, Category: "general", IsGraviton: true},
		{Type: "m7g.large", Architecture: "arm64", VCPU: 2, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 2600, Category: "general", IsGraviton: true},
		{Type: "m7g.xlarge", Architecture: "arm64", VCPU: 4, MemoryMiB: 16384, MemoryGB: "16 GB", VUCapacity: 5200, Category: "general", IsGraviton: true},
		{Type: "c6g.large", Architecture: "arm64", VCPU: 2, MemoryMiB: 4096, MemoryGB: "4 GB", VUCapacity: 1800, Category: "compute", IsGraviton: true},
		{Type: "c6g.xlarge", Architecture: "arm64", VCPU: 4, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 3600, Category: "compute", IsGraviton: true},
		{Type: "c7g.large", Architecture: "arm64", VCPU: 2, MemoryMiB: 4096, MemoryGB: "4 GB", VUCapacity: 2000, Category: "compute", IsGraviton: true},
		{Type: "c7g.xlarge", Architecture: "arm64", VCPU: 4, MemoryMiB: 8192, MemoryGB: "8 GB", VUCapacity: 4000, Category: "compute", IsGraviton: true},
	}

	if architecture == "arm64" || architecture == "graviton" {
		var filtered []InstanceTypeInfo
		for _, it := range defaults {
			if it.IsGraviton {
				filtered = append(filtered, it)
			}
		}
		return filtered
	} else if architecture == "x86_64" || architecture == "amd64" {
		var filtered []InstanceTypeInfo
		for _, it := range defaults {
			if !it.IsGraviton {
				filtered = append(filtered, it)
			}
		}
		return filtered
	}

	return defaults
}

func getCategoryFromType(typeName string) string {
	if strings.HasPrefix(typeName, "c") {
		return "compute"
	} else if strings.HasPrefix(typeName, "r") || strings.HasPrefix(typeName, "x") {
		return "memory"
	}
	return "general"
}

func calculateVUCapacity(vcpu, memoryMiB int) int {
	// Rough estimate: k6 uses ~1-2MB per VU
	// Memory is usually the bottleneck
	memoryCapacity := memoryMiB / 2 // ~2MB per VU
	cpuCapacity := vcpu * 1000      // ~1000 VU per vCPU

	// Take the minimum
	if memoryCapacity < cpuCapacity {
		return memoryCapacity
	}
	return cpuCapacity
}

func strPtr(s string) *string {
	return &s
}
