/* CVAT Community plugin: browse the Aliyun OSS bucket inside CVAT and import
 * videos / whole image folders as annotation tasks.
 *
 * The bucket is registered as a native CVAT Cloud Storage (AWS_S3_BUCKET with
 * a custom endpoint + virtual-hosted addressing). This plugin only adds the
 * convenience UI on the Tasks page: it lists the bucket through CVAT's own
 * /api/cloudstorages/<id>/content-v2 API and creates tasks through the normal
 * /api/tasks and /api/tasks/<id>/data endpoints.
 */
(() => {
    'use strict';
    const BUTTON_ID = 'cvat-oss-import-button';
    const DIALOG_ID = 'cvat-oss-import-dialog';
    const BUCKET = 'oss-pai-zcwendo-op-cq';
    const TEMPLATE_TASK = 2; // labels are copied from this task
    const PAGE_SIZE = 100;
    const SCAN_MS = 1000;

    function csrfToken() {
        const match = document.cookie.match(/(?:^|\s)csrftoken=([^;]+)/);
        return match ? decodeURIComponent(match[1]) : '';
    }

    async function apiJson(path, init) {
        const response = await fetch(path, {
            credentials: 'same-origin',
            ...init,
            headers: {
                Accept: 'application/vnd.cvat+json',
                ...(init && init.method && init.method !== 'GET' ? { 'X-CSRFToken': csrfToken() } : {}),
                ...(init?.headers || {}),
            },
        });
        if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}`);
        return response.json();
    }

    function baseName(path) {
        return path.replace(/\/$/, '').split('/').pop();
    }

    function elapsedText(startedAt) {
        const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
        return seconds >= 60 ? `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`;
    }

    async function openDialog() {
        document.getElementById(DIALOG_ID)?.remove();
        const dialog = document.createElement('dialog');
        dialog.id = DIALOG_ID;
        dialog.style.cssText = 'width:860px;max-width:95vw;max-height:92vh;border:1px solid #91caff;border-radius:10px;padding:20px;overflow:auto';
        dialog.innerHTML = `
            <h2 style="margin:0 0 6px">\u4ece OSS \u6876\u5bfc\u5165\u89c6\u9891 / \u56fe\u7247\u96c6</h2>
            <p style="margin:0 0 4px;font-size:13px;color:#595959" data-role="storage-info">\u6b63\u5728\u8bfb\u53d6\u4e91\u5b58\u50a8\u2026</p>
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
                <button type="button" data-role="up">\u2191 \u4e0a\u4e00\u7ea7</button>
                <span data-role="path" style="font-family:monospace;font-size:13px"></span>
                <button type="button" data-role="refresh" style="margin-left:auto">\u5237\u65b0</button>
            </div>
            <div data-role="list" style="border:1px solid #d9d9d9;border-radius:6px;min-height:200px;max-height:42vh;overflow:auto"></div>
            <p data-role="selection" style="font-size:13px;margin:10px 0 4px"></p>
            <p style="font-size:12px;color:#8c8c8c;margin:0 0 10px">
                \u52fe\u9009\u6587\u4ef6 = \u5355\u4e2a\u89c6\u9891 / \u56fe\u7247\u5e8f\u5217\uff1b\u52fe\u9009\u6574\u4e2a\u6587\u4ef6\u5939 = \u6309\u76ee\u5f55\u6574\u6279\u5bfc\u5165\uff08\u5982\u300c\u539f\u59cb\u56fe\u7247/\u300d\u3001\u300cframes_wh/\u300d\uff09\u3002
                \u65b0\u4efb\u52a1\u4f7f\u7528\u4e0e\u4efb\u52a1 #2 \u76f8\u540c\u7684 14 \u4e2a Mask \u6807\u7b7e\uff1b\u53c2\u6570\uff1aimage_quality 70\u3001chunk 72\u3001lexicographical\u3002
            </p>
            <div data-role="progress-wrap" style="display:none;margin:8px 0 10px">
                <progress data-role="progress" max="100" value="0" style="width:100%;height:14px"></progress>
                <div data-role="progress-text" style="font-size:12px;color:#595959;margin-top:3px;white-space:pre-wrap"></div>
            </div>
            <pre data-role="log" style="font-size:12px;background:#fafafa;border:1px solid #eee;border-radius:6px;padding:8px;min-height:44px;max-height:150px;overflow:auto;white-space:pre-wrap;margin:0 0 12px"></pre>
            <div style="display:flex;justify-content:flex-end;gap:10px">
                <button type="button" data-role="close">\u5173\u95ed</button>
                <button type="button" data-role="import" style="font-weight:600">\u5bfc\u5165\u9009\u4e2d\u6587\u4ef6</button>
            </div>`;
        document.body.appendChild(dialog);
        dialog.showModal();

        const $ = (role) => dialog.querySelector(`[data-role="${role}"]`);
        const listEl = $('list'), pathEl = $('path'), logEl = $('log');
        const selectionEl = $('selection'), importButton = $('import'), closeButton = $('close');
        const upButton = $('up'), refreshButton = $('refresh'), infoEl = $('storage-info');
        const progressWrap = $('progress-wrap'), progressEl = $('progress'), progressText = $('progress-text');
        let storageId = null;
        let prefix = '';
        let nextToken = null;
        let entries = [];
        let selected = new Map();   // key -> mime_type ('DIR' for folders)
        let running = false;
        let cancelled = false;
        let completed = 0;
        let total = 0;
        let currentName = '';
        let currentPhase = '';
        let currentProgress = null;
        let runStartedAt = 0;
        let elapsedTimer = null;

        function log(line) {
            logEl.textContent += `${line}\n`;
            logEl.scrollTop = logEl.scrollHeight;
        }

        function renderProgress() {
            if (!running && completed === 0) return;
            if (currentProgress !== null && running) {
                progressEl.value = Math.min(100, ((completed + currentProgress) / Math.max(1, total)) * 100);
            } else if (running) {
                progressEl.removeAttribute('value'); // indeterminate: server reports no numeric progress
            }
            const parts = [`\u5df2\u5b8c\u6210 ${completed}/${total}`];
            if (running && currentName) parts.push(`\u5f53\u524d ${currentName}`);
            if (running && currentPhase) parts.push(currentPhase);
            parts.push(`\u5df2\u7528 ${elapsedText(runStartedAt)}`);
            progressText.textContent = parts.join(' \u00b7 ');
        }

        function renderPath() {
            const segments = prefix.split('/').filter(Boolean);
            pathEl.innerHTML = '';
            const root = document.createElement('a');
            root.href = '#'; root.textContent = '/';
            root.addEventListener('click', (event) => { event.preventDefault(); load(''); });
            pathEl.appendChild(root);
            let acc = '';
            for (const segment of segments) {
                acc += `${segment}/`;
                const target = acc;
                const link = document.createElement('a');
                link.href = '#'; link.textContent = `${segment}/`; link.style.marginLeft = '2px';
                link.addEventListener('click', (event) => { event.preventDefault(); load(target); });
                pathEl.appendChild(link);
            }
        }

        function renderSelection() {
            const keys = [...selected.keys()];
            const folders = keys.filter((key) => key.endsWith('/'));
            const files = keys.filter((key) => !key.endsWith('/'));
            const videos = files.filter((key) => /\.(mp4|mov|mkv|avi|webm)$/i.test(key));
            selectionEl.textContent = keys.length
                ? `\u5df2\u9009 ${files.length} \u4e2a\u6587\u4ef6${folders.length ? ` + ${folders.length} \u4e2a\u6587\u4ef6\u5939` : ''}${files.length ? `\uff08\u89c6\u9891 ${videos.length} \u4e2a\uff09` : ''}\uff1a${keys.map((key) => (key.endsWith('/') ? `${baseName(key)}/` : baseName(key))).slice(0, 3).join('  ')}${keys.length > 3 ? ' \u2026' : ''}`
                : '\u672a\u9009\u62e9\uff08\u52fe\u9009\u89c6\u9891\u6216\u6574\u4e2a\u6587\u4ef6\u5939\uff09';
            importButton.disabled = running || selected.size === 0;
        }

        function renderEntries() {
            listEl.innerHTML = '';
            if (!entries.length) {
                const empty = document.createElement('div');
                empty.style.cssText = 'padding:16px;color:#8c8c8c';
                empty.textContent = '\u6b64\u6587\u4ef6\u5939\u4e3a\u7a7a';
                listEl.appendChild(empty);
                return;
            }
            const table = document.createElement('table');
            table.style.cssText = 'width:100%;border-collapse:collapse;font-size:13px';
            for (const entry of entries) {
                const row = document.createElement('tr');
                row.style.borderBottom = '1px solid #f0f0f0';
                const isDir = entry.type === 'DIR';
                const key = isDir ? `${prefix}${entry.name}/` : `${prefix}${entry.name}`;
                const checkCell = document.createElement('td');
                checkCell.style.cssText = 'width:26px;padding:6px 8px';
                const check = document.createElement('input');
                check.type = 'checkbox';
                check.checked = selected.has(key);
                check.disabled = running;
                check.title = isDir ? '\u52fe\u9009\u6574\u4e2a\u6587\u4ef6\u5939' : '';
                check.addEventListener('change', () => {
                    if (check.checked) selected.set(key, isDir ? 'DIR' : (entry.mime_type || ''));
                    else selected.delete(key);
                    renderSelection();
                });
                checkCell.appendChild(check);
                const nameCell = document.createElement('td');
                nameCell.style.cssText = 'padding:6px 4px';
                if (isDir) {
                    const link = document.createElement('a');
                    link.href = '#'; link.textContent = `\ud83d\udcc1 ${entry.name}/`; link.style.fontWeight = '600';
                    link.addEventListener('click', (event) => { event.preventDefault(); load(key); });
                    nameCell.appendChild(link);
                } else {
                    nameCell.textContent = `\ud83d\udcc4 ${entry.name}`;
                }
                const typeCell = document.createElement('td');
                typeCell.style.cssText = 'padding:6px 8px;color:#595959;text-align:right;font-size:12px';
                typeCell.textContent = isDir ? 'DIR' : (entry.mime_type || '');
                row.appendChild(checkCell); row.appendChild(nameCell); row.appendChild(typeCell);
                table.appendChild(row);
            }
            listEl.appendChild(table);
            if (nextToken) {
                const more = document.createElement('button');
                more.type = 'button'; more.textContent = '\u52a0\u8f7d\u66f4\u591a';
                more.style.cssText = 'margin:8px';
                more.addEventListener('click', () => loadPage(true));
                listEl.appendChild(more);
            }
        }

        async function loadPage(appending) {
            const params = new URLSearchParams({ prefix, page_size: String(PAGE_SIZE) });
            if (appending && nextToken) params.set('next_token', nextToken);
            try {
                const data = await apiJson(`/api/cloudstorages/${storageId}/content-v2?${params}`);
                entries = appending ? entries.concat(data.content || []) : (data.content || []);
                nextToken = data.next || null;
                renderPath(); renderEntries();
            } catch (error) {
                log(`\u5217\u76ee\u5f55\u5931\u8d25\uff1a${error.message}`);
            }
        }

        function load(newPrefix) {
            prefix = newPrefix;
            nextToken = null;
            loadPage(false);
        }

        upButton.addEventListener('click', () => {
            if (!prefix) return;
            const parts = prefix.replace(/\/$/, '').split('/');
            parts.pop();
            load(parts.length ? `${parts.join('/')}/` : '');
        });
        refreshButton.addEventListener('click', () => load(prefix));
        closeButton.addEventListener('click', () => {
            if (running) { cancelled = true; return; }
            dialog.close(); dialog.remove();
        });
        renderSelection();

        try {
            const response = await apiJson('/api/cloudstorages?page_size=100');
            const storages = response.results || [];
            const oss = storages.find((item) => item.resource === BUCKET) || storages.find((item) => item.provider_type === 'AWS_S3_BUCKET');
            if (!oss) throw new Error('\u6ca1\u6709\u627e\u5230\u53ef\u7528\u7684 S3/OSS \u4e91\u5b58\u50a8');
            storageId = oss.id;
            infoEl.textContent = `\u4e91\u5b58\u50a8 #${oss.id}\uff1a${oss.display_name}\uff08${oss.resource}\uff09`;
            load('');
        } catch (error) {
            infoEl.textContent = `\u521d\u59cb\u5316\u5931\u8d25\uff1a${error.message}`;
        }

        importButton.addEventListener('click', async () => {
            if (running) return;
            if (!selected.size) {
                progressWrap.style.display = 'block';
                progressEl.removeAttribute('value');
                progressText.textContent = '\u8bf7\u5148\u52fe\u9009\u8981\u5bfc\u5165\u7684\u6587\u4ef6\u6216\u6587\u4ef6\u5939';
                return;
            }
            running = true; cancelled = false; importButton.disabled = true; closeButton.textContent = '\u53d6\u6d88';
            runStartedAt = Date.now(); completed = 0; total = selected.size; currentName = ''; currentPhase = '\u51c6\u5907\u4e2d'; currentProgress = null;
            progressWrap.style.display = 'block'; progressEl.value = 0;
            renderSelection(); renderProgress();
            elapsedTimer = setInterval(() => { if (running) renderProgress(); }, 500);
            dialog.querySelectorAll('[data-role=list] input[type=checkbox]').forEach((check) => { check.disabled = true; });
            try {
                const labelsResponse = await apiJson(`/api/labels?task_id=${TEMPLATE_TASK}&page_size=100`);
                const labels = (labelsResponse.results || []).map((label) => ({
                    name: label.name, color: label.color, type: label.type,
                    attributes: label.attributes || [], sublabels: label.sublabels || [],
                }));
                if (!labels.length) throw new Error(`\u4efb\u52a1 #${TEMPLATE_TASK} \u6ca1\u6709\u53ef\u590d\u5236\u7684\u6807\u7b7e`);
                const created = [];
                for (const key of [...selected.keys()]) {
                    if (cancelled) { log('\u5df2\u53d6\u6d88'); break; }
                    const isFolder = key.endsWith('/');
                    const rawName = baseName(key);
                    const name = isFolder ? rawName : rawName.replace(/\.[^.]+$/, '');
                    currentName = isFolder ? `${rawName}/` : rawName; currentPhase = '\u521b\u5efa\u4efb\u52a1'; currentProgress = null;
                    renderProgress();
                    log(`\u2192 ${currentName} \u5f00\u59cb\u2026`);
                    const task = await apiJson('/api/tasks', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ name, labels }),
                    });
                    const dataResponse = await apiJson(`/api/tasks/${task.id}/data`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Upload-Finish': 'true' },
                        body: JSON.stringify({
                            server_files: [key], cloud_storage_id: storageId,
                            image_quality: 70, sorting_method: 'lexicographical',
                            chunk_size: 72, use_zip_chunks: true, use_cache: true,
                        }),
                    });
                    const rqId = dataResponse.rq_id;
                    const itemStartedAt = Date.now();
                    let status = null;
                    let lastPhase = '';
                    for (;;) {
                        if (cancelled) { log(`  \u5df2\u53d6\u6d88\uff08\u4efb\u52a1 #${task.id} \u5df2\u521b\u5efa\uff0c\u6570\u636e\u53ef\u80fd\u4ecd\u5728\u5bfc\u5165\uff09`); break; }
                        status = await apiJson(`/api/requests/${encodeURIComponent(rqId)}`);
                        if (status.status === 'finished' || status.status === 'failed') break;
                        const phase = (status.message || '').trim() || (status.status === 'queued' ? '\u5728\u961f\u5217\u4e2d' : '\u5904\u7406\u4e2d');
                        currentPhase = `${phase} (${elapsedText(itemStartedAt)})`;
                        if (typeof status.progress === 'number' && status.progress > 0) currentProgress = status.progress;
                        renderProgress();
                        if (phase !== lastPhase) {
                            lastPhase = phase;
                            log(`  \u00b7 \u4efb\u52a1 #${task.id}\uff1a${phase}`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 1000));
                    }
                    if (cancelled) break;
                    if (status && status.status === 'finished') {
                        completed += 1; currentProgress = null; currentPhase = '\u5df2\u5b8c\u6210';
                        log(`  \u2713 \u4efb\u52a1 #${task.id}\uff08${name}\uff09\u5df2\u521b\u5efa\uff0c\u7528\u65f6 ${elapsedText(itemStartedAt)}`);
                        created.push(task.id);
                    } else {
                        log(`  \u2717 \u4efb\u52a1 #${task.id} \u5bfc\u5165\u5931\u8d25\uff1a${status ? (status.message || '\u672a\u77e5') : '\u672a\u77e5'}`);
                    }
                    renderProgress();
                }
                if (created.length) log(`\u5b8c\u6210\uff1a${created.map((id) => `#${id}`).join(', ')}`);
            } catch (error) {
                log(`\u5931\u8d25\uff1a${error.message}`);
            } finally {
                clearInterval(elapsedTimer);
                running = false; currentName = ''; closeButton.textContent = '\u5173\u95ed';
                if (total > 0 && completed === total) {
                    progressEl.value = 100;
                    progressText.textContent = `\u5168\u90e8\u5b8c\u6210 ${completed}/${total} \u00b7 \u603b\u7528\u65f6 ${elapsedText(runStartedAt)}`;
                } else if (total > 0) {
                    renderProgress();
                }
                dialog.querySelectorAll('[data-role=list] input[type=checkbox]').forEach((check) => { check.disabled = false; });
                renderSelection();
            }
        });
    }

    function ensureButton() {
        const dropdown = document.querySelector('.cvat-create-task-dropdown');
        const onTasks = /^\/tasks\/?$/.test(window.location.pathname);
        if (!onTasks || !dropdown) {
            document.getElementById(BUTTON_ID)?.remove();
            return;
        }
        if (document.getElementById(BUTTON_ID)) return;
        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        // CVAT uses Ant Design CSS-in-JS: a generated css-* scope class carries the
        // button styles. Reuse the sibling "+" button's scope class so this button
        // matches natively (a plain ant-btn class renders as an unstyled browser button).
        const scope = [...(dropdown.classList || [])].filter((name) => name.startsWith('css-'));
        button.className = ['ant-btn', ...scope, 'ant-btn-default'].join(' ');
        button.style.cssText = 'height:32px';
        button.textContent = '\u4ece OSS \u6876\u5bfc\u5165';
        button.title = '\u6d4f\u89c8\u963f\u91cc\u4e91 OSS \u6876\u5185\u5bb9\u5e76\u4e00\u952e\u521b\u5efa\u6807\u6ce8\u4efb\u52a1';
        button.addEventListener('click', openDialog);
        // The "+" button lives in a plain block <div>; a second button would
        // wrap onto its own line. Lay that wrapper out as a flex row so both
        // sit on the same toolbar line.
        const wrapper = dropdown.parentElement;
        if (wrapper) {
            wrapper.style.display = 'flex';
            wrapper.style.alignItems = 'center';
            wrapper.style.gap = '8px';
        }
        dropdown.insertAdjacentElement('afterend', button);
    }

    function tick() {
        try { ensureButton(); } catch (error) { /* page not ready */ }
    }
    new MutationObserver(tick).observe(document.body, { childList: true, subtree: true });
    setInterval(tick, SCAN_MS);
    tick();
})();
