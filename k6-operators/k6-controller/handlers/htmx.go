package handlers

import (
	"embed"
	"encoding/json"
	"fmt"
	"html/template"
	"net/http"
	"strings"

	"github.com/my-org/k6-controller/schemas"
	"github.com/my-org/k6-controller/services"
)

// HTMXHandler handles all HTMX partial rendering

type HTMXHandler struct {
	templates    *template.Template
	k8sService   *services.K8sService
	awsService   *services.AWSService
	stateManager *StateManager
	isLocalMode  bool
}

// NewHTMXHandler creates a new HTMXHandler
func NewHTMXHandler(templatesFS embed.FS, k8sService *services.K8sService, awsService *services.AWSService, isLocalMode bool) *HTMXHandler {
	// Custom template functions
	funcMap := template.FuncMap{
		"lower":  strings.ToLower,
		"printf": fmt.Sprintf,
		"add": func(a, b int) int {
			return a + b
		},
	}

	// Parse all partial templates with functions
	tmpl := template.Must(template.New("").Funcs(funcMap).ParseFS(templatesFS,
		"templates/partials/*.html",
	))

	return &HTMXHandler{
		templates:    tmpl,
		k8sService:   k8sService,
		awsService:   awsService,
		stateManager: NewStateManager(),
		isLocalMode:  isLocalMode,
	}
}

// getSessionID extracts session ID from request (simplified - uses cookie or generates one)
func getSessionID(r *http.Request) string {
	cookie, err := r.Cookie("htmx_session")
	if err != nil {
		return "default" // fallback for development
	}
	return cookie.Value
}

