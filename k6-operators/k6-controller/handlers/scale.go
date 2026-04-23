package handlers

import (
	"encoding/json"
	"net/http"
)

type ScaleRequest struct {
	DesiredSize int `json:"desiredSize"`
}

func jsonError(w http.ResponseWriter, message string, code int) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]interface{}{
		"error":   true,
		"message": message,
	})
}

// POST /api/scale
func (h *Handler) HandleScale(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		jsonError(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req ScaleRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}

	if req.DesiredSize < 1 {
		jsonError(w, "desiredSize must be at least 1", http.StatusBadRequest)
		return
	}

	if req.DesiredSize > 20 {
		jsonError(w, "desiredSize cannot exceed 20", http.StatusBadRequest)
		return
	}

	err := h.awsService.ScaleNodeGroup(req.DesiredSize)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"status":      "scaling",
		"desiredSize": req.DesiredSize,
		"message":     "Node group scaling initiated",
	})
}
