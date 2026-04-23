package handlers

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/my-org/k6-controller/schemas"
	"github.com/my-org/k6-controller/services"
)

type TestRunRequest struct {
	Service      string                   `json:"service"`
	Endpoint     string                   `json:"endpoint"`
	VUs          int                      `json:"vus"`
	Duration     string                   `json:"duration"`
	InstanceType string                   `json:"instanceType"`
	Nodes        int                      `json:"nodes"` // Number of nodes for parallelism
	RequestData  []map[string]interface{} `json:"requestData"`
	AuthMode     string                   `json:"authMode"` // "single" or "multiple"
	AuthTokens   []string                 `json:"authTokens"`
	TargetURL    string                   `json:"targetUrl"`
	Stages       []map[string]interface{} `json:"stages,omitempty"` // ramping-vus: [{"duration":"2m","target":500}, ...]
	MatchIDs     string                   `json:"matchIds,omitempty"` // flow 계열: "100" 또는 "100,101,102" (iter 별 로테이션)
}

// POST /api/testrun
func (h *Handler) HandleTestRun(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		h.createTestRun(w, r)
	case http.MethodGet:
		h.listTestRuns(w, r)
	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}

// GET/DELETE /api/testrun/{name}
func (h *Handler) HandleTestRunByName(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/api/testrun/")
	if name == "" {
		http.Error(w, "TestRun name required", http.StatusBadRequest)
		return
	}

	switch r.Method {
	case http.MethodGet:
		h.getTestRun(w, r, name)
	case http.MethodDelete:
		h.deleteTestRun(w, r, name)
	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}

func (h *Handler) createTestRun(w http.ResponseWriter, r *http.Request) {
	// Get user email from context (set by OAuth middleware)
	triggeredBy := "local-user"
	if email := r.Context().Value("user_email"); email != nil {
		triggeredBy = email.(string)
	}
	log.Printf("[createTestRun] Request received: %s %s (triggered by: %s)", r.Method, r.URL.Path, triggeredBy)

	// Note: Cleanup now happens via /api/cleanup button before test start
	// This is a fallback in case user skips the cleanup button
	if h.k8sService != nil {
		if err := h.k8sService.CleanupAllTestRuns(); err != nil {
			log.Printf("[createTestRun] Warning: cleanup failed: %v", err)
		}
	}

	// Force reset running state (in case previous test left it stuck)
	h.runningMu.Lock()
	h.running = false
	h.runningMu.Unlock()

	var req TestRunRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		log.Printf("[createTestRun] JSON decode error: %v", err)
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	log.Printf("[createTestRun] Parsed request: service=%s endpoint=%s vus=%d", req.Service, req.Endpoint, req.VUs)

	// Validate request data against schema
	// Skip validation for empty request data (no-param endpoints)
	var errors []string
	if len(req.RequestData) > 0 {
		errors = schemas.ValidateRequestData(req.Service, req.Endpoint, req.RequestData)
	}
	if len(errors) > 0 {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		json.NewEncoder(w).Encode(map[string]interface{}{
			"error":  "Schema validation failed",
			"errors": errors,
		})
		return
	}

	// Validate auth tokens for endpoints requiring auth
	endpoint := schemas.GetEndpoint(req.Service, req.Endpoint)
	if endpoint != nil && endpoint.RequiresAuth && len(req.AuthTokens) == 0 {
		http.Error(w, "Auth tokens required for this endpoint", http.StatusBadRequest)
		return
	}

	// Generate test run name: {userId}-{MMDDHHMMSS}
	userId := triggeredBy
	if atIndex := strings.Index(triggeredBy, "@"); atIndex > 0 {
		userId = triggeredBy[:atIndex] // remove @domain
	}
	testName := fmt.Sprintf("%s-%s", userId, time.Now().Format("0102150405"))

	h.runningMu.Lock()
	h.running = true
	h.runningMu.Unlock()

	// Set test info for presence feature
	h.SetTestInfo(&TestInfo{
		Name:        testName,
		TriggeredBy: triggeredBy,
		Service:     req.Service,
		Endpoint:    req.Endpoint,
		VUs:         req.VUs,
		Duration:    req.Duration,
		StartedAt:   time.Now().Format("15:04:05"),
	})

	// Local mode: run k6 directly
	if h.localMode {
		go h.runLocalTest(testName, req, triggeredBy)

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"name":        testName,
			"status":      "running",
			"vus":         1,
			"duration":    "10s",
			"parallelism": 1,
			"mode":        "local",
		})
		return
	}

	// Cluster mode: create TestRun CRD
	// Use node count as parallelism (1 pod per node)
	parallelism := req.Nodes
	if parallelism < 1 {
		parallelism = 1
	}
	// Parallelism cannot exceed VUs (k6-operator requirement)
	if parallelism > req.VUs {
		parallelism = req.VUs
	}

	// Create TestRun via k8s
	log.Printf("[createTestRun] Creating TestRun: name=%s parallelism=%d triggeredBy=%s", testName, parallelism, triggeredBy)
	err := h.k8sService.CreateTestRun(testName, req.Service, req.Endpoint, req.TargetURL, req.VUs, req.Duration, parallelism, req.RequestData, req.AuthMode, req.AuthTokens, triggeredBy)
	if err != nil {
		log.Printf("[createTestRun] ERROR creating TestRun: %v", err)
		h.sendError(fmt.Sprintf("TestRun 생성 실패: %v", err))
		h.runningMu.Lock()
		h.running = false
		h.runningMu.Unlock()
		h.ClearTestInfo()
		http.Error(w, fmt.Sprintf("Failed to create TestRun: %v", err), http.StatusInternalServerError)
		return
	}
	log.Printf("[createTestRun] TestRun created successfully: %s", testName)

	// Start monitoring in background (pass expected parallelism for pod waiting)
	go h.monitorTestRun(testName, req, triggeredBy, parallelism)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"name":        testName,
		"status":      "created",
		"vus":         req.VUs,
		"duration":    req.Duration,
		"parallelism": parallelism,
		"mode":        "cluster",
	})
}

