package services

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"time"
)

type PrometheusService struct {
	url       string
	localMode bool
}

func NewPrometheusService(localMode bool) *PrometheusService {
	promURL := os.Getenv("PROMETHEUS_URL")
	if promURL == "" {
		promURL = "http://prom-prometheus.monitoring.svc.cluster.local:9090"
	}

	return &PrometheusService{url: promURL, localMode: localMode}
}

// K6TestMetrics holds metrics for a specific k6 test
type K6TestMetrics struct {
	VUs           float64 `json:"vus"`
	RPS           float64 `json:"rps"`
	TotalRequests float64 `json:"totalRequests"`
	AvgDuration   float64 `json:"avgDuration"`
	P50Duration   float64 `json:"p50Duration"`
	P90Duration   float64 `json:"p90Duration"`
	P95Duration   float64 `json:"p95Duration"`
	P99Duration   float64 `json:"p99Duration"`
	ErrorRate     float64 `json:"errorRate"`
	ChecksRate    float64 `json:"checksRate"`
	StatusCodes   map[string]float64 `json:"statusCodes"`
}

// GetK6TestMetrics fetches metrics for a specific test from Prometheus
func (s *PrometheusService) GetK6TestMetrics(testID string) (*K6TestMetrics, error) {
	if s.localMode {
		return &K6TestMetrics{}, nil
	}

	metrics := &K6TestMetrics{
		StatusCodes: make(map[string]float64),
	}

	// Build filter for job_name label (set via K6_PROMETHEUS_RW_JOB_NAME)
	filter := ""
	if testID != "" {
		filter = fmt.Sprintf(`job_name="%s"`, testID)
	}

	// Query each metric
	queries := map[string]string{
		"vus":           fmt.Sprintf(`max(k6_vus{%s})`, filter),
		"rps":           fmt.Sprintf(`sum(rate(k6_http_reqs_total{%s}[1m]))`, filter),
		"totalRequests": fmt.Sprintf(`sum(increase(k6_http_reqs_total{%s}[1h]))`, filter),
		"avgDuration":   fmt.Sprintf(`avg(k6_http_req_duration_avg{%s})`, filter),
		"p50Duration":   fmt.Sprintf(`avg(k6_http_req_duration_p50{%s})`, filter),
		"p90Duration":   fmt.Sprintf(`avg(k6_http_req_duration_p90{%s})`, filter),
		"p95Duration":   fmt.Sprintf(`avg(k6_http_req_duration_p95{%s})`, filter),
		"p99Duration":   fmt.Sprintf(`avg(k6_http_req_duration_p99{%s})`, filter),
		"errorRate":     fmt.Sprintf(`avg(k6_http_req_failed_rate{%s})`, filter),
		"checksRate":    fmt.Sprintf(`avg(k6_checks_rate{%s})`, filter),
	}

	for name, query := range queries {
		value, err := s.queryPrometheus(query)
		if err != nil {
			continue
		}
		switch name {
		case "vus":
			metrics.VUs = value
		case "rps":
			metrics.RPS = value
		case "totalRequests":
			metrics.TotalRequests = value
		case "avgDuration":
			metrics.AvgDuration = value
		case "p50Duration":
			metrics.P50Duration = value
		case "p90Duration":
			metrics.P90Duration = value
		case "p95Duration":
			metrics.P95Duration = value
		case "p99Duration":
			metrics.P99Duration = value
		case "errorRate":
			metrics.ErrorRate = value
		case "checksRate":
			metrics.ChecksRate = value
		}
	}

	// Query status codes
	statusQuery := fmt.Sprintf(`sum by (status) (increase(k6_http_reqs_total{%s}[1h]))`, filter)
	statusCodes, err := s.queryPrometheusVector(statusQuery)
	if err == nil {
		metrics.StatusCodes = statusCodes
	}

	return metrics, nil
}

func (s *PrometheusService) queryPrometheus(query string) (float64, error) {
	reqURL := fmt.Sprintf("%s/api/v1/query?query=%s", s.url, url.QueryEscape(query))

	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(reqURL)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()

	var result struct {
		Status string `json:"status"`
		Data   struct {
			ResultType string `json:"resultType"`
			Result     []struct {
				Value []interface{} `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}

	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return 0, err
	}

	if result.Status != "success" || len(result.Data.Result) == 0 {
		return 0, nil
	}

	if len(result.Data.Result[0].Value) < 2 {
		return 0, nil
	}

	valueStr, ok := result.Data.Result[0].Value[1].(string)
	if !ok {
		return 0, fmt.Errorf("unexpected value type")
	}

	var value float64
	fmt.Sscanf(valueStr, "%f", &value)
	return value, nil
}

// queryPrometheusVector queries and returns a map of label -> value
func (s *PrometheusService) queryPrometheusVector(query string) (map[string]float64, error) {
	reqURL := fmt.Sprintf("%s/api/v1/query?query=%s", s.url, url.QueryEscape(query))

	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(reqURL)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var result struct {
		Status string `json:"status"`
		Data   struct {
			ResultType string `json:"resultType"`
			Result     []struct {
				Metric map[string]string `json:"metric"`
				Value  []interface{}     `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}

	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}

	values := make(map[string]float64)
	for _, r := range result.Data.Result {
		status := r.Metric["status"]
		if status == "" {
			continue
		}
		if len(r.Value) >= 2 {
			if valueStr, ok := r.Value[1].(string); ok {
				var v float64
				fmt.Sscanf(valueStr, "%f", &v)
				values[status] = v
			}
		}
	}
	return values, nil
}

// Legacy method for backward compatibility
func (s *PrometheusService) GetK6Metrics() (map[string]interface{}, error) {
	metrics, err := s.GetK6TestMetrics("")
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{
		"vus":           metrics.VUs,
		"rps":           metrics.RPS,
		"totalRequests": metrics.TotalRequests,
		"p95Duration":   metrics.P95Duration,
		"errorRate":     metrics.ErrorRate,
	}, nil
}
