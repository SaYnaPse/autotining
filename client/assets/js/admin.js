// Универсальная функция для запросов к REST API.
// Все страницы используют JSON и получают единый формат ответа { success, ... }.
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

// Глобальное состояние рабочей панели: после загрузки данные хранятся здесь,
// а затем перерисовываются нужные вкладки.
const state = { services: [], cars: [], gallery: [], reviews: [], users: [], appointments: [], orders: [], logs: [] };
let currentAdmin = null;
function isAdmin() { return currentAdmin && currentAdmin.role === 'admin'; }
function isModerator() { return currentAdmin && currentAdmin.role === 'moderator'; }
const appointmentStatusMap = { new: 'Новая заявка', pending: 'Ожидание', accepted: 'Принята в работу', confirmed: 'Подтверждено', agreement: 'Согласование деталей', in_work: 'Выполняется', waiting_payment: 'Ожидает оплаты', completed: 'Завершено', cancelled: 'Отменено' };
const transportStatusMap = { processing: 'Новая заявка', approved: 'Согласована', pickup_scheduled: 'Детали подтверждены', in_transit: 'В работе', delivered: 'Готово к выдаче', cancelled: 'Отменена' };
const actionMap = { create: 'Создание', update: 'Изменение', delete: 'Удаление', password_reset: 'Сброс пароля', password_change: 'Смена пароля' };

// Описание CRUD-сущностей. Чтобы добавить новое поле в форму,
// достаточно добавить его в нужный массив fields.
const entityConfigs = {
    services: {
        title: 'услугу', endpoint: '/api/services', listKey: 'services', container: 'servicesList',
        fields: [
            { name: 'title', label: 'Название', type: 'text', required: true },
            { name: 'category', label: 'Категория', type: 'text' },
            { name: 'price', label: 'Цена', type: 'number' },
            { name: 'duration', label: 'Срок, дней', type: 'number' },
            { name: 'description', label: 'Описание', type: 'textarea' }
        ]
    },
    cars: {
        title: 'автомобиль', endpoint: '/api/cars', listKey: 'cars', container: 'carsList',
        fields: [
            { name: 'make', label: 'Марка', type: 'text', required: true },
            { name: 'model', label: 'Модель', type: 'text', required: true },
            { name: 'year_from', label: 'Год', type: 'number' },
            { name: 'body_type', label: 'Кузов', type: 'text' },
            { name: 'engine', label: 'Двигатель', type: 'text' },
            { name: 'horsepower', label: 'Мощность', type: 'number' },
            { name: 'transmission', label: 'КПП', type: 'text' },
            { name: 'drive', label: 'Привод', type: 'text' },
            { name: 'price_from', label: 'Цена от', type: 'number' },
            { name: 'image_url', label: 'URL фото', type: 'text', placeholder: 'Можно оставить пустым для автозагрузки' },
            { name: 'description', label: 'Описание', type: 'textarea' }
        ]
    },
    gallery: {
        title: 'запись галереи', endpoint: '/api/gallery', listKey: 'gallery', container: 'galleryList',
        fields: [
            { name: 'title', label: 'Название', type: 'text', required: true },
            { name: 'category', label: 'Категория', type: 'text' },
            { name: 'image_url', label: 'Основное фото', type: 'text' },
            { name: 'before_image', label: 'Фото до', type: 'text' },
            { name: 'after_image', label: 'Фото после', type: 'text' },
            { name: 'description', label: 'Описание', type: 'textarea' }
        ]
    },
    reviews: {
        title: 'отзыв', endpoint: '/api/reviews', listKey: 'reviews', container: 'reviewsList',
        fields: [
            { name: 'user_id', label: 'ID пользователя', type: 'number' },
            { name: 'appointment_id', label: 'ID заявки', type: 'number' },
            { name: 'rating', label: 'Оценка 1-5', type: 'number' },
            { name: 'comment', label: 'Комментарий', type: 'textarea' },
            { name: 'approved', label: 'Опубликован (1/0)', type: 'number' }
        ]
    }
};

