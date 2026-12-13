// Controller for the guided workspace and the shared floating tutor.
(() => {
    const { safe, icon, tool, graph, array, positions, explanation, edgeId } = AXIOM.lessonViews;
    const db = AXIOM.studyStore;
    const promptField = document.getElementById('lobby-input');
    const promptLabel = promptField.placeholder;
    const compact = matchMedia('(max-width: 590px)');
    function promptSize() {
        promptField.placeholder = compact.matches ? 'Ask about an algorithm…' : promptLabel;
    }
    promptSize();
    compact.onchange = promptSize;
    const $ = (id) => document.getElementById(id);
    AXIOM.difficulty.current = $('study-level').value;
    const names = {
        dijkstra: 'Dijkstra',
        binary: 'Binary search',
        insertion: 'Insertion sort',
        factorial: 'Recursion',
        stairs: 'Dynamic programming',
    };
    const mobile = () => matchMedia('(max-width: 800px)').matches;
    const dialog = $('study-dialog');
    let state,
        preview = true,
        original,
        loadId = 0,
        timer,
        noticeTimer,
        recent = [],
        storageOK = true;
    const step = () => state.trace.steps[state.index];
    const topic = () => state.pin || { index: state.index, selected: state.selected };
    const threadKey = ({ index, selected }) => JSON.stringify([index, selected]);
    const questionBox = () => document.querySelector('#guide-chat input');
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const label = (value) => String(value).padStart(2, '0');
    for (const i of document.querySelectorAll('i[data-icon]')) i.outerHTML = icon(i.dataset.icon);

    function notice(message) {
        clearTimeout(noticeTimer);
        $('study-notice').textContent = message;
        noticeTimer = setTimeout(() => ($('study-notice').textContent = ''), 4600);
    }
    async function post(path, data) {
        const result = await fetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
            signal: AbortSignal.timeout(path === '/tutor' ? 34000 : 10000),
        });
        const json = await result.json();
        if (!result.ok) throw new Error(json.error || 'Try again in a moment.');
        return json;
    }
    function modal(title, body) {
        pause();
        dialog.innerHTML = `<div class="dialog-title"><h2 id="dialog-heading">${title}</h2>${tool('dismiss', 'Close', 'close')}</div>${body}`;
        if (!dialog.open) dialog.showModal();
    }
    function failStorage() {
        storageOK = false;
        if (state) state.saved = false;
        notice('Storage unavailable. This visit will stay in memory only.');
    }
    async function refreshRecent() {
        try {
            recent = await db.recent();
            $('resume-study').innerHTML = recent.length
                ? `<button data-do="resume" data-id="${safe(recent[0].id)}">${icon('history')} Resume ${safe(recent[0].name)} · Step ${recent[0].index + 1} ${icon('arrow')}</button>`
                : '';
        } catch {
            failStorage();
        }
    }
    function save(s = state) {
        if (!s?.saved || !storageOK || s.legacy) return;
        const { id, name, index, selected, positions, zoom, threads, pin, attempts, trace, level } = s;
        db.save({
            id,
            name,
            index,
            selected,
            positions,
            zoom,
            threads,
            pin,
            attempts,
            level,
            kind: trace.kind,
            inputs: trace.inputs,
            revision: trace.revision,
            updated: Date.now(),
        }).catch(failStorage);
    }
    async function historyList() {
        await refreshRecent();
        modal(
            'Recent lessons',
            `<p>${storageOK ? 'Saved only in this browser for 30 days after you last open a lesson. Anyone using this browser profile can read them.' : 'Storage unavailable. You can still use this visit.'}</p>
            ${
                recent
                    .map(
                        (
                            r,
                        ) => `<div class="record"><button class="record-title" data-do="resume" data-id="${safe(r.id)}">${safe(r.name)} <small>Step ${r.index + 1} · ${new Date(r.updated).toLocaleDateString()}</small></button><div>
            ${['Rename', 'Export', 'Delete'].map((t) => `<button data-do="${t.toLowerCase()}" data-id="${safe(r.id)}">${t}</button>`).join('')}</div></div>`,
                    )
                    .join('') || '<p>No saved lessons yet. Open an example and choose Save to keep your place.</p>'
            }
            ${recent.length ? '<button data-do="clear" class="s-btn">Clear all</button>' : ''}`,
        );
    }
    async function recordAction(action, id) {
        const item = recent.find((r) => r.id === id);
        if (action === 'resume') {
            if (AXIOM.state.appMode === 'CHAT') AXIOM.ui.disconnect();
            await open(item.kind, item.inputs, { record: item });
        } else if (action === 'rename') {
            const name = prompt('Lesson name', item.name)?.trim().slice(0, 64);
            if (name) {
                item.name = name;
                for (const s of [state, original]) if (s?.id === id) s.name = name;
                await db.save(item);
                await historyList();
            }
        } else if (action === 'export') {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([JSON.stringify(item, null, 2)], { type: 'application/json' }));
            a.download = 'axiom-' + item.kind + '.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        } else if (
            confirm(
                action === 'clear'
                    ? 'Delete every saved lesson from this browser?'
                    : 'Delete this lesson from this browser?',
            )
        ) {
            for (const s of [state, original]) if (s && (action === 'clear' || s.id === id)) s.saved = false;
            if (action === 'clear') await db.clear();
            else await db.remove(id);
            if (state && !state.legacy) toolbar();
            await historyList();
        }
    }

    function makeState(trace, index = 0) {
        return {
            id: crypto.randomUUID(),
            name: trace.title,
            trace,
            index,
            selected: trace.steps[index].focus,
            positions: positions(trace.inputs?.nodes || []),
            zoom: 1,
            threads: {},
            attempts: {},
            mark: [],
            level: $('study-level').value,
            showCode: $('study-level').value !== 'explorer',
        };
    }
    async function open(kind, inputs, options = {}) {
        const token = ++loadId;
        pause();
        try {
            const trace = await post('/lesson', { kind, inputs });
            if (token !== loadId) return;
            const r = options.record;
            if (r && trace.revision !== r.revision)
                throw new Error('This version changed. Export the original lesson to keep your notes.');
            const index = clamp(options.index ?? r?.index ?? 0, 0, trace.steps.length - 1);
            const next = makeState(trace, index);
            if (r) {
                Object.assign(next, r, { saved: true });
                for (const turns of Object.values(next.threads))
                    for (const t of turns) {
                        if (t.pending)
                            Object.assign(t, {
                                pending: false,
                                answer: 'This request was interrupted. Ask again to retry.',
                            });
                    }
            }
            original = options.branch ? state : null;
            if (original) {
                next.positions = structuredClone(original.positions);
                next.zoom = original.zoom;
                next.level = original.level;
                if (options.selected) next.selected = options.selected;
            }
            state = next;
            preview = !!options.preview;
            dialog.close();
            render();
            if (!preview) $('lobby-panel').scrollTop = 0;
            if (options.question) ask(options.question);
        } catch (e) {
            const error = $('form-error');
            if (options.question && !error) $('lobby-input').value = options.question;
            if (error) error.textContent = e.message;
            else notice(e.message);
            if (!state)
                $('diagram').innerHTML = '<button data-do="home" class="s-btn">Reload the example</button>';
        }
    }
    function home(focus = false) {
        if (AXIOM.state.appMode === 'CHAT') AXIOM.ui.disconnect();
        $('lobby-input').value = '';
        $('lobby-panel').scrollTop = 0;
        refreshRecent();
        open('dijkstra', undefined, { preview: true, index: 1 });
        if (focus) requestAnimationFrame(() => $('lobby-input').focus());
    }
    function expand() {
        if (!preview) return;
        preview = false;
        render();
        $('lobby-panel').scrollTop = 0;
    }
    function launch(text) {
        const q = text.trim();
        // Carry a question about the landing example into the exact visible step.
        if (
            preview &&
            state &&
            /^(why (?:is|did|does|was) (?:[b-o]\b|this |that |the edge)|what if [a-o]\b)/i.test(q)
        ) {
            $('lobby-input').value = '';
            expand();
            ask(q);
            return true;
        }
        const askIt = /\?$|^(why|what|how|when|can|which|where|does)\b/i.test(q);
        const kind = /binary search\b/i.test(q)
            ? 'binary'
            : /insertion sort/i.test(q)
              ? 'insertion'
              : /dijkstra|shortest path from a to e/i.test(q)
                ? 'dijkstra'
                : /factorial|\b\d+!/i.test(q)
                  ? 'factorial'
                  : /climbing stairs|climb \d+ stairs/i.test(q)
                    ? 'stairs'
                    : null;
        if (
            challenges[kind] &&
            /\b(?:complex|large|bigger|advanced|hard)\b/i.test(q) &&
            !q.includes('[') &&
            !/\d/.test(q) &&
            !askIt
        ) {
            $('lobby-input').value = '';
            open(kind, challenges[kind].inputs);
            return true;
        }
        if (!kind || /compare | vs\.? |versus |routing|pseudocode for|implement |write code/i.test(q))
            return false;
        const list = q.match(/\[([^\]]*)\]/);
        const target = q.match(
            /(?:find|target|search for|looking for|binary search for|binary search)\s*[:=]?\s*(-?\d+)/i,
        );
        const n = q.match(/\b(\d+)(?:!|\s*stairs)/i) || q.match(/factorial(?: of)?\s*\(?(\d+)/i);
        let inputs;
        if (kind === 'binary' || kind === 'insertion') {
            if (kind === 'binary' && list && !target) return false;
            if (/\d/.test(q) && !list && !target && !askIt) return false;
            if (list || (kind === 'binary' && target)) {
                const values = list
                    ? list[1].trim()
                        ? list[1]
                              .trim()
                              .split(/[,\s]+/)
                              .map(Number)
                        : []
                    : [1, 10, 27, 36, 38, 54, 79, 87];
                inputs = kind === 'binary' ? { values, target: Number(target[1]) } : { values };
            }
        } else if (kind === 'dijkstra' && /[\d\[\]{}]|from [a-z] to [a-z]/i.test(q) && !askIt) return false;
        else if (n && (kind === 'factorial' || kind === 'stairs')) inputs = { n: Number(n[1]) };
        $('lobby-input').value = '';
        open(kind, inputs, { index: askIt && kind === 'dijkstra' ? 1 : 0, question: askIt ? q : null });
        return true;
    }
    let rate = 1;
    const challenges = {
        dijkstra: {
            name: 'City grid',
            detail: '15 stops · 22 roads',
            inputs: {
                nodes: [...'ABCDEFGHIJKLMNO'],
                start: 'A',
                end: 'O',
                edges: [
                    'AB6',
                    'BC1',
                    'CD8',
                    'DE2',
                    'FG2',
                    'GH6',
                    'HI2',
                    'IJ7',
                    'KL3',
                    'LM2',
                    'MN4',
                    'NO3',
                    'AF2',
                    'BG2',
                    'CH2',
                    'DI1',
                    'EJ3',
                    'FK8',
                    'GL2',
                    'HM1',
                    'IN1',
                    'JO4',
                ].map(([a, b, w]) => [a, b, Number(w)]),
            },
        },
        binary: {
            name: 'Missing value',
            detail: '32 sorted numbers · target 76',
            inputs: { values: Array.from({ length: 32 }, (_, i) => i * 3 + 2), target: 76 },
        },
        insertion: {
            name: 'Reverse order',
            detail: '12 numbers · 66 shifts',
            inputs: { values: Array.from({ length: 12 }, (_, i) => 12 - i) },
        },
    };
    function startClock() {
        clearInterval(timer);
        timer = setInterval(() => go(state.index + 1, true), 3300 / rate);
        playback();
    }
    function toolbar() {
        const { trace, saved } = state;
        const kinds = Object.keys(names);
        const pick = '<button class="lab-pick" data-do="challenge">' + icon('level') + ' Challenges</button>';
        $('study-toolbar').innerHTML = preview
            ? `<span class="s-eyebrow"><i class="live-dot"></i> Interactive example</span>${pick}
            <div class="study-tabs">${kinds
                .slice(0, 3)
                .map(
                    (k) =>
                        `<button data-do="choose" data-kind="${k}" aria-pressed="${k === trace.kind}">${names[k]}</button>`,
                )
                .join('')}
            <button data-do="more">${kinds.indexOf(trace.kind) > 2 ? names[trace.kind] : 'More'} ${icon('down')}</button></div>`
            : `<div><button class="study-back" data-do="home">${icon('back')} Examples</button><h2>${safe(trace.title)}</h2></div>
            <div class="study-actions">${pick}${
                original
                    ? '<button class="s-btn" data-do="undo">Go back</button><button class="s-btn" data-do="keep">Keep new run</button>'
                    : `<button class="s-btn" data-do="edit" aria-label="Edit input">${icon('edit')} Edit input</button>
            <button class="s-btn" data-do="save" aria-label="Save lesson">${icon(saved ? 'check' : 'save')} ${saved ? 'Saved' : 'Save'}</button>`
            }</div>`;
    }
    function draw() {
        const port = $('diagram').querySelector('.graph-port');
        const offset = port && [port.scrollLeft, port.scrollTop];
        $('diagram').innerHTML = state.trace.kind === 'dijkstra' ? graph(state, step()) : array(state, step());
        if (offset && state.zoom > 1)
            $('diagram')
                .querySelector('.graph-port')
                ?.scrollTo(...offset);
    }
    function playback() {
        const { index, trace } = state;
        const count = trace.steps.length;
        $('playback').innerHTML = `<div class="step-controls">
            ${tool('prev', 'Previous step', 'back', index ? '' : 'disabled')}
            ${tool('play', timer ? 'Pause' : index === count - 1 ? 'Replay' : 'Play steps', timer ? 'pause' : index === count - 1 ? 'reset' : 'play')}
            ${tool('next', 'Next step', 'arrow', index === count - 1 ? 'disabled' : '')}</div>
            <input aria-label="Visible step" type="range" min="1" max="${count}" value="${index + 1}" style="--progress:${count === 1 ? 100 : (index / (count - 1)) * 100}%">
            <span>Step <b>${index + 1}</b> / ${count}</span>
            <button class="rate" data-do="speed" title="Change playback speed" aria-label="Playback speed ${rate} times">${rate}×</button>
            ${tool('wide', $('learn').classList.contains('wide') ? 'Exit focus mode' : 'Focus diagram', $('learn').classList.contains('wide') ? 'close' : 'fit')}`;
    }
    function previewCard() {
        const s = step(),
            info = explanation(state.trace, s, state.selected);
        $('guide').innerHTML =
            `<div class="preview-card"><div class="s-eyebrow">${label(state.index + 1)} / ${label(state.trace.steps.length)} <i></i> ${names[state.trace.kind]}</div>
            <h2>${safe(info.title)}</h2><p>${safe(info.text)}</p>${info.detail ? `<div class="comparisons">${info.detail}</div>` : ''}
            <button data-do="expand" class="study-primary">Explore this step ${icon('arrow')}</button>
            <small>${state.trace.kind === 'dijkstra' ? 'Drag a node or select a route.' : 'Select a value to explore it.'}</small></div>`;
    }
    function details() {
        const { trace, index, attempts } = state;
        const s = step(),
            q = s.quiz,
            pick = attempts[index];
        const queue =
            s.queue?.length && s.current !== trace.inputs.end
                ? `<div class="queue"><small>Up next by cost</small>${s.queue.map(([cost, n]) => `<button data-item="${n}">${n} · ${cost}</button>`).join('')}</div>`
                : '';
        const feedback = pick && q ? (pick === q.answer ? `Correct. ${q.why}` : `Try again. ${q.hint}`) : '';
        $('study-more').innerHTML =
            `<div class="step-note"><small>${original ? 'Preview · ' : ''}Step ${index + 1} of ${trace.steps.length}</small>
            <h3>${safe(s.head)}</h3><p>${safe(s.text)}</p>${queue}</div>
            ${
                q
                    ? `<section class="s-practice"><small>Your turn</small><h3>${safe(q.question)}</h3>
            ${q.choices.map((x) => `<button class="s-btn" data-do="predict" data-choice="${safe(x)}" aria-pressed="${pick === x}">${safe(x)}</button>`).join('')}
            <button data-do="hint">Hint</button><p id="feedback" role="status">${safe(feedback)}</p></section>`
                    : ''
            }
            ${AXIOM.depth.panel(trace, index, state.level)}
            <details ${state.showCode ? 'open' : ''}><summary>Pseudocode</summary><ol>${trace.code.map((line, i) => `<li class="${s.line === i ? 'current' : ''}">${safe(line)}</li>`).join('')}</ol></details>
            <details ${index === trace.steps.length - 1 ? 'open' : ''}><summary>Study sheet</summary>
            <p>${safe(trace.rule)}</p><div class="study-actions"><button class="s-btn" data-do="restart">Replay</button>
            <button class="s-btn" data-do="edit">Try another input</button></div><p>${safe(trace.practice)}</p></details>`;
        $('study-more').querySelector('details').ontoggle = (e) => {
            if (e.target.isConnected) state.showCode = e.target.open;
        };
    }
    function render() {
        if (preview) $('learn').classList.remove('wide');
        $('learn').classList.toggle('preview', preview);
        $('learn').dataset.kind = state.trace.kind;
        $('welcome').hidden = !preview;
        $('study-more').hidden = preview;
        toolbar();
        $('guided-depth').hidden = preview;
        if (!preview) $('guided-depth').innerHTML = AXIOM.depth.picker(state.level);
        draw();
        playback();
        if (preview) previewCard();
        else {
            details();
            tutor();
            save();
        }
    }
    function pause() {
        clearInterval(timer);
        timer = null;
        if (state && !state.legacy) playback();
    }
    function go(index, playing = false) {
        if (!playing) pause();
        state.index = clamp(index, 0, state.trace.steps.length - 1);
        state.selected = step().focus;
        state.moving = false;
        state.mark = state.threads[threadKey(state)]?.at(-1)?.mark || [];
        if (state.index === state.trace.steps.length - 1) pause();
        render();
    }

    function tutor() {
        const s = state;
        const { index, selected } = topic();
        const item = s.trace.steps[index];
        const info = s.legacy
            ? { title: selected || 'Current step', text: item.instruction }
            : explanation(s.trace, item, selected);
        const key = threadKey(topic());
        const turns = s.threads[key] || [];
        const pending = turns.some((t) => t.pending);
        const small = mobile();
        const target = s.legacy ? $('playlist-guide') : $('guide');
        const floating = s.legacy || s.float;
        const questions = Object.keys(s.threads).length;
        const heading =
            selected == null
                ? 'Step ' + (index + 1)
                : `${s.trace.kind === 'dijkstra' ? (selected.length === 1 ? 'Node ' : 'Edge ') : s.legacy ? '' : s.trace.kind === 'factorial' ? 'Call ' : 'Index '}${safe(selected)} · Step ${index + 1}`;
        const prior = $('guide-chat');
        if (prior && prior.dataset.thread === key && prior.dataset.lesson === s.id) s.draft = questionBox().value;
        else s.draft = '';
        const body = `<aside id="tutor" aria-label="Step tutor" class="${floating ? 'floating' : ''} ${s.sheet || 'half'}">
            <div class="tutor-bar">
                <div class="handle" data-handle>${icon('drag')} <strong>${icon('spark')} Axiom tutor</strong></div>
                ${questions ? tool('threads', 'Lesson questions', 'history') : ''}
                ${tool('pin', s.pin ? 'Unpin step' : 'Pin this step', 'pin', `aria-pressed="${!!s.pin}"`)}
                ${small ? tool('size', s.sheet === 'tall' ? 'Half height' : 'Full height', s.sheet === 'tall' ? 'down' : 'up') : s.legacy ? '' : tool('float', s.float ? 'Dock tutor' : 'Float tutor', s.float ? 'dock' : 'float')}
                ${tool('collapse', s.collapsed ? 'Open tutor' : 'Minimize tutor', s.collapsed ? 'up' : 'close')}
            </div>
            ${
                s.collapsed
                    ? `<button class="collapsed-label" data-do="collapse">Ask about ${heading} ${icon('up')}</button>`
                    : `<div class="tutor-read"><div class="s-eyebrow">${s.pin ? 'Pinned · ' : ''}${heading}</div>
                <h3>${safe(info.title)}</h3>
                <p>${safe(info.text)}</p>
                ${info.detail ? `<div class="comparisons">${info.detail}</div>` : ''}
                ${s.pin && s.index !== index && !s.legacy ? `<button data-do="return-pin">Show step ${index + 1} ${icon('arrow')}</button>` : ''}
                ${s.legacy ? '' : AXIOM.depth.insight(s.trace, index, s.level)}
                <div class="thread" aria-live="polite">${turns.map((t) => `<div class="utterance">${safe(t.question)}</div><p>${t.pending ? 'Looking at this step…' : safe(t.answer)}</p>${t.fallback ? '<small>AI unavailable · Showing the worked example</small>' : ''}`).join('')}</div>
                <div class="guide-actions">
                    ${!s.legacy ? `<button data-do="replay">${icon('reset')} Replay step</button><button data-do="edit">${icon('edit')} ${s.trace.kind === 'dijkstra' ? 'Change a weight' : 'Try a change'}</button>` : ''}
                    <button data-do="simpler" ${pending ? 'disabled' : ''}>Explain simply</button>
                </div>
            </div>
            <form id="guide-chat" data-lesson="${safe(s.id)}" data-thread="${safe(key)}">
                <div><input aria-label="Ask the tutor" placeholder="Ask about ${heading}…" maxlength="1200" required autocomplete="off" value="${safe(s.draft)}"><button aria-label="Send question" ${pending ? 'disabled' : ''}>${icon('send')}</button></div>
                <small>AI uses this step and your follow-ups.</small>
            </form>`
            }</aside>`;
        target.innerHTML = body;
        const el = $('tutor');
        el.classList.toggle('collapsed', !!s.collapsed);
        if (floating && !small && s.offset) placeTutor(el, s.offset.x, s.offset.y);
        const scroll = el.querySelector('.tutor-read');
        if (scroll && turns.length) scroll.scrollTop = scroll.scrollHeight;
        if ($('guide-chat'))
            $('guide-chat').onsubmit = (e) => {
                e.preventDefault();
                const text = questionBox().value.trim();
                if (text && !pending) {
                    questionBox().value = '';
                    ask(text);
                }
            };
    }

    async function ask(question) {
        pause();
        const s = state;
        s.collapsed = false;
        const { index, selected } = topic();
        const key = threadKey(topic());
        if (s.legacy) s.level = AXIOM.difficulty.current;
        const log = (s.threads[key] ??= []);
        if (log.some((t) => t.pending)) return;
        const record = { question, pending: true, request_id: crypto.randomUUID() };
        const turns = log.slice(-4);
        log.push(record);
        const { trace } = s;
        const item = trace.steps[index];
        const current = () =>
            state === s && key === threadKey(topic()) && (s.legacy || AXIOM.state.appMode === 'LOBBY');
        tutor();
        save(s);
        try {
            // A change is a fresh computed trace, never an edit to the current answer.
            const change = question.match(
                /\b([a-o])\s*(?:→|to|-)\s*([a-o])\s+(?:costs?|weighs?|were|is|was|becomes?|=)\s*(\d{1,2})\b/i,
            );
            if (trace.kind === 'dijkstra' && change && !original) {
                const id = edgeId(change[1].toUpperCase(), change[2].toUpperCase());
                const input = structuredClone(trace.inputs);
                const e = input.edges.find(([a, b]) => edgeId(a, b) === id);
                if (e) {
                    e[2] = Number(change[3]);
                    record.answer = `Try ${id} at ${e[2]} in a separate run. Go back to see the original again.`;
                    record.pending = false;
                    save(s);
                    await open(trace.kind, input, { branch: true, index, selected: change[2].toUpperCase() });
                    return;
                }
            }
            const result = await post('/tutor', {
                session_id: AXIOM.currentSessionId,
                request_id: record.request_id,
                kind: trace.kind,
                revision: trace.revision,
                inputs: trace.inputs,
                index,
                selected,
                question,
                turns,
                level: s.level,
                attempt: s.attempts[index],
                instruction: item.instruction,
            });
            if (result.index !== index || result.request_id !== record.request_id)
                throw new Error('This answer belongs to a different step.');
            record.fallback = result.source === 'lesson';
            record.answer = result.answer;
            if (record.fallback && !s.legacy) {
                const info = explanation(trace, item, selected);
                record.answer = info.text === item.text ? trace.rule : item.text;
            }
            record.mark = result.highlight;
            if (current() && s.index === index && !s.legacy) {
                s.mark = result.highlight;
                draw();
            }
        } catch (e) {
            record.answer =
                e.name === 'TimeoutError' ? 'The tutor timed out. Your step is still here. Try again.' : e.message;
        } finally {
            record.pending = false;
            if (state === s || original === s) save(s);
            if (current()) {
                const focused = document.activeElement === questionBox();
                tutor();
                if (focused) questionBox()?.focus({ preventScroll: true });
            }
        }
    }
    function edit() {
        const { kind, inputs } = state.trace;
        const num = (name, title, v, min, max) =>
            `<label>${title}<input required type="number" step="1" name="${name}" min="${min}" max="${max}" value="${v}"></label>`;
        let form = '';
        if (kind === 'dijkstra') {
            const endpoint = (key) =>
                `<label>${key === 'start' ? 'Start' : 'Destination'}<select name="${key}">${inputs.nodes.map((n) => `<option ${inputs[key] === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
            form = `<div class="weight-grid">${endpoint('start')}${endpoint('end')}</div><p>Change a route cost. Moving the vertices only changes their layout.</p><div class="weight-grid">${inputs.edges.map(([a, b, w], i) => num('weight' + i, a + ' ↔ ' + b, w, 0, 99)).join('')}</div>`;
        } else if (inputs.values) {
            form = `<label>${kind === 'binary' ? 'Sorted values' : 'Values'} · up to ${kind === 'binary' ? 32 : 12} integers<input name="values" value="${inputs.values.join(', ')}"></label>`;
            if (kind === 'binary') form += num('target', 'Target', inputs.target, -999, 999);
        } else
            form = num(
                'n',
                kind === 'factorial' ? 'Factorial of' : 'Stairs',
                inputs.n,
                kind === 'factorial' ? 1 : 2,
                kind === 'factorial' ? 7 : 9,
            );
        modal(
            'Try a different input',
            `<form id="edit-lesson">${form}<p id="form-error" role="alert"></p>
            <button class="study-primary">Preview changes ${icon('arrow')}</button></form>`,
        );
        $('edit-lesson').onsubmit = async (ev) => {
            ev.preventDefault();
            const data = new FormData(ev.target);
            const inp = structuredClone(inputs);
            if (inp.edges) {
                inp.start = data.get('start');
                inp.end = data.get('end');
            }
            if (inp.edges)
                inp.edges.forEach((e, i) => {
                    e[2] = Number(data.get('weight' + i));
                });
            if (inp.values) {
                const raw = data.get('values').trim();
                inp.values = raw ? raw.split(/[,\s]+/).map(Number) : [];
                if (kind === 'binary') inp.target = Number(data.get('target'));
            }
            if ('n' in inp) inp.n = Number(data.get('n'));
            const prior = original;
            const focus = topic();
            await open(kind, inp, {
                branch: true,
                index: kind === 'dijkstra' ? focus.index : 0,
                selected: kind === 'dijkstra' ? focus.selected : null,
            });
            if (prior) original = prior;
        };
    }
    function select(id) {
        pause();
        state.selected = id;
        state.moving = false;
        state.mark = state.threads[threadKey(state)]?.at(-1)?.mark || [];
        if (!state.pin) {
            state.collapsed = false;
            state.sheet = 'half';
        }
        if (preview) expand();
        else {
            draw();
            tutor();
            save();
        }
        if (state.pin)
            notice('Tutor pinned to step ' + (state.pin.index + 1) + '. Unpin to follow your selection.');
    }

    async function action(name, btn) {
        switch (name) {
            case 'home':
            case 'new':
                return home(name === 'new');
            case 'choose':
                return open(btn.dataset.kind, undefined, {
                    preview: true,
                    index: ['binary', 'dijkstra'].includes(btn.dataset.kind) ? 1 : 0,
                });
            case 'more':
                return modal(
                    'Guided lessons',
                    Object.entries(names)
                        .map(
                            ([k, n]) =>
                                `<button class="record-title" data-do="choose" data-kind="${k}">${n} ${icon('arrow')}</button>`,
                        )
                        .join(''),
                );
            case 'dismiss':
                return dialog.close();
            case 'history':
                return historyList();
            case 'save':
                if (state.saved) return historyList();
                return modal(
                    'Save on this device?',
                    `<p>Keep this lesson, your questions, positions and progress here for 30 days after your last visit. Anyone using this browser profile can open them. PDF contents and general chat stay out of this history.</p>
                    <p>Questions and lesson context are sent to the AI service when you ask the tutor.</p>
                    <div class="study-actions"><button data-do="dismiss" class="s-btn">Use once</button><button data-do="remember" class="study-primary">Save on this device</button></div>`,
                );
            case 'remember':
                dialog.close();
                if (!storageOK) return failStorage();
                state.saved = true;
                save();
                toolbar();
                return;
            case 'resume':
            case 'rename':
            case 'export':
            case 'delete':
            case 'clear':
                return recordAction(name, btn.dataset.id);
            case 'challenge':
                return modal(
                    'Choose a challenge',
                    Object.entries(challenges)
                        .map(
                            ([k, c]) =>
                                `<button class="record-title" data-do="load-large" data-kind="${k}"><b>${names[k]} · ${c.name}</b><small>${c.detail}</small></button>`,
                        )
                        .join(''),
                );
            case 'load-large':
                return open(btn.dataset.kind, challenges[btn.dataset.kind].inputs);
            case 'speed':
                rate = rate === 1 ? 2 : rate === 2 ? 4 : rate === 4 ? 0.5 : 1;
                if (timer) startClock();
                else playback();
                return;
            case 'wide':
                if (preview) expand();
                $('learn').classList.toggle('wide');
                $('lobby-panel').scrollTop = 0;
                playback();
                return;
            case 'expand':
                return expand();
            case 'prev':
                return go(state.index - 1);
            case 'next':
                return go(state.index + 1);
            case 'restart':
                return go(0);
            case 'play':
                if (timer) return pause();
                if (state.index === state.trace.steps.length - 1) go(0);
                return startClock();
            case 'predict':
                state.attempts[state.index] = btn.dataset.choice;
                pause();
                details();
                save();
                return;
            case 'hint':
                $('feedback').textContent = step().quiz.hint;
                return;
            case 'edit':
                return edit();
            case 'undo':
                if (original) {
                    state = original;
                    original = null;
                    pause();
                    render();
                }
                return;
            case 'keep':
                original = null;
                toolbar();
                return;
            case 'move':
                if (state.selected?.length !== 1) return notice('Select a vertex first.');
                state.moving = !state.moving;
                draw();
                return;
            case 'in':
            case 'out':
            case 'reset':
                if (name === 'reset') {
                    state.positions = positions(state.trace.inputs.nodes);
                    state.zoom = 1;
                } else state.zoom = clamp(state.zoom + (name === 'in' ? 0.25 : -0.25), 1, 2);
                draw();
                save();
                return;
            case 'collapse':
                state.collapsed = !state.collapsed;
                break;
            case 'threads': {
                const rows = Object.entries(state.threads).map(([key, turns], i) => {
                    const [index, selected] = JSON.parse(key);
                    return `<button class="record-title" data-do="thread" data-key="${i}">${safe(turns.at(-1).question)} <small>Step ${index + 1} · ${safe(selected)}</small></button>`;
                });
                return modal('Lesson questions', rows.join(''));
            }
            case 'thread': {
                const key = Object.keys(state.threads)[btn.dataset.key];
                const [index, selected] = JSON.parse(key);
                dialog.close();
                state.pin = null;
                state.index = index;
                state.selected = selected;
                state.collapsed = false;
                state.mark = state.threads[key].at(-1).mark || [];
                if (state.legacy) {
                    const target = Array.from(document.querySelectorAll('.simulation-container')).find(
                        (n) => n.dataset.simId === state.id,
                    );
                    if (target) AXIOM.renderer.renderPlaylistStep(state.id, index, target.closest('.msg-body'));
                    state.selected = selected;
                    tutor();
                } else render();
                return;
            }
            case 'pin':
                state.pin = state.pin ? null : topic();
                save();
                break;
            case 'float':
                state.float = !state.float;
                break;
            case 'size':
                state.sheet = state.sheet === 'tall' ? 'half' : 'tall';
                break;
            case 'return-pin':
                pause();
                state.index = state.pin.index;
                state.selected = state.pin.selected;
                render();
                return;
            case 'simpler':
                return ask(
                    'Explain this in everyday language using the numbers on this step. What might I be missing?',
                );
            case 'replay': {
                const { index, selected } = topic();
                state.index = index;
                state.selected = selected;
                pause();
                render();
                if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
                    const pieces = $('diagram').querySelectorAll(
                        '.s-edge.old, .s-edge.via, .s-node.chosen, .cells .active, .s-stack .active',
                    );
                    pieces.forEach((el, i) =>
                        el.animate([{ opacity: 0.15 }, { opacity: 1 }], {
                            duration: 650,
                            delay: i * 250,
                            fill: 'backwards',
                        }),
                    );
                }
                return;
            }
            default:
                return;
        }
        tutor();
    }
    document.addEventListener('click', (e) => {
        const item = e.target.closest('[data-item]');
        if (item && $('learn').contains(item)) return select(item.dataset.item);
        const btn = e.target.closest('[data-do]');
        if (btn) action(btn.dataset.do, btn).catch((err) => notice(err.message));
    });
    $('playback').oninput = (e) => {
        if (e.target.type === 'range') {
            clearInterval(timer);
            timer = null;
            state.index = Number(e.target.value) - 1;
            state.selected = step().focus;
            state.mark = [];
            draw();
            e.target.style.setProperty('--progress', (state.index / (state.trace.steps.length - 1)) * 100 + '%');
            $('playback').querySelector('b').textContent = state.index + 1;
            if (preview) previewCard();
            else {
                details();
                tutor();
                save();
            }
        }
    };
    $('playback').onchange = () => {
        playback();
        $('playback').querySelector('input').focus({ preventScroll: true });
    };
    $('guided-depth').onclick = (e) => {
        const btn = e.target.closest('[data-depth]');
        if (!btn || !state) return;
        pause();
        state.level = btn.dataset.depth;
        state.showCode = state.level !== 'explorer';
        $('study-level').value = state.level;
        AXIOM.difficulty.current = state.level;
        render();
        $('guided-depth').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    };
    $('study-level').onchange = (e) => {
        AXIOM.difficulty.current = e.target.value;
        if (state) state.level = e.target.value;
    };
    $('lobby-btn').addEventListener(
        'click',
        () => {
            if (!$('lobby-input').value.trim() && preview && state && AXIOM.state.appMode === 'LOBBY') expand();
        },
        true,
    );

    // Capture on the container so the graph can update as the pointer moves.
    function placeTutor(panel, x, y) {
        const left = clamp(x, 8, window.innerWidth - panel.offsetWidth - 8);
        const top = clamp(y, 8, window.innerHeight - panel.offsetHeight - 8);
        state.offset = { x: left, y: top };
        Object.assign(panel.style, { left: left + 'px', top: top + 'px', bottom: 'auto', right: 'auto' });
    }
    function moveNode(id, x, y) {
        const point = [clamp(x, 37, 603), clamp(y, 37, 270)];
        if (
            Object.entries(state.positions).some(
                ([n, p]) => n !== id && Math.hypot(p[0] - point[0], p[1] - point[1]) < 77,
            )
        )
            return;
        state.positions[id] = point;
        draw();
    }
    function coords(e) {
        const svg = $('diagram').querySelector('.s-graph');
        return new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    }
    let drag;
    document.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const handle = e.target.closest('[data-handle]');
        const node = e.target.closest('[data-vertex]');
        if (handle) {
            const panel = $('tutor');
            const rect = panel.getBoundingClientRect();
            drag = { handle, panel, x: e.clientX - rect.x, y: e.clientY - rect.y, top: e.clientY };
            handle.setPointerCapture(e.pointerId);
        } else if (node) {
            const pt = coords(e),
                id = node.dataset.vertex;
            drag = {
                id,
                dx: pt.x - state.positions[id][0],
                dy: pt.y - state.positions[id][1],
                x: e.clientX,
                y: e.clientY,
            };
        } else if (e.target.closest('.s-graph') && state.moving) {
            const p = coords(e);
            state.moving = false;
            moveNode(state.selected, p.x, p.y);
            save();
        }
    });
    document.addEventListener('pointermove', (e) => {
        if (!drag) return;
        if (drag.handle) {
            if (mobile()) return;
            state.float = true;
            drag.panel.classList.add('floating');
            placeTutor(drag.panel, e.clientX - drag.x, e.clientY - drag.y);
        } else if (drag.moved || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
            if (!drag.moved) {
                pause();
                $('diagram').setPointerCapture(e.pointerId);
                drag.moved = true;
            }
            const pt = coords(e);
            moveNode(drag.id, pt.x - drag.dx, pt.y - drag.dy);
        }
    });
    document.addEventListener('pointerup', (e) => {
        if (!drag) return;
        if (drag.handle) {
            if (mobile() && Math.abs(e.clientY - drag.top) > 25) {
                const up = e.clientY < drag.top;
                state.collapsed = !up && state.sheet !== 'tall';
                state.sheet = up && !state.collapsed ? 'tall' : 'half';
            }
            tutor();
        } else if (drag.moved) save();
        drag = null;
    });
    document.addEventListener('pointercancel', () => {
        drag = null;
    });
    $('diagram').addEventListener('keydown', (e) => {
        const item = e.target.closest('[data-item]');
        if (!item || !item.closest('.s-graph')) return;
        const id = item.dataset.item;
        if (['Enter', ' '].includes(e.key)) {
            e.preventDefault();
            select(id);
        } else if (id.length === 1 && e.key.startsWith('Arrow')) {
            e.preventDefault();
            const [x, y] = state.positions[id];
            moveNode(
                id,
                x + (e.key === 'ArrowRight' ? 10 : e.key === 'ArrowLeft' ? -10 : 0),
                y + (e.key === 'ArrowDown' ? 10 : e.key === 'ArrowUp' ? -10 : 0),
            );
            save();
        } else return;
        $('diagram').querySelector(`[data-item="${id}"]`)?.focus({ preventScroll: true });
    });
    document.addEventListener('keydown', (e) => {
        if ($('learn').classList.contains('wide') && !dialog.open && e.key === 'Escape') return action('wide');
        if (
            !preview &&
            state &&
            !state.legacy &&
            AXIOM.state.appMode === 'LOBBY' &&
            !dialog.open &&
            !e.target.closest('input,textarea,select,button,[data-item], [contenteditable]') &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.altKey &&
            ['ArrowLeft', 'ArrowRight', ' '].includes(e.key)
        ) {
            e.preventDefault();
            return action(e.key === ' ' ? 'play' : e.key === 'ArrowLeft' ? 'prev' : 'next');
        }
        if (e.key === 'Escape' && !dialog.open && $('quick-presets').classList.contains('active'))
            $('close-presets').click();
    });
    window.addEventListener('resize', () => {
        const panel = $('tutor');
        if (panel && state?.offset && !mobile() && panel.classList.contains('floating'))
            placeTutor(panel, state.offset.x, state.offset.y);
    });
    matchMedia('(max-width: 800px)').onchange = () => {
        if ($('tutor')) tutor();
    };

    const legacy = document.createElement('div');
    legacy.id = 'playlist-guide';
    document.body.append(legacy);
    function playlistStep(simId, index, item) {
        if (!state?.legacy || state.id !== simId) {
            legacy.replaceChildren();
            state = makeState(
                { kind: 'playlist', title: 'Simulation', steps: AXIOM.simulation.store[simId] },
                index,
            );
            Object.assign(state, { legacy: true, id: simId, level: AXIOM.difficulty.current });
        }
        state.trace.steps[index] = item;
        state.index = index;
        state.selected = null;
        if (legacy.firstChild) tutor();
    }
    AXIOM.study = {
        pause,
        launch,
        playlistStep,
        inspect(simId, index, selected, item) {
            playlistStep(simId, index, item);
            state.pin = null;
            state.collapsed = false;
            state.selected = selected;
            tutor();
            if (!state.threads[threadKey(topic())])
                ask('What does this element represent right now? Explain what changed and why.');
        },
        endPlaylist() {
            legacy.replaceChildren();
            state = null;
            homeAfterReset();
        },
        leave() {
            pause();
            loadId++;
            preview = false;
            original = null;
            state = null;
            $('guide').replaceChildren();
        },
    };
    function homeAfterReset() {
        if (AXIOM.state.appMode === 'CHAT') open('dijkstra', undefined, { preview: true, index: 1 });
    }
    refreshRecent();
    open('dijkstra', undefined, { preview: true, index: 1 });
})();
