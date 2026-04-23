// ==========================================
// Test Runner
// ==========================================

let lastTestResult = null;
let testStartTime = null;
let testEndTime = null;
let currentTestEndpoints = [];
let currentTestLoginCfg = null;
let currentTestDuration = null;
let countdownInterval = null;
let currentTestName = null;
let tokenAbortController = null;
let metricsInterval = null;
let completionTimeouts = [];  // setTimeout IDs for test completion

// flow 계열 엔드포인트 식별 — endpoint name 에 'flow' 포함 시
function isFlowEndpoint(ep) {
    return ep && typeof ep.endpoint === 'string' && ep.endpoint.toLowerCase().includes('flow');
}

// 선택된 엔드포인트 중 하나라도 flow 면 Flow 설정 패널 노출
function updateFlowConfigVisibility() {
    const panel = document.getElementById('flowConfigPanel');
    if (!panel) return;
    const endpoints = getSelectedEndpointsFromDOM();
    const hasFlow = endpoints.some(isFlowEndpoint);
    panel.style.display = hasFlow ? 'block' : 'none';
}

// 여러 갱신 이벤트에 모두 후킹 (HTMX swap / 커스텀 endpoint-changed / 주기적 폴링)
document.addEventListener('htmx:afterSwap', updateFlowConfigVisibility);
document.addEventListener('htmx:afterSettle', updateFlowConfigVisibility);
document.addEventListener('endpoint-changed', updateFlowConfigVisibility);
document.addEventListener('DOMContentLoaded', () => {
    updateFlowConfigVisibility();
    // fallback: 1초마다 확인 (HTMX 이벤트가 간헐적으로 누락되는 경우 대비)
    setInterval(updateFlowConfigVisibility, 1000);
});

// Get selected endpoints from DOM (HTMX server-rendered state)
function getSelectedEndpointsFromDOM() {
    const items = document.querySelectorAll('#selected-list .selected-item');
    const endpoints = [];

    items.forEach(item => {
        const dataId = item.getAttribute('data-id');
        if (!dataId) return;

        const [service, endpoint] = dataId.split('-');
        const methodBadge = item.querySelector('.method-badge');
        const pathEl = item.querySelector('.selected-ep-path');

        endpoints.push({
            service: service,
            endpoint: endpoint,
            method: methodBadge ? methodBadge.textContent.trim() : 'GET',
            path: pathEl ? pathEl.textContent.trim() : ''
        });
    });

    return endpoints;
}

// Select test type
function selectTestType(type) {
    currentTestType = type;

    document.querySelectorAll('.test-type-card').forEach(card => {
        card.classList.remove('selected');
    });

    const card = document.querySelector(`.test-type-card[data-type="${type}"]`);
    if (card) card.classList.add('selected');

    onTestTypeChange();
}

// 유형별 상세 가이드 (목적 / 권장 설정 / 관찰 포인트)
const testTypeGuides = {
    smoke: {
        goal: '기능 깨짐 확인. 실제 부하 측정 아님.',
        recommend: 'VUs 1-10, Duration 30s',
        watch: '2xx 응답만 확인하면 OK'
    },
    load: {
        goal: '예상 피크 트래픽에서 SLO(p95, 에러율) 만족하는지 검증.',
        recommend: 'VUs 300-500, Duration 5-15m (constant)',
        watch: 'Istio p95, 5xx 비율, HikariCP pending'
    },
    stress: {
        goal: '점진 증가로 한계점(capacity) 찾기. 언제 깨지나?',
        recommend: 'Stages: 500 → 1000 → 2000 → 3000 VU ramp-up (총 15m+)',
        watch: 'p95 급등 지점, 5xx 시작 지점 = 용량 한계치'
    },
    spike: {
        goal: '티켓팅 오픈 같은 순간 폭증에 버티나?',
        recommend: 'Stages: 100 → 2000 (10s 안에) → 2m 유지 → 복귀',
        watch: 'cold start 영향, HPA 반응 시간, 첫 30s 에러율'
    },
    soak: {
        goal: '장시간 유지로 메모리 누수/리소스 누수 확인.',
        recommend: 'Stages: 300 VU × 1h 이상',
        watch: 'heap 사용률 우상향, GC time 누적, replica 안정성'
    }
};