function qs(id) { return document.getElementById(id); }
function formatDate(value) { return value ? new Date(value).toLocaleString('ru-RU') : '—'; }
function openModal(id) { qs(id).style.display = 'block'; document.body.style.overflow = 'hidden'; }
function closeModal(id) { qs(id).style.display = 'none'; document.body.style.overflow = 'auto'; }
function esc(value) { return String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m])); }
function showAdminNotice(text) {
    let notice = document.getElementById('adminNotice');
    if (!notice) {
        notice = document.createElement('div');
        notice.id = 'adminNotice';
        notice.className = 'admin-notice';
        document.body.appendChild(notice);
    }
    notice.textContent = text;
    notice.classList.add('visible');
    setTimeout(() => notice.classList.remove('visible'), 2600);
}

// Проверяем, что пользователь вошёл как администратор или модератор.
// Гость или обычный пользователь перенаправляется на страницу входа.
async function ensureAdmin() {
    const { user } = await api('/api/auth/current');
    if (!user || !['admin', 'moderator'].includes(user.role)) {
        window.location.href = '/auth.html';
        return false;
    }
    currentAdmin = user;
    qs('adminName').textContent = `${user.name} · ${user.role === 'admin' ? 'Администратор' : 'Модератор'}`;
    applyRoleVisibility();
    return true;
}


function applyRoleVisibility() {
    const adminOnlySections = ['users', 'logs'];
    adminOnlySections.forEach(section => {
        const link = document.querySelector(`[data-section="${section}"]`);
        const block = qs(`${section}-section`);
        if (link) link.style.display = isAdmin() ? '' : 'none';
        if (block) block.style.display = isAdmin() ? '' : 'none';
    });
    if (!isAdmin()) {
        const heroText = document.querySelector('.admin-hero-copy p');
        if (heroText) heroText.textContent = 'Режим модератора: можно редактировать контент сайта, услуги, галерею и статусы заявок. Пользователи, журнал и удаление доступны только администратору.';
    }
}

function bindNav() {
    document.querySelectorAll('[data-section]').forEach(link => {
        link.addEventListener('click', (event) => {
            event.preventDefault();
            document.querySelectorAll('.admin-section').forEach(el => el.classList.remove('active'));
            document.querySelectorAll('[data-section]').forEach(el => el.classList.remove('active'));
            link.classList.add('active');
            qs(`${link.dataset.section}-section`).classList.add('active');
        });
    });
}

// Загружает все таблицы, которые администратор может редактировать через сайт.
async function loadAll() {
    const baseRequests = await Promise.all([
        api('/api/services'), api('/api/cars'), api('/api/gallery'), api('/api/reviews'),
        api('/api/appointments/all'), api('/api/transport-orders/all')
    ]);
    const [services, cars, gallery, reviews, appointments, orders] = baseRequests;
    state.services = services.services || [];
    state.cars = cars.cars || [];
    state.gallery = gallery.gallery || [];
    state.reviews = reviews.reviews || [];
    state.appointments = appointments.appointments || [];
    state.orders = orders.orders || [];

    if (isAdmin()) {
        const [users, logs] = await Promise.all([api('/api/admin/users'), api('/api/admin/audit-log')]);
        state.users = users.users || [];
        state.logs = logs.logs || [];
    } else {
        state.users = [];
        state.logs = [];
    }

    fillStatusFilters();
    renderAppointments();
    renderOrders();
    if (isAdmin()) renderUsers();
    renderEntity('services');
    renderEntity('cars');
    renderEntity('gallery');
    renderEntity('reviews');
    if (isAdmin()) renderLogs();
    updateStats();
}

function updateStats() {
    qs('statAppointments').textContent = state.appointments.length;
    qs('statOrders').textContent = state.orders.length;
    qs('statUsers').textContent = isAdmin() ? state.users.length : '—';
    qs('statServices').textContent = state.services.length;
    if (qs('statActiveOrders')) qs('statActiveOrders').textContent = state.orders.filter(o => !['delivered','cancelled'].includes(o.status)).length;
    if (qs('statCompleted')) qs('statCompleted').textContent = state.appointments.filter(a => a.status === 'completed').length + state.orders.filter(o => o.status === 'delivered').length;
}

