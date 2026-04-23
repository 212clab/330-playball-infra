package services

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

type LocalK6Runner struct {
	mu          sync.Mutex
	runningTest *exec.Cmd
	cancelFunc  context.CancelFunc
	testName    string
	status      string
	startedAt   time.Time
	logs        []string
	logCallback func(string)
}

func envOrDefault(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

func resolvePrometheusRemoteWriteURL(targetURL string) string {
	if explicit := os.Getenv("K6_PROMETHEUS_RW_SERVER_URL"); explicit != "" {
		return explicit
	}

	switch {
	case strings.Contains(targetURL, "api.dev.example.com"):
		return envOrDefault("K6_PROMETHEUS_RW_SERVER_URL_DEV", "https://prometheus.dev.example.com/api/v1/write")
	case strings.Contains(targetURL, "api.staging.example.com"):
		// staging Prometheus 외부 노출 없음 - remote write 비활성화
		return envOrDefault("K6_PROMETHEUS_RW_SERVER_URL_STAGING", "")
	default:
		return ""
	}
}

func NewLocalK6Runner() *LocalK6Runner {
	return &LocalK6Runner{
		status: "idle",
		logs:   make([]string, 0),
	}
}

func (r *LocalK6Runner) SetLogCallback(callback func(string)) {
	r.logCallback = callback
}

func (r *LocalK6Runner) RunTest(name, scriptPath string, vus int, duration string, env map[string]string) error {
	r.mu.Lock()
	if r.runningTest != nil && r.runningTest.ProcessState == nil {
		r.mu.Unlock()
		return fmt.Errorf("test already running: %s", r.testName)
	}

	r.testName = name
	r.status = "running"
	r.startedAt = time.Now()
	r.logs = make([]string, 0)
	r.mu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	r.cancelFunc = cancel

	// Build k6 command
	cmd := exec.CommandContext(ctx, "k6", "run", scriptPath)

	// Create new process group so we can kill all child processes
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	// Set environment variables
	cmd.Env = os.Environ()
	for k, v := range env {
		cmd.Env = append(cmd.Env, fmt.Sprintf("%s=%s", k, v))
	}

	// 로컬 모드: Prometheus remote write 비활성화 (불필요 + 타임아웃 유발)
	// EKS 모드에서만 Prometheus로 메트릭 전송

	// Set VUs and duration from request (same env var names as cluster mode)
	cmd.Env = append(cmd.Env, fmt.Sprintf("VUS=%d", vus))
	cmd.Env = append(cmd.Env, fmt.Sprintf("DURATION=%s", duration))
	// Internal API key for loadtest endpoints (from environment)
	if apiKey := os.Getenv("INTERNAL_API_KEY"); apiKey != "" {
		cmd.Env = append(cmd.Env, fmt.Sprintf("INTERNAL_API_KEY=%s", apiKey))
	}
	// Test ID for filtering in Grafana (e.g., auth-loadtest-signup-1775186086)
	cmd.Env = append(cmd.Env, fmt.Sprintf("TEST_ID=%s", name))

	r.mu.Lock()
	r.runningTest = cmd
	r.mu.Unlock()

	// Capture stdout and stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		r.setStatus("error")
		return err
	}

	stderr, err := cmd.StderrPipe()
	if err != nil {
		r.setStatus("error")
		return err
	}

	// Start the command
	if err := cmd.Start(); err != nil {
		r.setStatus("error")
		return err
	}

	r.addLog(fmt.Sprintf("[k6] Starting test: %s", name))
	r.addLog(fmt.Sprintf("[k6] Script: %s", scriptPath))
	r.addLog(fmt.Sprintf("[k6] VUs: %d, Duration: %s (local mode)", vus, duration))
	r.addLog("")

	// Read output in goroutines
	go r.readOutput(stdout)
	go r.readOutput(stderr)

	// Wait for completion in goroutine
	go func() {
		err := cmd.Wait()
		if err != nil {
			if ctx.Err() == context.Canceled {
				r.addLog("[k6] Test cancelled")
				r.setStatus("cancelled")
			} else {
				r.addLog(fmt.Sprintf("[k6] Test failed: %v", err))
				r.setStatus("error")
			}
		} else {
			r.addLog("")
			r.addLog("[k6] Test completed successfully")
			r.setStatus("completed")
		}
		r.saveLogsToFile()
	}()

	return nil
}

