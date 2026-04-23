// ==========================================
// Endpoint Selection & Management
// ==========================================

let selectedEndpoints = [];
let draggedItem = null;
let endpointRequestData = {};
let activeTabId = null;

// Render endpoint tree
function renderEndpointTree() {
    const tree = document.getElementById('endpointTree');
    if (!tree || typeof endpointData === 'undefined') return;

    let html = '';
    Object.entries(endpointData).forEach(([serviceId, service]) => {
        const isExpanded = true;
        html += `
            <div class="service-group" data-service="${serviceId}">
                <div class="service-header" onclick="toggleServiceGroup('${serviceId}')">
                    <span class="service-toggle">${isExpanded ? '▼' : '▶'}</span>
                    <input type="checkbox" class="service-checkbox" id="cb-${serviceId}"
                           onclick="event.stopPropagation(); toggleServiceEndpoints('${serviceId}')">
                    <span class="service-name">${service.name}</span>
                    <span class="service-count">(${service.endpoints.length})</span>
                </div>
                <div class="endpoint-list" style="display: ${isExpanded ? 'block' : 'none'}">
        `;

        service.endpoints.forEach(ep => {
            const isSelected = selectedEndpoints.some(s => s.endpoint === ep.endpoint);
            html += `
                <div class="endpoint-item ${isSelected ? 'selected' : ''}" data-endpoint="${ep.endpoint}">
                    <input type="checkbox" ${isSelected ? 'checked' : ''}
                           onclick="toggleEndpoint('${ep.endpoint}', '${serviceId}')">
                    <span class="method method-${ep.method.toLowerCase()}">${ep.method}</span>
                    <span class="endpoint-name">${epLabel(ep.endpoint)}</span>
                </div>
            `;
        });

        html += '</div></div>';
    });

    tree.innerHTML = html;
    updateSelectionUI();
}

// Toggle service group expand/collapse
function toggleServiceGroup(serviceId) {
    const group = document.querySelector(`.service-group[data-service="${serviceId}"]`);
    if (!group) return;

    const list = group.querySelector('.endpoint-list');
    const toggle = group.querySelector('.service-toggle');

    if (list.style.display === 'none') {
        list.style.display = 'block';
        toggle.textContent = '▼';
    } else {
        list.style.display = 'none';
        toggle.textContent = '▶';
    }
}

// Toggle all endpoints in a service
function toggleServiceEndpoints(serviceId) {
    const checkbox = document.getElementById(`cb-${serviceId}`);
    if (!checkbox || typeof endpointData === 'undefined') return;

    const isChecked = checkbox.checked;
    const service = endpointData[serviceId];
    if (!service) return;

    service.endpoints.forEach(ep => {
        const isSelected = selectedEndpoints.some(s => s.endpoint === ep.endpoint);

        if (isChecked && !isSelected) {
            if (selectedEndpoints.length >= MAX_ENDPOINTS) {
                showMaxWarning();
                checkbox.checked = false;
                return;
            }
            selectedEndpoints.push({
                service: serviceId,
                endpoint: ep.endpoint,
                method: ep.method,
                path: ep.path,
                schema: ep.schema
            });
        } else if (!isChecked && isSelected) {
            selectedEndpoints = selectedEndpoints.filter(s => s.endpoint !== ep.endpoint);
        }
    });

    renderEndpointTree();
    renderEndpointTabs();
    renderSelectedList();
}

// Toggle single endpoint
function toggleEndpoint(endpointId, serviceId) {
    const isSelected = selectedEndpoints.some(s => s.endpoint === endpointId);

    if (isSelected) {
        selectedEndpoints = selectedEndpoints.filter(s => s.endpoint !== endpointId);
    } else {
        if (selectedEndpoints.length >= MAX_ENDPOINTS) {
            showMaxWarning();
            return;
        }

        const service = endpointData[serviceId];
        const ep = service.endpoints.find(e => e.endpoint === endpointId);
        if (ep) {
            selectedEndpoints.push({
                service: serviceId,
                endpoint: ep.endpoint,
                method: ep.method,
                path: ep.path,
                schema: ep.schema
            });
        }
    }

    renderEndpointTree();
    renderEndpointTabs();
    renderSelectedList();
    updateServiceCheckbox(serviceId);
}

