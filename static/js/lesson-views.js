// Render verified values, never model-supplied HTML or coordinates.
AXIOM.lessonViews = (() => {
    const safe = (x) => AXIOM.escapeHtml(String(x ?? ''));
    const paths = {
        arrow: 'M4 12h16m-6-6 6 6-6 6',
        back: 'M20 12H4m6 6-6-6 6-6',
        plus: 'M12 5v14M5 12h14',
        minus: 'M5 12h14',
        book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
        clip: 'm20 12-8 8a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
        level: 'M4 19v-4m7 4V9m7 10V4',
        history: 'M3 11a9 9 0 1 1 3 8M3 4v7h6m3-4v6l4 2',
        spark: 'M10 3Q10 12 2 13q8 1 8 9 1-8 9-9-8-1-9-10ZM19 2v6m-3-3h6',
        play: 'M7 4v16l13-8Z',
        pause: 'M8 5v14M16 5v14',
        reset: 'M3 11a9 9 0 1 1 3 8M3 4v7h6',
        close: 'M6 6l12 12M6 18 18 6',
        pin: 'm8 3 13 13m-2-2-5 5v3L2 10h3l5-5m-2 11-6 6',
        send: 'M12 20V4m-7 7 7-7 7 7',
        fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
        dock: 'M3 4h18v16H3ZM14 4v16',
        float: 'M10 5H4v15h15v-6M12 12l9-9m-7 0h7v7',
        edit: 'M4 20h4L21 7l-4-4L4 16Zm10-14 4 4',
        save: 'M6 3h12v18l-6-4-6 4Z',
        check: 'm4 12 5 5 11-11',
        drag: 'M9 5h.2M15 5h.2M9 12h.2M15 12h.2M9 19h.2M15 19h.2',
        down: 'm6 9 6 6 6-6',
        up: 'm6 15 6-6 6 6',
        move: 'M3 12h18m-3-3 3 3-3 3M6 9l-3 3 3 3M12 3v18m-3-3 3 3 3-3M9 6l3-3 3 3',
    };
    const icon = (name) =>
        `<svg class="s-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
    const tool = (action, label, symbol, opts = '') =>
        `<button type="button" data-do="${action}" title="${label}" aria-label="${label}" ${opts}>${icon(symbol)}</button>`;
    const edgeId = (a, b) => [a, b].sort().join('');
    const pairs = (path) => path.slice(1).map((b, i) => edgeId(path[i], b));
    const price = (value) => value ?? '∞';
    const equals = (path, inputs) => {
        const weights = Object.fromEntries(inputs.edges.map(([a, b, w]) => [edgeId(a, b), w]));
        const terms = pairs(path).map((k) => weights[k]);
        return terms.length > 1 ? terms.join(' + ') + ' = ' + terms.reduce((a, b) => a + b) : (terms[0] ?? '0');
    };
    function positions(nodes) {
        if (nodes.length > 9)
            return Object.fromEntries(
                nodes.map((n, i) => [n, [48 + 136 * (i % 5), 43 + 110 * Math.floor(i / 5)]]),
            );
        if (nodes.join('') === 'ABCDE')
            return { A: [78, 151], B: [232, 59], C: [256, 246], D: [440, 76], E: [568, 202] };
        return Object.fromEntries(
            nodes.map((n, i) => {
                const angle = Math.PI + (2 * Math.PI * i) / nodes.length;
                return [n, [320 + 252 * Math.cos(angle), 151 + 108 * Math.sin(angle)]];
            }),
        );
    }

    function graph(state, step) {
        const { inputs } = state.trace;
        const { selected, positions: pos, mark = [] } = state;
        const target = selected?.length === 1 ? selected : step.focus;
        const check = step.checks[target];
        const old = pairs(check?.old || []);
        const rejected = check && !check.improved;
        const via = pairs(check?.via || step.paths[target] || []);
        const edges = inputs.edges
            .map(([a, b, w]) => {
                const key = edgeId(a, b);
                const color = via.includes(key) ? 'via' : old.includes(key) ? 'old' : '';
                const x = (pos[a][0] + pos[b][0]) / 2,
                    y = (pos[a][1] + pos[b][1]) / 2;
                return `<g class="s-edge ${color} ${key === selected || mark.includes(key) ? 'chosen' : ''}" role="button" tabindex="0" data-item="${key}" aria-label="Edge ${a} to ${b} costs ${w}">
                <path class="hit" d="M${pos[a]} L${pos[b]}"/><path class="wire" d="M${pos[a]} L${pos[b]}"/>
                <rect x="${x - 17}" y="${y - 14}" width="34" height="28" rx="9"/><text x="${x}" y="${y + 1}">${w}</text>
            </g>`;
            })
            .join('');
        const nodes = inputs.nodes
            .map((n) => {
                const settled = step.settled.includes(n);
                const cost = price(step.costs[n]);
                return `<g class="s-node ${settled ? 'settled' : ''} ${selected === n ? 'chosen' : ''} ${mark.includes(n) ? 'pointed' : ''}" transform="translate(${pos[n]})"
                tabindex="0" role="button" data-item="${n}" data-vertex="${n}" aria-pressed="${n === selected}" aria-label="Vertex ${n}, cost ${cost}, ${settled ? 'settled' : 'unsettled'}. Arrow keys move it.">
                <circle class="aura" r="35"/><circle class="disc" r="26"/><text y="1">${n}</text>
                ${settled ? '<circle cx="19" cy="-19" r="9" class="s-tick"/><path d="M15 -19l3 3 5-6" class="s-tick-path"/>' : ''}
            </g>`;
            })
            .join('');
        return `<div class="s-board ${rejected ? 'rejected' : ''} ${state.moving ? 'placing' : ''}">
            <div class="s-tools">${tool('move', 'Place selected vertex', 'move', `aria-pressed="${!!state.moving}"`)}${tool('out', 'Zoom out', 'minus')}${tool('in', 'Zoom in', 'plus')}${tool('reset', 'Reset layout', 'fit')}</div>
            <div class="graph-port"><svg class="s-graph" width="${state.zoom * 100}%" viewBox="0 0 640 307" aria-label="Weighted graph. Select a node or edge.">${edges}${nodes}</svg></div>
            <div class="s-legend">${state.moving ? 'Tap the canvas to place ' + selected : `<span class="via-key">${check ? 'Via ' + step.current : 'Best route'}</span>${old.length ? '<span class="old-key">Previous route</span>' : ''}<span>✓ Settled</span>`}</div>
        </div>
        <div class="distances ${inputs.nodes.length > 9 ? 'many' : ''}"><small>Cost from ${inputs.start}</small>${inputs.nodes.map((n) => `<button data-item="${n}" aria-pressed="${n === selected}"><b>${n}</b><span>${step.before[n] !== null && step.costs[n] !== step.before[n] ? `<s>${step.before[n]}</s> → ` : ''}${price(step.costs[n])}</span></button>`).join('')}</div>`;
    }

    function array(state, s) {
        const { kind, inputs } = state.trace;
        const row = (values, label, style, marker) =>
            `<div class="cell-line"><small>${label}</small><div class="cells ${values.length > 12 ? 'many' : values.length > 8 ? 'dozen' : ''}">${values.map((v, i) => `<button data-item="${i}" aria-pressed="${state.selected === String(i)}" class="${style(i)} ${state.mark.includes(String(i)) ? 'pointed' : ''}"><small>${i}</small><strong>${v ?? '·'}</strong><small>${marker(i)}</small></button>`).join('')}</div></div>`;
        let body;
        if (kind === 'binary') {
            body = `<b>Target <em>${inputs.target}</em></b>${row(
                inputs.values,
                'Index',
                (i) => (i < s.low || i > s.high ? 'removed' : i === s.mid ? 'active' : ''),
                (i) =>
                    [i === s.low ? 'lo' : '', i === s.mid ? 'mid' : '', i === s.high ? 'hi' : '']
                        .filter(Boolean)
                        .join('·'),
            )}
                <p>${s.mid === null ? 'No indices left' : `Midpoint = ⌊(${s.low} + ${s.high}) / 2⌋ = ${s.mid}`}</p>`;
        } else if (kind === 'insertion') {
            body = `<b>Held value <em>${s.held}</em></b>${row(
                s.before,
                'Before',
                (i) => (i === s.gap ? 'gap' : i === s.gap - 1 ? 'active' : ''),
                (i) => (i === s.gap ? 'gap' : ''),
            )}
                ${row(
                    s.after,
                    'After',
                    (i) => (i === s.gap ? 'active' : i < s.outer ? 'sorted' : ''),
                    (i) => (i === s.gap ? (s.shift ? 'shift' : 'insert') : ''),
                )}`;
        } else if (kind === 'stairs') {
            body = `<b>One step or two?</b>${row(
                Array.from({ length: inputs.n + 1 }, (_, i) => s.values[i] ?? '?'),
                'Stair',
                (i) => (i === s.index ? 'active' : i === s.index - 1 || i === s.index - 2 ? 'sorted' : ''),
                (i) => (i === s.index ? 'sum' : i === s.index - 1 ? '−1' : i === s.index - 2 ? '−2' : ''),
            )}
                <p>${s.values.at(-2)} + ${s.values.at(-3)} = ${s.values.at(-1)} paths</p>`;
        } else {
            body = `<b>Call stack</b><div class="s-stack">${Array.from({ length: inputs.n }, (_, i) => {
                const k = inputs.n - i;
                return `<button class="${k === s.frame ? 'active' : ''} ${state.mark.includes(String(k)) ? 'pointed' : ''}" aria-pressed="${state.selected === String(k)}" data-item="${k}"><b>${k}!</b><span>${k === s.frame ? (s.value ? 'returns ' + s.value : 'calls ' + (k - 1) + '!') : k > s.frame ? 'waiting for ' + (k - 1) + '!' : s.value ? 'returned' : 'pending'}</span></button>`;
            }).join('')}</div>`;
        }
        return `<div class="s-board arr-board">${body}</div>`;
    }

    function explanation(trace, s, id) {
        const { inputs, kind } = trace;
        let title = s.head,
            text = s.text,
            detail = '';
        if (id == null) return { title, text, detail };
        const i = Number(id);
        if (kind === 'dijkstra') {
            if (id.length === 2) {
                const [a, b, w] = inputs.edges.find(([x, y]) => edgeId(x, y) === id);
                title = `${a} to ${b} costs ${w}`;
                text = `This cost belongs to one edge. It stays fixed when a shorter path is found. ${s.costs[a] == null ? 'First find a route to ' + a + '.' : `From ${inputs.start} via ${a}, the walk to ${b} would cost ${s.costs[a]} + ${w} = ${s.costs[a] + w}.`}`;
            } else {
                const candidate = s.checks[id];
                const cost = s.costs[id];
                const row = (path, css) =>
                    `<div class="route-row ${css}"><span>${path.join(' → ')}</span><strong>${equals(path, inputs)}</strong></div>`;
                if (candidate?.old.length) {
                    title = candidate.improved
                        ? `Why did ${id} go from ${s.before[id]} to ${cost}?`
                        : `Why keep ${id} at ${cost}?`;
                    text = candidate.improved
                        ? `The previous route still costs ${s.before[id]}. The number at ${id} tracks the cheapest route we’ve found from ${inputs.start}. Going through ${s.current} costs less.`
                        : `The route through ${s.current} costs ${candidate.value}. We only replace the old route when the new total is smaller.`;
                    detail =
                        row(candidate.old, candidate.improved ? 'old' : 'via') +
                        row(candidate.via, candidate.improved ? 'via' : 'rejected');
                } else {
                    title = cost == null ? `Can we reach ${id}?` : `${id} costs ${cost} from ${inputs.start}`;
                    text =
                        cost == null
                            ? s.current
                                ? 'No route to this vertex has been discovered yet. The ∞ symbol marks an unknown distance.'
                                : 'There is no route to this vertex.'
                            : id === inputs.start
                              ? 'You start here. It costs zero because you haven’t crossed any edges.'
                              : s.settled.includes(id)
                                ? `${id} was the cheapest unsettled vertex when it was chosen. With nonnegative edges, its cost is final.`
                                : `This is the best route so far. We can still replace it with a cheaper one before ${id} is settled.`;
                    detail = s.paths[id].length > 1 ? row(s.paths[id], 'via') : '';
                }
            }
        } else if (kind === 'binary') {
            title =
                i === s.mid && !s.found
                    ? `Why check ${inputs.values[i]} at index ${i}?`
                    : `Index ${i} holds ${inputs.values[i]}`;
            text =
                i < s.low || i > s.high
                    ? `This index is outside the search interval. A previous comparison already ruled it out.`
                    : i === s.mid
                      ? `The midpoint is a position. Round (${s.low} + ${s.high}) / 2 down to ${i}. Compare its value, ${inputs.values[i]}, with ${inputs.target}.`
                      : `It’s inside the interval. We check index ${s.mid} first because its position splits the candidates in two, even if ${inputs.values[i]} looks closer.`;
            const closer = inputs.values.findIndex(
                (v, k) =>
                    k >= s.low &&
                    k <= s.high &&
                    Math.abs(v - inputs.target) < Math.abs(inputs.values[i] - inputs.target),
            );
            if (i === s.mid && closer >= 0 && !s.found) {
                title = `Why check ${inputs.values[i]} before ${inputs.values[closer]}?`;
                text = `Binary search splits the remaining positions in half. The midpoint of indices ${s.low} to ${s.high} is ${(s.low + s.high) / 2}. We round down to index ${i}, even though ${inputs.values[closer]} is closer to the target.`;
            }
            detail = `<div class="route-row via">a[${i}]<strong>${inputs.values[i]} ${inputs.values[i] === inputs.target ? '=' : inputs.values[i] < inputs.target ? '&lt;' : '&gt;'} ${inputs.target}</strong></div>`;
        } else if (kind === 'insertion') {
            title = `Slot ${i} · ${s.before[i] ?? 'gap'} → ${s.after[i] ?? 'gap'}`;
            text =
                s.before[i] !== s.after[i]
                    ? s.text
                    : i > s.outer
                      ? 'This slot is outside the sorted prefix. Its turn comes later.'
                      : 'This slot stays put during this comparison. Only the gap and its left neighbor can change.';
        } else if (kind === 'stairs') {
            title = `Stair ${i}`;
            text =
                i < 2
                    ? i
                        ? 'One single step reaches stair 1.'
                        : 'There’s one way to stay at the start. Take no steps.'
                    : s.values[i] === undefined
                      ? `We still need to reach this cell. It will use stairs ${i - 1} and ${i - 2}.`
                      : `The final jump is one step from ${i - 1} or two from ${i - 2}. Add ${s.values[i - 1]} and ${s.values[i - 2]} to get ${s.values[i]} distinct paths.`;
        } else if (kind === 'factorial') {
            title = `Call for ${i}!`;
            text =
                i === s.frame
                    ? s.text
                    : i > s.frame
                      ? `This frame keeps ${i} while it waits for ${i - 1}! to return.`
                      : s.value
                        ? 'This smaller call has finished. Its result went back to the caller.'
                        : 'This call hasn’t started yet. Follow the stack down one frame at a time.';
        }
        return { title, text, detail };
    }
    return { safe, icon, tool, positions, graph, array, explanation, edgeId };
})();
