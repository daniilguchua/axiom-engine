// Depth changes the explanation. The input, evidence and selected state stay fixed.
AXIOM.depth = (() => {
    const { safe } = AXIOM.lessonViews;
    const levels = {
        explorer: ['Explorer', 'See what changed'],
        engineer: ['Engineer', 'Inspect the code and cost'],
        architect: ['Architect', 'Test assumptions and tradeoffs'],
    };
    function picker(level) {
        return `<div class="depth-switch" role="group" aria-label="Explanation depth">${Object.entries(levels)
            .map(
                ([key, [name, title]], i) =>
                    `<button data-depth="${key}" title="${title}" aria-pressed="${key === level}"><span class="meter" aria-hidden="true">${[1, 2, 3].map((n) => `<i class="${n <= i + 1 ? 'on' : ''}"></i>`).join('')}</span>${name}</button>`,
            )
            .join('')}</div>`;
    }
    // Complexity is for the stated algorithm, not for storing every snapshot for replay.
    function analysis(trace, index) {
        const s = trace.steps[index],
            n = trace.inputs.values?.length ?? trace.inputs.n;
        switch (trace.kind) {
            case 'binary': {
                const size = Math.max(0, s.high - s.low + 1);
                const probes = trace.steps.slice(0, index + 1).filter((t) => t.mid != null).length;
                return {
                    time: 'O(log n)',
                    space: 'O(1)',
                    metric: `${probes} midpoint check${probes === 1 ? '' : 's'}`,
                    cost: `${size} of ${n} indices in this interval. Each miss removes at least half the remaining positions. Two bounds and a midpoint suffice.`,
                    why: 'If a match exists, it must lie between low and high. A failed comparison discards the midpoint too, so the interval strictly shrinks.',
                    trade: 'This assumes sorted data and constant-time indexing. Sorting an unsorted list just to answer one query costs more than scanning it. With duplicates, this version can return any match.',
                };
            }
            case 'dijkstra': {
                const v = trace.inputs.nodes.length,
                    e = trace.inputs.edges.length;
                return {
                    time: 'O(V²)',
                    space: 'O(V)',
                    metric: `${s.settled.length} / ${v} settled`,
                    cost: `${v} vertices, ${e} edges. A linear scan for the next minimum can inspect all V vertices at each of V rounds. Store costs, parents and settled flags.`,
                    why: 'Consider the first unsettled vertex on any competing path. Its prefix already costs at least the smallest tentative distance. Nonnegative edges can only add to that prefix.',
                    trade: 'A binary heap and adjacency lists give O((V + E) log V) with decrease-key, useful on sparse graphs. For negative edges, use Bellman–Ford. The teaching trace sorts the frontier for display and copies paths, which costs extra.',
                };
            }
            case 'insertion': {
                const shifts = trace.steps.slice(0, index + 1).filter((t) => t.shift).length;
                return {
                    time: 'O(n²)',
                    space: 'O(1)',
                    metric: `${shifts} shift${shifts === 1 ? '' : 's'}`,
                    cost: `On ${n} items the reverse-sorted worst case needs ${(n * (n - 1)) / 2} shifts. Already sorted input takes linear time. Only the held key and indices need extra space.`,
                    why: 'Before each insertion the prefix is sorted. Sliding larger keys right preserves that order. Stopping at an equal key preserves the order of equal items.',
                    trade: 'The shift count equals the number of inversions. Binary search can reduce key comparisons, but inserting into a contiguous array still requires moving elements.',
                };
            }
            case 'factorial':
                return {
                    time: 'O(n)',
                    space: 'O(n)',
                    metric: `${n - s.frame + 1} active calls`,
                    cost: `For ${n}! the recursive version makes ${n} calls and ${n - 1} multiplies. A waiting call keeps its own multiplier until the smaller call returns.`,
                    why: 'The argument strictly decreases toward 1. If the smaller call returns (k − 1)!, the waiting call returns k × (k − 1)! = k!.',
                    trade: 'A loop needs a constant number of working variables. The linear time bound counts arithmetic operations. For large inputs, the growing bit length makes each multiplication more expensive.',
                };
            case 'stairs':
                return {
                    time: 'O(n)',
                    space: 'O(n)',
                    metric: `${s.index + 1} counts stored`,
                    cost: `Fill ${n + 1} entries from stair zero through ${n}. Every entry after the first two takes one addition. The table lets us inspect old results.`,
                    why: 'Paths ending with a single step and paths ending with a double step are disjoint and exhaustive. Counting each group once gives the recurrence.',
                    trade: 'Retain only the previous two counts to reduce auxiliary storage to O(1) variables. This loses the table used to answer earlier queries. These bounds count arithmetic operations and stored numbers.',
                };
        }
    }
    function panel(trace, index, level) {
        const info = analysis(trace, index);
        if (!info || level === 'explorer') return '';
        return `<section class="cost-panel"><div class="cost-grid"><span>Worst-case time <b>${info.time}</b></span><span>Auxiliary space <b>${info.space}</b></span><span>This step <b>${info.metric}</b></span></div>
            <p>${info.cost}</p>${level === 'architect' ? `<h4>Why it holds</h4><p>${info.why}</p><h4>When to change the approach</h4><p>${info.trade}</p>` : ''}</section>`;
    }
    function insight(trace, index, level) {
        const info = analysis(trace, index);
        if (!info || level === 'explorer') return '';
        return `<div class="depth-hint"><b>${level === 'engineer' ? safe(trace.code[trace.steps[index].line]) : 'Why this works'}</b>
            ${level === 'engineer' ? `<span>${info.metric} · ${info.time} time · ${info.space} space</span>` : `<span>${info.why}</span>`}</div>`;
    }
    return { picker, panel, insight };
})();
