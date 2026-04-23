// ==========================================
// Node Management
// ==========================================

let nodeGroupStatus = null;
let nodeStatusInterval = null;

// Refresh nodes (basic version)
async function refreshNodes() {
    const container = document.getElementById('nodesList');
    if (!container) return;

    if (typeof isLocalMode !== 'undefined' && isLocalMode) {
        container.innerHTML = `<div class="node-card">
            <div class="node-info">
                <div class="node-ip">localhost</div>
                <div class="node-detail">Docker - k6 binary</div>
            </div>
            <span class="node-status ready">Ready</span>
        </div>`;
        return;
    }

    try {
        const data = await fetchNodes();
        const nodes = data.nodes || [];

        // Update currentNodes to count of Ready nodes
        const readyNodes = nodes.filter(n => n.status === 'Ready');
        currentNodes = readyNodes.length || 1;

        // Update instanceType from first node
        if (nodes.length > 0 && nodes[0].instanceType) {
            currentInstanceType = nodes[0].instanceType;
        }

        let html = '';
        nodes.forEach(node => {
            const statusClass = node.status === 'Ready' ? 'ready' : 'pending';
            html += `
                <div class="node-card ${node.status !== 'Ready' ? 'pending' : ''}">
                    <div class="node-info">
                        <div class="node-ip">${node.ip}</div>
                        <div class="node-detail">${node.instanceType} - ${node.vuCapacity.toLocaleString()} VU</div>
                    </div>
                    <span class="node-status ${statusClass}">${node.status}</span>
                </div>
            `;
        });

        if (html === '') {
            html = '<div style="color: var(--text-subtle); font-size: 13px;">No nodes available</div>';
        }

        container.innerHTML = html;
    } catch (e) {
        container.innerHTML = '<div style="color: var(--text-subtle); font-size: 13px;">Failed to load nodes</div>';
    }
}

// Refresh node group status
async function refreshNodeGroupStatus() {
    try {
        const status = await fetchNodeGroupStatus();
        if (status) {
            nodeGroupStatus = status;
            updateNodeScalingUI(status);

            // Check if scaling completed
            if (status.isScaling) {
                if (!nodeStatusInterval) {
                    startNodeStatusPolling();
                }
            } else {
                stopNodeStatusPolling();
                hideScalingOverlay();
            }
        }
    } catch (e) {
        console.error('Failed to refresh nodegroup status:', e);
    }
}

// Start polling node status
function startNodeStatusPolling() {
    if (nodeStatusInterval) return;
    nodeStatusInterval = setInterval(async () => {
        await refreshNodeGroupStatus();
        await refreshNodesEnhanced();
    }, 5000);
}

// Stop polling
function stopNodeStatusPolling() {
    if (nodeStatusInterval) {
        clearInterval(nodeStatusInterval);
        nodeStatusInterval = null;
    }
}

// Update node scaling UI
function updateNodeScalingUI(status) {
    const nodeCountInput = document.getElementById('nodeCountInput');
    const currentNodeCount = document.getElementById('currentNodeCount');
    const nodeInstanceType = document.getElementById('nodeInstanceType');
    const nodeVUCapacity = document.getElementById('nodeVUCapacity');

    if (nodeCountInput) nodeCountInput.value = status.desiredSize;
    if (currentNodeCount) currentNodeCount.textContent = status.currentSize || status.desiredSize;

    // Update instance type and VU capacity
    if (nodeInstanceType && status.instanceType) {
        nodeInstanceType.textContent = status.instanceType;
    }
    if (nodeVUCapacity && status.instanceType) {
        const vuMap = {
            'm6g.2xlarge': '~10,000/node',
            'm6g.xlarge': '~5,000/node',
            't4g.medium': '~1,500/node',
            't3.xlarge': '~3,500/node'
        };
        nodeVUCapacity.textContent = vuMap[status.instanceType] || '~2,000/node';
    }

    updateScaleButtons(status);

    // Update scaling overlay if active
    if (status.isScaling) {
        const currentNodes = status.currentSize || 0;
        updateScalingOverlay(currentNodes, status.desiredSize);
    }
}

// Update scale buttons state
function updateScaleButtons(status) {
    const decreaseBtn = document.getElementById('decreaseNodesBtn');
    const increaseBtn = document.getElementById('increaseNodesBtn');

    if (decreaseBtn) {
        decreaseBtn.disabled = status.isScaling || status.desiredSize <= status.minSize;
    }

    if (increaseBtn) {
        increaseBtn.disabled = status.isScaling || status.desiredSize >= status.maxSize;
    }
}

// Scale nodes up
async function scaleNodesUp() {
    if (!nodeGroupStatus) return;
    const newSize = nodeGroupStatus.desiredSize + 1;
    if (newSize > nodeGroupStatus.maxSize) {
        alert(`최대 노드 수(${nodeGroupStatus.maxSize})를 초과할 수 없습니다.`);
        return;
    }
    await scaleNodes(newSize, true);
}