function fillStatusFilters() {
    const appointmentSelect = qs('appointmentStatusFilter');
    const orderSelect = qs('orderStatusFilter');
    if (appointmentSelect && appointmentSelect.options.length <= 1) {
        appointmentSelect.innerHTML += '<option value="service">Только услуги</option><option value="project">Только индивидуальные заявки</option>';
        appointmentSelect.innerHTML += Object.entries(appointmentStatusMap).map(([v,l]) => `<option value="appointment:${v}">Услуги: ${l}</option>`).join('');
        appointmentSelect.innerHTML += Object.entries(transportStatusMap).map(([v,l]) => `<option value="order:${v}">Проекты: ${l}</option>`).join('');
    }
    if (orderSelect && orderSelect.options.length <= 1) orderSelect.innerHTML += Object.entries(transportStatusMap).map(([v,l]) => `<option value="${v}">${l}</option>`).join('');
}

function getCombinedRequests() {
    const serviceRequests = state.appointments.map(item => ({ ...item, requestType: 'service' }));
    const projectRequests = state.orders.map(item => ({ ...item, requestType: 'project' }));
    return [...serviceRequests, ...projectRequests].sort((a, b) => {
        const aDate = new Date(a.created_at || 0).getTime() || Number(a.id || 0);
        const bDate = new Date(b.created_at || 0).getTime() || Number(b.id || 0);
        return bDate - aDate;
    });
}

function renderRequestCard(item) {
    if (item.requestType === 'project') {
        return `
        <div class="appointment-card request-card request-card-project">
            <div class="appointment-header">
                <div class="appointment-info">
                    <span class="request-type-badge">Индивидуальная заявка</span>
                    <h3>${esc(item.transport_type || 'Индивидуальная заявка')}</h3>
                    <div class="appointment-meta">
                        <span>Клиент: ${esc(item.customer_name || item.user_name || '—')}</span>
                        <span>Телефон: ${esc(item.customer_phone || item.user_phone || '—')}</span>
                        <span>Авто: ${esc([item.make, item.model].filter(Boolean).join(' ') || item.vehicle_type || '—')}</span>
                        <span>Бюджет: ${item.budget ? Number(item.budget).toLocaleString('ru-RU') + ' ₽' : '—'}</span>
                    </div>
                </div>
                <span class="status-badge status-${item.status}">${transportStatusMap[item.status] || item.status}</span>
            </div>
            ${item.photo_url ? `<a href="${esc(item.photo_url)}" target="_blank"><img class="admin-thumb" src="${esc(item.photo_url)}" alt="Фото автомобиля"></a>` : ''}
            <p><strong>Задача:</strong> ${esc(item.route || `${item.pickup_city || ''} → ${item.delivery_city || ''}`)}</p>
            ${item.notes ? `<p>${esc(item.notes)}</p>` : ''}
            <div class="appointment-meta"><span>Дата визита: ${esc(item.preferred_date || '—')}</span><span>Срок: ${esc(item.delivery_deadline || '—')}</span><span>Создано: ${formatDate(item.created_at)}</span></div>
            <div class="appointment-actions">
                <button class="btn btn-sm edit-order" data-id="${item.id}">Редактировать</button>
                ${isAdmin() ? `<button class="btn btn-outline btn-sm delete-order" data-id="${item.id}">Удалить</button>` : ''}
            </div>
        </div>`;
    }
    return `
        <div class="appointment-card request-card request-card-service">
            <div class="appointment-header">
                <div class="appointment-info">
                    <span class="request-type-badge">Заявка на услугу</span>
                    <h3>${esc(item.service_title || 'Услуга')}</h3>
                    <div class="appointment-meta">
                        <span>Клиент: ${esc(item.user_name || '—')}</span>
                        <span>Email: ${esc(item.email || '—')}</span>
                        <span>Телефон: ${esc(item.phone || '—')}</span>
                        <span>Авто: ${esc(item.car_model || '—')} ${esc(item.car_year || '')}</span>
                    </div>
                </div>
                <span class="status-badge status-${item.status}">${appointmentStatusMap[item.status] || item.status}</span>
            </div>
            ${item.photo_url ? `<a href="${esc(item.photo_url)}" target="_blank"><img class="admin-thumb" src="${esc(item.photo_url)}" alt="Фото автомобиля"></a>` : ''}
            <p>${esc(item.description || '')}</p>
            <div class="appointment-meta"><span>Дата визита: ${formatDate(item.appointment_date)}</span><span>Создано: ${formatDate(item.created_at)}</span></div>
            <div class="appointment-actions">
                <button class="btn btn-sm edit-appointment" data-id="${item.id}">Редактировать</button>
                ${isAdmin() ? `<button class="btn btn-outline btn-sm delete-appointment" data-id="${item.id}">Удалить</button>` : ''}
            </div>
        </div>`;
}

