// ==========================================
// API & WebSocket/SSE
// ==========================================

let ws = null;
let eventSource = null;
let inTestSummary = false;
let lastStatsDashboard = null;

// Get last STATS_DASHBOARD data
function getStatsDashboard() {
    return lastStatsDashboard;
}

// Process incoming log message (shared by WebSocket and SSE)
function processLogMessage(msg) {
    // Filter out k6 internal JSON config noise
    if (msg.match(/^\s*[\[\]{}",]+\s*$/) ||
        msg.match(/^\s*"(avg|min|med|max|p\(\d+\)|check|error|error_code|expected_response|group|method|name|proto|scenario|service|status|subproto|tls_version|url)"\s*,?\s*$/) ||
        msg.match(/^\s*"(rate|p\(\d+\))[<>=]/) ||
        msg.match(/^\s*"[a-z_]+"\s*:\s*\[\s*$/) ||
        msg.match(/^\s*\],?\s*$/)) {
        return; // Skip noisy k6 config output
    }

    // Parse STATS_DASHBOARD - priority handling
    if (msg.includes('[STATS_DASHBOARD]')) {
        const jsonStr = msg.substring(msg.indexOf('[STATS_DASHBOARD]') + 17);
        try {
            lastStatsDashboard = JSON.parse(jsonStr);
            console.log('[STATS_DASHBOARD] Parsed:', lastStatsDashboard);
        } catch (e) {
            console.error('[STATS_DASHBOARD] Parse error:', e);
        }
    }

    // Update live stats from log messages (for real-time display)
    if (typeof updateLiveStatsFromLog === 'function') {
        updateLiveStatsFromLog(msg);
    }

    appendLog(msg);

    // Track test summary section
    if (msg.includes('K6 TEST SUMMARY')) {
        inTestSummary = true;
    }

    // Test completion detection (with guard to prevent double trigger)
    let testCompleted = false;

    // 1. STATS_DASHBOARD received - test is complete (primary trigger)
    if (msg.includes('[STATS_DASHBOARD]')) {
        inTestSummary = false;
        testCompleted = true;
    }
    // 2. End of summary: Passed: line with percentage
    else if (inTestSummary && msg.includes('Passed:') && msg.includes('%')) {
        inTestSummary = false;
        testCompleted = true;
    }
    // 3. Legacy detection: [SUCCESS] with completion message (backup trigger)
    else if (msg.includes('[SUCCESS]') && msg.includes('완료')) {
        inTestSummary = false;
        // Only trigger if not already completed by STATS_DASHBOARD
        if (!lastStatsDashboard) {
            testCompleted = true;
        }
    }
    // 3b. Local mode fallback: k6 process finished (ensures download panel shows even if STATS_DASHBOARD parse failed)
    else if (msg.includes('[k6]') && (msg.includes('Test completed') || msg.includes('Test cancelled') || msg.includes('Test failed'))) {
        inTestSummary = false;
        testCompleted = true;
    }
    // 4. Error detection
    else if (msg.includes('[ERROR]') && (msg.includes('오류') || msg.includes('중단'))) {
        inTestSummary = false;
        if (typeof onTestComplete === 'function') {
            onTestComplete(false, null);
        }
    }

    // Call onTestComplete only once
    if (testCompleted && typeof onTestComplete === 'function') {
        onTestComplete(true, lastStatsDashboard);
    }
}

// Connect SSE for local mode log streaming
function connectSSE() {
    if (eventSource) {
        eventSource.close();
    }

    eventSource = new EventSource('/api/logs/stream');

    eventSource.onopen = () => {
        console.log('SSE connected (local mode)');
    };

    eventSource.onmessage = (event) => {
        processLogMessage(event.data);
    };

    eventSource.onerror = (error) => {
        console.error('SSE error:', error);
        // Reconnect after 2 seconds
        setTimeout(() => {
            if (eventSource) {
                eventSource.close();
                eventSource = null;
            }
            connectSSE();
        }, 2000);
    };
}

// Disconnect SSE
function disconnectSSE() {
    if (eventSource) {
        eventSource.close();
        eventSource = null;
    }
}

// Connect WebSocket for real-time logs (cluster mode only)
function connectWebSocket() {
    // Local mode: use SSE instead of WebSocket
    if (typeof isLocalMode !== 'undefined' && isLocalMode) {
        connectSSE();
        return;
    }

    if (ws && ws.readyState === WebSocket.OPEN) return;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

    ws.onopen = () => {
        console.log('WebSocket connected');
    };

    ws.onmessage = (event) => {
        processLogMessage(event.data);
    };

    ws.onclose = () => {
        console.log('WebSocket disconnected, reconnecting...');
        setTimeout(connectWebSocket, 2000);
    };

    ws.onerror = (error) => {
        console.error('WebSocket error:', error);
    };
}

// Fetch user info
async function loadUserInfo() {
    try {
        const response = await fetch('/api/user');
        if (!response.ok) throw new Error('Failed to load user info');
        const data = await response.json();
        const el = document.getElementById('userInfo');
        if (el && data.user) {
            el.textContent = `${data.user}`;
        }
    } catch (e) {
        console.error('Failed to load user info:', e);
    }
}

// Get environment config
function getEnvironmentConfig(env) {
    if (typeof environmentConfigs !== 'undefined' && environmentConfigs[env]) {
        return environmentConfigs[env];
    }
    return null;
}

// Fetch nodes info
async function fetchNodes() {
    try {
        const response = await fetch('/api/nodes');
        if (!response.ok) throw new Error('Failed to fetch nodes');
        return await response.json();
    } catch (e) {
        console.error('Failed to fetch nodes:', e);
        return { nodes: [] };
    }
}

// Fetch node group status
async function fetchNodeGroupStatus() {
    try {
        const response = await fetch('/api/nodegroup/status');
        if (!response.ok) throw new Error('Failed to fetch nodegroup status');
        return await response.json();
    } catch (e) {
        console.error('Failed to fetch nodegroup status:', e);
        return null;
    }
}

// Scale node group
async function requestScaleNodes(desiredSize) {
    const response = await fetch('/api/scale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desiredSize })
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Scale request failed');
    }
    return await response.json();
}

// Start test via API
async function requestStartTest(payload) {
    const response = await fetch('/api/testrun', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    if (!response.ok) {
        const text = await response.text();
        let errorMsg = 'Failed to start test';
        try {
            const error = JSON.parse(text);
            errorMsg = error.error || error.message || errorMsg;
        } catch {
            errorMsg = text || errorMsg;
        }
        throw new Error(errorMsg);
    }
    return await response.json();
}

// Stop test via API
async function requestStopTest(testName) {
    const response = await fetch(`/api/testrun/${testName}`, {
        method: 'DELETE'
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to stop test');
    }
    return await response.json();
}

// Fetch Prometheus metrics
async function fetchPrometheusMetrics(testId) {
    try {
        const url = testId ? `/api/metrics?testid=${encodeURIComponent(testId)}` : '/api/metrics';
        const response = await fetch(url);
        if (!response.ok) return null;
        return await response.json();
    } catch (e) {
        console.error('Failed to fetch metrics:', e);
        return null;
    }
}

// Fetch auth tokens
async function fetchAuthTokens(loginCfg, targetUrl) {
    const accounts = loginCfg.accounts;
    const tokens = [];
    const errors = [];

    // Batch size for parallel requests (from UI or default 100)
    const batchSize = loginCfg.batchSize || 100;
    appendLog(`[Auth] ${accounts.length}개 계정 토큰 발급 시작 (batch: ${batchSize})`);
    const maxRetries = 3;

    for (let i = 0; i < accounts.length; i += batchSize) {
        const batch = accounts.slice(i, i + batchSize);

        const promises = batch.map(async (account) => {
            let lastError = null;

            for (let retry = 0; retry <= maxRetries; retry++) {
                try {
                    const response = await fetch('/api/proxy/login', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            targetUrl,
                            account: account
                        })
                    });

                    if (!response.ok) {
                        const text = await response.text();
                        let errorMsg = 'Token fetch failed';
                        try {
                            const err = JSON.parse(text);
                            errorMsg = err.error || err.message || errorMsg;
                        } catch {
                            errorMsg = text.substring(0, 50) || errorMsg;
                        }
                        throw new Error(errorMsg);
                    }

                    const text = await response.text();
                    const data = JSON.parse(text);
                    const token = data.data?.accessToken || data.accessToken || data.token;
                    return { success: true, token, account };
                } catch (e) {
                    lastError = e;
                    if (retry < maxRetries) {
                        // Exponential backoff: 100ms, 200ms, 400ms
                        await new Promise(r => setTimeout(r, 100 * Math.pow(2, retry)));
                    }
                }
            }
            return { success: false, error: lastError?.message || 'Max retries exceeded', account };
        });

        const results = await Promise.all(promises);

        results.forEach(result => {
            if (result.success) {
                tokens.push(result.token);
            } else {
                errors.push(`${result.account.loginId}: ${result.error}`);
            }
        });

        // Progress update
        const progress = Math.min(i + batchSize, accounts.length);
        appendLog(`[Auth] 토큰 발급 진행: ${progress}/${accounts.length}`);
    }

    if (errors.length > 0) {
        appendLog(`[Auth] 토큰 발급 실패: ${errors.length}건`);
        errors.slice(0, 5).forEach(e => appendLog(`  - ${e}`));
        if (errors.length > 5) {
            appendLog(`  ... 외 ${errors.length - 5}건`);
        }
    }

    appendLog(`[Auth] 토큰 발급 완료: ${tokens.length}/${accounts.length}`);

    return { tokens, errors };
}
