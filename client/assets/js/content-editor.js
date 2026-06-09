(() => {
    const pathname = window.location.pathname.split('/').pop() || 'index.html';
    const page = pathname.replace('.html', '') || 'index';
    if (page === 'admin') return;

    const textSelector = [
        'header .logo',
        'header nav a',
        'header .auth-buttons a.btn',
        'main h1',
        'main h2',
        'main h3',
        'main h4',
        'main p',
        'main .section-label',
        'main .badge',
        'main .stat-value',
        'main .stat-label',
        'main strong',
        'main a.btn',
        'main button.btn:not([type="submit"])',
        'footer p',
        'footer .logo'
    ].join(', ');

    const imageSelector = 'main img';
    let savedBlocks = {};
    let isStaff = false;
    let editMode = false;
    let scanTimer = null;

    function esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m]));
    }

    function shortLabel(value) {
        return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Блок сайта';
    }

    function getPageKey() {
        return page === 'index' ? 'index' : page;
    }

    async function api(url, options = {}) {
        const response = await fetch(url, {
            headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
            ...options
        });
        const text = await response.text();
        let data = {};
        try {
            data = text ? JSON.parse(text) : {};
        } catch (error) {
            throw new Error(text || `Сервер вернул не JSON. Статус: ${response.status}`);
        }
        if (!response.ok || data.success === false) throw new Error(data.error || 'Ошибка');
        return data;
    }

    async function checkStaff() {
        try {
            const { user } = await api('/api/auth/current');
            isStaff = Boolean(user && ['admin', 'moderator'].includes(user.role));
        } catch {
            isStaff = false;
        }
    }

    async function loadSavedBlocks() {
        try {
            const data = await api(`/api/content/${encodeURIComponent(getPageKey())}`);
            savedBlocks = {};
            (data.blocks || []).forEach(block => {
                savedBlocks[block.block_key] = block;
            });
        } catch {
            savedBlocks = {};
        }
    }

    function assignKeys() {
        const textNodes = Array.from(document.querySelectorAll(textSelector))
            .filter(el => !el.closest('.cms-editor-ui') && !el.closest('script') && shortLabel(el.textContent));

        textNodes.forEach((el, index) => {
            if (!el.dataset.cmsKey) {
                el.dataset.cmsKey = `text-${String(index + 1).padStart(3, '0')}`;
                el.dataset.cmsType = 'text';
                el.dataset.cmsOriginal = el.textContent;
                el.dataset.cmsLabel = shortLabel(el.textContent);
            }
        });

        const imageNodes = Array.from(document.querySelectorAll(imageSelector))
            .filter(el => !el.closest('.cms-editor-ui') && !el.closest('.gallery-modal'));

        imageNodes.forEach((el, index) => {
            if (!el.dataset.cmsKey) {
                el.dataset.cmsKey = `image-${String(index + 1).padStart(3, '0')}`;
                el.dataset.cmsType = 'image';
                el.dataset.cmsOriginal = el.getAttribute('src') || '';
                el.dataset.cmsLabel = shortLabel(el.getAttribute('alt') || el.dataset.cmsOriginal || 'Фото');
            }
        });
    }

    function applySavedBlocks() {
        document.querySelectorAll('[data-cms-key]').forEach(el => {
            const block = savedBlocks[el.dataset.cmsKey];
            if (!block) return;
            if (el.dataset.cmsType === 'image') {
                if (el.getAttribute('src') !== block.value) el.setAttribute('src', block.value);
            } else if (el.textContent !== block.value) {
                el.textContent = block.value;
            }
            el.dataset.cmsChanged = '1';
        });
    }

    function scanAndApply() {
        assignKeys();
        applySavedBlocks();
        document.querySelectorAll('[data-cms-key]').forEach(el => {
            el.classList.toggle('cms-editable-block', editMode);
        });
    }

    function scheduleScan() {
        clearTimeout(scanTimer);
        scanTimer = setTimeout(scanAndApply, 120);
    }

    function addToolbar() {
        if (!isStaff || document.getElementById('cmsEditToolbar')) return;
        const toolbar = document.createElement('div');
        toolbar.id = 'cmsEditToolbar';
        toolbar.className = 'cms-toolbar cms-editor-ui';
        toolbar.innerHTML = `
            <button type="button" id="cmsEditToggle">Редактировать сайт</button>
            <span id="cmsEditHint">Кликните по тексту или фото</span>
        `;
        document.body.appendChild(toolbar);

        document.getElementById('cmsEditToggle').addEventListener('click', () => {
            editMode = !editMode;
            document.body.classList.toggle('cms-edit-mode', editMode);
            document.getElementById('cmsEditToggle').textContent = editMode ? 'Завершить редактирование' : 'Редактировать сайт';
            document.getElementById('cmsEditHint').style.display = editMode ? 'inline-flex' : 'none';
            scanAndApply();
        });
    }

    function closeEditorModal() {
        document.getElementById('cmsEditorModal')?.remove();
        document.body.classList.remove('cms-modal-open');
    }

    function createModal(title, bodyHtml) {
        closeEditorModal();
        const modal = document.createElement('div');
        modal.id = 'cmsEditorModal';
        modal.className = 'cms-modal cms-editor-ui';
        modal.innerHTML = `
            <div class="cms-modal-card">
                <button type="button" class="cms-modal-close" aria-label="Закрыть">×</button>
                <h3>${esc(title)}</h3>
                ${bodyHtml}
            </div>
        `;
        document.body.appendChild(modal);
        document.body.classList.add('cms-modal-open');
        modal.querySelector('.cms-modal-close').addEventListener('click', closeEditorModal);
        modal.addEventListener('click', (event) => {
            if (event.target === modal) closeEditorModal();
        });
        return modal;
    }

    async function saveBlock(el, value) {
        const payload = {
            page: getPageKey(),
            block_key: el.dataset.cmsKey,
            block_type: el.dataset.cmsType,
            value,
            label: el.dataset.cmsLabel || ''
        };
        const data = await api('/api/admin/content', {
            method: 'POST',
            body: JSON.stringify(payload)
        });
        savedBlocks[el.dataset.cmsKey] = {
            block_key: el.dataset.cmsKey,
            block_type: el.dataset.cmsType,
            value: data.value
        };
        if (el.dataset.cmsType === 'image') {
            el.setAttribute('src', data.value);
        } else {
            el.textContent = data.value;
        }
        el.dataset.cmsChanged = '1';
    }

    async function resetBlock(el) {
        await api(`/api/admin/content/${encodeURIComponent(getPageKey())}/${encodeURIComponent(el.dataset.cmsKey)}`, { method: 'DELETE' });
        delete savedBlocks[el.dataset.cmsKey];
        if (el.dataset.cmsType === 'image') {
            el.setAttribute('src', el.dataset.cmsOriginal || '');
        } else {
            el.textContent = el.dataset.cmsOriginal || '';
        }
        delete el.dataset.cmsChanged;
    }

    function editText(el) {
        const modal = createModal('Редактирование текста', `
            <form id="cmsTextForm">
                <label class="cms-field">
                    <span>Текст блока</span>
                    <textarea id="cmsTextValue" rows="8">${esc(el.textContent)}</textarea>
                </label>
                <div class="cms-actions">
                    <button type="submit" class="cms-primary">Сохранить</button>
                    <button type="button" id="cmsResetBlock" class="cms-secondary">Сбросить</button>
                    <button type="button" id="cmsCancel" class="cms-secondary">Отмена</button>
                </div>
                <p id="cmsEditorMessage"></p>
            </form>
        `);

        modal.querySelector('#cmsCancel').addEventListener('click', closeEditorModal);
        modal.querySelector('#cmsResetBlock').addEventListener('click', async () => {
            try {
                await resetBlock(el);
                closeEditorModal();
            } catch (error) {
                modal.querySelector('#cmsEditorMessage').textContent = error.message;
            }
        });
        modal.querySelector('#cmsTextForm').addEventListener('submit', async (event) => {
            event.preventDefault();
            const msg = modal.querySelector('#cmsEditorMessage');
            try {
                await saveBlock(el, modal.querySelector('#cmsTextValue').value.trim());
                closeEditorModal();
            } catch (error) {
                msg.textContent = error.message;
            }
        });
    }

    function readFileAsBase64(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
            reader.readAsDataURL(file);
        });
    }

    async function uploadImage(file) {
        const data = await readFileAsBase64(file);
        const response = await api('/api/uploads', {
            method: 'POST',
            body: JSON.stringify({
                filename: file.name,
                content_type: file.type || 'image/jpeg',
                data
            })
        });
        return response.url;
    }

    function editImage(el) {
        const modal = createModal('Редактирование фото', `
            <form id="cmsImageForm">
                <label class="cms-field">
                    <span>Загрузить новое фото</span>
                    <input id="cmsImageFile" type="file" accept="image/png,image/jpeg,image/webp">
                </label>
                <label class="cms-field">
                    <span>Или вставить ссылку на фото</span>
                    <input id="cmsImageUrl" type="text" value="${esc(el.getAttribute('src') || '')}">
                </label>
                <div class="cms-image-preview"><img src="${esc(el.getAttribute('src') || '')}" alt=""></div>
                <div class="cms-actions">
                    <button type="submit" class="cms-primary">Сохранить</button>
                    <button type="button" id="cmsResetBlock" class="cms-secondary">Сбросить</button>
                    <button type="button" id="cmsCancel" class="cms-secondary">Отмена</button>
                </div>
                <p id="cmsEditorMessage"></p>
            </form>
        `);

        const fileInput = modal.querySelector('#cmsImageFile');
        const urlInput = modal.querySelector('#cmsImageUrl');
        const preview = modal.querySelector('.cms-image-preview img');
        urlInput.addEventListener('input', () => { preview.src = urlInput.value; });
        fileInput.addEventListener('change', () => {
            const file = fileInput.files?.[0];
            if (file) preview.src = URL.createObjectURL(file);
        });
        modal.querySelector('#cmsCancel').addEventListener('click', closeEditorModal);
        modal.querySelector('#cmsResetBlock').addEventListener('click', async () => {
            try {
                await resetBlock(el);
                closeEditorModal();
            } catch (error) {
                modal.querySelector('#cmsEditorMessage').textContent = error.message;
            }
        });
        modal.querySelector('#cmsImageForm').addEventListener('submit', async (event) => {
            event.preventDefault();
            const msg = modal.querySelector('#cmsEditorMessage');
            try {
                const file = fileInput.files?.[0];
                const value = file ? await uploadImage(file) : urlInput.value.trim();
                if (!value) throw new Error('Добавьте фото или ссылку');
                await saveBlock(el, value);
                closeEditorModal();
            } catch (error) {
                msg.textContent = error.message;
            }
        });
    }

    function bindEditorClicks() {
        document.addEventListener('click', (event) => {
            if (!editMode || !isStaff) return;
            const target = event.target.closest('[data-cms-key]');
            if (!target || target.closest('.cms-editor-ui')) return;
            event.preventDefault();
            event.stopPropagation();
            target.dataset.cmsType === 'image' ? editImage(target) : editText(target);
        }, true);
    }

    async function initContentEditor() {
        await checkStaff();
        await loadSavedBlocks();
        scanAndApply();
        if (isStaff) {
            addToolbar();
            bindEditorClicks();
            const main = document.querySelector('main');
            if (main && 'MutationObserver' in window) {
                const observer = new MutationObserver(scheduleScan);
                observer.observe(main, { childList: true, subtree: true });
            }
            setTimeout(scanAndApply, 600);
            setTimeout(scanAndApply, 1500);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initContentEditor);
    } else {
        initContentEditor();
    }
})();