// On test type change
function onTestTypeChange() {
    // 최신 값 pickup (select 의 change 이벤트)
    const selectedType = document.getElementById('testType')?.value;
    if (selectedType) {
        currentTestType = selectedType;
    }

    const typeDetail = testTypeDetails[currentTestType];
    const guide = testTypeGuides[currentTestType];
    const infoEl = document.getElementById('testTypeInfo');
    if (infoEl && typeDetail && guide) {
        infoEl.innerHTML = `
            <div style="font-weight:600;color:${typeDetail.color};margin-bottom:4px;">
                ${typeDetail.icon} ${typeDetail.name}
            </div>
            <div><strong>목적</strong>: ${guide.goal}</div>
            <div><strong>권장</strong>: ${guide.recommend}</div>
            <div><strong>관찰</strong>: ${guide.watch}</div>
        `;
    }

    // stages 에디터 노출 여부 + 프리셋 placeholder 갱신
    const stagesGroup = document.getElementById('stagesEditorGroup');
    const stagesInput = document.getElementById('stagesJson');
    const vusInput = document.getElementById('vus');
    const durationSelect = document.getElementById('duration');
    const vusLabel = document.getElementById('vusLabel');

    const needsStages = ['stress', 'spike', 'soak'].includes(currentTestType);

    if (stagesGroup) stagesGroup.style.display = needsStages ? 'block' : 'none';

    // stages 쓰는 유형이면 VUs/Duration 비활성화 (stages 가 대신 제어)
    if (vusInput) {
        vusInput.disabled = needsStages;
        vusInput.style.opacity = needsStages ? '0.5' : '1';
    }
    if (durationSelect) {
        durationSelect.disabled = needsStages;
        durationSelect.style.opacity = needsStages ? '0.5' : '1';
    }
    if (vusLabel) {
        vusLabel.textContent = needsStages ? 'VUs (stages 가 제어)' : 'VUs (가상 사용자)';
    }

    if (stagesInput && needsStages && !stagesInput.value.trim()) {
        stagesInput.value = JSON.stringify(getStagesPreset(currentTestType), null, 2);
    }
}

// 유형별 stages 프리셋
function getStagesPreset(type) {
    switch (type) {
        case 'stress':  // 점진 증가 — 한계 찾기
            return [
                { duration: '2m', target: 500 },
                { duration: '3m', target: 1000 },
                { duration: '3m', target: 1500 },
                { duration: '3m', target: 2000 },
                { duration: '3m', target: 3000 },
                { duration: '2m', target: 0 }
            ];
        case 'spike':  // 순간 폭증 회복력
            return [
                { duration: '30s', target: 100 },
                { duration: '10s', target: 2000 },
                { duration: '2m', target: 2000 },
                { duration: '10s', target: 100 },
                { duration: '1m', target: 100 }
            ];
        case 'soak':  // 장시간 유지 — 메모리 누수
            return [
                { duration: '5m', target: 300 },
                { duration: '60m', target: 300 },
                { duration: '5m', target: 0 }
            ];
        default:
            return [];
    }
}

function applyStagesPreset() {
    const input = document.getElementById('stagesJson');
    if (input) {
        input.value = JSON.stringify(getStagesPreset(currentTestType), null, 2);
    }
}

// UI textarea 에서 stages 배열 파싱. 유형이 stages 안 쓰면 null 반환.
function parseStagesFromUI() {
    if (!['stress', 'spike', 'soak'].includes(currentTestType)) return null;
    const raw = document.getElementById('stagesJson')?.value?.trim();
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : null;
    } catch (e) {
        console.warn('Stages JSON 파싱 실패:', e);
        return null;
    }
}

