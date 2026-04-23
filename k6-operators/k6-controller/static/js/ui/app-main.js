// ==========================================
// K6 Load Test Controller - Main Entry Point
// ==========================================
// This file initializes the application and sets up global state.
// All functionality is split into separate modules:
// - config.js: Constants and configuration
// - utils.js: Utility functions
// - theme.js: Theme management
// - api.js: API and WebSocket
// - ui.js: UI and DOM manipulation
// - endpoints.js: Endpoint selection
// - auth.js: Authentication
// - nodes.js: Node management
// - test-runner.js: Test execution
// - confirmation.js: Confirmation modal

// ==========================================
// Global State
// ==========================================
let currentVUs = 100;
let currentNodes = 1;
let currentDuration = '5m';
let currentTestType = 'load';
let currentInstanceType = 't3.xlarge';
let currentTargetUrl = 'https://api.staging.example.com';
let isRunning = false;
let currentEnvironment = (typeof defaultEnvironment !== 'undefined' && defaultEnvironment) ? defaultEnvironment : 'staging';

// ==========================================
// Initialization
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    console.log('K6 Load Test Controller initialized');

    // Initialize theme
    initTheme();

    // Connect WebSocket
    connectWebSocket();

    // Load user info
    loadUserInfo();

    // Apply environment config
    applyEnvironmentConfig();

    // Render endpoint tree
    renderEndpointTree();

    // Update cost estimate
    updateCostEstimate();

    // 초기 선택된 테스트 유형 설명 표시
    if (typeof onTestTypeChange === 'function') onTestTypeChange();

    // Sync log panel height
    syncLogPanelHeight();
    window.addEventListener('resize', syncLogPanelHeight);

    // Initialize node status (for EKS mode)
    if (typeof isLocalMode === 'undefined' || !isLocalMode) {
        setTimeout(() => {
            refreshNodeGroupStatus();
            refreshNodesEnhanced();
        }, 100);
    }

    // Setup keyboard shortcuts
    document.addEventListener('keydown', (e) => {
        // Escape to close modals
        if (e.key === 'Escape') {
            closeConfirmModal();
            closeHelpModal();
        }
    });
});

// ==========================================
// Event Handlers (bound to HTML)
// ==========================================

// Environment change handler
function handleEnvChange(env) {
    currentEnvironment = env;
    applyEnvironmentConfig();
}

// Instance type change from select
function handleInstanceTypeChange(type) {
    currentInstanceType = type;
    updateCostEstimate();
}

// Show help modal
function showHelpModal() {
    const modal = document.getElementById('helpModal');
    if (modal) modal.style.display = 'flex';
}
