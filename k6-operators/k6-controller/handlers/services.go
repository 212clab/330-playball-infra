package handlers

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/my-org/k6-controller/schemas"
)

// GET /api/services/{service}/endpoints
func (h *Handler) HandleServiceEndpoints(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/services/")
	parts := strings.Split(path, "/")

	if len(parts) < 1 || parts[0] == "" {
		http.Error(w, "Service name required", http.StatusBadRequest)
		return
	}

	serviceName := parts[0]

	// Check if requesting endpoints
	if len(parts) >= 2 && parts[1] == "endpoints" {
		endpoints := schemas.GetServiceEndpoints(serviceName)
		if endpoints == nil {
			http.Error(w, "Service not found", http.StatusNotFound)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(endpoints)
		return
	}

	// Return service info
	service := schemas.GetService(serviceName)
	if service == nil {
		http.Error(w, "Service not found", http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(service)
}
