package handlers

import (
	"sync"

	"github.com/my-org/k6-controller/schemas"
)

// SelectedEndpoint represents a selected endpoint for testing
type SelectedEndpoint struct {
	Service  string `json:"service"`
	Endpoint string `json:"endpoint"`
	Method   string `json:"method"`
	Path     string `json:"path"`
}

// TestSettings holds test configuration
type TestSettings struct {
	TestType    string `json:"testType"`
	VUs         int    `json:"vus"`
	Duration    string `json:"duration"`
	Environment string `json:"environment"`
}

// SessionState holds the state for a user session
type SessionState struct {
	SelectedEndpoints []SelectedEndpoint
	RequestData       map[string]string // key: "service-endpoint", value: JSON string
	ActiveTab         int
	TestSettings      TestSettings
}

// StateManager manages session states
type StateManager struct {
	mu       sync.RWMutex
	sessions map[string]*SessionState
}

// NewStateManager creates a new state manager
func NewStateManager() *StateManager {
	return &StateManager{
		sessions: make(map[string]*SessionState),
	}
}

// GetOrCreateSession gets or creates a session state
func (sm *StateManager) GetOrCreateSession(sessionID string) *SessionState {
	sm.mu.Lock()
	defer sm.mu.Unlock()

	if state, ok := sm.sessions[sessionID]; ok {
		return state
	}

	state := &SessionState{
		SelectedEndpoints: []SelectedEndpoint{},
		RequestData:       make(map[string]string),
		ActiveTab:         0,
		TestSettings: TestSettings{
			TestType:    "smoke",
			VUs:         1,
			Duration:    "1x",
			Environment: "staging",
		},
	}
	sm.sessions[sessionID] = state
	return state
}

// ToggleEndpoint toggles an endpoint selection
func (sm *StateManager) ToggleEndpoint(sessionID string, ep SelectedEndpoint) bool {
	sm.mu.Lock()
	defer sm.mu.Unlock()

	state := sm.sessions[sessionID]
	if state == nil {
		state = &SessionState{
			SelectedEndpoints: []SelectedEndpoint{},
			RequestData:       make(map[string]string),
			ActiveTab:         0,
			TestSettings: TestSettings{
				TestType:    "smoke",
				VUs:         1,
				Duration:    "1x",
				Environment: "staging",
			},
		}
		sm.sessions[sessionID] = state
	}

	// Check if endpoint is already selected
	for i, selected := range state.SelectedEndpoints {
		if selected.Service == ep.Service && selected.Endpoint == ep.Endpoint {
			// Remove it
			state.SelectedEndpoints = append(state.SelectedEndpoints[:i], state.SelectedEndpoints[i+1:]...)
			return false // now unselected
		}
	}

	// Add it (max 5)
	if len(state.SelectedEndpoints) < 5 {
		state.SelectedEndpoints = append(state.SelectedEndpoints, ep)

		// Initialize default request data from schema examples
		key := ep.Service + "-" + ep.Endpoint
		if _, exists := state.RequestData[key]; !exists {
			state.RequestData[key] = schemas.GenerateDefaultData(ep.Service, ep.Endpoint)
		}

		return true // now selected
	}

	return false // couldn't add, at max
}

// IsSelected checks if an endpoint is selected
func (sm *StateManager) IsSelected(sessionID, service, endpoint string) bool {
	sm.mu.RLock()
	defer sm.mu.RUnlock()

	state := sm.sessions[sessionID]
	if state == nil {
		return false
	}

	for _, selected := range state.SelectedEndpoints {
		if selected.Service == service && selected.Endpoint == endpoint {
			return true
		}
	}
	return false
}

// GetSelectedEndpoints returns all selected endpoints
func (sm *StateManager) GetSelectedEndpoints(sessionID string) []SelectedEndpoint {
	sm.mu.RLock()
	defer sm.mu.RUnlock()

	state := sm.sessions[sessionID]
	if state == nil {
		return []SelectedEndpoint{}
	}

	return state.SelectedEndpoints
}

// ClearEndpoints clears all selected endpoints
func (sm *StateManager) ClearEndpoints(sessionID string) {
	sm.mu.Lock()
	defer sm.mu.Unlock()

	if state, ok := sm.sessions[sessionID]; ok {
		state.SelectedEndpoints = []SelectedEndpoint{}
	}
}

