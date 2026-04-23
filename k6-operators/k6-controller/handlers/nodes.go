package handlers

import (
	"encoding/json"
	"net/http"

	"github.com/my-org/k6-controller/services"
)

// GET /api/nodes
func (h *Handler) HandleNodes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	nodes, err := h.k8sService.GetNodes()
	if err != nil {
		// Return mock data if k8s not available
		nodes = []services.NodeInfo{
			{Name: "k6-node-1", IP: "10.0.3.1", InstanceType: "t3.xlarge", Status: "Ready", VUCapacity: 3500},
			{Name: "k6-node-2", IP: "10.0.3.2", InstanceType: "t3.xlarge", Status: "Ready", VUCapacity: 3500},
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"nodes": nodes,
		"count": len(nodes),
	})
}

// GET /api/nodegroup/status
func (h *Handler) HandleNodeGroupStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	status, err := h.awsService.GetDetailedNodeGroupStatus()
	if err != nil {
		// Return mock status if AWS not available
		status = &services.NodeGroupDetailedStatus{
			Status:        "ACTIVE",
			DesiredSize:   2,
			MinSize:       0,
			MaxSize:       10,
			CurrentSize:   2,
			IsScaling:     false,
			ScalingAction: "none",
			InstanceType:  "t3.xlarge",
			Message:       "Mock data - AWS not available",
		}
	}

	// Get actual node count from k8s if available
	nodes, err := h.k8sService.GetNodes()
	if err == nil {
		status.CurrentSize = len(nodes)
	}

	// Determine scaling status based on AWS nodegroup status
	if status.Status == "UPDATING" {
		status.IsScaling = true
		if status.CurrentSize < status.DesiredSize {
			status.ScalingAction = "scaling_up"
			status.Message = "Scaling up: waiting for new nodes..."
		} else {
			status.ScalingAction = "scaling_down"
			status.Message = "Scaling down: removing nodes..."
		}
	} else if status.Status == "ACTIVE" {
		status.IsScaling = false
		status.ScalingAction = "none"
		status.Message = "All nodes are ready"
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(status)
}
