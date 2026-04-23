package main

import (
	"embed"
	"encoding/json"
	"html/template"
	"io/fs"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/my-org/k6-controller/handlers"
	"github.com/my-org/k6-controller/schemas"
	"github.com/my-org/k6-controller/services"
)

//go:embed templates/* templates/partials/*
var templatesFS embed.FS

//go:embed scripts/*
var scriptsFS embed.FS

//go:embed static/*
var staticFS embed.FS

func main() {
	isLocalMode = os.Getenv("LOCAL_MODE") == "true"
	if isLocalMode {
		log.Println("Running in LOCAL_MODE - k6 runs locally (single machine), AWS/K8s disabled")
	}

	// Initialize services
	awsService := services.NewAWSService(isLocalMode)
	k8sService := services.NewK8sService(isLocalMode)
	prometheusService := services.NewPrometheusService(isLocalMode)

	// Cleanup stale TestRuns on startup (cluster mode only)
	if !isLocalMode {
		deleted, err := k8sService.CleanupStaleTestRuns(1 * time.Hour)
		if err != nil {
			log.Printf("Startup cleanup warning: %v", err)
		} else if deleted > 0 {
			log.Printf("Startup cleanup: deleted %d stale TestRuns", deleted)
		}
	}

	// Initialize handlers
	h := handlers.NewHandler(awsService, k8sService, prometheusService, scriptsFS, isLocalMode)

	// Initialize HTMX handlers
	htmx := handlers.NewHTMXHandler(templatesFS, k8sService, awsService, isLocalMode)

	// Initialize OAuth
	oauth := handlers.NewOAuthHandler()
	h.SetOAuthHandler(oauth)
	if oauth.IsEnabled() {
		log.Println("Google OAuth enabled")
	} else {
		log.Println("Google OAuth disabled (no credentials configured)")
	}

	// Static files (public)
	staticContent, _ := fs.Sub(staticFS, "static")
	http.Handle("/static/", http.StripPrefix("/static/", http.FileServer(http.FS(staticContent))))

	// OAuth routes (public)
	http.HandleFunc("/login", oauth.HandleLoginPage)
	http.HandleFunc("/logout", oauth.HandleLogout)
	http.HandleFunc("/oauth/start", oauth.HandleLogin)
	http.HandleFunc("/oauth/callback", oauth.HandleCallback)
	http.HandleFunc("/api/user", oauth.HandleUserInfo)

	// Protected routes
	http.HandleFunc("/", oauth.AuthMiddleware(handleIndex))
	http.HandleFunc("/api/services", oauth.AuthMiddleware(handleServices))
	http.HandleFunc("/api/services/", oauth.AuthMiddleware(h.HandleServiceEndpoints))
	http.HandleFunc("/api/schemas/", oauth.AuthMiddleware(h.HandleSchemas))
	http.HandleFunc("/api/presets", oauth.AuthMiddleware(handlePresets))
	http.HandleFunc("/api/instances", oauth.AuthMiddleware(h.HandleInstances))
	http.HandleFunc("/api/calculate", oauth.AuthMiddleware(h.HandleCalculate))
	http.HandleFunc("/api/nodes", oauth.AuthMiddleware(h.HandleNodes))
	http.HandleFunc("/api/nodegroup/status", oauth.AuthMiddleware(h.HandleNodeGroupStatus))
	http.HandleFunc("/api/scale", oauth.AuthMiddleware(h.HandleScale))
	http.HandleFunc("/api/validate", oauth.AuthMiddleware(h.HandleValidate))
	http.HandleFunc("/api/testrun", oauth.AuthMiddleware(h.HandleTestRun))
	http.HandleFunc("/api/testrun/", oauth.AuthMiddleware(h.HandleTestRunByName))
	http.HandleFunc("/api/reset", oauth.AuthMiddleware(h.HandleReset))
	http.HandleFunc("/api/cleanup", oauth.AuthMiddleware(h.HandleCleanup))
	http.HandleFunc("/api/cleanup/status", oauth.AuthMiddleware(h.HandleCleanupStatus))
	http.HandleFunc("/api/metrics", oauth.AuthMiddleware(h.HandleMetrics))
	http.HandleFunc("/api/proxy/login", oauth.AuthMiddleware(h.HandleProxyLogin))
	http.HandleFunc("/api/logs/stream", oauth.AuthMiddleware(h.HandleLogStream))
	http.HandleFunc("/ws", oauth.AuthMiddleware(h.HandleWebSocket))

	// HTMX partial routes
	http.HandleFunc("/htmx/nodes", oauth.AuthMiddleware(htmx.HandleNodesPartial))
	http.HandleFunc("/htmx/endpoints", oauth.AuthMiddleware(htmx.HandleEndpointSelection))
	http.HandleFunc("/htmx/endpoints/toggle", oauth.AuthMiddleware(htmx.HandleEndpointToggle))
	http.HandleFunc("/htmx/endpoints/select-all", oauth.AuthMiddleware(htmx.HandleEndpointSelectAll))
	http.HandleFunc("/htmx/endpoints/clear", oauth.AuthMiddleware(htmx.HandleEndpointClear))
	http.HandleFunc("/htmx/request-data", oauth.AuthMiddleware(htmx.HandleRequestData))
	http.HandleFunc("/htmx/request-data/save", oauth.AuthMiddleware(htmx.HandleRequestDataSave))
	http.HandleFunc("/htmx/test-config", oauth.AuthMiddleware(htmx.HandleGetTestConfig))
	http.HandleFunc("/htmx/endpoint-tree", oauth.AuthMiddleware(htmx.HandleEndpointTree))

	port := os.Getenv("PORT")
	if port == "" {
		port = "6060"
	}

	log.Printf("k6-controller starting on http://localhost:%s", port)
	log.Fatal(http.ListenAndServe(":"+port, nil))
}

