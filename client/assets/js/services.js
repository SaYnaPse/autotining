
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

let currentUser = null;
let services = [];
let filteredServices = [];

// Визуальные материалы для карточек услуг.
// Если в каталоге нет картинок, сайт всё равно выглядит полноценно.
const serviceVisuals = [
    {
        match: ['детейл', 'керамик', 'полиров', 'защит'],
        icon: '✨',
        image: 'https://images.unsplash.com/photo-1607860108855-64acf2078ed9?auto=format&fit=crop&w=1200&q=80'
    },
    {
        match: ['чип', 'stage', 'эбу', 'мощност', 'прошив'],
        icon: '⚙️',
        image: 'https://images.unsplash.com/photo-1487754180451-c456f719a1fc?auto=format&fit=crop&w=1200&q=80'
    },
    {
        match: ['обвес', 'аэродинами', 'экстерь', 'карбон', 'внеш'],
        icon: '🏎️',
        image: 'https://images.unsplash.com/photo-1544636331-e26879cd4d9b?auto=format&fit=crop&w=1200&q=80'
    },
    {
        match: ['салон', 'интер', 'перешив', 'алькантар', 'кож', 'сиден', 'руль'],
        icon: '🪑',
        image: 'https://images.unsplash.com/photo-1503736334956-4c8f8e92946d?auto=format&fit=crop&w=1200&q=80'
    },
    {
        match: ['тормоз', 'brake', 'суппорт', 'диск'],
        icon: '🛑',
        image: 'https://images.unsplash.com/photo-1619642751034-765dfdf7c58e?auto=format&fit=crop&w=1200&q=80'
    },
    {
        match: ['шумо', 'вибро', 'комфорт', 'изоляц'],
        icon: '🔇',
        image: 'https://images.unsplash.com/photo-1603386329225-868f9b1ee6c9?auto=format&fit=crop&w=1200&q=80'
    }
];

function getServiceVisual(service) {
    const haystack = `${service.title || ''} ${service.category || ''} ${service.description || ''}`.toLowerCase();
    return serviceVisuals.find(item => item.match.some(word => haystack.includes(word))) || {
        icon: '🚗',
        image: 'https://images.unsplash.com/photo-1511919884226-fd3cad34687c?auto=format&fit=crop&w=1200&q=80'
    };
}

function formatPrice(value) {
    return `${Number(value || 0).toLocaleString('ru-RU')} ₽`;
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = 'none';
    document.body.style.overflow = 'auto';
}

function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function updateAuthButtons(user) {
    const box = document.getElementById('authButtons');
    if (!box) return;

    if (!user) {
        box.innerHTML = `
            <a href="/auth.html" class="btn btn-outline">Войти</a>
            <a href="/auth.html" class="btn">Регистрация</a>
        `;
        return;
    }

    box.innerHTML = `
        <span class="user-welcome">Привет, ${user.name}!</span>
        ${['admin', 'moderator'].includes(user.role) ? '<a href="/admin" class="btn btn-outline">Панель</a>' : '<a href="/profile" class="btn btn-outline">Профиль</a>'}
        <button class="btn" id="logoutBtn">Выйти</button>
    `;
    document.getElementById('logoutBtn')?.addEventListener('click', logout);
}

async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    location.reload();
}

async function loadCurrentUser() {
    try {
        const { user } = await api('/api/auth/current');
        currentUser = user;
        updateAuthButtons(user);
    } catch {
        updateAuthButtons(null);
    }
}

function getFilteredServices() {
    const search = (document.getElementById('serviceSearch')?.value || '').trim().toLowerCase();
    const category = document.getElementById('serviceCategory')?.value || '';
    const sort = document.getElementById('serviceSort')?.value || 'default';
    let list = services.filter(service => {
        const haystack = `${service.title || ''} ${service.category || ''} ${service.description || ''}`.toLowerCase();
        return (!search || haystack.includes(search)) && (!category || service.category === category);
    });
    if (sort === 'priceAsc') list.sort((a, b) => Number(a.price || 0) - Number(b.price || 0));
    if (sort === 'priceDesc') list.sort((a, b) => Number(b.price || 0) - Number(a.price || 0));
    if (sort === 'durationAsc') list.sort((a, b) => Number(a.duration || 0) - Number(b.duration || 0));
    return list;
}

function renderServiceFilters() {
    const select = document.getElementById('serviceCategory');
    if (!select) return;
    const current = select.value;
    const categories = Array.from(new Set(services.map(s => s.category).filter(Boolean))).sort();
    select.innerHTML = '<option value="">Все категории</option>' + categories.map(cat => `<option value="${cat}">${cat}</option>`).join('');
    select.value = current;
}