function bindRequestButtons() {
    document.querySelectorAll('.edit-appointment').forEach(btn => btn.addEventListener('click', () => editAppointment(state.appointments.find(x => Number(x.id)===Number(btn.dataset.id)))));
    if (isAdmin()) document.querySelectorAll('.delete-appointment').forEach(btn => btn.addEventListener('click', () => deleteAppointment(Number(btn.dataset.id))));
    document.querySelectorAll('.edit-order').forEach(btn => btn.addEventListener('click', () => editOrder(state.orders.find(x => Number(x.id)===Number(btn.dataset.id)))));
    if (isAdmin()) document.querySelectorAll('.delete-order').forEach(btn => btn.addEventListener('click', () => deleteOrder(Number(btn.dataset.id))));
}

// Журнал действий: показывает, кто и что изменил, чтобы все действия были видны в админке.
function renderLogs() {
    const box = qs('logsList');
    if (!box) return;
    box.innerHTML = state.logs.map(log => `
        <div class="log-card">
            <div class="log-main">
                <span class="log-action">${actionMap[log.action] || esc(log.action)}</span>
                <h3>${esc(log.entity)} ${log.entity_id ? '#' + esc(log.entity_id) : ''}</h3>
                <p>${esc(log.details || 'Действие без дополнительного описания')}</p>
            </div>
            <div class="log-side">
                <span>${esc(log.user_name || 'Система')}</span>
                <span>${formatDate(log.created_at)}</span>
            </div>
        </div>
    `).join('') || '<p>Действий пока нет.</p>';
}

// Вывод всех входящих обращений. В этом разделе отображаются не только записи на конкретные услуги,
// но и заявки с формы «Индивидуальная заявка», чтобы администратор видел все новые обращения в одной вкладке.
function renderAppointments() {
    const query = (qs('appointmentSearch')?.value || '').toLowerCase();
    const filter = qs('appointmentStatusFilter')?.value || '';
    const list = getCombinedRequests().filter(item => {
        const haystack = item.requestType === 'project'
            ? `${item.user_name || ''} ${item.customer_name || ''} ${item.customer_phone || ''} ${item.user_phone || ''} ${item.make || ''} ${item.model || ''} ${item.vehicle_type || ''} ${item.transport_type || ''} ${item.route || ''} ${item.notes || ''}`.toLowerCase()
            : `${item.user_name || ''} ${item.email || ''} ${item.phone || ''} ${item.car_model || ''} ${item.service_title || ''} ${item.description || ''}`.toLowerCase();
        let matchesFilter = true;
        if (filter === 'service') matchesFilter = item.requestType === 'service';
        else if (filter === 'project') matchesFilter = item.requestType === 'project';
        else if (filter.startsWith('appointment:')) matchesFilter = item.requestType === 'service' && item.status === filter.replace('appointment:', '');
        else if (filter.startsWith('order:')) matchesFilter = item.requestType === 'project' && item.status === filter.replace('order:', '');
        return (!query || haystack.includes(query)) && matchesFilter;
    });
    const box = qs('appointmentsList');
    if (!box) return;
    box.innerHTML = list.map(renderRequestCard).join('') || '<p>Заявок пока нет. После отправки формы «Оставить заявку» обращение появится здесь автоматически.</p>';
    bindRequestButtons();
}