// HandleNodesPartial renders the nodes partial
// GET /htmx/nodes
func (h *HTMXHandler) HandleNodesPartial(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	nodes, err := h.k8sService.GetNodes()
	if err != nil {
		// Return mock data if k8s not available
		nodes = []services.NodeInfo{
			{Name: "k6-node-1", IP: "10.0.3.1", InstanceType: "t3.xlarge", Status: "Ready", VUCapacity: 3500},
			{Name: "k6-node-2", IP: "10.0.3.2", InstanceType: "t3.xlarge", Status: "Ready", VUCapacity: 3500},
		}
	}

	data := map[string]interface{}{
		"Nodes":     nodes,
		"NodeCount": len(nodes),
		"LocalMode": h.isLocalMode,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := h.templates.ExecuteTemplate(w, "partials/nodes", data); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

// HandleEndpointSelection renders the endpoint selection partial
// GET /htmx/endpoints
func (h *HTMXHandler) HandleEndpointSelection(w http.ResponseWriter, r *http.Request) {
	sessionID := getSessionID(r)
	h.renderEndpointSelection(w, sessionID)
}

// HandleEndpointTree renders just the endpoint tree
// GET /htmx/endpoint-tree
func (h *HTMXHandler) HandleEndpointTree(w http.ResponseWriter, r *http.Request) {
	services := schemas.GetAllServices()

	data := map[string]interface{}{
		"Services": services,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := h.templates.ExecuteTemplate(w, "partials/endpoint-tree", data); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

// HandleEndpointToggle toggles an endpoint selection
// POST /htmx/endpoints/toggle
func (h *HTMXHandler) HandleEndpointToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	r.ParseForm()
	service := r.FormValue("service")
	endpoint := r.FormValue("endpoint")
	method := r.FormValue("method")
	path := r.FormValue("path")

	sessionID := getSessionID(r)

	ep := SelectedEndpoint{
		Service:  service,
		Endpoint: endpoint,
		Method:   method,
		Path:     path,
	}

	h.stateManager.ToggleEndpoint(sessionID, ep)
	h.renderEndpointSelection(w, sessionID)
}

// HandleEndpointSelectAll selects all endpoints (up to 5)
// POST /htmx/endpoints/select-all
func (h *HTMXHandler) HandleEndpointSelectAll(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	sessionID := getSessionID(r)

	// Get all endpoints from all services
	var allEndpoints []SelectedEndpoint
	for _, svc := range schemas.GetAllServices() {
		for _, ep := range svc.Endpoints {
			allEndpoints = append(allEndpoints, SelectedEndpoint{
				Service:  svc.Name,
				Endpoint: ep.Name,
				Method:   ep.Method,
				Path:     ep.Path,
			})
		}
	}

	h.stateManager.SelectAllEndpoints(sessionID, allEndpoints)
	h.renderEndpointSelection(w, sessionID)
}

// HandleEndpointClear clears all selected endpoints
// POST /htmx/endpoints/clear
func (h *HTMXHandler) HandleEndpointClear(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	sessionID := getSessionID(r)
	h.stateManager.ClearEndpoints(sessionID)
	h.renderEndpointSelection(w, sessionID)
}

// renderEndpointSelection renders the endpoint selection partial
func (h *HTMXHandler) renderEndpointSelection(w http.ResponseWriter, sessionID string) {
	services := schemas.GetAllServices()
	selectedEndpoints := h.stateManager.GetSelectedEndpoints(sessionID)

	// Create a map for quick lookup
	selectedMap := make(map[string]bool)
	for _, ep := range selectedEndpoints {
		key := fmt.Sprintf("%s-%s", ep.Service, ep.Endpoint)
		selectedMap[key] = true
	}

	data := map[string]interface{}{
		"Services":          services,
		"SelectedEndpoints": selectedEndpoints,
		"SelectedCount":     len(selectedEndpoints),
		"SelectedMap":       selectedMap,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("HX-Trigger", "endpoint-changed")
	if err := h.templates.ExecuteTemplate(w, "partials/endpoint-selection", data); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

// HandleRequestData renders the request data partial
// GET /htmx/request-data
func (h *HTMXHandler) HandleRequestData(w http.ResponseWriter, r *http.Request) {
	sessionID := getSessionID(r)
	selectedEndpoints := h.stateManager.GetSelectedEndpoints(sessionID)

	// Get active tab from query parameter or state
	tabStr := r.URL.Query().Get("tab")
	activeTab := 0
	if tabStr != "" {
		fmt.Sscanf(tabStr, "%d", &activeTab)
		h.stateManager.SetActiveTab(sessionID, activeTab)
	} else {
		activeTab = h.stateManager.GetActiveTab(sessionID)
	}

	// Ensure tab is within bounds
	if activeTab >= len(selectedEndpoints) {
		activeTab = 0
	}

	var activeEndpoint *SelectedEndpoint
	var requestData string
	var schema map[string]schemas.FieldDef

	if len(selectedEndpoints) > 0 && activeTab < len(selectedEndpoints) {
		activeEndpoint = &selectedEndpoints[activeTab]
		requestData = h.stateManager.GetRequestData(sessionID, activeEndpoint.Service, activeEndpoint.Endpoint)
		schema = schemas.GetSchema(activeEndpoint.Service, activeEndpoint.Endpoint)
	}

	data := map[string]interface{}{
		"SelectedEndpoints": selectedEndpoints,
		"ActiveIndex":       activeTab,
		"ActiveEndpoint":    activeEndpoint,
		"RequestData":       requestData,
		"Schema":            schema,
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := h.templates.ExecuteTemplate(w, "partials/request-data", data); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

// HandleRequestDataSave saves request data for an endpoint
// POST /htmx/request-data/save
func (h *HTMXHandler) HandleRequestDataSave(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	r.ParseForm()
	service := r.FormValue("service")
	endpoint := r.FormValue("endpoint")
	data := r.FormValue("requestData")

	sessionID := getSessionID(r)
	h.stateManager.SetRequestData(sessionID, service, endpoint, data)

	// Return empty response (hx-swap="none")
	w.WriteHeader(http.StatusOK)
}

// HandleGetTestConfig returns the current test configuration as JSON
// GET /htmx/test-config
func (h *HTMXHandler) HandleGetTestConfig(w http.ResponseWriter, r *http.Request) {
	sessionID := getSessionID(r)

	settings := h.stateManager.GetTestSettings(sessionID)
	selectedEndpoints := h.stateManager.GetSelectedEndpoints(sessionID)

	// Build request data map
	requestData := make(map[string]string)
	for _, ep := range selectedEndpoints {
		key := ep.Service + "-" + ep.Endpoint
		requestData[key] = h.stateManager.GetRequestData(sessionID, ep.Service, ep.Endpoint)
	}

	config := map[string]interface{}{
		"settings":          settings,
		"selectedEndpoints": selectedEndpoints,
		"requestData":       requestData,
		"localMode":         h.isLocalMode,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(config)
}
