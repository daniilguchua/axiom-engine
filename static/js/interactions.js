// js/interactions.js
/**
 * AXIOM Engine - Graph Interactions
 * Zoom, pan, node clicks, and physics helpers.
 */

(function() {
    
    // --- Zoom & Pan ---
    
    function setupZoomPan(wrapper, graphDiv) {
        const svg = graphDiv.querySelector('svg');
        if (!svg) return;

        let scale = 1, pointX = 0, pointY = 0, panning = false;
        let start = { x: 0, y: 0 };

        function applyTransform() {
            graphDiv.style.transform = `translate(${pointX}px, ${pointY}px) scale(${scale})`;
        }

        function fitDiagram() {
            if (!wrapper.clientWidth || !wrapper.clientHeight) return;
            const bounds = svg.getBBox();
            const viewBox = svg.viewBox.baseVal;
            const width = bounds.width || viewBox.width;
            const height = bounds.height || viewBox.height;
            if (!width || !height) return;

            const padding = 12;
            svg.setAttribute('viewBox', `${(bounds.width ? bounds.x : viewBox.x) - padding} ${(bounds.height ? bounds.y : viewBox.y) - padding} ${width + 2 * padding} ${height + 2 * padding}`);
            svg.style.setProperty('width', `${width + 2 * padding}px`, 'important');
            svg.style.setProperty('height', `${height + 2 * padding}px`, 'important');

            const inset = 12;
            const toolbar = wrapper.querySelector('.hud-overlay')?.offsetHeight || 0;
            const availableHeight = Math.max(1, wrapper.clientHeight - toolbar - 3 * inset);
            scale = Math.min(
                Math.max(1, wrapper.clientWidth - 2 * inset) / (width + 2 * padding),
                availableHeight / (height + 2 * padding),
                1.5
            );
            pointX = (wrapper.clientWidth - (width + 2 * padding) * scale) / 2;
            pointY = inset + toolbar + (availableHeight - (height + 2 * padding) * scale) / 2;

            applyTransform();
            graphDiv.style.opacity = '1';
            clearTimeout(Number(graphDiv.dataset.safetyTimer));
        }

        const expand=wrapper.querySelector('[data-stage-expand]');
        if(expand){
            expand.onclick = async () => {
                if(wrapper.classList.contains('full-graph')) wrapper.classList.remove('full-graph');
                else if(document.fullscreenElement===wrapper) await document.exitFullscreen();
                else if(document.fullscreenEnabled) await wrapper.requestFullscreen().catch(()=>wrapper.classList.toggle('full-graph'));
                else wrapper.classList.toggle('full-graph');
                update();
            };
            function update(){
                const big=document.fullscreenElement===wrapper || wrapper.classList.contains('full-graph');
                expand.textContent=big?'Exit':'Expand';
                expand.setAttribute('aria-label',big?'Exit expanded diagram':'Expand diagram');
                requestAnimationFrame(fitDiagram);
            }
            wrapper.addEventListener('fullscreenchange',update);
        }
        fitDiagram();
        const resize = new ResizeObserver(() => {
            if (wrapper.isConnected) fitDiagram();
            else resize.disconnect();
        });
        resize.observe(wrapper);

        function zoomAt(x, y, factor) {
            const next = Math.max(0.1, Math.min(3, scale * factor));
            pointX = x - (x - pointX) * (next / scale);
            pointY = y - (y - pointY) * (next / scale);
            scale = next;
            applyTransform();
        }

        wrapper.addEventListener('wheel', (e) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            
            const rect = wrapper.getBoundingClientRect();
            zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY > 0 ? 0.9 : 1.1);
        }, { passive: false });

        wrapper.querySelectorAll('[data-zoom]').forEach(button => {
            button.addEventListener('click', () => {
                if (button.dataset.zoom === 'fit') {
                    fitDiagram();
                } else {
                    zoomAt(wrapper.clientWidth / 2, wrapper.clientHeight / 2, button.dataset.zoom === 'in' ? 1.2 : 1 / 1.2);
                }
            });
        });

        wrapper.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || e.target.closest('.node, .explanation-hud, button, a')) return;
            e.preventDefault();
            start = { x: e.clientX - pointX, y: e.clientY - pointY };
            panning = true;
            wrapper.style.cursor = "grabbing";
        });
        
        wrapper.addEventListener('mousemove', (e) => {
            if (!panning) return;
            e.preventDefault();
            pointX = e.clientX - start.x;
            pointY = e.clientY - start.y;
            graphDiv.style.transform = `translate(${pointX}px, ${pointY}px) scale(${scale})`;
        });
        
        wrapper.addEventListener('mouseup', () => {
            panning = false;
            wrapper.style.cursor = "grab";
        });
        
        wrapper.addEventListener('mouseleave', () => {
            panning = false;
            wrapper.style.cursor = "grab";
        });
    }
    
    // --- Node Clicks ---
    
    function setupNodeClicks(svg, wrapper) {
        svg.querySelectorAll('.node').forEach(node => {
            node.style.cursor = "pointer";
            node.setAttribute('tabindex', '0');
            node.setAttribute('role', 'button');
            node.onkeydown = e => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); node.onclick(e); }
            };
            node.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                
                // Remove previous highlight
                svg.querySelectorAll('.node-inspecting').forEach(n => n.classList.remove('node-inspecting'));
                
                // Add highlight to clicked node
                node.classList.add('node-inspecting');
                
                const id = node.getAttribute('data-id') || node.id.replace(/^flowchart-(.+)-\d+$/, '$1');
                const cleanId = id.startsWith('CMD_') ? id : (node.textContent.trim() || id).slice(0,160);
                window.mermaidNodeClick(cleanId, wrapper);
            };
        });
    }
    
    // --- Physics ---
    
    function attachNodePhysics(wrapperElement) {
        try {
            if (!wrapperElement) return;

            const svg = wrapperElement.querySelector('svg');
            if (!svg) return;
            const nodes = wrapperElement.querySelectorAll('.node');
            
            nodes.forEach(node => {
                // 1. Get the current position assigned by Mermaid
                const transformAttr = node.getAttribute('transform');
                // Valid formats: "translate(100, 200)" OR "translate(100 200)"
                
                if (transformAttr) {
                    // 2. Robust Regex to catch both comma and space separators
                    const match = transformAttr.match(/translate\(([-\d.]+)[, ]+([-\d.]+)\)/);
                    
                    if (match) {
                        const x = match[1];
                        const y = match[2];

                        // 3. Inject variables
                        node.style.setProperty('--d3-x', x + 'px');
                        node.style.setProperty('--d3-y', y + 'px');
                        
                        // 4. Mark as ready (Prevents CSS from acting too early)
                        node.classList.add('physics-ready');
                    }
                }
            });
        } catch (e) {
            console.warn('[AXIOM:INTERACTIONS] Physics attach failed:', e);
        }
    }
    
    // --- Reattach Physics (After Repair) ---
    
    function reattachGraphPhysics(graphDiv, wrapperElement) {
        setTimeout(() => {
            const svg = graphDiv.querySelector('svg');
            if (svg) {
                svg.style.width = "100%";
                svg.style.height = "100%";
                setupNodeClicks(svg, wrapperElement);
            }
        }, 200);
    }
    
    // --- Card 3D Tilt Effect + Neural Canvas Integration ---
    
    function setupCardTilt() {
        const cards = document.querySelectorAll('.tech-card');
        
        cards.forEach(card => {
            card.addEventListener('mousemove', (e) => {
                const rect = card.getBoundingClientRect();
                const x = e.clientX - rect.left - rect.width / 2;
                const y = e.clientY - rect.top - rect.height / 2;
                
                const rotateX = (-y / rect.height) * 10; // Max 10deg rotation
                const rotateY = (x / rect.width) * 10;
                
                card.style.transform = `
                    perspective(1000px) 
                    rotateX(${rotateX}deg) 
                    rotateY(${rotateY}deg)
                    scale(1.02)
                `;
                
                // Notify neural canvas of hover position
                if (window.neuralCanvas && window.neuralCanvas.onCardHover) {
                    window.neuralCanvas.onCardHover(e.clientX, e.clientY);
                }
            });
            
            card.addEventListener('mouseenter', (e) => {
                // Notify neural canvas of card hover start
                if (window.neuralCanvas && window.neuralCanvas.onCardHover) {
                    window.neuralCanvas.onCardHover(e.clientX, e.clientY);
                }
            });
            
            card.addEventListener('mouseleave', () => {
                card.style.transform = '';
                
                // Notify neural canvas hover ended
                if (window.neuralCanvas && window.neuralCanvas.onCardLeave) {
                    window.neuralCanvas.onCardLeave();
                }
            });
        });
    }
    
    // Initialize card tilt when DOM is ready
    document.addEventListener('DOMContentLoaded', () => {
        // Small delay to ensure cards are rendered after animations
        setTimeout(setupCardTilt, 700);
    });

    // --- Export ---

    AXIOM.interactions = {
        setupZoomPan,
        setupNodeClicks,
        attachNodePhysics,
        reattachGraphPhysics,
        setupCardTilt
    };
    

})();