// Вывод заявок на индивидуальные заявки с текущим статусом выполнения.
function renderOrders() {
    const query = (qs('orderSearch')?.value || '').toLowerCase();
    const status = qs('orderStatusFilter')?.value || '';
    const list = state.orders.filter(item => {
        const haystack = `${item.user_name || ''} ${item.customer_name || ''} ${item.customer_phone || ''} ${item.make || ''} ${item.model || ''} ${item.route || ''} ${item.transport_type || ''}`.toLowerCase();
        return (!query || haystack.includes(query)) && (!status || item.status === status);
    });
    qs('transportList').innerHTML = list.map(item => `
        <div class="appointment-card">
            <div class="appointment-header">
                <div class="appointment-info">
                    <h3>${esc(item.make ? `${item.make} ${item.model}` : item.vehicle_type)}</h3>
                    <div class="appointment-meta">
                        <span>Клиент: ${esc(item.user_name || item.customer_name)}</span>
                        <span>Телефон: ${esc(item.customer_phone || item.user_phone || '—')}</span>
                        <span>Пожелания клиента: ${esc(item.route)}</span>
                        <span>Категория тюнинга: ${esc(item.transport_type)}</span>
                    </div>
                </div>
                <span class="status-badge">${transportStatusMap[item.status] || item.status}</span>
            </div>
            ${item.photo_url ? `<a href="${esc(item.photo_url)}" target="_blank"><img class="admin-thumb" src="${esc(item.photo_url)}" alt="Фото автомобиля"></a>` : ''}
            <p>${esc(item.notes || '')}</p>
            <div class="appointment-meta">
                <span>Срок готовности: ${esc(item.delivery_deadline || '—')}</span>
                <span>Гарантийные документы: ${item.insurance_required ? 'Да' : 'Нет'}</span>
                <span>Трек: ${esc(item.tracking_comment || 'Без комментария')}</span>
            </div>
            <div class="appointment-actions">
                <button class="btn btn-sm edit-order" data-id="${item.id}">Редактировать</button>
                ${isAdmin() ? `<button class="btn btn-outline btn-sm delete-order" data-id="${item.id}">Удалить</button>` : ''}
            </div>
        </div>
    `).join('') || '<p>Заявок на индивидуальные заявки нет.</p>';
    document.querySelectorAll('.edit-order').forEach(btn => btn.addEventListener('click', () => editOrder(state.orders.find(x => Number(x.id)===Number(btn.dataset.id)))));
    if (isAdmin()) document.querySelectorAll('.delete-order').forEach(btn => btn.addEventListener('click', () => deleteOrder(Number(btn.dataset.id))));
}

// Вывод пользователей: администратор может менять тип доступа, удалять и сбрасывать пароль.
function renderUsers() {
    if (!isAdmin()) return;
    qs('usersList').innerHTML = state.users.map(user => `
        <div class="user-card">
            <div class="user-header">
                <div class="user-info">
                    <h3>${esc(user.name)}</h3>
                    <div class="user-meta">
                        <span>Email: ${esc(user.email)}</span>
                        <span>Телефон: ${esc(user.phone || '—')}</span>
                        <span>Регистрация: ${formatDate(user.created_at)}</span>
                    </div>
                </div>
                <div class="user-role ${user.role}">${user.role}</div>
            </div>
            <div class="appointment-actions">
                <button class="btn btn-sm edit-user" data-id="${user.id}">Редактировать</button>
                <button class="btn btn-sm reset-user-password" data-id="${user.id}">Сбросить пароль</button>
                <button class="btn btn-outline btn-sm delete-user" data-id="${user.id}">Удалить</button>
            </div>
        </div>
    `).join('') || '<p>Пользователей нет.</p>';
    document.querySelectorAll('.edit-user').forEach(btn => btn.addEventListener('click', () => editUser(state.users.find(x => Number(x.id)===Number(btn.dataset.id)))));
    document.querySelectorAll('.reset-user-password').forEach(btn => btn.addEventListener('click', () => openPasswordReset(Number(btn.dataset.id))));
    document.querySelectorAll('.delete-user').forEach(btn => btn.addEventListener('click', () => deleteUser(Number(btn.dataset.id))));
}

