package handlers

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/my-org/k6-controller/schemas"
)

// GET /api/schemas/{service}/{endpoint}
func (h *Handler) HandleSchemas(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/schemas/")
	parts := strings.Split(path, "/")

	if len(parts) < 2 {
		http.Error(w, "Service and endpoint required", http.StatusBadRequest)
		return
	}

	serviceName := parts[0]
	endpointName := parts[1]

	schema := schemas.GetSchema(serviceName, endpointName)
	if schema == nil {
		http.Error(w, "Schema not found", http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(schema)
}

// POST /api/validate
func (h *Handler) HandleValidate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		Service     string                   `json:"service"`
		Endpoint    string                   `json:"endpoint"`
		RequestData []map[string]interface{} `json:"requestData"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	errors := schemas.ValidateRequestData(req.Service, req.Endpoint, req.RequestData)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"valid":  len(errors) == 0,
		"errors": errors,
		"count":  len(req.RequestData),
	})
}
