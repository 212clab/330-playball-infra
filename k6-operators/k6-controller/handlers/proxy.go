package handlers

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
)

type ProxyLoginRequest struct {
	TargetURL string                 `json:"targetUrl"`
	Account   map[string]interface{} `json:"account"`
}

// HandleProxyLogin proxies login requests to avoid CORS issues
func (h *Handler) HandleProxyLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req ProxyLoginRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// Build target URL (use /load-test prefix to bypass rate limiting)
	loginURL := req.TargetURL + "/load-test/auth/loadtest/login"

	// Marshal account data
	accountJSON, err := json.Marshal(req.Account)
	if err != nil {
		http.Error(w, "Failed to marshal account", http.StatusInternalServerError)
		return
	}

	// Create request to external API
	proxyReq, err := http.NewRequest("POST", loginURL, bytes.NewBuffer(accountJSON))
	if err != nil {
		http.Error(w, "Failed to create request", http.StatusInternalServerError)
		return
	}
	proxyReq.Header.Set("Content-Type", "application/json")
	proxyReq.Header.Set("X-Internal-Api-Key", "CHANGE_ME_INTERNAL_API_KEY")

	// Send request
	client := &http.Client{}
	resp, err := client.Do(proxyReq)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		json.NewEncoder(w).Encode(map[string]interface{}{
			"error":   "Failed to connect to login API",
			"details": err.Error(),
		})
		return
	}
	defer resp.Body.Close()

	// Read response body
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		http.Error(w, "Failed to read response", http.StatusInternalServerError)
		return
	}

	// Forward response
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	w.Write(body)
}