// SelectAllEndpoints selects all endpoints from services (up to 5)
func (sm *StateManager) SelectAllEndpoints(sessionID string, endpoints []SelectedEndpoint) {
	sm.mu.Lock()
	defer sm.mu.Unlock()

	state := sm.sessions[sessionID]
	if state == nil {
		state = &SessionState{
			SelectedEndpoints: []SelectedEndpoint{},
			RequestData:       make(map[string]string),
			ActiveTab:         0,
			TestSettings: TestSettings{
				TestType:    "smoke",
				VUs:         1,
				Duration:    "1x",
				Environment: "staging",
			},
		}
		sm.sessions[sessionID] = state
	}

	// Take first 5 endpoints
	if len(endpoints) > 5 {
		endpoints = endpoints[:5]
	}
	state.SelectedEndpoints = endpoints

	// Initialize default request data for all selected endpoints
	for _, ep := range endpoints {
		key := ep.Service + "-" + ep.Endpoint
		if _, exists := state.RequestData[key]; !exists {
			state.RequestData[key] = schemas.GenerateDefaultData(ep.Service, ep.Endpoint)
		}
	}
}

// GetRequestData gets the request data for an endpoint
func (sm *StateManager) GetRequestData(sessionID, service, endpoint string) string {
	sm.mu.RLock()
	defer sm.mu.RUnlock()

	state := sm.sessions[sessionID]
	if state == nil {
		return "[]"
	}

	key := service + "-" + endpoint
	if data, ok := state.RequestData[key]; ok {
		return data
	}
	return "[]"
}

// SetRequestData sets the request data for an endpoint
func (sm *StateManager) SetRequestData(sessionID, service, endpoint, data string) {
	sm.mu.Lock()
	defer sm.mu.Unlock()

	state := sm.sessions[sessionID]
	if state == nil {
		return
	}

	key := service + "-" + endpoint
	state.RequestData[key] = data
}

// GetActiveTab gets the active tab index
func (sm *StateManager) GetActiveTab(sessionID string) int {
	sm.mu.RLock()
	defer sm.mu.RUnlock()

	state := sm.sessions[sessionID]
	if state == nil {
		return 0
	}
	return state.ActiveTab
}

// SetActiveTab sets the active tab index
func (sm *StateManager) SetActiveTab(sessionID string, tab int) {
	sm.mu.Lock()
	defer sm.mu.Unlock()

	state := sm.sessions[sessionID]
	if state != nil {
		state.ActiveTab = tab
	}
}

// GetTestSettings gets the test settings
func (sm *StateManager) GetTestSettings(sessionID string) TestSettings {
	sm.mu.RLock()
	defer sm.mu.RUnlock()

	state := sm.sessions[sessionID]
	if state == nil {
		return TestSettings{
			TestType:    "smoke",
			VUs:         1,
			Duration:    "1x",
			Environment: "staging",
		}
	}
	return state.TestSettings
}

// SetTestSettings sets the test settings
func (sm *StateManager) SetTestSettings(sessionID string, settings TestSettings) {
	sm.mu.Lock()
	defer sm.mu.Unlock()

	state := sm.sessions[sessionID]
	if state == nil {
		// Create session if it doesn't exist
		state = &SessionState{
			SelectedEndpoints: []SelectedEndpoint{},
			RequestData:       make(map[string]string),
			ActiveTab:         0,
			TestSettings:      settings,
		}
		sm.sessions[sessionID] = state
		return
	}
	state.TestSettings = settings
}

// TestConfig represents the full test configuration for API response
type TestConfig struct {
	Endpoints   []SelectedEndpoint    `json:"endpoints"`
	RequestData map[string]string     `json:"requestData"`
	Settings    TestSettings          `json:"settings"`
}

// GetTestConfig returns the full test configuration for a session
func (sm *StateManager) GetTestConfig(sessionID string) TestConfig {
	sm.mu.RLock()
	defer sm.mu.RUnlock()

	state := sm.sessions[sessionID]
	if state == nil {
		return TestConfig{
			Endpoints:   []SelectedEndpoint{},
			RequestData: make(map[string]string),
			Settings: TestSettings{
				TestType:    "smoke",
				VUs:         1,
				Duration:    "1x",
				Environment: "staging",
			},
		}
	}

	return TestConfig{
		Endpoints:   state.SelectedEndpoints,
		RequestData: state.RequestData,
		Settings:    state.TestSettings,
	}
}
