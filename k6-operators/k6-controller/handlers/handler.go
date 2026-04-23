package handlers

import (
	"embed"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/my-org/k6-controller/services"
	"github.com/gorilla/websocket"
)

type Handler struct {
	awsService        *services.AWSService
	k8sService        *services.K8sService
	prometheusService *services.PrometheusService
	scriptsFS         embed.FS

	// Local mode
	localMode   bool
	localRunner *services.LocalK6Runner

	// WebSocket
	clients   map[*websocket.Conn]bool
	clientsMu sync.RWMutex
	broadcast chan string

	// Test runner state
	running   bool
	runningMu sync.Mutex

	// Current test info (for presence)
	currentTestInfo *TestInfo
	testInfoMu      sync.RWMutex

	// OAuth handler reference (for active users)
	oauthHandler *OAuthHandler

	// Collected STATS_DASHBOARD during streaming (to avoid losing data when pods are deleted)
	collectedDashboards   []map[string]interface{}
	collectedDashboardsMu sync.Mutex
}

// TestInfo holds current test information for presence feature
type TestInfo struct {
	Name        string `json:"name"`
	TriggeredBy string `json:"triggeredBy"`
	Service     string `json:"service"`
	Endpoint    string `json:"endpoint"`
	VUs         int    `json:"vus"`
	Duration    string `json:"duration"`
	StartedAt   string `json:"startedAt"`
}

func NewHandler(
	awsService *services.AWSService,
	k8sService *services.K8sService,
	prometheusService *services.PrometheusService,
	scriptsFS embed.FS,
	localMode bool,
) *Handler {
	h := &Handler{
		awsService:        awsService,
		k8sService:        k8sService,
		prometheusService: prometheusService,
		scriptsFS:         scriptsFS,
		localMode:         localMode,
		clients:           make(map[*websocket.Conn]bool),
		broadcast:         make(chan string, 100),
	}

	if localMode {
		h.localRunner = services.NewLocalK6Runner()
		// Set callback to broadcast logs via WebSocket
		h.localRunner.SetLogCallback(func(line string) {
			h.sendMessage(line)
		})
	}

	go h.broadcastMessages()
	return h
}

func (h *Handler) sendMessage(msg string) {
	select {
	case h.broadcast <- msg:
	default:
		// Channel full, skip
	}
}

func (h *Handler) sendError(msg string) {
	h.sendMessage("[ERROR] " + msg)
}

func (h *Handler) sendSuccess(msg string) {
	h.sendMessage("[SUCCESS] " + msg)
}

func (h *Handler) sendWarning(msg string) {
	h.sendMessage("[WARNING] " + msg)
}

func (h *Handler) broadcastMessages() {
	for msg := range h.broadcast {
		h.clientsMu.RLock()
		for client := range h.clients {
			err := client.WriteMessage(websocket.TextMessage, []byte(msg))
			if err != nil {
				client.Close()
				delete(h.clients, client)
			}
		}
		h.clientsMu.RUnlock()
	}
}

// ForceReset resets the running state - use when stuck
func (h *Handler) ForceReset() {
	h.runningMu.Lock()
	h.running = false
	h.runningMu.Unlock()
	h.sendMessage("[SYSTEM] 상태 초기화됨")
}

// IsRunning returns current running state
func (h *Handler) IsRunning() bool {
	h.runningMu.Lock()
	defer h.runningMu.Unlock()
	return h.running
}