// On VU change
function onVUChange() {
    const input = document.getElementById('vus');
    if (input) {
        currentVUs = parseInt(input.value) || 100;
    }
    updateCostEstimate();
}

// On duration change
function onDurationChange() {
    const select = document.getElementById('duration');
    if (select) {
        currentDuration = select.value;
    }
    updateCostEstimate();
}

// On nodes change
function onNodesChange() {
    const nodesSelect = document.getElementById('nodes');
    if (nodesSelect) {
        currentNodes = parseInt(nodesSelect.value) || 1;
    }
    updateCostEstimate();
}

// On instance type change
function onInstanceTypeChange() {
    const select = document.getElementById('instanceType');
    if (select) {
        currentInstanceType = select.value;
    }
    updateCostEstimate();
}

// On environment change
function onEnvChange() {
    const select = document.getElementById('envSelect');
    if (select) {
        currentEnvironment = select.value;
        applyEnvironmentConfig();
    }
}

// Start countdown
function startCountdown() {
    const duration = currentDuration;
    const totalMs = parseDuration(duration);
    const endTime = Date.now() + totalMs;

    countdownInterval = setInterval(() => {
        const remaining = endTime - Date.now();
        if (remaining <= 0) {
            stopCountdown();
            return;
        }

        const minutes = Math.floor(remaining / 60000);
        const seconds = Math.floor((remaining % 60000) / 1000);

        const countdownEl = document.getElementById('countdown');
        if (countdownEl) {
            countdownEl.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
        }
    }, 1000);
}

// Stop countdown
function stopCountdown() {
    if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
    }

    const countdownEl = document.getElementById('countdown');
    if (countdownEl) countdownEl.textContent = '--:--';
}

// Start test (main entry point)
async function startTest() {
    try {
        // Fetch test config from server (HTMX state)
        const configRes = await fetch('/htmx/test-config', { credentials: 'same-origin' });
        if (!configRes.ok) {
            throw new Error(`HTTP ${configRes.status}: ${configRes.statusText}`);
        }
        const config = await configRes.json();

        const serverEndpoints = config.selectedEndpoints || [];
        const serverRequestData = config.requestData || {};
        const settings = config.settings || {};

        // Validate selected endpoints
        if (serverEndpoints.length === 0) {
            alert('테스트할 엔드포인트를 선택해주세요.');
            return;
        }

        // Parse request data from server (stored as JSON strings)
        const allRequestData = {};
        let parseError = null;

        // Get account range for loadtest-login
        const accountStart = parseInt(document.getElementById('account-start')?.value) || 1;
        const accountEnd = parseInt(document.getElementById('account-end')?.value) || 100;

        serverEndpoints.forEach(ep => {
            const key = `${ep.service}-${ep.endpoint}`;

            // loadtest-login: 계정 범위에서 자동 생성
            if (ep.endpoint === 'loadtest-login') {
                const accounts = [];
                for (let i = accountStart; i <= accountEnd; i++) {
                    accounts.push({ loginId: String(i), password: 'CHANGE_ME' });
                }
                allRequestData[key] = accounts;
                return;
            }

            const dataStr = serverRequestData[key] || '[]';
            try {
                allRequestData[key] = JSON.parse(dataStr);
            } catch (e) {
                parseError = `${ep.endpoint}: JSON 파싱 오류`;
            }
        });

        if (parseError) {
            alert(parseError);
            return;
        }

        // Check login config
        const loginCfg = getLoginConfig();
        if (loginCfg && loginCfg.error) {
            alert(loginCfg.error);
            return;
        }

        // Get settings directly from DOM (source of truth)
        const duration = document.getElementById('duration')?.value || '1x';
        const vus = parseInt(document.getElementById('vus')?.value) || 1;
        const testType = document.getElementById('testType')?.value || 'smoke';

        currentVUs = vus;
        currentDuration = duration;
        currentTestType = testType;

        const typeDetail = testTypeDetails[currentTestType] || testTypeDetails['smoke'];

        // Fetch latest node info before showing confirmation (HTMX doesn't update JS variables)
        if (!config.localMode) {
            try {
                const nodesRes = await fetch('/api/nodes');
                const nodesData = await nodesRes.json();
                const nodes = nodesData.nodes || [];
                console.log('[Nodes] API response:', nodesData);
                console.log('[Nodes] All nodes:', nodes.length, nodes.map(n => `${n.name}:${n.status}`));
                const readyNodes = nodes.filter(n => n.status === 'Ready');
                console.log('[Nodes] Ready nodes:', readyNodes.length);
                currentNodes = readyNodes.length || 1;
                if (nodes.length > 0 && nodes[0].instanceType) {
                    currentInstanceType = nodes[0].instanceType;
                }
            } catch (e) {
                console.error('Failed to fetch nodes:', e);
            }
        }

        // Show confirmation dialog
        showTestConfirmation({
            testType: currentTestType,
            typeDetail,
            vus: currentVUs,
            duration,
            nodes: currentNodes,
            instanceType: currentInstanceType,
            endpoints: serverEndpoints,
            requestData: allRequestData,
            loginCfg,
            onConfirm: () => executeTest(serverEndpoints, allRequestData, loginCfg, duration)
        });
    } catch (e) {
        console.error('Failed to fetch test config:', e);
        alert(`테스트 설정을 불러오는데 실패했습니다: ${e.message}`);
    }
}