// runLocalTest runs k6 locally (for LOCAL_MODE)
func (h *Handler) runLocalTest(name string, req TestRunRequest, triggeredBy string) {
	defer func() {
		h.runningMu.Lock()
		h.running = false
		h.runningMu.Unlock()
		h.ClearTestInfo()
	}()

	// Default values for local mode
	vus := req.VUs
	if vus == 0 {
		vus = 1
	}
	duration := req.Duration
	if duration == "" {
		duration = "30s"
	}

	h.sendMessage("========================================")
	h.sendMessage("           LOCAL MODE TEST")
	h.sendMessage("========================================")
	h.sendMessage(fmt.Sprintf("  Test ID    : %s", name))
	h.sendMessage(fmt.Sprintf("  Triggered  : %s", triggeredBy))
	h.sendMessage(fmt.Sprintf("  Service    : %s", req.Service))
	h.sendMessage(fmt.Sprintf("  Endpoint   : %s", req.Endpoint))
	h.sendMessage(fmt.Sprintf("  VUs        : %d", vus))
	h.sendMessage(fmt.Sprintf("  Duration   : %s", duration))
	h.sendMessage("========================================")
	h.sendMessage("")

	// Get script path (uses existing JS files from scripts/ directory)
	scriptPath, err := h.localRunner.GetScriptPath(req.Service, req.Endpoint)
	if err != nil {
		h.sendMessage(fmt.Sprintf("Error: %v", err))
		return
	}

	h.sendMessage(fmt.Sprintf("Script: %s", scriptPath))

	// Prepare tokens (large sets written to file for SharedArray)
	tokenFilePath, err := h.localRunner.PrepareTokens(req.AuthTokens)
	if err != nil {
		h.sendMessage(fmt.Sprintf("Error preparing tokens: %v", err))
		return
	}

	h.sendMessage("")

	// Build environment variables
	env := map[string]string{
		"SERVICE":    req.Service,
		"ENDPOINT":   req.Endpoint,
		"TARGET_URL": req.TargetURL,
		"AUTH_MODE":  req.AuthMode,
	}

	// Pass tokens via env var or file path
	if tokenFilePath != "" {
		env["AUTH_TOKENS_FILE"] = tokenFilePath
		h.sendMessage(fmt.Sprintf("Tokens: %d (loaded from file)", len(req.AuthTokens)))
	} else if len(req.AuthTokens) > 0 {
		tokensJSON, _ := json.Marshal(req.AuthTokens)
		env["AUTH_TOKENS"] = string(tokensJSON)
		h.sendMessage(fmt.Sprintf("Tokens: %d (env var)", len(req.AuthTokens)))
	}

	// Pass request data as JSON
	if len(req.RequestData) > 0 {
		requestDataJSON, _ := json.Marshal(req.RequestData)
		env["REQUEST_DATA"] = string(requestDataJSON)
	}

	// Pass stages (ramping-vus schedule) — stress / spike / soak 용
	if len(req.Stages) > 0 {
		stagesJSON, _ := json.Marshal(req.Stages)
		env["STAGES_JSON"] = string(stagesJSON)
		h.sendMessage(fmt.Sprintf("Stages     : %s", string(stagesJSON)))
	}

	// Pass MATCH_IDS (쉼표 구분 리스트) for flow-type scripts
	if req.MatchIDs != "" {
		env["MATCH_IDS"] = req.MatchIDs
		h.sendMessage(fmt.Sprintf("Match IDs  : %s", req.MatchIDs))
	}

	if err := h.localRunner.RunTest(name, scriptPath, vus, duration, env); err != nil {
		h.sendMessage(fmt.Sprintf("Error starting k6: %v", err))
		return
	}

	// Wait for completion
	for {
		_, status, _ := h.localRunner.GetStatus()
		if status == "completed" || status == "error" || status == "cancelled" {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}

	h.sendMessage("")
	h.sendMessage("========================================")
	h.sendMessage("        LOCAL TEST COMPLETED")
	h.sendMessage("========================================")
}

func (h *Handler) monitorTestRun(name string, req TestRunRequest, triggeredBy string, expectedParallelism int) {
	// Clear any previously collected dashboards
	h.ClearCollectedDashboards()

	defer func() {
		h.runningMu.Lock()
		h.running = false
		h.runningMu.Unlock()
		h.ClearTestInfo()

		// NOTE: No auto-cleanup here. Cleanup happens at START of next test.
		// This ensures we have time to collect all pod logs before deletion.
	}()

	h.sendMessage("========================================")
	h.sendMessage("          CLUSTER MODE TEST")
	h.sendMessage("========================================")
	h.sendMessage(fmt.Sprintf("  Test ID    : %s", name))
	h.sendMessage(fmt.Sprintf("  Triggered  : %s", triggeredBy))
	h.sendMessage(fmt.Sprintf("  Service    : %s", req.Service))
	h.sendMessage(fmt.Sprintf("  Endpoint   : %s", req.Endpoint))
	h.sendMessage(fmt.Sprintf("  Target URL : %s", resolveEndpointURL(req.TargetURL, req.Service, req.Endpoint)))
	h.sendMessage(fmt.Sprintf("  VUs        : %d", req.VUs))
	h.sendMessage(fmt.Sprintf("  Duration   : %s", req.Duration))
	h.sendMessage(fmt.Sprintf("  Parallelism: %d pods", expectedParallelism))
	h.sendMessage(fmt.Sprintf("  Data items : %d (cycling)", len(req.RequestData)))
	h.sendMessage(fmt.Sprintf("  Auth mode  : %s (%d tokens)", req.AuthMode, len(req.AuthTokens)))
	h.sendMessage("========================================")

	// Wait for runner pods to be ready
	if expectedParallelism > 1 {
		h.sendMessage("")
		h.sendMessage(fmt.Sprintf("Runner pods 대기 중... (예상: %d pods)", expectedParallelism))

		podCount, statuses, err := h.k8sService.WaitForRunnerPods(name, expectedParallelism, 90*time.Second)
		if err != nil {
			h.sendWarning(fmt.Sprintf("Pod 대기 타임아웃: %v", err))
		}

		if podCount < expectedParallelism {
			h.sendWarning(fmt.Sprintf("주의: %d/%d pods만 생성됨 (k6-operator 이슈 가능성)", podCount, expectedParallelism))
			for _, status := range statuses {
				h.sendMessage(fmt.Sprintf("  - %s", status))
			}
		} else {
			h.sendSuccess(fmt.Sprintf("Runner pods 준비 완료: %d pods", podCount))
		}
		h.sendMessage("")
	}
	h.sendMessage("")

	// Monitor loop - poll every 2 seconds for faster log streaming
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	// Calculate timeout based on duration
	var timeoutDuration time.Duration
	if req.Duration == "1x" {
		// Single shot mode: 5 minutes timeout (enough for pod startup + execution)
		timeoutDuration = 5 * time.Minute
	} else {
		duration, _ := time.ParseDuration(req.Duration)
		timeoutDuration = duration + 2*time.Minute // duration + 2min buffer
	}
	timeout := time.After(timeoutDuration)

	// Track displayed errors and logs to avoid duplicates
	displayedErrors := make(map[string]bool)
	displayedLogLines := 0
	isRunning := false
	consecutiveErrors := 0
	maxConsecutiveErrors := 5

	for {
		select {
		case <-ticker.C:
			detailed, err := h.k8sService.GetTestRunDetailedStatus(name)
			if err != nil {
				consecutiveErrors++
				if consecutiveErrors >= maxConsecutiveErrors {
					log.Printf("[monitorTestRun] Too many consecutive errors (%d), stopping monitor", consecutiveErrors)
					h.sendError(fmt.Sprintf("TestRun '%s' 상태 확인 실패 - 모니터링 종료", name))
					return
				}
				h.sendMessage(fmt.Sprintf("Status check: running (retry %d/%d)", consecutiveErrors, maxConsecutiveErrors))
			} else {
				// Reset consecutive errors on success
				consecutiveErrors = 0

				status := detailed.Stage
				if detailed.PodPhase != "" {
					statusMsg := fmt.Sprintf("Status: %s (Pod: %s)", status, detailed.PodPhase)
					// Use warning color for pending/creating states
					if detailed.PodPhase == "Pending" || detailed.PodPhase == "ContainerCreating" {
						h.sendWarning(statusMsg)
					} else {
						h.sendMessage(statusMsg)
					}
				} else {
					h.sendMessage(fmt.Sprintf("Status: %s", status))
				}

				// Display pod errors
				for _, errMsg := range detailed.PodErrors {
					if !displayedErrors[errMsg] {
						h.sendError(errMsg)
						displayedErrors[errMsg] = true
					}
				}

				// Stream logs while test is running or initializing
				// k6-operator stages: created -> initialized -> started -> finished
				// Runner pods may already be producing logs during "initialized" stage
				if status == "started" || status == "initialized" || (status == "finished" && !isRunning) {
					// Check if runner pods exist and have logs
					hasLogs := h.hasRunnerPodLogs(name)
					if hasLogs && !isRunning {
						isRunning = true
						h.sendMessage("")
						h.sendMessage("=== k6 실행 중 ===")
					}
					if isRunning {
						displayedLogLines = h.streamNewLogs(name, displayedLogLines)
					}
				}

				// Check if test is finished
				// Trust both TestRun stage AND Pod phase for completion detection
				// TestRun stage "finished" is the primary signal
				// Pod phase "Succeeded" is a backup signal (k6-operator may have delays)
				isFinished := status == "finished"
				isPodSucceeded := detailed.PodPhase == "Succeeded" && isRunning

				if isFinished || isPodSucceeded {
					// Wait for all pods to finish writing logs
					time.Sleep(3 * time.Second)
					h.displayPodLogs(name)
					h.sendSuccess(fmt.Sprintf("TestRun '%s' 완료", name))
					// Auto cleanup after 1 minute
					go h.cleanupTestRun(name)
					return
				}
				if status == "error" || detailed.PodPhase == "Failed" {
					h.displayPodLogs(name)
					h.sendError(fmt.Sprintf("TestRun '%s' 오류로 중단됨", name))
					return
				}
			}
		case <-timeout:
			h.sendError(fmt.Sprintf("TestRun '%s' 시간 초과로 중단됨", name))
			return
		}
	}
}

// displayPodLogs fetches and displays k6 pod logs with aggregation
func (h *Handler) displayPodLogs(name string) {
	h.sendMessage("결과 수집 중...")

	// First, check if we already collected dashboards during streaming
	// This is the preferred source as pods may be deleted before we can fetch logs
	collectedDashboards := h.GetCollectedDashboards()
	log.Printf("[displayPodLogs] Already collected %d dashboards during streaming", len(collectedDashboards))

	// Get expected pod count from k8s (may be 0 if pods already deleted)
	expectedPods := h.k8sService.GetRunnerPodCount(name)
	if expectedPods == 0 && len(collectedDashboards) > 0 {
		// Pods deleted but we have collected dashboards - use those
		expectedPods = len(collectedDashboards)
	}
	log.Printf("[displayPodLogs] Expected %d runner pods for %s", expectedPods, name)

	var dashboards []map[string]interface{}
	var logs []string
	var err error

	// If we already have dashboards from streaming, use them directly
	if len(collectedDashboards) > 0 {
		dashboards = collectedDashboards
		h.sendMessage(fmt.Sprintf("결과 수집 완료 (%d pods)", len(dashboards)))
		log.Printf("[displayPodLogs] Using %d pre-collected dashboards", len(dashboards))
	} else {
		// Fallback: try to fetch from pods (may fail if pods deleted)
		lastCount := 0
		for retry := 0; retry < 10; retry++ {
			logs, err = h.k8sService.GetPodLogs(name, 500)
			if err != nil {
				log.Printf("[displayPodLogs] Error getting logs: %v", err)
				time.Sleep(2 * time.Second)
				continue
			}

			if len(logs) == 0 {
				time.Sleep(2 * time.Second)
				continue
			}

			// Collect all STATS_DASHBOARD entries for aggregation
			dashboards = nil
			for _, line := range logs {
				if idx := strings.Index(line, "[STATS_DASHBOARD]"); idx >= 0 {
					jsonStr := line[idx+17:]
					var dash map[string]interface{}
					if err := json.Unmarshal([]byte(jsonStr), &dash); err == nil {
						dashboards = append(dashboards, dash)
					}
				}
			}

			log.Printf("[displayPodLogs] Retry %d: Found %d/%d STATS_DASHBOARD entries", retry, len(dashboards), expectedPods)

			// If we found all expected dashboards, we're done
			if len(dashboards) >= expectedPods && expectedPods > 0 {
				log.Printf("[displayPodLogs] All %d pod results collected", expectedPods)
				break
			}

			// If count increased, reset retry counter to give more time
			if len(dashboards) > lastCount {
				lastCount = len(dashboards)
				h.sendMessage(fmt.Sprintf("결과 수집 중... (%d/%d pods)", len(dashboards), expectedPods))
			}

			// Wait and retry to get more pod logs
			time.Sleep(3 * time.Second)
		}
	}

	if len(dashboards) == 0 && len(logs) == 0 {
		h.sendMessage("No logs available (pod may have terminated)")
		return
	}

	// Aggregate multiple pod results
	if len(dashboards) > 1 {
		aggregated := h.aggregateDashboards(dashboards)
		h.displayAggregatedSummary(aggregated, len(dashboards))
		// Send aggregated STATS_DASHBOARD for frontend
		if jsonBytes, err := json.Marshal(aggregated); err == nil {
			h.sendMessage("[STATS_DASHBOARD]" + string(jsonBytes))
		}
		return
	}

	// Single pod - still send STATS_DASHBOARD for frontend
	if len(dashboards) == 1 {
		if jsonBytes, err := json.Marshal(dashboards[0]); err == nil {
			h.sendMessage("[STATS_DASHBOARD]" + string(jsonBytes))
		}
	}

	foundSummary := false
	inSummaryBlock := false

	for _, line := range logs {
		trimmed := strings.TrimSpace(line)

		if trimmed == "" {
			if inSummaryBlock {
				h.sendMessage("")
			}
			continue
		}
		if strings.Contains(line, "[VU") {
			continue
		}
		if trimmed == "{" || trimmed == "}" || trimmed == "]" || trimmed == "[" {
			continue
		}
		if strings.HasPrefix(trimmed, `"`) && strings.Contains(trimmed, `:`) {
			continue
		}
		// Skip STATS_DASHBOARD JSON (parsed separately for frontend)
		if strings.Contains(line, "[STATS_DASHBOARD]") {
			continue
		}

		if strings.Contains(line, "K6 TEST SUMMARY") || strings.Contains(line, "테스트 결과") || strings.Contains(line, "================") || strings.Contains(line, "+----------") {
			inSummaryBlock = true
			foundSummary = true
			h.sendMessage(line)
			continue
		}

		if inSummaryBlock {
			h.sendMessage(line)
			continue
		}

		isSummaryLine := strings.Contains(line, "..:")
		isCheckLine := strings.Contains(line, "checks") || strings.Contains(line, "✓") || strings.Contains(line, "✗")
		isMetricLine := strings.Contains(line, "http_") || strings.Contains(line, "iteration") ||
			strings.Contains(line, "vus") || strings.Contains(line, "data_")

		if isSummaryLine || isCheckLine || isMetricLine {
			foundSummary = true
			if strings.Contains(line, "checks_succeeded") {
				line = formatCheckLine(line, true)
			} else if strings.Contains(line, "checks_failed") {
				line = formatCheckLine(line, false)
			}
			h.sendMessage(line)
		}
	}

	if !foundSummary {
		h.sendMessage("")
		h.sendMessage("========================================")
		h.sendMessage("           k6 TEST RESULTS")
		h.sendMessage("========================================")
		h.sendMessage("Summary not available (test may have ended too quickly)")
		h.sendMessage("========================================")
		h.sendMessage("")
	}
}

// aggregateDashboards combines multiple pod STATS_DASHBOARD results
func (h *Handler) aggregateDashboards(dashboards []map[string]interface{}) map[string]interface{} {
	var totalReqs float64
	var totalRps float64
	var latencySum, latencyCount float64
	statusCodes := make(map[string]float64)

	for _, dash := range dashboards {
		if overall, ok := dash["overall"].(map[string]interface{}); ok {
			if tr, ok := overall["totalRequests"].(float64); ok {
				totalReqs += tr
			}
			if rps, ok := overall["rps"].(float64); ok {
				totalRps += rps
			}
			if lat, ok := overall["latency"].(map[string]interface{}); ok {
				if avg, ok := lat["avg"].(float64); ok {
					if tr, ok := overall["totalRequests"].(float64); ok && tr > 0 {
						latencySum += avg * tr
						latencyCount += tr
					}
				}
			}
			if sc, ok := overall["statusCodes"].(map[string]interface{}); ok {
				for code, count := range sc {
					if c, ok := count.(float64); ok {
						statusCodes[code] += c
					}
				}
			}
		}
	}

	avgLatency := float64(0)
	if latencyCount > 0 {
		avgLatency = latencySum / latencyCount
	}

	// Build aggregated result
	return map[string]interface{}{
		"overall": map[string]interface{}{
			"totalRequests": totalReqs,
			"rps":           totalRps,
			"latency": map[string]interface{}{
				"avg": avgLatency,
			},
			"statusCodes": statusCodes,
		},
		"podCount": len(dashboards),
	}
}

// displayAggregatedSummary shows combined results from multiple pods
func (h *Handler) displayAggregatedSummary(agg map[string]interface{}, podCount int) {
	overall := agg["overall"].(map[string]interface{})
	total := overall["totalRequests"].(float64)
	rps := overall["rps"].(float64)
	lat := overall["latency"].(map[string]interface{})
	avg := lat["avg"].(float64)
	sc := overall["statusCodes"].(map[string]interface{})

	ok2xx := sc["200"].(float64) + sc["201"].(float64)
	err4xx := sc["401"].(float64) + sc["403"].(float64) + sc["404"].(float64) + sc["409"].(float64) + sc["429"].(float64)
	err5xx := sc["500"].(float64) + sc["502"].(float64) + sc["503"].(float64)

	h.sendMessage("")
	h.sendMessage("+--------------------------------------------------------------------------+")
	h.sendMessage(fmt.Sprintf("|              총합 결과 (%d pods 합산)                              ", podCount))
	h.sendMessage("+--------------------------------------------------------------------------+")
	h.sendMessage(fmt.Sprintf("|  요청: %7.0f  |  2xx: %7.0f  |  4xx: %7.0f  |  5xx: %7.0f  |", total, ok2xx, err4xx, err5xx))
	h.sendMessage("+--------------------------------------------------------------------------+")
	h.sendMessage(fmt.Sprintf("|  평균 응답: %6.0fms  |  처리량: %.1f req/s                          |", avg, rps))
	h.sendMessage("+--------------------------------------------------------------------------+")
	h.sendMessage("")
}

// formatCheckLine formats check result lines for better visibility
// Input:  "    checks_succeeded...: 100.00% 30 out of 30"
// Output: "    checks_succeeded...: 100.00% [30/30]"
func formatCheckLine(line string, isSuccess bool) string {
	// Find "X out of Y" pattern and replace with [X/Y]
	parts := strings.Split(line, " out of ")
	if len(parts) != 2 {
		return line
	}

	// Extract the number before "out of"
	leftParts := strings.Fields(parts[0])
	if len(leftParts) == 0 {
		return line
	}
	successCount := leftParts[len(leftParts)-1]

	// Extract the number after "out of"
	rightParts := strings.Fields(parts[1])
	if len(rightParts) == 0 {
		return line
	}
	totalCount := rightParts[0]

	// Rebuild the line with [X/Y] format
	prefix := strings.Join(leftParts[:len(leftParts)-1], " ")
	formatted := fmt.Sprintf("%s [%s/%s]", prefix, successCount, totalCount)

	return formatted
}

// streamNewLogs fetches and displays only new log lines since last check
// Also captures STATS_DASHBOARD entries for aggregation
func (h *Handler) streamNewLogs(name string, lastLineCount int) int {
	logs, err := h.k8sService.GetPodLogs(name, 200)
	if err != nil || len(logs) == 0 {
		return lastLineCount
	}

	// Only show new lines
	if len(logs) > lastLineCount {
		for i := lastLineCount; i < len(logs); i++ {
			line := logs[i]
			trimmed := strings.TrimSpace(line)

			// Skip empty lines
			if trimmed == "" {
				continue
			}

			// Capture STATS_DASHBOARD for aggregation (before pod is deleted)
			// Don't display raw JSON in logs - just capture for frontend
			if idx := strings.Index(line, "[STATS_DASHBOARD]"); idx >= 0 {
				jsonStr := line[idx+17:]
				var dashboard map[string]interface{}
				if err := json.Unmarshal([]byte(jsonStr), &dashboard); err == nil {
					h.AddCollectedDashboard(dashboard)
					log.Printf("[streamNewLogs] Captured STATS_DASHBOARD, total collected: %d", len(h.GetCollectedDashboards()))
				}
				continue // Don't show raw JSON in log output
			}

			// Skip JSON config blocks
			if strings.HasPrefix(trimmed, `"`) || strings.HasPrefix(trimmed, `{`) || strings.HasPrefix(trimmed, `}`) || strings.HasPrefix(trimmed, `[`) || strings.HasPrefix(trimmed, `]`) {
				continue
			}

			// Skip k6 progress bar logs but keep console.log output
			if strings.Contains(line, "default") && strings.Contains(line, "VUs") && strings.Contains(line, "max") {
				continue
			}

			// Show all other log lines (progress, errors, metrics, etc.)
			h.sendMessage(line)
		}
	}

	return len(logs)
}

// hasRunnerPodLogs checks if there are any logs available from runner pods
func (h *Handler) hasRunnerPodLogs(name string) bool {
	logs, err := h.k8sService.GetPodLogs(name, 10)
	if err != nil {
		return false
	}
	return len(logs) > 0
}

// cleanupTestRun deletes the TestRun and related resources after completion
func (h *Handler) cleanupTestRun(name string) {
	// Wait before cleanup to allow log inspection
	time.Sleep(60 * time.Second)

	if err := h.k8sService.DeleteTestRun(name); err != nil {
		h.sendMessage(fmt.Sprintf("Cleanup warning: %v", err))
	} else {
		h.sendMessage(fmt.Sprintf("TestRun '%s' cleaned up", name))
	}
}

func (h *Handler) listTestRuns(w http.ResponseWriter, r *http.Request) {
	// Local mode: return current local test status
	if h.localMode {
		var testRuns []services.TestRunStatus
		if h.localRunner != nil {
			testName, status, startedAt := h.localRunner.GetStatus()
			if testName != "" && status == "running" {
				testRuns = append(testRuns, services.TestRunStatus{
					Name:      testName,
					Status:    status,
					StartedAt: startedAt.Format(time.RFC3339),
				})
			}
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"testRuns": testRuns,
			"count":    len(testRuns),
			"mode":     "local",
		})
		return
	}

	// Cluster mode
	testRuns, err := h.k8sService.ListTestRuns()
	if err != nil {
		testRuns = []services.TestRunStatus{}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"testRuns": testRuns,
		"count":    len(testRuns),
		"mode":     "cluster",
	})
}

