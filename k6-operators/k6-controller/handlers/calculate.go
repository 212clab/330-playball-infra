package handlers

import (
	"encoding/json"
	"net/http"
)

type CalculateRequest struct {
	VUs          int    `json:"vus"`
	InstanceType string `json:"instanceType"`
}

type CalculateResponse struct {
	VUs          int    `json:"vus"`
	InstanceType string `json:"instanceType"`
	Nodes        int    `json:"nodes"`
	Parallelism  int    `json:"parallelism"`
	VUPerPod     int    `json:"vuPerPod"`
}

var instanceCapacity = map[string]int{
	"t3.medium":   1000,
	"t3.large":    2000,
	"t3.xlarge":   3500,
	"t4g.medium":  1500,
	"t4g.large":   3000,
	"t4g.xlarge":  6000,
	"m5.xlarge":   4000,
	"m5.2xlarge":  8000,
	"m6g.medium":  1500,
	"m6g.large":   3000,
	"m6g.xlarge":  6000,
}

// POST /api/calculate
func (h *Handler) HandleCalculate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req CalculateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// Default instance type
	if req.InstanceType == "" {
		req.InstanceType = "t3.xlarge"
	}

	capacity, ok := instanceCapacity[req.InstanceType]
	if !ok {
		capacity = 3500 // default to t3.xlarge
	}

	// Calculate nodes needed
	nodes := (req.VUs + capacity - 1) / capacity
	if nodes < 1 {
		nodes = 1
	}

	// parallelism = nodes (1 pod per node)
	parallelism := nodes
	vuPerPod := req.VUs / parallelism

	resp := CalculateResponse{
		VUs:          req.VUs,
		InstanceType: req.InstanceType,
		Nodes:        nodes,
		Parallelism:  parallelism,
		VUPerPod:     vuPerPod,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}
