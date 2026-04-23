package handlers

import (
	"encoding/json"
	"net/http"
)

// GET /api/metrics?testid=xxx
// Fetches real-time metrics from Prometheus for a specific test
func (h *Handler) HandleMetrics(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	testID := r.URL.Query().Get("testid")

	// Fetch metrics from Prometheus
	metrics, err := h.prometheusService.GetK6TestMetrics(testID)
	if err != nil {
		// Return empty metrics on error
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"error":    err.Error(),
			"disabled": false,
		})
		return
	}

	// Return Prometheus metrics
	response := map[string]interface{}{
		"disabled":      false,
		"vus":           metrics.VUs,
		"rps":           metrics.RPS,
		"totalRequests": metrics.TotalRequests,
		"avgDuration":   metrics.AvgDuration,
		"p50Duration":   metrics.P50Duration,
		"p90Duration":   metrics.P90Duration,
		"p95Duration":   metrics.P95Duration,
		"p99Duration":   metrics.P99Duration,
		"errorRate":     metrics.ErrorRate,
		"checksRate":    metrics.ChecksRate,
		"statusCodes":   metrics.StatusCodes,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}