var isLocalMode bool

func getTargetEnvironmentsJSON() template.JS {
	type environmentConfig struct {
		Label      string `json:"label"`
		TargetURL  string `json:"targetUrl"`
		SwaggerURL string `json:"swaggerUrl"`
		GrafanaURL string `json:"grafanaUrl"`
	}

	configs := map[string]environmentConfig{
		"dev": {
			Label:      "개발",
			TargetURL:  getEnvOrDefault("TARGET_URL_DEV", "https://api.dev.example.com"),
			SwaggerURL: getEnvOrDefault("SWAGGER_URL_DEV", "https://swagger.dev.example.com/swagger-ui/index.html"),
			GrafanaURL: getEnvOrDefault("TARGET_GRAFANA_URL_DEV", "https://grafana.dev.example.com"),
		},
		"staging": {
			Label:      "스테이징",
			TargetURL:  getEnvOrDefault("TARGET_URL_STAGING", "https://api.staging.example.com"),
			SwaggerURL: getEnvOrDefault("SWAGGER_URL_STAGING", "https://swagger.staging.example.com/swagger-ui/index.html"),
			GrafanaURL: getEnvOrDefault("TARGET_GRAFANA_URL_STAGING", "https://grafana.staging.example.com"),
		},
	}

	jsonBytes, err := json.Marshal(configs)
	if err != nil {
		return template.JS(`{}`)
	}

	return template.JS(jsonBytes)
}

func getEnvOrDefault(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

func handleIndex(w http.ResponseWriter, r *http.Request) {
	tmpl, err := template.ParseFS(templatesFS, "templates/index.html")
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	data := map[string]interface{}{
		"Services":                schemas.GetAllServices(),
		"Presets":                 getVUPresets(),
		"LocalMode":               isLocalMode,
		"DefaultEnvironment":      getEnvOrDefault("DEFAULT_ENVIRONMENT", "staging"),
		"TargetEnvironmentsJSON":  getTargetEnvironmentsJSON(),
		"K6GrafanaURL":            getEnvOrDefault("K6_GRAFANA_URL", "https://grafana.help.example.com"),
	}

	tmpl.Execute(w, data)
}

func handleServices(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(schemas.GetAllServices())
}

func handlePresets(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(getVUPresets())
}

func getVUPresets() []map[string]interface{} {
	return []map[string]interface{}{
		{"vus": 1000, "label": "1,000 VU", "nodes": 1, "instanceType": "t3.large"},
		{"vus": 5000, "label": "5,000 VU", "nodes": 2, "instanceType": "t3.xlarge"},
		{"vus": 10000, "label": "10,000 VU", "nodes": 4, "instanceType": "t3.xlarge"},
		{"vus": 20000, "label": "20,000 VU", "nodes": 6, "instanceType": "m5.xlarge"},
		{"vus": 50000, "label": "50,000 VU", "nodes": 10, "instanceType": "m5.2xlarge"},
	}
}