// Execute test after confirmation
async function executeTest(serverEndpoints, allRequestData, loginCfg, duration) {
    // Clear any previous completion timeouts from previous tests
    completionTimeouts.forEach(id => clearTimeout(id));
    completionTimeouts = [];

    setRunningState(true);
    clearLogs();
    startLiveStats(); // Start live stats tracking
    testStartTime = null; // k6 실제 시작 시점에 재설정 (토큰 발급 시간 제외)
    testEndTime = null;
    currentTestEndpoints = serverEndpoints;
    currentTestLoginCfg = loginCfg || null;
    currentTestDuration = duration;

    appendLog(`[Test] ${testTypeDetails[currentTestType].name} 시작`);
    appendLog(`[Test] VUs: ${currentVUs}, Duration: ${duration}`);
    appendLog(`[Test] Endpoints: ${serverEndpoints.map(e => e.endpoint).join(', ')}`);

    try {
        // Get auth tokens if needed
        let tokens = null;
        if (loginCfg && loginCfg.accounts.length > 0) {
            const targetUrl = currentTargetUrl;
            const result = await fetchAuthTokens(loginCfg, targetUrl);
            if (result.tokens.length === 0) {
                throw new Error('토큰 발급 실패: 유효한 토큰이 없습니다.');
            }
            tokens = result.tokens;
        }

        // Build test payload
        const endpoint = serverEndpoints[0];
        const endpointKey = `${endpoint.service}-${endpoint.endpoint}`;
        const requestData = allRequestData[endpointKey] || [];

        const payload = {
            service: endpoint.service,
            endpoint: endpoint.endpoint,
            method: endpoint.method,
            path: endpoint.path,
            vus: currentVUs,
            duration: duration,
            testType: currentTestType,
            requestData: requestData,
            authTokens: tokens,
            instanceType: currentInstanceType,
            nodes: currentNodes,
            stages: parseStagesFromUI(),
            // 쉼표 구분 문자열 그대로 전달. 스크립트에서 쪼개서 로테이션
            matchIds: isFlowEndpoint(endpoint) ? (document.getElementById('matchId')?.value?.trim() || '100') : null
        };

        // Start test
        const result = await requestStartTest(payload);
        currentTestName = result.name;

        // 토큰 발급 끝난 후 k6 실제 시작 시점에 startTime 찍음 (RPS/elapsed 계산 왜곡 방지)
        testStartTime = Date.now();
        appendLog(`[Test] 테스트 시작됨: ${currentTestName}`);

        // Start countdown and metrics polling
        startCountdown();
        startMetricsPolling();

        // Schedule completion check
        scheduleTestCompletion(duration);

    } catch (e) {
        appendLog(`[Test] ERROR: ${e.message}`);
        setRunningState(false);
    }
}

