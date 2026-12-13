// js/renderer.js
/**
 * AXIOM Engine - Mermaid Rendering
 * fixMermaid, renderPlaylistStep, and related rendering functions.
 */

(function() {
    const { RepairConfig } = AXIOM;
    
    // --- Input Data Badge Rendering ---
    
    function formatInputDataBadge(inputData) {
        if (!inputData) return '';

        const { type, value } = inputData;

        switch(type) {
            case 'array': {
                const n = Array.isArray(value) ? value.length : 0;
                return `📥 Input Array \u00B7 ${n} elements`;
            }
            case 'tree': {
                const n = Array.isArray(value) ? value.length : 0;
                return `🌳 BST Input \u00B7 ${n} nodes`;
            }
            case 'linkedlist': {
                const n = Array.isArray(value) ? value.length : 0;
                return `🔗 Linked List \u00B7 ${n} nodes`;
            }
            case 'graph': {
                const n = value && typeof value === 'object' ? Object.keys(value).length : 0;
                return `🗺️ Graph \u00B7 ${n} nodes`;
            }
            case 'search': {
                const target = value && value.target;
                return `🔍 Search \u00B7 target: ${target}`;
            }
            case 'dp':
                return `⚡ DP Instance`;
            case 'hashtable': {
                const size = (value && value.table_size) || 7;
                return `#️⃣ Hash Table \u00B7 size ${size}`;
            }
            default:
                return `📥 Input Data`;
        }
    }
    
    // --- Wrapper & Element Creation ---
    
    function createGraphWrapper(simId, stepIndex) {
        const wrapper = document.createElement('div');
        wrapper.className = 'mermaid-wrapper';
        wrapper.id = 'wrapper-' + Date.now();
        if (simId) wrapper.dataset.simId = simId;
        if (stepIndex !== null) wrapper.dataset.stepIndex = String(stepIndex);
        
        Object.assign(wrapper.style, {
            height: "500px",
            width: "100%",
            background: "rgba(0,0,0,0.3)",
            border: "1px solid rgba(0, 243, 255, 0.2)",
            borderRadius: "8px",
            marginTop: "15px",
            overflow: "hidden",
            cursor: "grab",
            position: "relative"
        });
        
        return wrapper;
    }
    
    function createGraphDiv(code) {
        const graphDiv = document.createElement('div');
        graphDiv.className = 'mermaid';
        graphDiv.id = 'mermaid-' + Date.now();
        graphDiv.textContent = code;
        Object.assign(graphDiv.style, {
            transformOrigin: "0 0",
            transition: "opacity 0.2s ease",
            width: "100%",
            height: "100%",
            opacity: "0"
        });

        // SAFETY NET: Force-reveal after 3s if the normal reveal path fails
        const safetyTimer = setTimeout(() => {
            if (graphDiv.style.opacity === '0') {
                console.warn('[AXIOM:RENDERER] Force-revealing graphDiv after 3s timeout');
                graphDiv.style.opacity = '1';
            }
        }, 3000);
        graphDiv.dataset.safetyTimer = String(safetyTimer);

        return graphDiv;
    }
    
    function createOverlay() {
        const overlay = document.createElement('div');
        overlay.className = 'hud-overlay';
        overlay.innerHTML = `
            <div class="graph-zoom" role="group" aria-label="Diagram zoom">
                <button type="button" data-stage-expand aria-label="Expand diagram">Expand</button>
                <button type="button" data-zoom="out" aria-label="Zoom out">−</button>
                <button type="button" data-zoom="fit" aria-label="Fit diagram">Fit</button>
                <button type="button" data-zoom="in" aria-label="Zoom in">+</button>
            </div>
            <button class="graph-toggle-btn" onclick="toggleGraphTheme(this)">
                <span>☀</span> VIEW: BLUEPRINT
            </button>
        `;
        return overlay;
    }
    
    // --- Render Attempt With Timeout ---
    
    async function attemptRender(graphDiv) {
        let timeout;
        try {
            await AXIOM.loadDiagrams();
            await Promise.race([
                mermaid.run({ nodes: [graphDiv] }),
                new Promise((_, reject) => {
                    timeout = setTimeout(() => reject(new Error('Render timeout')), RepairConfig.RENDER_TIMEOUT_MS);
                })
            ]);
            if (!graphDiv.querySelector('svg')) throw new Error('Mermaid returned no diagram');
            return { success: true };
        } catch (error) {
            return { success: false, error: error.message || 'Unknown render error' };
        } finally {
            clearTimeout(timeout);
        }
    }

    // --- Success Handler ---
    
    function onRenderSuccess(wrapper, graphDiv, code, simId, stepIndex, wasRepaired = false) {
        // Track validation
        if (simId && stepIndex !== null) {
            const key = `${simId}_${stepIndex}`;
            AXIOM.simulation.validatedSteps.add(key);
            AXIOM.simulation.lastWorkingMermaid[simId] = code;

            const playlist = AXIOM.simulation.store[simId];
            if (playlist && playlist[stepIndex]?.is_final) {
                AXIOM.api.confirmSimulationComplete(simId);
            }
        }

        // Send sanitized graph back to backend for use in continuations
        // CRITICAL: Always send, even if repaired - we want the working version
        if (simId && stepIndex !== null) {
            fetch(`${AXIOM.API_URL}/update-sanitized-graph`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    session_id: AXIOM.currentSessionId,
                    step_index: stepIndex,
                    sanitized_mermaid: code
                })
            }).catch(e => console.warn('[AXIOM:RENDERER] Failed to send sanitized graph to backend:', e));
        }
        
        // Log for ML training
        AXIOM.api.logGraphToServer(code, simId, stepIndex, wasRepaired);

        // Attach interactions (no delay - setupZoomPan handles dimension waiting internally)
        const svg = graphDiv.querySelector('svg');
        if (svg) {
            AXIOM.interactions.setupZoomPan(wrapper, graphDiv);
            AXIOM.interactions.setupNodeClicks(svg, wrapper);
            AXIOM.interactions.attachNodePhysics(wrapper);
        } else {
            console.warn('[AXIOM:RENDERER] No SVG found after render, revealing anyway');
            graphDiv.style.opacity = '1';
            if (graphDiv.dataset.safetyTimer) {
                clearTimeout(Number(graphDiv.dataset.safetyTimer));
            }
        }
    }
    
    // --- Main: fixMermaid ---
    
    async function fixMermaid(container, simId = null, stepIndex = null) {
        if (!container) {
            console.error('[AXIOM:RENDERER] No container provided to fixMermaid');
            return;
        }

        const codes = container.querySelectorAll('pre code');

        let blockIndex = 0;
        for (const codeBlock of codes) {
            blockIndex++;

            const rawGraph = codeBlock.textContent;
            const isMermaid = codeBlock.classList.contains('language-mermaid') ||
                rawGraph.includes('graph TD') || rawGraph.includes('graph LR') ||
                rawGraph.includes('flowchart') ||
                rawGraph.includes('sequenceDiagram');

            if (!isMermaid) {
                continue;
            }

            // GHOST: Automatically capture and test in background
            if (new URLSearchParams(location.search).get('repairTrace') === '1') {
                AXIOM.api.ghostCaptureAndTest(rawGraph, simId, stepIndex, null);
            }

            const preElement = codeBlock.parentElement;
            const source = rawGraph.trim().replace(/^```(?:mermaid)?\s*|\s*```$/g, '');

            // Create the wrapper structure
            const wrapper = createGraphWrapper(simId, stepIndex);
            const graphDiv = createGraphDiv(source);

            wrapper.appendChild(createOverlay());
            wrapper.appendChild(graphDiv);
            preElement.replaceWith(wrapper);

            // Attempt initial render
            const renderResult = await attemptRender(graphDiv);

            if (renderResult.success) {
                onRenderSuccess(wrapper, graphDiv, source, simId, stepIndex, false);
            } else {
                console.error('[AXIOM:RENDERER] Initial render failed:', renderResult.error);
                await AXIOM.repairSystem.startRepairProcess(wrapper, source, renderResult.error, simId, stepIndex);
            }
        }
    }
    
    // --- Render Playlist Step ---
    
    // Helper function to render step analysis (NEW FORMAT - single object)
    function renderStepAnalysis(analysis) {
        // Handle missing or invalid analysis
        if (!analysis || typeof analysis !== 'object' || Array.isArray(analysis)) {
            console.warn('[AXIOM:RENDERER] Invalid step analysis format');
            return '';
        }
        
        // Render single analysis object with new fields
        return `
            <div class="step-item">
                <div class="step-detail">
                    <div class="step-label">What Changed</div>
                    <div class="step-value">${AXIOM.escapeHtml(analysis.what_changed || 'N/A')}</div>
                </div>
                <div class="step-detail">
                    <div class="step-label">Previous State</div>
                    <div class="step-value">${AXIOM.escapeHtml(analysis.previous_state || 'N/A')}</div>
                </div>
                <div class="step-detail">
                    <div class="step-label">Current State</div>
                    <div class="step-value">${AXIOM.escapeHtml(analysis.current_state || 'N/A')}</div>
                </div>
                <div class="step-detail">
                    <div class="step-label">Why It Matters</div>
                    <div class="step-value">${AXIOM.escapeHtml(analysis.why_matters || 'N/A')}</div>
                </div>
            </div>
        `;
    }

    function renderArrayTrace(state) {
        if (!state || !Array.isArray(state.before) || !Array.isArray(state.after) ||
            !state.before.length || state.before.length !== state.after.length || state.after.length > 32) return '';
        if (![...state.before, ...state.after].every(value => typeof value === 'string' || typeof value === 'number')) return '';

        const { before, after, low, mid, high, sorted_through: sortedThrough, moved_from: from, moved_to: to } = state;
        const isIndex = index => Number.isInteger(index) && index >= 0 && index < after.length;
        const moved = isIndex(from) && isIndex(to) && from !== to && before[from] === after[to];
        const sorted = isIndex(sortedThrough);
        const search = isIndex(low) && isIndex(mid) && isIndex(high) && low <= mid && mid <= high;
        const changed = before.some((value, index) => value !== after[index]);
        if (!changed && !search && !sorted) return '';

        function renderRow(values, label, previous) {
            const cells = values.map((value, index) => {
                const markers = [];
                if (search) {
                    if (index === low) markers.push('low');
                    if (index === mid) markers.push('mid');
                    if (index === high) markers.push('high');
                }
                if (moved && index === (previous ? from : to)) markers.push(previous ? 'picked up' : 'inserted');
                const active = markers.includes('mid') || markers.includes('picked up') || markers.includes('inserted');
                const style = [
                    active ? 'trace-active' : '',
                    search && (index < low || index > high) ? 'trace-excluded' : '',
                    !previous && sorted && index <= sortedThrough ? 'trace-sorted' : '',
                    changed && values[index] !== (previous ? after : before)[index] ? 'trace-changed' : ''
                ].filter(Boolean).join(' ');
                return `<li class="${style}" data-array-index="${index}" role="button" tabindex="0">
                    <span class="trace-index">${index}</span>
                    <strong>${AXIOM.escapeHtml(String(value))}</strong>
                    ${markers.length ? `<span class="trace-marker">${markers.join(' / ')}</span>` : ''}
                </li>`;
            }).join('');
            return `<div class="trace-row"><h4>${label}</h4><ol aria-label="${label}">${cells}</ol></div>`;
        }

        return `<section class="array-trace" aria-label="Array at this step">
            <div class="trace-caption">
                ${moved ? `<strong>${AXIOM.escapeHtml(String(before[from]))} moves from index ${from} to ${to}</strong>` : ''}
                ${search ? `<strong>Search range ${low}–${high} · compare index ${mid}</strong>` : ''}
                ${sorted ? `<span>Sorted prefix after this step: indices 0–${sortedThrough}</span>` : ''}
            </div>
            ${changed ? renderRow(before, 'Before', true) : ''}
            ${renderRow(after, changed ? 'After' : 'Array', false)}
        </section>`;
    }

    async function renderPlaylistStep(simId, index, targetElement = null) {
        const playlist = AXIOM.simulation.store[simId];
        if (!playlist || index < 0 || index >= playlist.length) return;

        AXIOM.simulation.state[simId] = index;

        const stepData = playlist[index];
        AXIOM.simulation.visible = { index, instruction: stepData.instruction };
        AXIOM.study?.playlistStep(simId, index, stepData);
        const isLastKnownStep = index === playlist.length - 1;
        const prevDisabled = index === 0 ? 'disabled' : '';
        const isAlgorithmComplete = stepData.is_final === true;
        const arrayTrace = renderArrayTrace(stepData.array_state);
        
        let nextButtonHtml = '';
        
        if (!isLastKnownStep) {
            nextButtonHtml = `<button onclick="handleSimNav('${simId}', 'NEXT', this)" class="btn-sim">Next</button>`;
        } else if (isAlgorithmComplete) {
            nextButtonHtml = `<button class="btn-sim" disabled style="opacity: 0.5; cursor: default;">✓ Complete</button>`;
        } else {
            nextButtonHtml = `<button onclick="handleSimNav('${simId}', 'GENERATE_MORE', this)" class="btn-sim">Generate more</button>`;
        }

        let feedbackHtml = '';
        if (isAlgorithmComplete) {
            feedbackHtml = `
            <div class="feedback-dock">
                <button onclick="sendFeedback(1, this)" class="btn-icon" title="Good">👍</button>
                <button onclick="sendFeedback(-1, this)" class="btn-icon" title="Bad">👎</button>
            </div>`;
        }

        const htmlContent = `
        <div class="simulation-container" data-sim-id="${simId}" data-step="${index}">
            <nav class="sim-controls" aria-label="Simulation steps">
                <div>
                    <button onclick="handleSimNav('${simId}', 'PREV', this)" ${prevDisabled} class="btn-sim">Previous</button>
                    <button onclick="handleSimNav('${simId}', 'RESET', this)" class="btn-sim reset-btn">Restart</button>
                </div>
                <span class="sim-step-position" aria-live="polite">Step ${index + 1} of ${playlist.length}</span>
                ${nextButtonHtml}
            </nav>
            <div class="simulation-header" style="border-left: 3px solid #bc13fe; padding-left: 10px; margin-bottom: 5px;">
                ${AXIOM.renderMarkdown(stepData.instruction)}
            </div>
            
            ${arrayTrace}
            ${arrayTrace ? '<details class="trace-mermaid"><summary>Mermaid diagram</summary>' : ''}
                <div class="graph-frame">
                    <pre><code class="language-mermaid">${AXIOM.escapeHtml(stepData.mermaid)}</code></pre>
                    ${arrayTrace ? '' : feedbackHtml}
                </div>
            ${arrayTrace ? '</details>' : ''}
            ${arrayTrace && feedbackHtml ? `<div class="trace-feedback">${feedbackHtml}</div>` : ''}
            ${stepData.data_table ? `
                <details class="graph-data-overlay trace-state-table" ${arrayTrace ? '' : 'open'}>
                    <summary class="overlay-header">State table</summary>
                    <div class="overlay-content">
                        ${stepData.data_table.trim().startsWith("<") ? AXIOM.sanitizeHtml(stepData.data_table) : AXIOM.renderMarkdown(stepData.data_table)}
                    </div>
                </details>
            ` : ''}
            
            <div class="step-summary-wrapper">
                <button class="summary-toggle" onclick="toggleStepSummary(this)">
                    <span class="toggle-icon">▶</span>
                    <span class="toggle-text">Step-by-Step Analysis</span>
                </button>
                <div class="summary-content" style="display: none;">
                    ${stepData.step_analysis ? renderStepAnalysis(stepData.step_analysis) : '<p style="padding:20px;color:#94A3B8;">No step analysis available for this simulation.</p>'}
                </div>
            </div>
        </div>`;
        
        if (!targetElement && AXIOM.state.lastBotMessageDiv) {
            targetElement = AXIOM.state.lastBotMessageDiv.querySelector('.msg-body');
        }

        if (targetElement) {
            // Create badge HTML string first (no listeners yet - will attach after DOM insertion)
            let badgeHtml = '';
            let inputDataForBadge = null;
            if (index === 0) {
                const inputData = AXIOM.simulation.inputData && AXIOM.simulation.inputData[simId];
                if (inputData) {
                    inputDataForBadge = inputData;
                    const badgeText = formatInputDataBadge(inputData);
                    badgeHtml = `
                        <div style="text-align: center; margin-bottom: 12px;">
                            <div class="input-data-badge" id="badge-${simId}" style="
                                display: inline-block;
                                padding: 8px 12px;
                                background: rgba(188, 19, 254, 0.15);
                                border: 1px solid rgba(188, 19, 254, 0.4);
                                border-radius: 6px;
                                color: #bc13fe;
                                font-size: 0.9em;
                                font-weight: 600;
                                cursor: pointer;
                                transition: all 0.2s ease;
                                font-family: 'JetBrains Mono', monospace;
                                user-select: none;
                            " title="Click to edit input data">
                                ${AXIOM.escapeHtml(badgeText)}
                            </div>
                        </div>
                    `;
                }
            }
            
            const hadSimulation = Boolean(targetElement.querySelector('.simulation-container'));
            targetElement.innerHTML = badgeHtml + htmlContent;
            for (const cell of targetElement.querySelectorAll('[data-array-index]')) {
                cell.onclick = () => {
                    const name = cell.closest('ol').getAttribute('aria-label') + ' · index ' + cell.dataset.arrayIndex;
                    AXIOM.study.inspect(simId, index, name, stepData);
                };
                cell.onkeydown = event => {
                    if ([' ', 'Enter'].includes(event.key)) { event.preventDefault(); cell.click(); }
                };
            }
            if (hadSimulation || index === 0) {
                targetElement.querySelector('.sim-controls').scrollIntoView({ behavior: 'instant', block: 'start' });
            }
            
            // NOW attach click handler to the badge AFTER it's in the DOM
            if (index === 0 && inputDataForBadge) {
                const badgeEl = targetElement.querySelector(`#badge-${simId}`);
                if (badgeEl) {
                    badgeEl.addEventListener('click', () => {
                        if (AXIOM.ui && AXIOM.ui.openInputDataEditor) {
                            AXIOM.ui.openInputDataEditor(inputDataForBadge, simId);
                        }
                    });
                    badgeEl.addEventListener('mouseover', () => {
                        badgeEl.style.background = 'rgba(188, 19, 254, 0.25)';
                        badgeEl.style.borderColor = 'rgba(188, 19, 254, 0.6)';
                    });
                    badgeEl.addEventListener('mouseout', () => {
                        badgeEl.style.background = 'rgba(188, 19, 254, 0.15)';
                        badgeEl.style.borderColor = 'rgba(188, 19, 254, 0.4)';
                    });
                }
            }
            
            const alternate = targetElement.querySelector('.trace-mermaid');
            if (alternate) {
                AXIOM.simulation.validatedSteps.add(`${simId}_${index}`);
                if (isAlgorithmComplete) AXIOM.api.confirmSimulationComplete(simId);
                const renderAlternate = () => {
                    if (!alternate.open) return;
                    alternate.removeEventListener('toggle', renderAlternate);
                    fixMermaid(alternate, simId, index);
                };
                alternate.addEventListener('toggle', renderAlternate);
            } else {
                await fixMermaid(targetElement, simId, index);
            }
            
            targetElement.style.opacity = '1';
            
        }
    }
    
    // --- Export ---
    
    AXIOM.renderer = {
        createGraphWrapper,
        createGraphDiv,
        createOverlay,
        attemptRender,
        onRenderSuccess,
        fixMermaid,
        renderPlaylistStep
    };
    
})();