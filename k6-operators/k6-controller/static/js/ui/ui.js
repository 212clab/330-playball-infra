// ==========================================
// UI & DOM Manipulation
// ==========================================

// Raw logs storage
let rawLogs = [];

// Sync log panel height
function syncLogPanelHeight() {
    const tree = document.querySelector('.endpoint-tree');
    const logPanel = document.querySelector('.log-panel');
    if (tree && logPanel) {
        const treeHeight = tree.getBoundingClientRect().height;
        logPanel.style.maxHeight = `${Math.max(300, treeHeight)}px`;
    }
}

// Append log message to log panel
function appendLog(message) {
    const logOutput = document.getElementById('logOutput');
    if (!logOutput) return;

    rawLogs.push(message);

    const entry = document.createElement('div');
    entry.className = 'log-entry';

    // Timestamp
    const time = new Date().toLocaleTimeString('ko-KR', { hour12: false });
    const timeSpan = document.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = `[${time}]`;

    // Message with color coding
    const msgSpan = document.createElement('span');
    msgSpan.className = 'log-message';

    // SUCCESS/완료 먼저 체크 (우선순위 높음)
    if (message.includes('SUCCESS') || message.includes('완료') || message.includes('started')) {
        msgSpan.style.color = 'var(--success)';
    } else if (message.includes('thresholds') && message.includes('crossed')) {
        // k6 threshold 경고 (에러 아님, 경고로 표시)
        msgSpan.style.color = 'var(--warning)';
    } else if (message.includes('ERROR') || message.includes('level=error') || message.includes('failed')) {
        msgSpan.style.color = 'var(--destructive)';
    } else if (message.includes('WARN') || message.includes('warn')) {
        msgSpan.style.color = 'var(--warning)';
    } else if (message.includes('Passed:')) {
        msgSpan.style.color = 'var(--secondary)';  // 파란색
    } else if (message.includes('Failed:')) {
        msgSpan.style.color = 'var(--warning)';    // 주황색
    }

    msgSpan.textContent = message;

    entry.appendChild(timeSpan);
    entry.appendChild(document.createTextNode(' '));
    entry.appendChild(msgSpan);

    logOutput.appendChild(entry);

    // Auto-scroll
    logOutput.scrollTop = logOutput.scrollHeight;

    // Limit log entries
    while (logOutput.children.length > 500) {
        logOutput.removeChild(logOutput.firstChild);
    }

    // Update live stats if running
    if (typeof updateLiveStatsFromLog === 'function') {
        updateLiveStatsFromLog(message);
    }
}

// Clear logs
function clearLogs() {
    const logOutput = document.getElementById('logOutput');
    if (logOutput) logOutput.innerHTML = '<div class="log-line muted">로그 지워짐</div>';
    rawLogs = [];
}