func (h *Handler) getTestRun(w http.ResponseWriter, r *http.Request, name string) {
	status, err := h.k8sService.GetTestRunStatus(name)
	if err != nil {
		http.Error(w, "TestRun not found", http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"name":   name,
		"status": status,
	})
}

func (h *Handler) deleteTestRun(w http.ResponseWriter, r *http.Request, name string) {
	// Local mode: stop k6 process directly
	if h.localMode {
		if h.localRunner != nil {
			h.localRunner.StopTest()
			h.sendMessage(fmt.Sprintf("TestRun '%s' stopped (local mode)", name))
		}

		h.runningMu.Lock()
		h.running = false
		h.runningMu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"name":   name,
			"status": "stopped",
		})
		return
	}

	// Always reset running state first (even if delete fails)
	h.runningMu.Lock()
	h.running = false
	h.runningMu.Unlock()

	// Cluster mode: delete TestRun CRD
	err := h.k8sService.DeleteTestRun(name)
	if err != nil {
		log.Printf("[deleteTestRun] Error deleting TestRun (state already reset): %v", err)
		h.sendMessage(fmt.Sprintf("TestRun 삭제 실패 (상태는 초기화됨): %v", err))
		// Don't return error - state is reset, user can continue
	} else {
		h.sendMessage(fmt.Sprintf("TestRun '%s' deleted", name))
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"name":   name,
		"status": "deleted",
	})
}