function renderEntity(entity) {
    const cfg = entityConfigs[entity];
    qs(cfg.container).innerHTML = state[cfg.listKey].map(item => `
        <div class="service-card">
            <div class="service-header">
                <div class="service-info">
                    <h3>${esc(item.title || `${item.make || ''} ${item.model || ''}`.trim() || `Запись #${item.id}`)}</h3>
                    <div class="service-meta">
                        ${entity === 'services' ? `<span>${esc(item.category || 'Без категории')}</span><span>${Number(item.price || 0).toLocaleString('ru-RU')} ₽</span><span>${item.duration || 1} дн.</span>` : ''}
                        ${entity === 'cars' ? `<span>${esc(item.make)} ${esc(item.model)}</span><span>${esc(item.year_from || '—')}</span><span>${Number(item.price_from || 0).toLocaleString('ru-RU')} ₽</span>` : ''}
                        ${entity === 'gallery' ? `<span>${esc(item.category || '—')}</span>` : ''}
                        ${entity === 'reviews' ? `<span>Оценка: ${esc(item.rating || '—')}</span><span>Пользователь: ${esc(item.user_name || item.user_id || '—')}</span>` : ''}
                    </div>
                </div>
                <div class="service-price">#${item.id}</div>
            </div>
            ${item.image_url ? `<img class="admin-thumb" src="${esc(item.image_url)}" alt="">` : ''}
            <p>${esc(item.description || item.comment || '')}</p>
            <div class="appointment-actions">
                <button class="btn btn-sm edit-entity" data-entity="${entity}" data-id="${item.id}">Редактировать</button>
                ${isAdmin() ? `<button class="btn btn-outline btn-sm delete-entity" data-entity="${entity}" data-id="${item.id}">Удалить</button>` : ''}
            </div>
        </div>
    `).join('') || '<p>Записей нет.</p>';
    qs(cfg.container).querySelectorAll('.edit-entity').forEach(btn => btn.addEventListener('click', () => openEntityModal(entity, state[cfg.listKey].find(x => Number(x.id)===Number(btn.dataset.id)))));
    if (isAdmin()) qs(cfg.container).querySelectorAll('.delete-entity').forEach(btn => btn.addEventListener('click', () => deleteEntity(entity, Number(btn.dataset.id))));
}

function buildFormField(field, value = '') {
    const safeValue = field.type === 'textarea' ? esc(value) : esc(value);
    if (field.type === 'textarea') {
        return `<div class="form-group"><label>${field.label}</label><textarea name="${field.name}" rows="4" ${field.required ? 'required' : ''}>${safeValue}</textarea></div>`;
    }
    return `<div class="form-group"><label>${field.label}</label><input name="${field.name}" type="${field.type}" value="${safeValue}" placeholder="${field.placeholder || ''}" ${field.required ? 'required' : ''}></div>`;
}

// Открывает универсальное модальное окно создания/редактирования услуги, авто, галереи или отзыва.
function openEntityModal(entity, item = null) {
    const cfg = entityConfigs[entity];
    qs('entityModalTitle').textContent = item ? `Редактировать ${cfg.title}` : `Добавить ${cfg.title}`;
    qs('entityForm').dataset.entity = entity;
    qs('entityForm').dataset.id = item?.id || '';
    qs('entityForm').innerHTML = cfg.fields.map(field => buildFormField(field, item?.[field.name] ?? '')).join('') + '<button class="btn" type="submit">Сохранить</button>';
    openModal('entityModal');
}

// Отдельная форма для пользователей, потому что у них есть тип доступа и пароль.
function editUser(user = null) {
    qs('entityModalTitle').textContent = user ? 'Редактировать пользователя' : 'Добавить пользователя';
    qs('entityForm').dataset.entity = 'users';
    qs('entityForm').dataset.id = user?.id || '';
    qs('entityForm').innerHTML = `
        <div class="form-group"><label>Имя</label><input name="name" value="${esc(user?.name || '')}" required></div>
        <div class="form-group"><label>Email</label><input name="email" type="email" value="${esc(user?.email || '')}" required></div>
        <div class="form-group"><label>Телефон</label><input name="phone" value="${esc(user?.phone || '')}"></div>
        <div class="form-group"><label>Роль</label>
            <select name="role">
                <option value="user" ${user?.role === 'user' ? 'selected' : ''}>user</option>
                <option value="moderator" ${user?.role === 'moderator' ? 'selected' : ''}>moderator</option>
                <option value="admin" ${user?.role === 'admin' ? 'selected' : ''}>admin</option>
            </select>
        </div>
        ${user ? '' : '<div class="form-group"><label>Пароль</label><input name="password" type="text" minlength="6" value="TempPass123"></div>'}
        <button class="btn" type="submit">Сохранить</button>
    `;
    openModal('entityModal');
}

function editAppointment(item) {
    qs('entityModalTitle').textContent = 'Редактировать заявку на услугу';
    qs('entityForm').dataset.entity = 'appointment';
    qs('entityForm').dataset.id = item.id;
    qs('entityForm').innerHTML = `
        <div class="form-group"><label>Услуга</label><select name="service_id">${state.services.map(service => `<option value="${service.id}" ${Number(item.service_id) === Number(service.id) ? 'selected' : ''}>${esc(service.title)}</option>`).join('')}</select></div>
        <div class="form-group"><label>Автомобиль</label><input name="car_model" value="${esc(item.car_model || '')}" required></div>
        <div class="form-group"><label>Год</label><input name="car_year" type="number" value="${esc(item.car_year || '')}"></div>
        <div class="form-group"><label>Дата визита</label><input name="appointment_date" value="${esc(item.appointment_date || '')}"></div>
        <div class="form-group"><label>Статус</label>
            <select name="status">${Object.entries(appointmentStatusMap).map(([value, label]) => `<option value="${value}" ${item.status === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
        </div>
        <div class="form-group"><label>Фото URL</label><input name="photo_url" value="${esc(item.photo_url || '')}"></div>
        <div class="form-group"><label>Комментарий</label><textarea name="description" rows="4">${esc(item.description || '')}</textarea></div>
        <button class="btn" type="submit">Сохранить</button>
    `;
    openModal('entityModal');
}

function editOrder(item) {
    qs('entityModalTitle').textContent = 'Редактировать индивидуальная заявка';
    qs('entityForm').dataset.entity = 'order';
    qs('entityForm').dataset.id = item.id;
    qs('entityForm').innerHTML = `
        <div class="form-group"><label>ID автомобиля</label><input name="car_id" type="number" value="${esc(item.car_id || '')}"></div>
        <div class="form-group"><label>Имя клиента</label><input name="customer_name" value="${esc(item.customer_name || '')}" required></div>
        <div class="form-group"><label>Телефон</label><input name="customer_phone" value="${esc(item.customer_phone || '')}"></div>
        <div class="form-group"><label>Текущая конфигурация</label><input name="pickup_city" value="${esc(item.pickup_city || '')}" required></div>
        <div class="form-group"><label>Желаемый результат</label><input name="delivery_city" value="${esc(item.delivery_city || '')}" required></div>
        <div class="form-group"><label>Пожелания клиента</label><input name="route" value="${esc(item.route || '')}" required></div>
        <div class="form-group"><label>Тип автомобиля</label><input name="vehicle_type" value="${esc(item.vehicle_type || '')}" required></div>
        <div class="form-group"><label>Категория тюнинга</label><input name="transport_type" value="${esc(item.transport_type || '')}" required></div>
        <div class="form-group"><label>Срок готовности</label><input name="delivery_deadline" value="${esc(item.delivery_deadline || '')}"></div>
        <div class="form-group"><label>Желаемая дата визита</label><input name="preferred_date" value="${esc(item.preferred_date || '')}"></div>
        <div class="form-group"><label>Бюджет</label><input name="budget" type="number" value="${esc(item.budget || '')}"></div>
        <div class="form-group"><label>Статус</label>
            <select name="status">${Object.entries(transportStatusMap).map(([value, label]) => `<option value="${value}" ${item.status === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
        </div>
        <div class="form-group"><label>Гарантийные документы</label><select name="insurance_required"><option value="0" ${!item.insurance_required ? 'selected' : ''}>Нет</option><option value="1" ${item.insurance_required ? 'selected' : ''}>Да</option></select></div>
        <div class="form-group"><label>Фото URL</label><input name="photo_url" value="${esc(item.photo_url || '')}"></div>
        <div class="form-group"><label>Комментарий по статусу</label><textarea name="tracking_comment" rows="3">${esc(item.tracking_comment || '')}</textarea></div>
        <div class="form-group"><label>Примечание</label><textarea name="notes" rows="4">${esc(item.notes || '')}</textarea></div>
        <button class="btn" type="submit">Сохранить</button>
    `;
    openModal('entityModal');
}

function serializeForm(form) {
    const data = Object.fromEntries(new FormData(form).entries());
    return data;
}

// Сохраняет форму: выбирает нужный endpoint в зависимости от entity.
async function handleEntitySubmit(event) {
    event.preventDefault();
    const form = event.target;
    const entity = form.dataset.entity;
    const id = form.dataset.id;
    const payload = serializeForm(form);
    const submitBtn = form.querySelector('button[type="submit"]');
    const oldText = submitBtn?.textContent || 'Сохранить';

    try {
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Сохраняю...'; }

        if (entity === 'users') {
            if (!isAdmin()) throw new Error('Пользователей может изменять только администратор');
            await api(id ? `/api/admin/users/${id}` : '/api/admin/users', { method: id ? 'PUT' : 'POST', body: JSON.stringify(payload) });
        } else if (entity === 'appointment') {
            await api(`/api/appointments/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        } else if (entity === 'order') {
            payload.insurance_required = String(payload.insurance_required) === '1';
            await api(`/api/transport-orders/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        } else {
            const cfg = entityConfigs[entity];
            await api(id ? `${cfg.endpoint}/${id}` : cfg.endpoint, { method: id ? 'PUT' : 'POST', body: JSON.stringify(payload) });
        }

        closeModal('entityModal');
        await loadAll();
        showAdminNotice('Изменения сохранены и уже отображаются на сайте.');
    } catch (error) {
        alert(error.message || 'Не удалось сохранить изменения');
    } finally {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
    }
}

async function deleteEntity(entity, id) {
    if (!isAdmin()) return alert('Удаление доступно только администратору');
    if (!confirm('Удалить запись?')) return;
    await api(`${entityConfigs[entity].endpoint}/${id}`, { method: 'DELETE' });
    await loadAll();
}
async function deleteAppointment(id) { if (!isAdmin()) return alert('Удаление доступно только администратору'); if (confirm('Удалить заявку?')) { await api(`/api/appointments/${id}`, { method: 'DELETE' }); await loadAll(); } }
async function deleteOrder(id) { if (!isAdmin()) return alert('Удаление доступно только администратору'); if (confirm('Удалить индивидуальная заявка?')) { await api(`/api/transport-orders/${id}`, { method: 'DELETE' }); await loadAll(); } }
async function deleteUser(id) { if (!isAdmin()) return alert('Пользователей может удалять только администратор'); if (confirm('Удалить пользователя?')) { await api(`/api/admin/users/${id}`, { method: 'DELETE' }); await loadAll(); } }

// Окно сброса пароля. Новый пароль сохраняется безопасно.
function openPasswordReset(userId) {
    if (!isAdmin()) return alert('Пароль может сбрасывать только администратор');
    qs('passwordUserId').value = userId;
    qs('newPassword').value = '';
    qs('passwordResetResult').textContent = '';
    openModal('userPasswordModal');
}

async function resetPassword(event) {
    event.preventDefault();
    if (!isAdmin()) return alert('Пароль может сбрасывать только администратор');
    const userId = qs('passwordUserId').value;
    const newPassword = qs('newPassword').value;
    const result = await api(`/api/admin/users/${userId}/reset-password`, { method: 'POST', body: JSON.stringify({ newPassword }) });
    qs('passwordResetResult').textContent = `Новый пароль: ${result.newPassword}`;
    qs('passwordResetResult').style.color = '#8de38d';
}

async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    window.location.href = '/';
}

document.addEventListener('click', (event) => {
    if (event.target.dataset.close) closeModal(event.target.dataset.close);
    if (event.target.classList.contains('modal')) closeModal(event.target.id);
});

// Точка входа рабочей панели: привязываем события и загружаем данные из каталога.
document.addEventListener('DOMContentLoaded', async () => {
    if (!await ensureAdmin()) return;
    bindNav();
    qs('logoutBtn').addEventListener('click', logout);
    qs('entityForm').addEventListener('submit', handleEntitySubmit);
    qs('userPasswordForm')?.addEventListener('submit', resetPassword);
    if (isAdmin()) qs('createUserBtn')?.addEventListener('click', () => editUser());
    qs('createServiceBtn')?.addEventListener('click', () => openEntityModal('services'));
    qs('createCarBtn')?.addEventListener('click', () => openEntityModal('cars'));
    qs('createGalleryBtn')?.addEventListener('click', () => openEntityModal('gallery'));
    qs('createReviewBtn')?.addEventListener('click', () => openEntityModal('reviews'));
    ['appointmentSearch','appointmentStatusFilter'].forEach(id => qs(id)?.addEventListener('input', renderAppointments));
    ['orderSearch','orderStatusFilter'].forEach(id => qs(id)?.addEventListener('input', renderOrders));
    qs('refreshAdminBtn')?.addEventListener('click', async () => { await loadAll(); showAdminNotice('Список заявок обновлён.'); });
    await loadAll();
    setInterval(() => { if (!document.hidden) loadAll().catch(() => {}); }, 15000);
});
