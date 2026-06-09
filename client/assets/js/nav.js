/**
 * Гамбургер-меню: переключение мобильной навигации.
 * Подключается на все страницы.
 */
document.addEventListener('DOMContentLoaded', function () {
    const toggle = document.getElementById('navToggle');
    const menu   = document.getElementById('navMenu');

    if (!toggle || !menu) return;

    // Открыть / закрыть меню
    toggle.addEventListener('click', function () {
        const isOpen = menu.classList.toggle('open');
        toggle.classList.toggle('open', isOpen);
        toggle.setAttribute('aria-expanded', String(isOpen));
    });

    // Закрыть при клике вне меню
    document.addEventListener('click', function (e) {
        if (!toggle.contains(e.target) && !menu.contains(e.target)) {
            menu.classList.remove('open');
            toggle.classList.remove('open');
            toggle.setAttribute('aria-expanded', 'false');
        }
    });

    // Закрыть клавишей Escape
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            menu.classList.remove('open');
            toggle.classList.remove('open');
            toggle.setAttribute('aria-expanded', 'false');
        }
    });
});


// Закрыть после выбора пункта меню на мобильных экранах.
document.addEventListener('DOMContentLoaded', function () {
    const menu = document.getElementById('navMenu');
    const toggle = document.getElementById('navToggle');
    if (!menu || !toggle) return;
    menu.querySelectorAll('a').forEach(link => {
        link.addEventListener('click', function () {
            menu.classList.remove('open');
            toggle.classList.remove('open');
            toggle.setAttribute('aria-expanded', 'false');
        });
    });
});

// Единый вывод авторизации в шапке на обычных страницах.
// Раньше после перехода на некоторые страницы визуально снова появлялись кнопки "Войти",
// из-за чего казалось, что аккаунт вышел. Теперь шапка проверяет сессию через API.
document.addEventListener('DOMContentLoaded', async function () {
    if (document.getElementById('adminName') || document.getElementById('userName')) return;
    const authBox = document.querySelector('.auth-buttons');
    if (!authBox) return;

    try {
        const response = await fetch('/api/auth/current');
        const text = await response.text();
        const data = text ? JSON.parse(text) : {};
        if (!data.user) return;

        const panelLink = ['admin', 'moderator'].includes(data.user.role)
            ? '<a href="/admin" class="btn btn-outline">Панель управления</a>'
            : '<a href="/profile" class="btn btn-outline">Личный кабинет</a>';

        authBox.innerHTML = `
            <span class="user-welcome">${data.user.name}</span>
            ${panelLink}
            <button class="btn" id="globalLogoutBtn">Выйти</button>
        `;

        document.getElementById('globalLogoutBtn')?.addEventListener('click', async function () {
            await fetch('/api/auth/logout', { method: 'POST' });
            window.location.href = '/';
        });
    } catch (error) {
        console.warn('Не удалось проверить сессию', error);
    }
});