// Scale nodes down
async function scaleNodesDown() {
    if (!nodeGroupStatus) return;
    const newSize = nodeGroupStatus.desiredSize - 1;
    if (newSize < nodeGroupStatus.minSize) {
        alert(`최소 노드 수(${nodeGroupStatus.minSize}) 미만으로 줄일 수 없습니다.`);
        return;
    }
    await scaleNodes(newSize, false);
}

// Scale nodes to desired size
async function scaleNodes(desiredSize, isScaleUp = true) {
    try {
        showScalingOverlay(desiredSize, isScaleUp);
        appendLog(`[Nodes] ${isScaleUp ? '스케일 업' : '스케일 다운'}: ${desiredSize}개 노드로 조정 중...`);

        await requestScaleNodes(desiredSize);

        appendLog(`[Nodes] 스케일 요청 완료. 노드 준비 대기 중...`);
        startNodeStatusPolling();
    } catch (e) {
        hideScalingOverlay();
        appendLog(`[Nodes] 스케일 실패: ${e.message}`);
        alert(`스케일 실패: ${e.message}`);
    }
}

// Enhanced refresh nodes with status indicators
async function refreshNodesEnhanced() {
    const container = document.getElementById('nodesList');
    if (!container) return;

    if (typeof isLocalMode !== 'undefined' && isLocalMode) {
        container.innerHTML = `<div class="node-card">
            <div class="node-info">
                <div class="node-ip">localhost</div>
                <div class="node-detail">Docker - k6 binary</div>
            </div>
            <span class="node-status ready">Ready</span>
        </div>`;
        return;
    }

    try {
        const [nodesRes, statusRes] = await Promise.all([
            fetch('/api/nodes'),
            fetch('/api/nodegroup/status')
        ]);

        const nodesData = await nodesRes.json();
        const status = await statusRes.json();
        nodeGroupStatus = status;

        const nodes = nodesData.nodes || [];

        // Update currentNodes to count of Ready nodes
        const readyNodes = nodes.filter(n => n.status === 'Ready');
        currentNodes = readyNodes.length || 1;

        // Update currentInstanceType from first node
        if (nodes.length > 0 && nodes[0].instanceType) {
            currentInstanceType = nodes[0].instanceType;
        }

        // Build node list HTML
        let html = '';

        // Show existing nodes
        nodes.forEach(node => {
            const statusClass = node.status === 'Ready' ? 'ready' : 'pending';
            html += `
                <div class="node-card ${node.status !== 'Ready' ? 'pending' : ''}">
                    <div class="node-info">
                        <div class="node-ip">${node.ip}</div>
                        <div class="node-detail">${node.instanceType} - ${node.vuCapacity.toLocaleString()} VU</div>
                    </div>
                    <span class="node-status ${statusClass}">${node.status}</span>
                </div>
            `;
        });

        // Show placeholder nodes if scaling up
        if (status.isScaling && status.scalingAction === 'scaling_up') {
            const pendingCount = status.desiredSize - nodes.length;
            for (let i = 0; i < pendingCount; i++) {
                html += `
                    <div class="node-card placeholder">
                        <div class="node-info">
                            <div class="node-ip">Provisioning...</div>
                            <div class="node-detail">${status.instanceType}</div>
                        </div>
                        <div class="placeholder-spinner"></div>
                    </div>
                `;
            }
        }

        if (html === '') {
            html = '<div style="color: var(--text-subtle); font-size: 13px;">No nodes available</div>';
        }

        container.innerHTML = html;
        updateNodeScalingUI(status);
    } catch (e) {
        container.innerHTML = '<div style="color: var(--text-subtle); font-size: 13px;">Failed to load nodes</div>';
    }
}

// Override refreshNodes with enhanced version
const originalRefreshNodes = refreshNodes;
refreshNodes = refreshNodesEnhanced;

// On node count change (manual input)
function onNodeCountChange() {
    const input = document.getElementById('nodeCountInput');
    if (!input || !nodeGroupStatus) return;

    const newSize = parseInt(input.value);
    if (isNaN(newSize)) return;

    if (newSize < nodeGroupStatus.minSize || newSize > nodeGroupStatus.maxSize) {
        input.value = nodeGroupStatus.desiredSize;
        return;
    }

    showApplyButton(newSize !== nodeGroupStatus.desiredSize);
}

// Show/hide apply button
function showApplyButton(show) {
    const btn = document.getElementById('applyNodeScaleBtn');
    if (btn) btn.style.display = show ? 'inline-block' : 'none';
}

// Apply manual node scale
async function applyNodeScale() {
    const input = document.getElementById('nodeCountInput');
    if (!input) return;

    const newSize = parseInt(input.value);
    if (isNaN(newSize)) return;

    const isScaleUp = newSize > nodeGroupStatus.desiredSize;
    await scaleNodes(newSize, isScaleUp);
    showApplyButton(false);
}
