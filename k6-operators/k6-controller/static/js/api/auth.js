// ==========================================
// Authentication & Login Config
// ==========================================

let useLoginAuth = false;
let currentAuthTab = 'json';

// Toggle login config panel
function toggleLoginConfig() {
    const panel = document.getElementById('loginConfig');
    const checkbox = document.getElementById('useLogin');
    if (panel) {
        useLoginAuth = checkbox ? checkbox.checked : !useLoginAuth;
        panel.style.display = useLoginAuth ? 'block' : 'none';
    }
}

// Update login account info display
function updateLoginAccountInfo() {
    const infoEl = document.getElementById('loginAccountInfo');
    if (!infoEl) return;

    const cfg = getLoginConfig();
    if (cfg && cfg.accounts) {
        infoEl.textContent = `${cfg.accounts.length}개 계정 설정됨`;
    } else {
        infoEl.textContent = '';
    }
}

// Set auth tab (json/range)
function setAuthTab(mode) {
    currentAuthTab = mode;

    // Update tab button styles
    const jsonTab = document.getElementById('auth-tab-json');
    const rangeTab = document.getElementById('auth-tab-range');

    if (jsonTab) {
        jsonTab.style.background = mode === 'json' ? '#00C292' : 'transparent';
        jsonTab.style.color = mode === 'json' ? '#000' : 'var(--text-subtle)';
    }
    if (rangeTab) {
        rangeTab.style.background = mode === 'range' ? '#00C292' : 'transparent';
        rangeTab.style.color = mode === 'range' ? '#000' : 'var(--text-subtle)';
    }

    // Show/hide panels
    const jsonPanel = document.getElementById('auth-panel-json');
    const rangePanel = document.getElementById('auth-panel-range');

    if (jsonPanel) jsonPanel.style.display = mode === 'json' ? 'block' : 'none';
    if (rangePanel) rangePanel.style.display = mode === 'range' ? 'block' : 'none';

    updateLoginAccountInfo();
}

// Update range info display and sync VUs
function updateRangeInfo() {
    const startEl = document.getElementById('account-start');
    const endEl = document.getElementById('account-end');
    const infoEl = document.getElementById('range-info');

    if (!startEl || !endEl || !infoEl) return;

    const start = parseInt(startEl.value) || 1;
    const end = parseInt(endEl.value) || 30;
    const count = Math.max(0, end - start + 1);

    infoEl.innerHTML = `<strong>${count}</strong>개 계정 자동 로그인 (ID: ${start}~${end}, 비밀번호: 1234)`;

    // Sync VUs with account count
    const vusInput = document.getElementById('vus');
    if (vusInput) {
        vusInput.value = count;
        // Trigger change event for HTMX sync
        vusInput.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // Update global state
    if (typeof currentVUs !== 'undefined') {
        currentVUs = count;
    }

    updateLoginAccountInfo();
}

// Get login config
function getLoginConfig() {
    if (!useLoginAuth) return null;

    // Read batch size from UI (병렬 토큰 획득 배치 크기)
    const batchSizeEl = document.getElementById('token-batch-size');
    const batchSize = parseInt(batchSizeEl?.value) || 100;

    if (currentAuthTab === 'json') {
        const textarea = document.getElementById('loginAccounts');
        if (!textarea || !textarea.value.trim()) {
            return { error: '로그인 계정 JSON을 입력해주세요.' };
        }

        try {
            const accounts = JSON.parse(textarea.value);
            if (!Array.isArray(accounts) || accounts.length === 0) {
                return { error: '유효한 계정 배열이 필요합니다.' };
            }

            // Validate format
            const valid = accounts.every(a => a.loginId && a.password);
            if (!valid) {
                return { error: '각 계정은 loginId와 password가 필요합니다.' };
            }

            return { accounts, batchSize };
        } catch (e) {
            return { error: `JSON 파싱 오류: ${e.message}` };
        }
    } else {
        // Range mode - loginId is just the number (1, 2, 3, ...), password is 1234
        const startEl = document.getElementById('account-start');
        const endEl = document.getElementById('account-end');

        const start = parseInt(startEl?.value) || 1;
        const end = parseInt(endEl?.value) || 30;

        if (start > end) {
            return { error: '시작 번호는 종료 번호보다 작아야 합니다.' };
        }

        const accounts = [];
        for (let i = start; i <= end; i++) {
            accounts.push({
                loginId: String(i),
                password: 'CHANGE_ME'
            });
        }

        return { accounts, batchSize };
    }
}
