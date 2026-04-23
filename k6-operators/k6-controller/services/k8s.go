package services

import (
	"context"
	"fmt"
	"os"
	"path/filepath"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// K8sService handles Kubernetes operations for k6 testing
type K8sService struct {
	clientset     *kubernetes.Clientset
	dynamicClient dynamic.Interface
	namespace     string
	localMode     bool
	mockTestRuns  map[string]TestRunStatus // for local mode
}

// NodeInfo represents a k6 runner node
type NodeInfo struct {
	Name         string `json:"name"`
	IP           string `json:"ip"`
	InstanceType string `json:"instanceType"`
	Status       string `json:"status"`
	VUCapacity   int    `json:"vuCapacity"`
}

// TestRunStatus represents the status of a k6 TestRun
type TestRunStatus struct {
	Name        string `json:"name"`
	Status      string `json:"status"`
	VUs         int    `json:"vus"`
	Duration    string `json:"duration"`
	Parallelism int    `json:"parallelism"`
	StartedAt   string `json:"startedAt,omitempty"`
}

// NewK8sService creates a new K8sService instance
func NewK8sService(localMode bool) *K8sService {
	namespace := os.Getenv("K6_NAMESPACE")
	if namespace == "" {
		namespace = "k6-tests"
	}

	// Local mode - no k8s connection needed
	if localMode {
		return &K8sService{
			namespace:    namespace,
			localMode:    true,
			mockTestRuns: make(map[string]TestRunStatus),
		}
	}

	var config *rest.Config
	var err error

	// Try in-cluster config first
	config, err = rest.InClusterConfig()
	if err != nil {
		// Fall back to kubeconfig
		kubeconfig := os.Getenv("KUBECONFIG")
		if kubeconfig == "" {
			kubeconfig = filepath.Join(os.Getenv("HOME"), ".kube", "config")
		}
		config, err = clientcmd.BuildConfigFromFlags("", kubeconfig)
		if err != nil {
			return &K8sService{namespace: namespace, localMode: false, mockTestRuns: make(map[string]TestRunStatus)}
		}
	}

	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		return &K8sService{namespace: namespace, localMode: false, mockTestRuns: make(map[string]TestRunStatus)}
	}

	dynamicClient, err := dynamic.NewForConfig(config)
	if err != nil {
		return &K8sService{clientset: clientset, namespace: namespace, localMode: false, mockTestRuns: make(map[string]TestRunStatus)}
	}

	return &K8sService{
		clientset:     clientset,
		dynamicClient: dynamicClient,
		namespace:     namespace,
		localMode:     false,
		mockTestRuns:  make(map[string]TestRunStatus),
	}
}

// GetNodes returns k6 runner nodes in the cluster
func (s *K8sService) GetNodes() ([]NodeInfo, error) {
	if s.clientset == nil {
		return nil, fmt.Errorf("k8s client not initialized")
	}

	// Node group name from environment (e.g., playball-loadtest-k6-2xlarge)
	nodeGroupName := os.Getenv("EKS_NODE_GROUP_NAME")
	labelSelector := ""
	if nodeGroupName != "" {
		labelSelector = "eks.amazonaws.com/nodegroup=" + nodeGroupName
	}

	nodes, err := s.clientset.CoreV1().Nodes().List(context.TODO(), metav1.ListOptions{
		LabelSelector: labelSelector,
	})
	if err != nil {
		return nil, err
	}

	var nodeInfos []NodeInfo
	for _, node := range nodes.Items {
		ip := ""
		for _, addr := range node.Status.Addresses {
			if addr.Type == corev1.NodeInternalIP {
				ip = addr.Address
				break
			}
		}

		instanceType := node.Labels["node.kubernetes.io/instance-type"]
		if instanceType == "" {
			instanceType = node.Labels["beta.kubernetes.io/instance-type"]
		}

		status := "NotReady"
		for _, cond := range node.Status.Conditions {
			if cond.Type == corev1.NodeReady && cond.Status == corev1.ConditionTrue {
				status = "Ready"
				break
			}
		}

		vuCapacity := getVUCapacity(instanceType)

		nodeInfos = append(nodeInfos, NodeInfo{
			Name:         node.Name,
			IP:           ip,
			InstanceType: instanceType,
			Status:       status,
			VUCapacity:   vuCapacity,
		})
	}

	return nodeInfos, nil
}

// getVUCapacity returns estimated VU capacity for an instance type
func getVUCapacity(instanceType string) int {
	capacityMap := map[string]int{
		"t3.medium":  1000,
		"t3.large":   2000,
		"t3.xlarge":  3500,
		"t4g.medium": 1500,
		"t4g.large":  3000,
		"t4g.xlarge": 6000,
		"m5.xlarge":  4000,
		"m5.2xlarge": 8000,
		"m6g.medium": 1500,
		"m6g.large":  3000,
		"m6g.xlarge": 6000,
	}

	if capacity, ok := capacityMap[instanceType]; ok {
		return capacity
	}
	return 2000 // default
}