// Update service checkbox state
function updateServiceCheckbox(serviceId) {
    const checkbox = document.getElementById(`cb-${serviceId}`);
    if (!checkbox || typeof endpointData === 'undefined') return;

    const service = endpointData[serviceId];
    if (!service) return;

    const selectedCount = service.endpoints.filter(ep =>
        selectedEndpoints.some(s => s.endpoint === ep.endpoint)
    ).length;

    checkbox.checked = selectedCount === service.endpoints.length;
    checkbox.indeterminate = selectedCount > 0 && selectedCount < service.endpoints.length;
}

// Update selection UI
function updateSelectionUI() {
    const countEl = document.getElementById('selectedCount');
    if (countEl) {
        countEl.textContent = `${selectedEndpoints.length}/${MAX_ENDPOINTS}`;
    }

    // Update service checkboxes
    if (typeof endpointData !== 'undefined') {
        Object.keys(endpointData).forEach(serviceId => {
            updateServiceCheckbox(serviceId);
        });
    }
}

// Render endpoint tabs
function renderEndpointTabs() {
    const tabContainer = document.getElementById('endpointTabs');
    const contentContainer = document.getElementById('tabContent');

    if (!tabContainer || !contentContainer) return;

    if (selectedEndpoints.length === 0) {
        tabContainer.innerHTML = '';
        contentContainer.innerHTML = '<div class="empty-state">엔드포인트를 선택해주세요</div>';
        return;
    }

    // Render tabs
    let tabHtml = '';
    selectedEndpoints.forEach((ep, idx) => {
        const isActive = activeTabId === ep.endpoint || (activeTabId === null && idx === 0);
        tabHtml += `
            <div class="endpoint-tab ${isActive ? 'active' : ''}"
                 data-tab="${ep.endpoint}" onclick="switchTab('${ep.endpoint}')">
                <span class="method method-${ep.method.toLowerCase()}">${ep.method}</span>
                ${ep.endpoint}
            </div>
        `;
    });
    tabContainer.innerHTML = tabHtml;

    // Set active tab
    if (activeTabId === null && selectedEndpoints.length > 0) {
        activeTabId = selectedEndpoints[0].endpoint;
    }

    // Render content for active tab
    const activeEp = selectedEndpoints.find(ep => ep.endpoint === activeTabId);
    if (activeEp) {
        renderTabContent(activeEp, contentContainer);
    }
}

// Render tab content
function renderTabContent(ep, container) {
    const key = `${ep.service}-${ep.endpoint}`;

    // loadtest-login: 계정 범위만 사용, 요청 데이터 입력 불필요
    if (ep.endpoint === 'loadtest-login') {
        container.innerHTML = `
            <div class="tab-content-inner">
                <div class="request-data-header">
                    <label>계정 범위로 자동 생성</label>
                </div>
                <div style="padding:20px;background:var(--surface);border-radius:8px;text-align:center;color:var(--text-secondary);">
                    <p style="margin:0 0 10px 0;">요청 데이터가 계정 범위에서 자동 생성됩니다.</p>
                    <p style="margin:0;font-size:12px;">상단의 "계정 범위" 설정을 확인하세요.</p>
                </div>
            </div>
        `;
        return;
    }

    const savedData = endpointRequestData[key] || generateExampleData(ep);

    container.innerHTML = `
        <div class="tab-content-inner">
            <div class="request-data-header">
                <label>Request Data (JSON Array)</label>
                <button class="btn-small" onclick="generatePlaceholderData('${ep.endpoint}')">예시 생성</button>
            </div>
            <textarea id="requestData-${ep.endpoint}" class="request-data-input"
                      placeholder='[{"field": "value"}]'
                      onchange="saveTabData('${ep.endpoint}')">${savedData}</textarea>
        </div>
    `;
}

// Switch tab
function switchTab(id) {
    // Save current tab data
    if (activeTabId) {
        saveTabData(activeTabId);
    }

    activeTabId = id;
    renderEndpointTabs();
}

// Save tab data
function saveTabData(id) {
    const textarea = document.getElementById(`requestData-${id}`);
    if (!textarea) return;

    const ep = selectedEndpoints.find(e => e.endpoint === id);
    if (ep) {
        const key = `${ep.service}-${ep.endpoint}`;
        endpointRequestData[key] = textarea.value;
    }
}

