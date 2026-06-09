// Галерея теперь загружается из каталога через API.
let galleryData = [];
let currentSlide = 0;

const categoryMap = {
    exterior: 'Экстерьер',
    interior: 'Интерьер',
    performance: 'Технический тюнинг',
    audio: 'Аудио',
    detailing: 'Детейлинг'
};

const fallbackImages = [
    'https://images.unsplash.com/photo-1549317661-bd32c8ce0db2?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1492144534655-ae79c964c9d7?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1544636331-e26879cd4d9b?auto=format&fit=crop&w=1200&q=80'
];

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m]));
}

function normalizeCategory(value = '') {
    const text = String(value).toLowerCase();
    if (text.includes('интер')) return 'interior';
    if (text.includes('тех') || text.includes('stage') || text.includes('чип')) return 'performance';
    if (text.includes('аудио') || text.includes('звук')) return 'audio';
    if (text.includes('детейл') || text.includes('защит')) return 'detailing';
    return 'exterior';
}

async function api(url) {
    const response = await fetch(url);
    const text = await response.text();
    let data = {};
    try {
        data = text ? JSON.parse(text) : {};
    } catch (error) {
        throw new Error(text || `Сервер вернул не JSON. Статус: ${response.status}`);
    }
    if (!response.ok || data.success === false) throw new Error(data.error || 'Ошибка загрузки');
    return data;
}

async function loadGallery() {
    const { gallery } = await api('/api/gallery');
    galleryData = gallery.map((item, index) => ({
        id: item.id,
        image: item.image_url || fallbackImages[index % fallbackImages.length],
        title: item.title || `Проект #${item.id}`,
        description: item.description || 'Описание работы можно обновить в галерее.',
        category: item.category || 'Экстерьер',
        categoryKey: normalizeCategory(item.category),
        date: item.created_at ? new Date(item.created_at).toLocaleDateString('ru-RU') : '—'
    }));
    renderGallery();
}

function renderGallery(filter = 'all') {
    const box = document.getElementById('galleryItems');
    if (!box) return;
    const list = filter === 'all' ? galleryData : galleryData.filter(item => item.categoryKey === filter);
    box.innerHTML = list.map(item => {
        const originalIndex = galleryData.findIndex(source => Number(source.id) === Number(item.id));
        return `
            <div class="gallery-item" data-category="${esc(item.categoryKey)}">
                <img src="${esc(item.image)}" alt="${esc(item.title)}">
                <div class="gallery-overlay">
                    <h3>${esc(item.title)}</h3>
                    <p>${esc(item.description)}</p>
                    <button class="btn btn-outline" onclick="openGalleryModal(${originalIndex})">Смотреть</button>
                </div>
            </div>
        `;
    }).join('') || '<div class="empty-state"><h3>Работы пока не добавлены</h3><p>Добавьте записи в разделе «Галерея» рабочей панели.</p></div>';
}

function openGalleryModal(index) {
    currentSlide = index;
    updateSlide();
    openModal('galleryModal');
}

function changeSlide(direction) {
    if (!galleryData.length) return;
    currentSlide += direction;
    if (currentSlide < 0) currentSlide = galleryData.length - 1;
    if (currentSlide >= galleryData.length) currentSlide = 0;
    updateSlide();
}

function updateSlide() {
    const slide = galleryData[currentSlide];
    if (!slide) return;
    document.getElementById('slideImage').src = slide.image;
    document.getElementById('slideTitle').textContent = slide.title;
    document.getElementById('slideDescription').textContent = slide.description;
    document.getElementById('slideCategory').textContent = slide.category;
    document.getElementById('slideDate').textContent = slide.date;
}

document.addEventListener('DOMContentLoaded', async () => {
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', function () {
            document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
            this.classList.add('active');
            renderGallery(this.dataset.filter);
        });
    });

    try {
        await loadGallery();
    } catch (error) {
        const box = document.getElementById('galleryItems');
        if (box) box.innerHTML = `<div class="empty-state"><h3>Ошибка загрузки</h3><p>${esc(error.message)}</p></div>`;
    }
});