// resolveEndpointURL returns the actual URL that will be called for a given service/endpoint
func resolveEndpointURL(targetURL, service, endpoint string) string {
	const loadTestPrefix = "/load-test"

	switch {
	case service == "auth" && endpoint == "loadtest-signup":
		return targetURL + loadTestPrefix + "/auth/loadtest/signup"
	case service == "auth" && endpoint == "loadtest-login":
		return targetURL + loadTestPrefix + "/auth/loadtest/login"
	case service == "auth" && endpoint == "me":
		return targetURL + loadTestPrefix + "/auth/me"
	case service == "queue" && endpoint == "enter":
		return targetURL + loadTestPrefix + "/queue/matches/{matchId}/enter"
	case service == "queue" && endpoint == "status":
		return targetURL + loadTestPrefix + "/queue/matches/{matchId}/status"
	case service == "seat" && endpoint == "seat-groups":
		return targetURL + loadTestPrefix + "/matches/{matchId}/seat-groups"
	case service == "seat" && endpoint == "section-blocks":
		return targetURL + loadTestPrefix + "/matches/{matchId}/sections/{sectionId}/blocks"
	case service == "seat" && endpoint == "seat-holds":
		return targetURL + loadTestPrefix + "/matches/{matchId}/seat-holds"
	case service == "recommendation" && endpoint == "seat-entry":
		return targetURL + loadTestPrefix + "/seat/matches/{matchId}/recommendations/seat-entry"
	case service == "recommendation" && endpoint == "blocks":
		return targetURL + loadTestPrefix + "/seat/matches/{matchId}/recommendations/blocks"
	case service == "recommendation" && endpoint == "assign":
		return targetURL + loadTestPrefix + "/seat/matches/{matchId}/recommendations/blocks/{blockId}/assign"
	case service == "order" && endpoint == "sheet":
		return targetURL + loadTestPrefix + "/mypage/orders/sheet"
	case service == "order" && endpoint == "create":
		return targetURL + loadTestPrefix + "/mypage/orders"
	case service == "order" && endpoint == "payment":
		return targetURL + loadTestPrefix + "/mypage/orders/{orderId}/payment"
	case service == "cdn" && endpoint == "traffic-macro":
		// /load-test prefix 없이 CDN 통과 (CloudFront → ALB)
		return targetURL + "/healthz"
	default:
		return targetURL + " (unknown endpoint)"
	}
}