// HandleReset - POST /api/reset - force reset running state
func (h *Handler) HandleReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	h.ForceReset()
	h.ClearTestInfo()

	// 로컬 모드면 k6 러너 로그 버퍼도 비움 (SSE 재연결 시 이전 테스트 로그 replay 방지)
	if h.localMode && h.localRunner != nil {
		h.localRunner.ClearLogs()
	}

	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"status":"reset","running":false}`))
}

// HandleCleanupStatus - GET /api/cleanup/status - check if cleanup is needed
func (h *Handler) HandleCleanupStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	needsCleanup := false
	resourceCount := 0

	if h.k8sService != nil {
		testRuns, _ := h.k8sService.ListTestRuns()
		resourceCount = len(testRuns)
		needsCleanup = resourceCount > 0
	}

	// Also check if handler thinks we're still running
	h.runningMu.Lock()
	isRunning := h.running
	h.runningMu.Unlock()

	if isRunning {
		needsCleanup = true
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"needsCleanup":  needsCleanup,
		"resourceCount": resourceCount,
		"isRunning":     isRunning,
	})
}

// HandleCleanup - POST /api/cleanup - cleanup all previous test resources
func (h *Handler) HandleCleanup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	h.sendMessage("[Cleanup] 이전 테스트 정리 중...")

	if h.k8sService != nil {
		if err := h.k8sService.CleanupAllTestRuns(); err != nil {
			h.sendWarning("Cleanup 일부 실패: " + err.Error())
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInternalServerError)
			json.NewEncoder(w).Encode(map[string]string{"status": "error", "error": err.Error()})
			return
		}
	}

	h.ForceReset()
	h.ClearTestInfo()
	h.sendMessage("[Cleanup] 정리 완료")

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// SetOAuthHandler sets the OAuth handler reference for presence feature
func (h *Handler) SetOAuthHandler(oauth *OAuthHandler) {
	h.oauthHandler = oauth
}

// SetTestInfo sets current test information
func (h *Handler) SetTestInfo(info *TestInfo) {
	h.testInfoMu.Lock()
	defer h.testInfoMu.Unlock()
	h.currentTestInfo = info
}

// ClearTestInfo clears current test information
func (h *Handler) ClearTestInfo() {
	h.testInfoMu.Lock()
	defer h.testInfoMu.Unlock()
	h.currentTestInfo = nil
}

// AddCollectedDashboard adds a STATS_DASHBOARD to the collection
func (h *Handler) AddCollectedDashboard(dashboard map[string]interface{}) {
	h.collectedDashboardsMu.Lock()
	defer h.collectedDashboardsMu.Unlock()
	h.collectedDashboards = append(h.collectedDashboards, dashboard)
}

// GetCollectedDashboards returns all collected dashboards
func (h *Handler) GetCollectedDashboards() []map[string]interface{} {
	h.collectedDashboardsMu.Lock()
	defer h.collectedDashboardsMu.Unlock()
	return h.collectedDashboards
}

// ClearCollectedDashboards clears collected dashboards for new test
func (h *Handler) ClearCollectedDashboards() {
	h.collectedDashboardsMu.Lock()
	defer h.collectedDashboardsMu.Unlock()
	h.collectedDashboards = nil
}

// HandlePresence - GET /api/presence - returns active users and current test
func (h *Handler) HandlePresence(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	// Get active users
	var users []map[string]string
	if h.oauthHandler != nil {
		users = h.oauthHandler.GetActiveUsers()
	}

	// Get current test info
	h.testInfoMu.RLock()
	testInfo := h.currentTestInfo
	h.testInfoMu.RUnlock()

	h.runningMu.Lock()
	isRunning := h.running
	h.runningMu.Unlock()

	response := map[string]interface{}{
		"activeUsers": users,
		"userCount":   len(users),
		"isRunning":   isRunning,
		"currentTest": testInfo,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// HandleLogStream - GET /api/logs/stream - SSE endpoint for local mode log streaming
func (h *Handler) HandleLogStream(w http.ResponseWriter, r *http.Request) {
	if !h.localMode {
		http.Error(w, "Only available in local mode", http.StatusBadRequest)
		return
	}

	// Set SSE headers
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("Access-Control-Allow-Origin", "*")

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "SSE not supported", http.StatusInternalServerError)
		return
	}

	// Track sent logs to avoid duplicates
	sentIndex := 0

	// Send existing logs first
	if h.localRunner != nil {
		logs := h.localRunner.GetLogs()
		for i, line := range logs {
			fmt.Fprintf(w, "data: %s\n\n", line)
			sentIndex = i + 1
		}
		flusher.Flush()
	}

	// Stream new logs
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	// 아이들 구간에 프록시/브라우저가 SSE 연결 끊지 않도록 15초마다 heartbeat comment 전송
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-heartbeat.C:
			fmt.Fprint(w, ": heartbeat\n\n")
			flusher.Flush()
		case <-ticker.C:
			if h.localRunner != nil {
				logs := h.localRunner.GetLogs()
				if len(logs) > sentIndex {
					for i := sentIndex; i < len(logs); i++ {
						fmt.Fprintf(w, "data: %s\n\n", logs[i])
					}
					sentIndex = len(logs)
					flusher.Flush()
				}
			}
		}
	}
}