function renderServices() {
    const grid = document.getElementById('servicesGrid');
    if (!grid) return;
    filteredServices = getFilteredServices();
    grid.innerHTML = filteredServices.map(service => {
        const visual = getServiceVisual(service);
        return `
            <article class="service-card-dynamic">
                <div class="service-media">
                    <img src="${visual.image}" alt="${service.title}">
                </div>
                <div class="service-body">
                    <span class="service-chip">${visual.icon} ${service.category || 'Услуга АльфаТюнинг'}</span>
                    <h3>${service.title}</h3>
                    <p class="service-price-line">от ${formatPrice(service.price)}</p>
                    <p>${service.description || 'Описание услуги скоро появится.'}</p>
                    <div class="service-meta-line">
                        <span>Срок: ${service.duration || 1} дн.</span>
                        <span>${service.category || 'Категория не указана'}</span>
                    </div>
                    <div class="service-actions">
                        <button class="btn btn-outline" data-detail-id="${service.id}">Подробнее</button>
                        <button class="btn" data-service-id="${service.id}">Записаться</button>
                    </div>
                </div>
            </article>
        `;
    }).join('');

    grid.querySelectorAll('[data-service-id]').forEach(btn => {
        btn.addEventListener('click', () => openAppointmentModal(Number(btn.dataset.serviceId)));
    });
    grid.querySelectorAll('[data-detail-id]').forEach(btn => {
        btn.addEventListener('click', () => openServiceDetails(Number(btn.dataset.detailId)));
    });
}

function openServiceDetails(serviceId) {
    const service = services.find(item => Number(item.id) === Number(serviceId));
    if (!service) return;
    const visual = getServiceVisual(service);
    const box = document.getElementById('serviceDetailContent');
    box.innerHTML = `
        <div class="service-detail">
            <img src="${visual.image}" alt="${service.title}">
            <div>
                <span class="service-chip">${visual.icon} ${service.category || 'Услуга АльфаТюнинг'}</span>
                <h2>${service.title}</h2>
                <p>${service.description || 'Описание услуги скоро появится.'}</p>
                <div class="service-detail-meta">
                    <span>Стоимость от ${formatPrice(service.price)}</span>
                    <span>Срок выполнения: ${service.duration || 1} дн.</span>
                    <span>Категория: ${service.category || 'не указана'}</span>
                </div>
                <button class="btn" id="detailAppointmentBtn">Оставить заявку</button>
            </div>
        </div>
    `;
    document.getElementById('detailAppointmentBtn')?.addEventListener('click', () => {
        closeModal('serviceDetailModal');
        openAppointmentModal(serviceId);
    });
    openModal('serviceDetailModal');
}

async function loadServices() {
    const { services: list } = await api('/api/services');
    // Дополнительная защита от дублей на клиенте: показываем одну карточку на одно название.
    const unique = new Map();
    list.sort((a, b) => Number(a.id) - Number(b.id)).forEach(service => {
        const key = String(service.title || '').trim().toLowerCase();
        if (key && !unique.has(key)) unique.set(key, service);
    });
    services = Array.from(unique.values());
    renderServiceFilters();
    renderServices();
}

async function openAppointmentModal(serviceId) {
    const service = services.find(item => Number(item.id) === Number(serviceId));
    if (!currentUser) {
        location.href = '/auth.html';
        return;
    }
    document.getElementById('appointmentServiceId').value = serviceId;
    document.getElementById('selectedService').textContent = service?.title || 'Не выбрана';
    document.getElementById('appointmentMessage').textContent = '';
    openModal('appointmentModal');
}

async function uploadSelectedFile(inputId) {
    const input = document.getElementById(inputId);
    if (!input?.files?.length) return null;
    const file = input.files[0];
    const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Не удалось прочитать фото'));
        reader.readAsDataURL(file);
    });
    const response = await fetch('/api/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            filename: file.name,
            content_type: file.type || 'image/jpeg',
            data: String(dataUrl).split(',')[1]
        })
    });
    const data = await response.json();
    if (!response.ok || data.success === false) throw new Error(data.error || 'Не удалось загрузить фото');
    return data.url;
}

// Создание заявки на услугу. Пользователь должен быть авторизован.
async function submitAppointment(event) {
    event.preventDefault();
    const msg = document.getElementById('appointmentMessage');
    try {
        const photoUrl = await uploadSelectedFile('appointmentPhoto');
        await api('/api/appointments', {
            method: 'POST',
            body: JSON.stringify({
                service_id: Number(document.getElementById('appointmentServiceId').value),
                car_model: document.getElementById('carModel').value,
                car_year: document.getElementById('carYear').value || null,
                appointment_date: document.getElementById('appointmentDate').value || null,
                description: document.getElementById('appointmentDescription').value || null,
                photo_url: photoUrl
            })
        });
        msg.textContent = 'Заявка отправлена. Её можно отслеживать в личном кабинете.';
        msg.style.color = '#8de38d';
        event.target.reset();
        setTimeout(() => closeModal('appointmentModal'), 700);
    } catch (error) {
        msg.textContent = error.message;
        msg.style.color = '#ff7979';
    }
}

document.addEventListener('click', (event) => {
    const closeTarget = event.target.dataset.close;
    if (closeTarget) closeModal(closeTarget);
    if (event.target.classList.contains('modal')) closeModal(event.target.id);
});

document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('appointmentForm')?.addEventListener('submit', submitAppointment);
    ['serviceSearch', 'serviceCategory', 'serviceSort'].forEach(id => document.getElementById(id)?.addEventListener('input', renderServices));
    await loadCurrentUser();
    await loadServices();
});
