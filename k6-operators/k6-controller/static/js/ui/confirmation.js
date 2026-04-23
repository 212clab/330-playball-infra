// ==========================================
// Test Confirmation Modal
// ==========================================

let pendingConfirmCallback = null;

// Show test confirmation modal
function showTestConfirmation(config) {
    const { testType, typeDetail, vus, duration, nodes, instanceType, endpoints, requestData, loginCfg, onConfirm } = config;

    pendingConfirmCallback = onConfirm;

    // Calculate total request data items
    let totalDataItems = 0;
    endpoints.forEach(ep => {
        const key = `${ep.service}-${ep.endpoint}`;
        const data = requestData[key] || [];
        totalDataItems += data.length;
    });

    // Build confirmation content based on mode
    const isLocal = typeof isLocalMode !== 'undefined' && isLocalMode;

    let modeInfo = '';
    if (isLocal) {
        modeInfo = `
            <div class="confirm-section">
                <div class="confirm-section-title">실행 환경</div>
                <div class="confirm-item">
                    <span class="confirm-label">모드</span>
                    <span class="confirm-value"><span class="mode-badge local">LOCAL</span> 단일 노드</span>
                </div>
                <div class="confirm-item">
                    <span class="confirm-label">권장 VU</span>
                    <span class="confirm-value">~1,000 VUs (CPU/메모리 한계)</span>
                </div>
                <div class="confirm-note">대규모 테스트(4000+ VUs)는 EKS 모드 권장</div>
            </div>
        `;
    } else {
        // Node-based parallelism: 1 pod per node
        const vuPerPod = Math.floor(vus / nodes);

        modeInfo = `
            <div class="confirm-section">
                <div class="confirm-section-title">실행 환경</div>
                <div class="confirm-item">
                    <span class="confirm-label">모드</span>
                    <span class="confirm-value"><span class="mode-badge eks">EKS</span> 분산 실행</span>
                </div>
                <div class="confirm-item">
                    <span class="confirm-label">분산</span>
                    <span class="confirm-value">${nodes}개 노드 x ${vuPerPod.toLocaleString()} VUs</span>
                </div>
                <div class="confirm-item">
                    <span class="confirm-label">노드 타입</span>
                    <span class="confirm-value">${instanceType}</span>
                </div>
            </div>
        `;
    }

    const loginInfo = loginCfg ? `
        <div class="confirm-item">
            <span class="confirm-label">인증</span>
            <span class="confirm-value">loadtest-login (${loginCfg.accounts.length}개 계정 순환)</span>
        </div>
    ` : `
        <div class="confirm-item">
            <span class="confirm-label">인증</span>
            <span class="confirm-value">미사용</span>
        </div>
    `;

    const endpointList = endpoints.map((ep, i) => {
        const key = `${ep.service}-${ep.endpoint}`;
        const data = requestData[key] || [];
        return `${i + 1}. <span class="method method-${ep.method.toLowerCase()}">${ep.method}</span> ${ep.path}`;
    }).join('<br>');

    const modal = document.createElement('div');
    modal.id = 'confirmModal';
    modal.className = 'confirm-modal-overlay';
    modal.innerHTML = `
        <div class="confirm-modal">
            <div class="confirm-modal-header">
                <h2>테스트 실행 확인</h2>
            </div>
            <div class="confirm-modal-content">
                <div class="confirm-section">
                    <div class="confirm-section-title">테스트 설정</div>
                    <div class="confirm-item">
                        <span class="confirm-label">유형</span>
                        <span class="confirm-value" style="color: ${typeDetail.color}">${typeDetail.icon} ${typeDetail.name}</span>
                    </div>
                    <div class="confirm-item">
                        <span class="confirm-label">가상 사용자</span>
                        <span class="confirm-value">${vus.toLocaleString()} VUs</span>
                    </div>
                    <div class="confirm-item">
                        <span class="confirm-label">Duration</span>
                        <span class="confirm-value">${getDurationLabel(duration)}</span>
                    </div>
                    ${loginInfo}
                </div>

                ${modeInfo}

                <div class="confirm-section">
                    <div class="confirm-section-title">테스트 대상 (${endpoints.length}개)</div>
                    <div class="confirm-endpoints">${endpointList}</div>
                </div>
            </div>
            <div class="confirm-modal-footer">
                <button class="btn btn-secondary" onclick="closeConfirmModal()">취소</button>
                <button id="startBtn" class="btn btn-primary" onclick="cleanupAndStart()">테스트 시작</button>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    // Close on backdrop click
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeConfirmModal();
    });

    // Check cleanup status and update button
    checkAndUpdateButton();
}

// Check cleanup status and update button text
async function checkAndUpdateButton() {
    const startBtn = document.getElementById('startBtn');
    if (!startBtn) return;

    startBtn.disabled = true;
    startBtn.textContent = '확인 중...';

    try {
        const response = await fetch('/api/cleanup/status');
        const result = await response.json();

        if (result.needsCleanup) {
            startBtn.textContent = '정리 후 시작';
            startBtn.dataset.needsCleanup = 'true';
        } else {
            startBtn.textContent = '테스트 시작';
            startBtn.dataset.needsCleanup = 'false';
        }
        startBtn.disabled = false;
    } catch (err) {
        // Default: assume cleanup needed
        startBtn.textContent = '테스트 시작';
        startBtn.dataset.needsCleanup = 'true';
        startBtn.disabled = false;
    }
}

// Cleanup (if needed) and start test
async function cleanupAndStart() {
    const startBtn = document.getElementById('startBtn');
    const needsCleanup = startBtn.dataset.needsCleanup === 'true';

    startBtn.disabled = true;

    try {
        // Cleanup only if needed
        if (needsCleanup) {
            startBtn.innerHTML = '<span class="spinner"></span> 정리 중...';
            const cleanupResponse = await fetch('/api/cleanup', { method: 'POST' });
            const cleanupResult = await cleanupResponse.json();

            if (cleanupResult.status !== 'ok') {
                startBtn.innerHTML = '정리 실패 - 다시 시도';
                startBtn.classList.remove('btn-primary');
                startBtn.classList.add('btn-danger');
                startBtn.disabled = false;
                return;
            }
            // Small delay after cleanup
            await new Promise(resolve => setTimeout(resolve, 300));
        }

        // Start the test
        startBtn.innerHTML = '<span class="spinner"></span> 시작 중...';
        confirmAndRun();
    } catch (err) {
        startBtn.innerHTML = '오류 - 다시 시도';
        startBtn.classList.remove('btn-primary');
        startBtn.classList.add('btn-danger');
        startBtn.disabled = false;
        console.error('Start failed:', err);
    }
}

// Confirm and run test
function confirmAndRun() {
    closeConfirmModal();
    if (pendingConfirmCallback) {
        pendingConfirmCallback();
        pendingConfirmCallback = null;
    }
}