// Schedule test completion
function scheduleTestCompletion(duration) {
    // Clear any previous completion timeouts
    completionTimeouts.forEach(id => clearTimeout(id));
    completionTimeouts = [];

    // stages 모드(stress/spike/soak)면 stages duration 합산, 아니면 단일 duration 사용
    const stages = parseStagesFromUI();
    let totalMs;
    if (stages && stages.length > 0) {
        totalMs = stages.reduce((sum, s) => sum + (parseDuration(s.duration) || 0), 0);
    } else {
        totalMs = parseDuration(duration);
    }
    const bufferMs = 30000; // 30s buffer for cleanup

    const t1 = setTimeout(() => {
        if (isRunning) {
            appendLog('[Test] 테스트 시간 종료. 결과 수집 중...');
        }
    }, totalMs);

    const t2 = setTimeout(() => {
        if (isRunning) {
            onTestComplete(true, null);
        }
    }, totalMs + bufferMs);

    completionTimeouts.push(t1, t2);
}

// 테스트 종료 후 누적된 상태(로그/통계/캐시된 결과) 전부 초기화.
// 실행 중에는 혼란 방지 차 비활성화(먼저 중지해야 함).
async function resetTest() {
    if (isRunning) {
        appendLog('[Test] 실행 중에는 초기화 불가. 먼저 중지하세요.');
        return;
    }

    // 1. SSE 먼저 끊기 (서버 버퍼 비우는 동안 오래된 로그 유입 차단)
    if (typeof disconnectSSE === 'function') disconnectSSE();

    // 2. 타이머/폴링 정리 (idempotent)
    completionTimeouts.forEach(id => clearTimeout(id));
    completionTimeouts = [];
    stopCountdown();
    stopMetricsPolling();
    stopLiveStats();

    // 3. 결과 캐시 초기화
    lastTestResult = null;
    testStartTime = null;
    testEndTime = null;
    currentTestName = null;
    currentTestEndpoints = [];
    currentTestLoginCfg = null;
    currentTestDuration = null;

    // 4. STATS_DASHBOARD 파서 상태 초기화 (api.js 스코프 변수)
    if (typeof lastStatsDashboard !== 'undefined') lastStatsDashboard = null;
    if (typeof inTestSummary !== 'undefined') inTestSummary = false;

    // 5. 라이브 스탯 리셋 (내부 카운터 zero) + 대시보드 강제 재렌더링
    if (typeof liveStats !== 'undefined' && liveStats.reset) liveStats.reset();
    if (typeof renderLiveStatsDashboard === 'function') renderLiveStatsDashboard();

    // 6. 로그 클리어 (프론트 표시 영역)
    clearLogs();

    // 7. 서버 측 reset 호출 — 러너 로그 버퍼도 비워야 SSE 재연결 시 이전 로그 replay 안 됨
    try {
        await fetch('/api/reset', { method: 'POST', credentials: 'same-origin' });
    } catch (e) {
        console.warn('server reset failed:', e);
    }

    // 8. SSE 재연결 (local 모드) — 깨끗한 버퍼로 다시 붙음
    if (typeof connectSSE === 'function' &&
        typeof isLocalMode !== 'undefined' && isLocalMode) {
        connectSSE();
    }

    appendLog('[Test] 초기화 완료');
}

// Stop test
async function stopTest() {
    if (!currentTestName) {
        appendLog('[Test] 중지할 테스트가 없습니다.');
        return;
    }

    try {
        appendLog(`[Test] 테스트 중지 요청: ${currentTestName}`);
        await requestStopTest(currentTestName);
        appendLog('[Test] 테스트 중지됨');
        onTestComplete(false, null);
    } catch (e) {
        appendLog(`[Test] 중지 실패: ${e.message}`);
    }
}