func (r *LocalK6Runner) readOutput(pipe io.ReadCloser) {
	scanner := bufio.NewScanner(pipe)
	scanner.Buffer(make([]byte, 1024*1024), 1024*1024) // 1MB 버퍼
	for scanner.Scan() {
		r.addLog(scanner.Text())
	}
}

func (r *LocalK6Runner) addLog(line string) {
	r.mu.Lock()
	r.logs = append(r.logs, line)
	r.mu.Unlock()

	if r.logCallback != nil {
		r.logCallback(line)
	}
}

func (r *LocalK6Runner) setStatus(status string) {
	r.mu.Lock()
	r.status = status
	r.mu.Unlock()
}

func (r *LocalK6Runner) StopTest() error {
	r.mu.Lock()
	defer r.mu.Unlock()

	// Kill entire process group (k6 + all child processes)
	if r.runningTest != nil && r.runningTest.Process != nil {
		pgid := r.runningTest.Process.Pid
		// Negative PID sends signal to entire process group
		syscall.Kill(-pgid, syscall.SIGKILL)
	}

	// Cancel context as well
	if r.cancelFunc != nil {
		r.cancelFunc()
	}

	r.status = "cancelled"
	return nil
}

func (r *LocalK6Runner) GetStatus() (string, string, time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.testName, r.status, r.startedAt
}

func (r *LocalK6Runner) GetLogs() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	logs := make([]string, len(r.logs))
	copy(logs, r.logs)
	return logs
}

// ClearLogs — 실행 중이 아닐 때만 버퍼 비움. 실행 중이면 무시(진행 로그 보호).
func (r *LocalK6Runner) ClearLogs() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.status == "running" {
		return false
	}
	r.logs = r.logs[:0]
	return true
}

func (r *LocalK6Runner) saveLogsToFile() {
	r.mu.Lock()
	name := r.testName
	status := r.status
	started := r.startedAt
	logs := make([]string, len(r.logs))
	copy(logs, r.logs)
	r.mu.Unlock()

	dir := "results"
	os.MkdirAll(dir, 0755)

	ts := started.Format("20060102_150405")
	filename := filepath.Join(dir, fmt.Sprintf("%s_%s_%s.log", ts, name, status))

	f, err := os.Create(filename)
	if err != nil {
		r.addLog(fmt.Sprintf("[k6] Failed to save log file: %v", err))
		return
	}
	defer f.Close()

	w := bufio.NewWriter(f)
	for _, line := range logs {
		w.WriteString(line)
		w.WriteByte('\n')
	}
	w.Flush()

	r.addLog(fmt.Sprintf("[k6] Logs saved to %s", filename))
}

// GetScriptPath returns the path to the existing k6 script file
// Scripts are located in scripts/{service}/{endpoint}.js
func (r *LocalK6Runner) GetScriptPath(service, endpoint string) (string, error) {
	// Map service/endpoint to script file
	scriptFile := fmt.Sprintf("scripts/%s/%s.js", service, endpoint)

	// Check if file exists
	if _, err := os.Stat(scriptFile); os.IsNotExist(err) {
		return "", fmt.Errorf("script not found: %s", scriptFile)
	}

	return scriptFile, nil
}

// PrepareTokens writes large token sets to file for SharedArray loading
// Returns the token file path (empty if tokens passed via env var)
func (r *LocalK6Runner) PrepareTokens(authTokens []string) (string, error) {
	const tokenThreshold = 100

	if len(authTokens) <= tokenThreshold {
		// Small token sets: pass via env var (no file needed)
		return "", nil
	}

	// Large token sets: write to file for SharedArray
	tmpDir := filepath.Join(os.TempDir(), "k6-controller")
	os.MkdirAll(tmpDir, 0755)

	ts := time.Now().Unix()
	tokenFilePath := filepath.Join(tmpDir, fmt.Sprintf("tokens-%d.json", ts))

	tokenData, err := json.Marshal(authTokens)
	if err != nil {
		return "", fmt.Errorf("failed to marshal tokens: %w", err)
	}

	if err := os.WriteFile(tokenFilePath, tokenData, 0644); err != nil {
		return "", fmt.Errorf("failed to write token file: %w", err)
	}

	return tokenFilePath, nil
}
