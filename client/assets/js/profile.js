// Универсальный helper для работы с API личного кабинета.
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

// Человекочитаемые подписи статусов заявок на услуги.
const appointmentStatusMap = {
    new: 'Новая заявка',
    pending: 'Ожидание',
    accepted: 'Принята в работу',
    confirmed: 'Подтверждено',
    agreement: 'Согласование деталей',
    in_work: 'Выполняется',
    waiting_payment: 'Ожидает оплаты',
    completed: 'Завершено',
    cancelled: 'Отменено'
};
const appointmentSteps = ['new', 'accepted', 'agreement', 'in_work', 'waiting_payment', 'completed'];

// Человекочитаемые подписи статусов индивидуальных заявок.
const transportSteps = ['processing', 'approved', 'pickup_scheduled', 'in_transit', 'delivered'];
const transportStatusMap = {
    processing: 'Новая заявка',
    approved: 'Согласована',
    pickup_scheduled: 'Детали подтверждены',
    in_transit: 'В работе',
    delivered: 'Готово к выдаче',
    cancelled: 'Отменена'
};

function formatDate(value) {
    return value ? new Date(value).toLocaleString('ru-RU') : '—';
}

function setMessage(id, text, ok = true) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'page-message ' + (ok ? 'success' : 'error');
}

function renderTimeline(current, steps, labels) {
    const currentIndex = steps.indexOf(current);
    if (current === 'cancelled') return '<div class="status-timeline cancelled"><span>Заявка отменена</span></div>';
    return `<div class="status-timeline">${steps.map((step, index) => `
        <div class="timeline-step ${index <= currentIndex ? 'done' : ''}">
            <span></span><small>${labels[step] || step}</small>
        </div>
    `).join('')}</div>`;
}

function renderPhoto(url) {
    return url ? `<a class="appointment-photo" href="${url}" target="_blank"><img src="${url}" alt="Фото автомобиля"><span>Открыть фото</span></a>` : '';
}

// Загружает личные данные пользователя из каталога через API.
async function loadProfile() {
    const { user } = await api('/api/users/profile');
    document.getElementById('userName').textContent = user.name;
    document.getElementById('profileName').value = user.name || '';
    document.getElementById('profileEmail').value = user.email || '';
    document.getElementById('profilePhone').value = user.phone || '';
    document.getElementById('profileRole').textContent = user.role === 'admin' ? 'Сотрудник сервиса' : user.role === 'moderator' ? 'Сотрудник сервиса' : 'Клиент';
    document.getElementById('profileCreated').textContent = formatDate(user.created_at);
}

// Загружает заявки текущего пользователя на обычные услуги.
async function loadAppointments() {
    const { appointments } = await api('/api/appointments/my');
    const container = document.getElementById('userAppointments');
    if (!appointments.length) {
        container.innerHTML = '<div class="no-appointments"><div class="icon">📋</div><h3>Заявок пока нет</h3><p>Оформите запись на услугу на странице услуг.</p></div>';
        return;
    }
    container.innerHTML = appointments.map(item => `
        <div class="user-appointment-card ${item.status}">
            <div class="appointment-header">
                <div class="appointment-service">${item.service_title || 'Услуга без названия'}</div>
                <span class="appointment-status status-${item.status}">${appointmentStatusMap[item.status] || item.status}</span>
            </div>
            <div class="appointment-details">
                <div class="detail-item"><span class="detail-label">Автомобиль</span><span class="detail-value">${item.car_model || '—'} ${item.car_year || ''}</span></div>
                <div class="detail-item"><span class="detail-label">Дата записи</span><span class="detail-value">${formatDate(item.appointment_date)}</span></div>
                <div class="detail-item"><span class="detail-label">Стоимость</span><span class="detail-value">${item.price ? Number(item.price).toLocaleString('ru-RU') + ' ₽' : '—'}</span></div>
                <div class="detail-item"><span class="detail-label">Создано</span><span class="detail-value">${formatDate(item.created_at)}</span></div>
            </div>
            ${renderTimeline(item.status, appointmentSteps, appointmentStatusMap)}
            ${renderPhoto(item.photo_url)}
            ${item.description ? `<div class="appointment-description"><span class="detail-label">Комментарий</span><p>${item.description}</p></div>` : ''}
        </div>
    `).join('');
}

// Загружает заявки текущего пользователя на индивидуальные заявки.
async function loadTransportOrders() {
    const { orders } = await api('/api/transport-orders/my');
    const container = document.getElementById('transportOrders');
    if (!orders.length) {
        container.innerHTML = '<div class="no-appointments"><div class="icon">🛠️</div><h3>Индивидуальных заявок пока нет</h3><p>Оставьте заявку на подбор и установку элементов тюнинга.</p></div>';
        return;
    }
    container.innerHTML = orders.map(item => `
        <div class="user-appointment-card ${item.status}">
            <div class="appointment-header">
                <div class="appointment-service">${item.make ? `${item.make} ${item.model}` : item.vehicle_type}</div>
                <span class="appointment-status transport-status">${transportStatusMap[item.status] || item.status}</span>
            </div>
            <div class="appointment-details">
                <div class="detail-item"><span class="detail-label">Пожелания</span><span class="detail-value">${item.route}</span></div>
                <div class="detail-item"><span class="detail-label">Категория тюнинга</span><span class="detail-value">${item.transport_type}</span></div>
                <div class="detail-item"><span class="detail-label">Срок готовности</span><span class="detail-value">${item.delivery_deadline || '—'}</span></div>
                <div class="detail-item"><span class="detail-label">Бюджет</span><span class="detail-value">${item.budget ? Number(item.budget).toLocaleString('ru-RU') + ' ₽' : '—'}</span></div>
            </div>
            ${renderTimeline(item.status, transportSteps, transportStatusMap)}
            ${renderPhoto(item.photo_url)}
            ${item.tracking_comment ? `<div class="appointment-description"><span class="detail-label">Комментарий специалиста</span><p>${item.tracking_comment}</p></div>` : ''}
        </div>
    `).join('');
}

// Сохраняет изменения профиля без прямого доступа к каталог.
async function saveProfile(event) {
    event.preventDefault();
    try {
        await api('/api/users/profile', {
            method: 'PUT',
            body: JSON.stringify({
                name: document.getElementById('profileName').value,
                email: document.getElementById('profileEmail').value,
                phone: document.getElementById('profilePhone').value
            })
        });
        setMessage('profileMessage', 'Профиль обновлён.');
        await loadProfile();
    } catch (error) {
        setMessage('profileMessage', error.message, false);
    }
}

// Меняет патип доступа: сервер проверяет старый патип доступа и сохраняет новый в виде хэша.
async function changePassword(event) {
    event.preventDefault();
    try {
        await api('/api/users/password', {
            method: 'PUT',
            body: JSON.stringify({
                currentPassword: document.getElementById('currentPassword').value,
                newPassword: document.getElementById('newPassword').value
            })
        });
        setMessage('passwordMessage', 'Патип доступа успешно изменён.');
        event.target.reset();
    } catch (error) {
        setMessage('passwordMessage', error.message, false);
    }
}

async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    window.location.href = '/';
}

// Точка входа личного кабинета.
document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('profileForm')?.addEventListener('submit', saveProfile);
    document.getElementById('passwordForm')?.addEventListener('submit', changePassword);
    document.getElementById('logoutBtn')?.addEventListener('click', logout);
    try {
        await loadProfile();
        await loadAppointments();
        await loadTransportOrders();
    } catch {
        window.location.href = '/auth.html';
    }
});