// Start metrics polling
function startMetricsPolling() {
    if (metricsInterval) return;

    metricsInterval = setInterval(async () => {
        if (!isRunning) {
            stopMetricsPolling();
            return;
        }

        const data = await fetchPrometheusMetrics(currentTestName);
        if (data) {
            updatePrometheusStatsDisplay(data);
        }
    }, 5000);
}

// Stop metrics polling
function stopMetricsPolling() {
    if (metricsInterval) {
        clearInterval(metricsInterval);
        metricsInterval = null;
    }
}

// Update prometheus stats display
function updatePrometheusStatsDisplay(data) {
    // Update stat cards
    const vusEl = document.getElementById('statVUs');
    const rpsEl = document.getElementById('statRPS');
    const p95El = document.getElementById('statP95');
    const errEl = document.getElementById('statErrorRate');

    if (vusEl && data.vus != null) vusEl.textContent = fmtNum(data.vus);
    if (rpsEl && data.rps != null) rpsEl.textContent = `${data.rps.toFixed(1)} req/s`;
    if (p95El && data.p95 != null) p95El.textContent = fmtMs(data.p95);
    if (errEl && data.errorRate != null) errEl.textContent = `${data.errorRate.toFixed(2)}%`;
}

// On test complete
function onTestComplete(success, dashboardData) {
    // Idempotency: if already completed with same-or-better data, skip.
    // But if we have new dashboardData, update lastTestResult.statsData.
    if (lastTestResult && lastTestResult.endTime && !dashboardData) {
        return;
    }
    if (!testStartTime) testStartTime = Date.now() - 60000; // fallback
    testEndTime = Date.now();
    setRunningState(false);
    stopCountdown();
    stopMetricsPolling();
    stopLiveStats();

    const elapsed = testEndTime - testStartTime;
    const elapsedStr = `${Math.floor(elapsed / 60000)}분 ${Math.floor((elapsed % 60000) / 1000)}초`;

    // Get dashboard data from API if not passed directly
    const dashboard = dashboardData || (typeof getStatsDashboard === 'function' ? getStatsDashboard() : null);

    // Extract metrics from dashboard
    let metrics = { rps: '-', errorRate: '-' };
    if (dashboard && dashboard.overall) {
        const o = dashboard.overall;
        metrics = {
            rps: o.rps ? o.rps.toFixed(1) : '-',
            totalRequests: o.totalRequests || 0,
            latency: o.latency || {},
            statusCodes: o.statusCodes || {},
            errorRate: o.totalRequests > 0
                ? (((o.statusCodes['500'] || 0) + (o.statusCodes['502'] || 0) + (o.statusCodes['503'] || 0)) / o.totalRequests * 100).toFixed(2)
                : '0'
        };
    }

    // Snapshot liveStats so the MD export stays stable even after reset
    let liveStatsSnapshot = null;
    try {
        if (typeof liveStats !== 'undefined' && liveStats && liveStats.total > 0) {
            liveStatsSnapshot = JSON.parse(JSON.stringify({
                total: liveStats.total,
                codes: liveStats.codes,
                services: liveStats.services,
                endpoints: liveStats.endpoints,
                startTime: liveStats.startTime
            }));
        }
    } catch (e) {
        console.warn('liveStats snapshot failed', e);
    }

    const isLocal = typeof isLocalMode !== 'undefined' && isLocalMode;
    const loginCfg = currentTestLoginCfg;

    // Save test result
    lastTestResult = {
        success: success,
        testType: currentTestType,
        testTypeName: testTypeDetails[currentTestType]?.name || currentTestType,
        startTime: new Date(testStartTime),
        endTime: new Date(testEndTime),
        endpoints: currentTestEndpoints,
        vus: currentVUs,
        duration: currentTestDuration || currentDuration,
        environment: currentEnvironment,
        targetUrl: currentTargetUrl,
        mode: isLocal ? 'LOCAL' : 'EKS',
        nodes: currentNodes,
        instanceType: currentInstanceType,
        loginEnabled: !!(loginCfg && loginCfg.accounts && loginCfg.accounts.length > 0),
        loginAccountCount: loginCfg && loginCfg.accounts ? loginCfg.accounts.length : 0,
        metrics: metrics,
        dashboard: dashboard,
        statsData: dashboard,
        liveStatsSnapshot: liveStatsSnapshot
    };

    // Display final stats in stats panel
    if (typeof displayFinalStats === 'function' && dashboard) {
        displayFinalStats(dashboard);
    }

    if (success) {
        appendLog(`[Test] 테스트 완료! (${elapsedStr})`);
        // Log summary from dashboard
        if (dashboard && dashboard.overall) {
            const o = dashboard.overall;
            const ok2xx = (o.statusCodes['200'] || 0) + (o.statusCodes['201'] || 0);
            const err5xx = (o.statusCodes['500'] || 0) + (o.statusCodes['502'] || 0) + (o.statusCodes['503'] || 0);
            appendLog(`[Result] 총 요청: ${fmtNum(o.totalRequests)} | 2xx: ${fmtNum(ok2xx)} | 5xx: ${fmtNum(err5xx)} | 처리량: ${o.rps?.toFixed(1) || '-'} req/s`);
            if (o.latency) {
                appendLog(`[Result] 응답시간 - 평균: ${o.latency.avg?.toFixed(0) || '-'}ms | P95: ${o.latency.p95?.toFixed(0) || '-'}ms | P99: ${o.latency.p99?.toFixed(0) || '-'}ms`);
            }
        }
    } else {
        appendLog(`[Test] 테스트 중지됨 (${elapsedStr})`);
    }

    // Show download panel with results
    showDownloadPanel();
}