// Download logs
function downloadLogs() {
    const logOutput = document.getElementById('logOutput');
    if (!logOutput) return;

    const logs = Array.from(logOutput.querySelectorAll('.log-entry'))
        .map(entry => entry.textContent)
        .join('\n');

    const blob = new Blob([logs], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `k6-logs-${kstTimestamp()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
}

// Download raw logs
function downloadRawLog() {
    if (rawLogs.length === 0) {
        alert('저장할 로그가 없습니다.');
        return;
    }
    const blob = new Blob([rawLogs.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `k6-raw-log-${kstTimestamp()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    appendLog('Raw 로그 파일 다운로드 완료');
}

// Download test result as MD
function downloadTestResult() {
    // Fallback: synthesize from live state if onTestComplete never fired
    if (!lastTestResult) {
        const hasLive = (typeof liveStats !== 'undefined' && liveStats && liveStats.total > 0);
        const hasDash = (typeof lastStatsDashboard !== 'undefined' && lastStatsDashboard);
        if (!hasLive && !hasDash) {
            alert('다운로드할 테스트 결과가 없습니다. 테스트를 먼저 실행해주세요.');
            return;
        }
        const isLocal = typeof isLocalMode !== 'undefined' && isLocalMode;
        const tt = typeof currentTestType !== 'undefined' ? currentTestType : 'load';
        lastTestResult = {
            success: true,
            testType: tt,
            testTypeName: testTypeDetails[tt]?.name || '-',
            startTime: new Date((typeof testStartTime !== 'undefined' && testStartTime) ? testStartTime : Date.now() - 60000),
            endTime: new Date((typeof testEndTime !== 'undefined' && testEndTime) ? testEndTime : Date.now()),
            endpoints: (typeof currentTestEndpoints !== 'undefined' ? currentTestEndpoints : []) || [],
            vus: (typeof currentVUs !== 'undefined' ? currentVUs : '-'),
            duration: (typeof currentDuration !== 'undefined' ? currentDuration : '-'),
            environment: (typeof currentEnvironment !== 'undefined' ? currentEnvironment : '-'),
            targetUrl: (typeof currentTargetUrl !== 'undefined' ? currentTargetUrl : '-'),
            mode: isLocal ? 'LOCAL' : 'EKS',
            nodes: (typeof currentNodes !== 'undefined' ? currentNodes : 1),
            instanceType: (typeof currentInstanceType !== 'undefined' ? currentInstanceType : '-'),
            loginEnabled: false,
            loginAccountCount: 0,
            metrics: hasDash && lastStatsDashboard.overall ? {
                rps: lastStatsDashboard.overall.rps ? lastStatsDashboard.overall.rps.toFixed(1) : '-',
                totalRequests: lastStatsDashboard.overall.totalRequests || 0,
                latency: lastStatsDashboard.overall.latency || {},
                errorRate: '-'
            } : { rps: '-', errorRate: '-' },
            dashboard: hasDash ? lastStatsDashboard : null,
            statsData: hasDash ? lastStatsDashboard : null,
            liveStatsSnapshot: hasLive ? {
                total: liveStats.total,
                codes: liveStats.codes,
                services: liveStats.services,
                endpoints: liveStats.endpoints,
                startTime: liveStats.startTime
            } : null
        };
    }

    const r = lastTestResult;
    const typeDetail = testTypeDetails[r.testType] || { icon: '', name: r.testType };
    const startStr = r.startTime ? r.startTime.toLocaleString('ko-KR') : '-';
    const endStr = r.endTime ? r.endTime.toLocaleString('ko-KR') : '-';
    const durSec = r.endTime && r.startTime ? Math.round((r.endTime - r.startTime) / 1000) : 0;
    const durationStr = durSec >= 60 ? `${Math.floor(durSec/60)}분 ${durSec%60}초` : `${durSec}초`;

    const metrics = r.metrics || {};
    const lat = metrics.latency || {};
    const fmtLat = (v) => (v != null && !isNaN(v)) ? `${Math.round(v)}ms` : '-';

    const hasEndpoints = r.endpoints && r.endpoints.length > 0;

    // Flow 일 경우 statsData.phases 에서 실제 호출된 sub-endpoint 를 가져와 확장
    // (phase 이름 → 경로 템플릿 매핑, flow-metrics.js PHASE_SERVICE 와 일관성 유지)
    const PHASE_PATHS = {
        'booking-options': 'POST /seat/matches/{matchId}/booking-options',
        'booking-options-on': 'POST /seat/matches/{matchId}/booking-options',
        'booking-options-off': 'POST /seat/matches/{matchId}/booking-options',
        'queue-enter': 'POST /queue/matches/{matchId}/enter',
        'queue-status': 'GET /queue/matches/{matchId}/status',
        'rec-seat-entry': 'POST /seat/matches/{matchId}/recommendations/seat-entry',
        'rec-blocks': 'GET /seat/matches/{matchId}/recommendations/blocks',
        'rec-assign': 'POST /seat/matches/{matchId}/recommendations/blocks/{blockId}/assign',
        'rec-seat-hold': 'POST /seat/matches/{matchId}/seat-holds',
        'seat-groups': 'GET /seat/matches/{matchId}/seat-groups',
        'section-blocks': 'GET /seat/matches/{matchId}/blocks/{blockId}/seat-groups',
        'seat-holds': 'POST /seat/matches/{matchId}/seat-holds',
        'order-sheet': 'GET /order/matches/{matchId}/order-sheet',
        'order-create': 'POST /order/matches/{matchId}/orders',
        'order-payment': 'POST /order/orders/{orderId}/payments',
    };

    // Phase 배열을 꺼내서 실제 실행된 엔드포인트 추출
    const statsForEndpoints = r.statsData || r.dashboard;
    const phasesSrc = statsForEndpoints && statsForEndpoints.phases;
    const executedPhases = phasesSrc
        ? (Array.isArray(phasesSrc) ? phasesSrc : Object.values(phasesSrc))
            .filter(p => p && (p.total || p.totalRequests))
        : [];

    let endpointRows = '';
    if (executedPhases.length > 0) {
        endpointRows = executedPhases.map((p, i) => {
            const name = p.name || p.label || '-';
            const service = p.service || '-';
            const method = p.method || '-';
            const normalizedName = (p.name || '').replace(/_/g, '-');
            const pathTemplate = PHASE_PATHS[p.name] || PHASE_PATHS[normalizedName] || '-';
            const label = p.label && p.label !== p.name ? ` (${p.label})` : '';
            return `| ${i+1} | ${service} | ${name}${label} | ${method} | \`${pathTemplate}\` |`;
        }).join('\n');
    } else if (hasEndpoints) {
        endpointRows = r.endpoints.map((e, i) => `| ${i+1} | ${e.service || '-'} | ${e.endpoint || e.name || '-'} | ${e.method || 'GET'} | \`${e.path || '-'}\` |`).join('\n');
    }

    const statsMd = (typeof buildStatsMdSection === 'function') ? buildStatsMdSection(r.statsData || r.dashboard) : '';
    const liveMd = (typeof buildLiveStatsMdSection === 'function')
        ? buildLiveStatsMdSection((r.statsData || r.dashboard) ? null : r.liveStatsSnapshot)
        : '';

    const loginLine = r.loginEnabled
        ? `loadtest-login (${r.loginAccountCount || 0}개 계정 순환)`
        : '미사용';

    // LOCAL 모드는 실제 노드 개념 없음 — Nodes 줄 생략
    const isLocalMode = (r.mode || '').toUpperCase() === 'LOCAL';
    const nodesLine = isLocalMode ? '' : `| Nodes | ${r.nodes || 1}${r.instanceType ? ' × ' + r.instanceType : ''} |\n`;

    const endpointSectionTitle = executedPhases.length > 0
        ? '## 테스트 대상 엔드포인트 (Flow 실제 호출 endpoint 전체)'
        : '## 테스트 대상 엔드포인트';
    const endpointSection = (endpointRows) ? `
${endpointSectionTitle}

| # | Service | Endpoint | Method | Path |
|---|---------|----------|--------|------|
${endpointRows}
` : '';

    const md = `# k6 부하 테스트 결과

## 테스트 개요

| 항목 | 값 |
|------|-----|
| 테스트 일시 | ${startStr} |
| 종료 일시 | ${endStr} |
| 실행 시간 | ${durationStr} |
| 테스트 유형 | ${typeDetail.icon ? typeDetail.icon + ' ' : ''}${typeDetail.name} |
| 상태 | ${r.success ? '성공' : '실패'} |

## 테스트 설정

| 항목 | 값 |
|------|-----|
| Environment | \`${r.environment || '-'}\` |
| Target URL | \`${r.targetUrl || '-'}\` |
| 실행 모드 | ${r.mode || '-'} |
| VUs (가상 사용자) | ${r.vus != null ? Number(r.vus).toLocaleString() : '-'} |
| Duration | ${r.duration || '-'} |
${nodesLine}| 로그인 인증 | ${loginLine} |
${endpointSection}

## 테스트 유형 상세

- **유형**: ${typeDetail.name}
- **목적**: ${typeDetail.purpose || typeDetail.description || '-'}
- **시나리오**: ${typeDetail.scenario || '-'}
- **부하 패턴**: ${typeDetail.pattern || '-'}

## 성능 결과

| 메트릭 | 값 |
|--------|-----|
| RPS (초당 요청수) | ${metrics.rps || '-'} |
| 총 요청 수 | ${metrics.totalRequests != null ? Number(metrics.totalRequests).toLocaleString() : '-'} |
| Error Rate | ${metrics.errorRate != null ? metrics.errorRate + '%' : '-'} |

## 응답시간 분석

| Percentile | 값 | 설명 |
|------------|-----|------|
| Avg | ${fmtLat(lat.avg)} | 전체 평균 응답시간 |
| P50 (중앙값) | ${fmtLat(lat.p50)} | 요청의 50%가 이 시간 이내 응답 |
| P85 | ${fmtLat(lat.p85)} | 요청의 85%가 이 시간 이내 응답 |
| P90 | ${fmtLat(lat.p90)} | 요청의 90%가 이 시간 이내 응답 |
| P95 | ${fmtLat(lat.p95)} | 요청의 95%가 이 시간 이내 응답 — 일반 성능 기준선 |
| P99 | ${fmtLat(lat.p99)} | 요청의 99%가 이 시간 이내 응답 — 최악 케이스 근사치 |

${statsMd}${statsMd && liveMd ? '\n' : ''}${liveMd}
---
*Generated by k6 Load Test Dashboard - GoormGB*
`;

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const typeSuffix = r.testType ? `_${r.testType}` : '';
    a.href = url;
    a.download = `k6-test-result-${kstTimestamp()}${typeSuffix}.md`;
    a.click();
    URL.revokeObjectURL(url);
    appendLog(`테스트 결과 다운로드 완료: ${a.download}`);
}

// Download error logs
function downloadErrorLog() {
    const errorLogs = rawLogs.filter(log =>
        log.includes('[FAIL]') || log.includes('[ERROR]') || log.includes('error') || log.includes('failed')
    );

    if (errorLogs.length === 0) {
        alert('에러 로그가 없습니다');
        return;
    }

    const blob = new Blob([errorLogs.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `k6-errors-${kstTimestamp()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    appendLog(`에러 로그 다운로드 완료 (${errorLogs.length}건)`);
}

// Show max endpoints warning
function showMaxWarning() {
    const el = document.getElementById('maxWarning');
    if (el) {
        el.style.display = 'block';
        setTimeout(() => { el.style.display = 'none'; }, 3000);
    }
}

// Apply environment config to UI
function applyEnvironmentConfig() {
    const envConfig = getEnvironmentConfig(currentEnvironment);
    if (envConfig) {
        currentTargetUrl = envConfig.targetUrl;
        const envSelect = document.getElementById('envSelect');
        if (envSelect) envSelect.value = currentEnvironment;
    }
}

// Update cost estimate display
function updateCostEstimate() {
    const costEl = document.getElementById('costEstimate');
    if (!costEl) return;

    if (typeof isLocalMode !== 'undefined' && isLocalMode) {
        costEl.innerHTML = '<span style="color: var(--success);">Local mode - No cloud cost</span>';
        return;
    }

    const instanceType = currentInstanceType;
    const nodes = currentNodes;
    const duration = document.getElementById('duration')?.value || '5m';

    const hours = parseDurationToHours(duration);
    const instanceCost = (instancePricing[instanceType] || 0.1664) * nodes * hours;
    const eksCost = EKS_CONTROL_PLANE_COST * hours;
    const totalCost = instanceCost + eksCost;

    costEl.innerHTML = `
        <span style="color: var(--text-subtle);">예상 비용:</span>
        <span style="color: var(--primary);">~$${totalCost.toFixed(3)}</span>
        <span style="color: var(--text-subtle);">(${nodes} x ${instanceType}, ${getDurationLabel(duration)})</span>
    `;
}

// Set running state
function setRunningState(running) {
    isRunning = running;
    const startBtn = document.getElementById('startBtn');
    const stopBtn = document.getElementById('stopBtn');

    if (startBtn) {
        startBtn.disabled = running;
        startBtn.style.opacity = running ? '0.5' : '1';
        // Reset button text when not running
        if (!running) {
            startBtn.innerHTML = '테스트 시작';
            startBtn.classList.remove('btn-danger');
            startBtn.classList.add('btn-primary');
        }
    }

    if (stopBtn) {
        stopBtn.disabled = !running;
        stopBtn.style.opacity = running ? '1' : '0.5';
    }

    const resetBtn = document.getElementById('resetBtn');
    if (resetBtn) {
        resetBtn.disabled = running;
        resetBtn.style.opacity = running ? '0.5' : '1';
    }

    // Update status indicator
    const statusEl = document.getElementById('testStatus');
    if (statusEl) {
        statusEl.className = `status-indicator ${running ? 'running' : 'idle'}`;
        statusEl.textContent = running ? 'Running' : 'Idle';
    }
}

// Show/hide scaling overlay
function showScalingOverlay(targetSize, isScaleUp) {
    const overlay = document.getElementById('scalingOverlay');
    const title = document.getElementById('scalingOverlayTitle');
    const message = document.getElementById('scalingOverlayMessage');

    if (overlay && title && message) {
        title.textContent = isScaleUp ? '노드 스케일 업' : '노드 스케일 다운';
        message.textContent = isScaleUp
            ? `${targetSize}개 노드로 확장 중...`
            : `${targetSize}개 노드로 축소 중...`;
        overlay.style.display = 'flex';
    }
}

function hideScalingOverlay() {
    const overlay = document.getElementById('scalingOverlay');
    if (overlay) overlay.style.display = 'none';
}

function updateScalingOverlay(current, target) {
    const progressText = document.getElementById('scalingProgressText');
    const progressBar = document.getElementById('scalingProgressBar');

    if (progressText) {
        progressText.textContent = `${current} / ${target} 노드 준비됨`;
    }

    if (progressBar) {
        const percent = target > 0 ? (current / target) * 100 : 0;
        progressBar.style.width = `${percent}%`;
    }
}

// Close confirm modal
function closeConfirmModal() {
    const modal = document.getElementById('confirmModal');
    if (modal) modal.remove();
}

// Close help modal
function closeHelpModal() {
    const modal = document.getElementById('helpModal');
    if (modal) modal.style.display = 'none';
}

// Switch help tab
function switchHelpTab(tabId) {
    document.querySelectorAll('.help-tab').forEach(tab => {
        tab.classList.remove('active');
    });
    document.querySelectorAll('.help-content').forEach(content => {
        content.classList.remove('active');
    });

    const tab = document.querySelector(`.help-tab[data-tab="${tabId}"]`);
    const content = document.getElementById(`help-${tabId}`);

    if (tab) tab.classList.add('active');
    if (content) content.classList.add('active');
}