// Generate example data for endpoint
function generateExampleData(ep) {
    if (!ep.schema) return '[]';

    // Generate based on schema
    const example = {};
    if (ep.schema.properties) {
        Object.entries(ep.schema.properties).forEach(([key, prop]) => {
            if (prop.example !== undefined) {
                example[key] = prop.example;
            } else if (prop.type === 'integer') {
                example[key] = 1;
            } else if (prop.type === 'string') {
                example[key] = 'example';
            }
        });
    }

    return JSON.stringify([example], null, 2);
}

// Generate placeholder data
function generatePlaceholderData(endpointId) {
    const ep = selectedEndpoints.find(e => e.endpoint === endpointId);
    if (!ep) return;

    const example = generateExampleData(ep);
    const textarea = document.getElementById(`requestData-${endpointId}`);
    if (textarea) {
        textarea.value = example;
        saveTabData(endpointId);
    }
}

// Render selected list (drag & drop)
function renderSelectedList() {
    const list = document.getElementById('selectedList');
    if (!list) return;

    if (selectedEndpoints.length === 0) {
        list.innerHTML = '<div class="empty-list">선택된 엔드포인트 없음</div>';
        return;
    }

    let html = '';
    selectedEndpoints.forEach((ep, idx) => {
        html += `
            <div class="selected-item" draggable="true" data-index="${idx}" data-endpoint="${ep.endpoint}">
                <span class="drag-handle">☰</span>
                <span class="order-num">${idx + 1}</span>
                <span class="method method-${ep.method.toLowerCase()}">${ep.method}</span>
                <span class="endpoint-name">${ep.endpoint}</span>
                <button class="remove-btn" onclick="removeEndpoint('${ep.endpoint}')">×</button>
            </div>
        `;
    });

    list.innerHTML = html;
    setupDragAndDrop();
}

// Setup drag and drop
function setupDragAndDrop() {
    const items = document.querySelectorAll('.selected-item');
    items.forEach(item => {
        item.addEventListener('dragstart', handleDragStart);
        item.addEventListener('dragend', handleDragEnd);
        item.addEventListener('dragover', handleDragOver);
        item.addEventListener('dragleave', handleDragLeave);
        item.addEventListener('drop', handleDrop);
    });
}

function handleDragStart(e) {
    draggedItem = this;
    this.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
}

function handleDragEnd(e) {
    this.classList.remove('dragging');
    document.querySelectorAll('.selected-item').forEach(item => {
        item.classList.remove('drag-over');
    });
}

function handleDragOver(e) {
    e.preventDefault();
    this.classList.add('drag-over');
}

function handleDragLeave(e) {
    this.classList.remove('drag-over');
}

function handleDrop(e) {
    e.preventDefault();
    this.classList.remove('drag-over');

    if (draggedItem === this) return;

    const fromIdx = parseInt(draggedItem.dataset.index);
    const toIdx = parseInt(this.dataset.index);

    const [moved] = selectedEndpoints.splice(fromIdx, 1);
    selectedEndpoints.splice(toIdx, 0, moved);

    renderSelectedList();
    renderEndpointTabs();
}

// Remove endpoint
function removeEndpoint(endpointId) {
    selectedEndpoints = selectedEndpoints.filter(ep => ep.endpoint !== endpointId);

    if (activeTabId === endpointId) {
        activeTabId = selectedEndpoints.length > 0 ? selectedEndpoints[0].endpoint : null;
    }

    renderEndpointTree();
    renderEndpointTabs();
    renderSelectedList();
}

// Select all endpoints
function selectAllEndpoints() {
    if (typeof endpointData === 'undefined') return;

    selectedEndpoints = [];

    Object.entries(endpointData).forEach(([serviceId, service]) => {
        service.endpoints.forEach(ep => {
            if (selectedEndpoints.length < MAX_ENDPOINTS) {
                selectedEndpoints.push({
                    service: serviceId,
                    endpoint: ep.endpoint,
                    method: ep.method,
                    path: ep.path,
                    schema: ep.schema
                });
            }
        });
    });

    renderEndpointTree();
    renderEndpointTabs();
    renderSelectedList();
}

// Clear all endpoints
function clearAllEndpoints() {
    selectedEndpoints = [];
    activeTabId = null;
    endpointRequestData = {};

    renderEndpointTree();
    renderEndpointTabs();
    renderSelectedList();
}
