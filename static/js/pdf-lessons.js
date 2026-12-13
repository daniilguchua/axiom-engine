// The course reader lives in its own temporary session. No file or transcript is written to storage.
AXIOM.pdf = (() => {
    const { safe, icon, array } = AXIOM.lessonViews;
    const $ = (id) => document.getElementById(id);
    const root = $('pdf-studio'),
        dialog = $('pdf-dialog');
    let active;
    const button = (action, text, ico = '', attrs = '') =>
        `<button data-pdf="${action}" ${attrs}>${ico ? icon(ico) : ''}${text}</button>`;
    function modal(title, content) {
        dialog.innerHTML = `<div class="pdf-heading"><h2 id="pdf-heading">${safe(title)}</h2>${button('dismiss', '', 'close', 'aria-label="Close"')}</div>${content}`;
        if (!dialog.open) dialog.showModal();
    }
    function choose() {
        AXIOM.study.pause();
        modal(
            'Study a PDF',
            `<p>Turn your notes into a visual walkthrough. Ask about any step and check it against the original page.</p>
   <button data-pdf="pick" id="pdf-drop">${icon('clip')}<strong>Drop a PDF or choose a file</strong><span>Selectable text · up to 16 MB</span></button>
   <div class="try-sample">${icon('book')}<div><b>Binary search lab</b><small>Practice handout · 3 pages</small></div>${button('demo', 'Try sample', 'arrow')}</div>
   <small>Extracted text and questions go to Gemini. PDF lessons stay out of Recent lessons. Remove the file to clear this session.</small>`,
        );
        const drop = $('pdf-drop');
        drop.ondragover = (e) => {
            e.preventDefault();
            drop.classList.add('over');
        };
        drop.ondragleave = () => drop.classList.remove('over');
        drop.ondrop = (e) => {
            e.preventDefault();
            if (e.dataTransfer.files[0]) start(e.dataTransfer.files[0]);
        };
    }
    async function request(s, path, body = {}) {
        const res = await fetch('/pdf/' + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, session_id: s.id, document_id: s.doc.document_id, level: s.level }),
            signal: AbortSignal.any([s.ctrl.signal, AbortSignal.timeout(48000)]),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not read this lesson.');
        return data;
    }
    async function clear(s) {
        if (!s) return;
        s.ctrl.abort();
        URL.revokeObjectURL(s.url);
        try {
            await fetch('/reset', {
                method: 'POST',
                keepalive: true,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ session_id: s.id, forget_document: true }),
            });
        } catch {
            $('study-notice').textContent =
                'Document closed locally. The server session will expire after inactivity.';
        }
    }
    function exit() {
        const s = active;
        active = null;
        dialog.close();
        root.hidden = true;
        root.replaceChildren();
        document.body.classList.remove('reading-pdf');
        clear(s);
    }
    function status(title, desc, retry = false) {
        root.innerHTML = `<div class="pdf-loading"><div class="paper-icon">${icon('book')}</div>
       <h2>${safe(title)}</h2><p role="status">${safe(desc)}</p>
       ${retry ? button('retry', 'Try again', 'reset') : '<div class="reading-line"></div>'}
       ${button('exit', retry ? 'Back to Axiom' : 'Cancel', 'back')}</div>`;
    }
    async function start(file) {
        dialog.close();
        if (!file.name.toLowerCase().endsWith('.pdf') || file.size > 16 * 1024 * 1024) {
            modal(
                'Choose a different file',
                '<p>Use a PDF smaller than 16 MB.</p>' + button('pick', 'Choose PDF', 'clip'),
            );
            return;
        }
        if (active) exit();
        AXIOM.study.pause();
        const s = (active = {
            id: 'pdf_' + crypto.randomUUID(),
            file,
            url: URL.createObjectURL(file),
            level: $('study-level').value,
            ctrl: new AbortController(),
        });
        document.body.classList.add('reading-pdf');
        root.hidden = false;
        status('Reading your PDF', file.name);
        try {
            s.doc = await AXIOM.api.uploadFile(file, s.id, AbortSignal.timeout(65000));
            if (active !== s) {
                await clear(s);
                return;
            }
            await build(s);
        } catch (err) {
            if (active === s) status('Couldn’t open this PDF', err.message, true);
        }
    }
    async function build(s, options = {}) {
        dialog.close();
        status('Building your lesson', 'Connecting the key ideas to passages in ' + s.file.name + '.');
        try {
            const lesson = await request(s, 'lesson', options);
            if (active !== s) return;
            if (options.mode === 'example') {
                const { index, attempts, threads, nodes, cells, drafts } = s;
                s.map = { id: s.lesson.id, index, attempts, threads, nodes, cells, drafts };
            }
            Object.assign(s, {
                lesson,
                index: 0,
                attempts: {},
                threads: {},
                nodes: {},
                cells: {},
                drafts: {},
                options,
            });
            if (options.mode === 'overview' && s.map?.id === lesson.id) {
                const { id, ...rest } = s.map;
                Object.assign(s, rest);
            }
            if (options.mode !== 'example') s.map = null;
            render();
            root.scrollTop = 0;
        } catch (err) {
            if (active === s) status('Lesson interrupted', err.message, true);
        }
    }
    const current = (s) => s.lesson.steps[s.index];
    const stepKey = (s) =>
        [
            s.index,
            s.nodes[s.index] ?? (current(s).diagram ? 1 : ''),
            s.cells[s.index] ?? current(s).view?.mid ?? '',
        ].join('/');
    function cite(e, i) {
        return `<button class="pdf-cite" data-pdf="cite" data-ref="${i}">${icon('book')} ${active.lesson.source === 'computed' && i === 0 ? 'Input · ' : ''}Page ${e.page} ${icon('float')}</button>`;
    }
    function visual(s, item) {
        const i = s.index;
        if (item.view) {
            const t = { kind: 'binary', inputs: s.lesson.inputs };
            const chosen = s.cells[i] ?? item.view.mid;
            const info = AXIOM.lessonViews.explanation(t, item.view, chosen == null ? null : String(chosen));
            return `<div class="pdf-array">${array({ trace: t, mark: [], selected: String(chosen) }, item.view)}
        <div class="cell-explain">${safe(info.text || item.explanation)}</div></div>`;
        }
        if (!item.diagram) return '';
        const choice = s.nodes[i] ?? 1;
        return `<div class="idea-visual"><div class="idea-flow">${item.diagram.map((n, j) => `${j ? icon('arrow') : ''}<button data-pdf="node" data-num="${j}" aria-pressed="${j === choice}"><small>0${j + 1}</small>${safe(n.label)}</button>`).join('')}</div><p>${safe(item.diagram[choice].detail)}</p></div>`;
    }
    function render() {
        const s = active,
            { lesson: l, index: i } = s,
            item = current(s),
            q = item.quiz,
            pick = s.attempts[i];
        const computed = l.source === 'computed';
        const type = computed
            ? 'Computed example'
            : l.source === 'ai'
              ? 'PDF lesson'
              : 'Reading mode · AI unavailable';
        const extra = s.level === 'explorer' ? '' : item[s.level];
        root.innerHTML = `<div class="pdf-inner">
      <div class="doc-menu">${button('exit', 'Back', 'back')}<span class="doc-title">${icon('book')} <b>${safe(s.file.name)}</b><small>${s.doc.pages} pages</small></span>
        <div>${button('focus', 'Choose topic', 'level')}${button('exit', 'Remove PDF', 'close')}</div></div>
      <div class="pdf-title"><div><div class="s-eyebrow"><i class="live-dot"></i>${type} ${l.scope ? ' · Page ' + l.scope : l.partial ? ' · Selected passages' : ''}</div><h1>${safe(l.title)}</h1></div>${AXIOM.depth.picker(s.level)}</div>
      <nav class="pdf-path" aria-label="Lesson steps">${l.steps.map((step, n) => `<button data-pdf="step" data-num="${n}" aria-current="${i === n ? 'step' : 'false'}"><span>${String(n + 1).padStart(2, '0')}</span>${safe(step.label)}</button>`).join('')}</nav>
      <div class="reader-layout">
      <div><article class="reading-card">
        <div class="line"><span class="s-eyebrow">Step ${i + 1} / ${l.steps.length}</span>${cite(item.evidence, 0)}</div>
        <h2>${safe(item.heading)}</h2><p>${safe(item.explanation)}</p>
        ${visual(s, item)}
        ${extra ? `<div class="depth-hint"><b>${s.level === 'engineer' ? 'Worked detail' : 'Assumption to check'}</b><span>${safe(extra)}</span></div>` : ''}
        ${computed ? AXIOM.depth.panel({ kind: 'binary', inputs: l.inputs, steps: l.steps.map((v) => v.view) }, i, s.level) : ''}
        <div class="line reader-buttons">${button('prev', 'Previous', 'back', i === 0 ? 'disabled' : '')}
        ${l.example && !computed ? button('example', 'Run the numbers', 'play') : computed ? button('overview', 'Lesson map', 'book') : ''}
        ${i + 1 < l.steps.length ? button('next', 'Next step', 'arrow', 'class="bright"') : button('restart', 'Replay', 'reset', 'class="bright"')}</div>
      </article>
      ${
          q
              ? `<section class="read-quiz"><div class="s-eyebrow">Check your understanding</div><h3>${safe(q.question)}</h3>
         ${q.choices.map((x, j) => `<button data-pdf="answer" data-num="${j}" aria-pressed="${x === pick}" class="${x === pick ? (pick === q.answer ? 'right' : 'wrong') : ''}"><b>${String.fromCharCode(j + 65)}</b>${safe(x)}</button>`).join('')}
         ${pick ? `<p role="status"><b>${pick === q.answer ? 'Correct.' : 'Try again.'}</b> ${safe(pick !== q.answer && q.hint ? q.hint : q.why)}</p>` : ''}</section>`
              : ''
      }</div>
      <aside class="paper-side">
         <div class="source-box"><div class="line"><strong>${icon('book')} From your PDF</strong>${cite(item.evidence, 0)}</div>
         <button class="source-preview" data-pdf="cite" data-ref="0">${safe(item.evidence.quote)}</button></div>
         <section id="paper-tutor"></section>
      </aside></div></div>`;
        chat();
        const currentNode = root.querySelector('[aria-current=step]');
        currentNode.parentElement.scrollLeft = currentNode.offsetLeft - currentNode.parentElement.offsetLeft - 10;
    }
    function chat() {
        const s = active,
            k = stepKey(s),
            list = s.threads[k] || [],
            pending = list.at(-1)?.pending;
        s.refs = [current(s).evidence];
        const label =
            s.cells[s.index] != null
                ? 'Index ' + s.cells[s.index]
                : current(s).diagram?.[s.nodes[s.index] ?? 1]?.label;
        $('paper-tutor').innerHTML =
            `<div class="line"><strong>${icon('spark')} Axiom tutor</strong><small>Step ${s.index + 1}</small></div>
      ${label ? `<div class="paper-selection">${safe(label)}</div>` : ''}
      <div id="paper-turns" aria-live="polite">${
          list
              .map(
                  (
                      t,
                  ) => `<div class="utterance">${safe(t.question)}</div><p>${safe(t.pending ? 'Checking the source…' : t.answer)}</p>
      ${(t.evidence || []).map((e) => cite(e, s.refs.push(e) - 1)).join('')}`,
              )
              .join('') || '<p>Ask about this step, or select a part of the diagram to examine it.</p>'
      }</div>
      <div class="ask-suggestions">${button('why', 'Explain simply')}${button('source', 'Show the evidence')}</div>
      <form id="paper-form"><textarea rows="2" aria-label="Ask about the PDF" maxlength="1200" placeholder="What’s confusing about this step?" required>${safe(s.drafts[k] || '')}</textarea><button aria-label="Send PDF question" ${pending ? 'disabled' : ''}>${icon('send')}</button></form>`;
        const form = $('paper-form'),
            input = form.querySelector('textarea');
        input.oninput = () => (s.drafts[k] = input.value);
        input.onkeydown = (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                form.requestSubmit();
            }
        };
        form.onsubmit = (e) => {
            e.preventDefault();
            ask(input.value.trim());
        };
        $('paper-turns').scrollTop = $('paper-turns').scrollHeight;
    }
    async function ask(question) {
        const s = active,
            k = stepKey(s),
            lesson = s.lesson,
            index = s.index,
            thread = (s.threads[k] ??= []);
        if (!question || thread.at(-1)?.pending) return;
        const turns = thread.slice(-4).map(({ question, answer }) => ({ question, answer }));
        const t = { question, pending: true };
        thread.push(t);
        s.drafts[k] = '';
        chat();
        try {
            const r = await request(s, 'ask', {
                lesson_id: lesson.id,
                question,
                index,
                turns,
                node: current(s).diagram ? (s.nodes[index] ?? 1) : null,
                cell: s.cells[index] ?? current(s).view?.mid,
                attempt: s.attempts[index],
            });
            if (r.index === index && r.lesson_id === lesson.id) Object.assign(t, r);
        } catch (err) {
            t.answer = err.message;
        }
        t.pending = false;
        if (active === s && s.lesson === lesson && k === stepKey(s)) chat();
    }
    async function source(e) {
        const s = active;
        modal(
            'Page ' + e.page,
            `<p class="reading-quote">${safe(e.quote)}</p><a target="_blank" rel="noopener" href="${s.url}#page=${e.page}">Open original PDF ${icon('float')}</a>`,
        );
        const box = dialog.querySelector('.reading-quote');
        try {
            const { text } = await request(s, 'page', { page: e.page });
            const i = text.indexOf(e.quote);
            if (i >= 0 && box.isConnected) {
                box.innerHTML =
                    safe(text.slice(0, i)) +
                    '<mark>' +
                    safe(e.quote) +
                    '</mark>' +
                    safe(text.slice(i + e.quote.length));
                const mark = box.querySelector('mark');
                box.scrollTop = mark.offsetTop - box.offsetTop - 40;
            }
        } catch {
            /* Keep the validated excerpt readable after a session timeout. */
        }
    }
    function focus() {
        const s = active;
        modal(
            'Focus the lesson',
            `<form id="pdf-focus"><label>Source<select name="page"><option value="">Whole document</option>${s.doc.readable_pages.map((n) => `<option value="${n}">Page ${n}</option>`).join('')}</select></label>
      <label>What do you want to understand?<input name="focus" maxlength="600" placeholder="A term, example or decision…"></label>
      <small>A new lesson replaces these steps and questions. It uses the same PDF.</small>
      <button class="bright">Build lesson ${icon('arrow')}</button></form>`,
        );
        $('pdf-focus').onsubmit = (e) => {
            e.preventDefault();
            const d = new FormData(e.target);
            build(s, { page: Number(d.get('page')) || null, focus: d.get('focus') });
        };
    }
    function goto(n) {
        const s = active;
        s.index = n;
        render();
        root.scrollTop = 0;
    }
    async function handle(b) {
        const a = b.dataset.pdf,
            n = Number(b.dataset.num),
            s = active;
        if (a === 'dismiss') return dialog.close();
        if (a === 'pick') return $('file-upload').click();
        if (a === 'demo') {
            const res = await fetch('axiom-search-lab.pdf');
            if (!res.ok) throw new Error('Could not open the practice handout.');
            return start(new File([await res.blob()], 'Binary search lab.pdf', { type: 'application/pdf' }));
        }
        if (!s) return;
        if (a === 'exit') return exit();
        if (a === 'retry') return s.doc ? build(s, s.options) : start(s.file);
        if (a === 'focus') return focus();
        if (a === 'example' || a === 'overview') return build(s, { mode: a, page: s.lesson.scope });
        if (a === 'step') return goto(n);
        if (a === 'prev' || a === 'next') return goto(s.index + (a === 'next' ? 1 : -1));
        if (a === 'restart') return goto(0);
        if (a === 'cite') return source(s.refs[Number(b.dataset.ref)]);
        if (a === 'source') return source(current(s).evidence);
        if (a === 'why')
            return ask('Explain the selected idea in simpler terms with one concrete example from my PDF.');
        if (a === 'node') s.nodes[s.index] = n;
        if (a === 'answer') s.attempts[s.index] = current(s).quiz.choices[n];
        if (b.dataset.item) s.cells[s.index] = Number(b.dataset.item);
        if (b.dataset.depth) s.level = b.dataset.depth;
        render();
    }
    for (const parent of [root, dialog])
        parent.addEventListener('click', (e) => {
            const b = e.target.closest('button[data-pdf],button[data-item],button[data-depth]');
            if (b) handle(b).catch((err) => modal('Please try again', '<p>' + safe(err.message) + '</p>'));
        });
    document.addEventListener(
        'click',
        (e) => {
            if (active && e.target.closest('header [data-do="home"],header [data-do="new"]')) exit();
        },
        true,
    );
    window.addEventListener('pagehide', () => {
        if (active) exit();
    });
    return { choose, start };
})();