// Show download panel with results
function showDownloadPanel() {
    const panel = document.getElementById('downloadPanel');
    const summary = document.getElementById('resultSummary');
    const downloadBtns = document.getElementById('downloadBtns');

    if (panel) panel.style.display = 'block';
    if (downloadBtns) downloadBtns.style.display = 'flex';

    if (!lastTestResult || !summary) return;

    const r = lastTestResult;
    const duration = r.endTime ? Math.round((r.endTime - r.startTime) / 1000) : 0;
    const durationStr = duration >= 60 ? `${Math.floor(duration/60)}분 ${duration%60}초` : `${duration}초`;

    const endpointListHtml = r.endpoints && r.endpoints.length > 0
        ? r.endpoints.map(e => `<span class="method-badge ${(e.method || 'GET').toLowerCase()}">${e.method || 'GET'}</span> ${e.path || e.endpoint}`).join('<br>')
        : '-';

    const typeDetail = testTypeDetails[r.testType] || { icon: '', name: r.testType };

    summary.innerHTML = `
        <div class="result-row">
            <span class="result-label">상태</span>
            <span class="test-status-badge ${r.success ? 'success' : 'failed'}">${r.success ? 'PASS 완료' : 'FAIL 실패'}</span>
        </div>
        <div class="result-row">
            <span class="result-label">테스트 유형</span>
            <span class="result-value">${typeDetail.icon} ${typeDetail.name}</span>
        </div>
        <div class="result-row">
            <span class="result-label">VUs</span>
            <span class="result-value">${r.vus || '-'}</span>
        </div>
        <div class="result-row">
            <span class="result-label">실행 시간</span>
            <span class="result-value">${durationStr}</span>
        </div>
        <div class="result-row" style="flex-direction: column; align-items: flex-start; gap: 6px;">
            <span class="result-label">엔드포인트</span>
            <span class="result-value" style="font-size: 11px; line-height: 1.8;">${endpointListHtml}</span>
        </div>
    `;
}
