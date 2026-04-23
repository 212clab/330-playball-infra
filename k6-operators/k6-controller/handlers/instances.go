package handlers

import (
	"encoding/json"
	"net/http"
)

// GET /api/instances?arch=all|x86_64|arm64|graviton
func (h *Handler) HandleInstances(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	arch := r.URL.Query().Get("arch")
	if arch == "" {
		arch = "all"
	}

	instances, err := h.awsService.GetInstanceTypes(arch)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	// Group by architecture
	result := map[string]interface{}{
		"instances": instances,
		"count":     len(instances),
	}

	// If requesting all, group by architecture
	if arch == "all" {
		grouped := map[string][]interface{}{
			"x86_64": {},
			"arm64":  {},
		}
		for _, inst := range instances {
			if inst.IsGraviton {
				grouped["arm64"] = append(grouped["arm64"], inst)
			} else {
				grouped["x86_64"] = append(grouped["x86_64"], inst)
			}
		}
		result["grouped"] = grouped
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}
