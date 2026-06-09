// Функции для работы с API
async function apiRequest(url, options = {}) {
    try {
        const response = await fetch(url, {
            headers: {
                'Content-Type': 'application/json',
                ...options.headers
            },
            ...options
        });
        
        const text = await response.text();
        try {
            return text ? JSON.parse(text) : {};
        } catch (error) {
            return { success: false, error: text || `Сервер вернул не JSON. Статус: ${response.status}` };
        }
    } catch (error) {
        console.error('API request failed:', error);
        return { error: 'Ошибка соединения с сервером' };
    }
}

// Проверка авторизации
async function checkAuth() {
    const result = await apiRequest('/api/auth/current');
    if (result.user) {
        updateAuthUI(result.user);
        return result.user;
    }
    return null;
}

// Обновление UI в зависимости от авторизации
function updateAuthUI(user) {
    const authButtons = document.querySelector('.auth-buttons');
    if (!authButtons) return;
    if (user) {
        authButtons.innerHTML = `
            <span class="user-welcome">Привет, ${user.name}!</span>
            ${['admin', 'moderator'].includes(user.role) ? 
                '<a href="/admin" class="btn btn-outline">Панель управления</a>' : 
                '<a href="/profile" class="btn btn-outline">Личный кабинет</a>'
            }
            <button class="btn" onclick="logout()">Выйти</button>
        `;
    } else {
        authButtons.innerHTML = `
            <button class="btn btn-outline" onclick="switchForm('login')">Войти</button>
            <button class="btn" onclick="switchForm('register')">Регистрация</button>
        `;
    }
}

// Вход
async function login(email, password) {
    showAuthMessage('Проверяем данные...', 'info');
    const result = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
    });
    
    if (result.success) {
        showAuthMessage('Вход выполнен успешно. Выполняется переход...', 'success');
        updateAuthUI(result.user);
        setTimeout(() => {
            if (['admin', 'moderator'].includes(result.user.role)) {
                window.location.href = '/admin';
            } else {
                window.location.href = '/profile';
            }
        }, 450);
    } else {
        showAuthMessage(result.error || 'Ошибка входа. Проверьте почту и пароль.', 'error');
    }
}

// Регистрация
async function register(userData) {
    showAuthMessage('Создаем аккаунт...', 'info');
    const result = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(userData)
    });
    
    if (result.success) {
        showAuthMessage('Регистрация завершена. Выполняется переход...', 'success');
        updateAuthUI(result.user);
        setTimeout(() => {
            if (['admin', 'moderator'].includes(result.user.role)) {
                window.location.href = '/admin';
            } else {
                window.location.href = '/profile';
            }
        }, 450);
    } else {
        showAuthMessage(result.error || 'Ошибка регистрации. Проверьте введенные данные.', 'error');
    }
}

// Выход
async function logout() {
    const result = await apiRequest('/api/auth/logout', {
        method: 'POST'
    });
    
    if (result.success) {
        alert('Выход выполнен');
        window.location.reload();
    }
}

// Переключение между формами входа и регистрации
function showAuthMessage(text, type = 'info') {
    const box = document.getElementById('authMessage');
    if (!box) {
        alert(text);
        return;
    }
    box.textContent = text;
    box.className = `auth-message-v2 ${type}`;
}

function switchForm(formType) {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === formType);
    });

    document.querySelectorAll('.auth-form').forEach(form => {
        form.classList.remove('active');
    });
    const currentForm = document.getElementById(formType + 'Form');
    if (currentForm) currentForm.classList.add('active');

    const box = document.getElementById('authMessage');
    if (box) box.className = 'auth-message-v2 hidden';
}

// Обработчики форм
document.getElementById('loginForm').addEventListener('submit', async function(e) {
    e.preventDefault();
    const email = document.getElementById('loginEmail').value;
    const password = document.getElementById('loginPassword').value;
    await login(email, password);
});

document.getElementById('registerForm').addEventListener('submit', async function(e) {
    e.preventDefault();
    
    const password = document.getElementById('registerPassword').value;
    const confirmPassword = document.getElementById('registerConfirmPassword').value;
    
    if (password !== confirmPassword) {
        showAuthMessage('Пароли не совпадают', 'error');
        return;
    }
    
    const userData = {
        name: document.getElementById('registerName').value,
        email: document.getElementById('registerEmail').value,
        phone: document.getElementById('registerPhone').value,
        password: password
    };
    
    await register(userData);
});

// Функции для модальных окон (если используются на других страницах)
function openModal(modalId) {
    document.getElementById(modalId).style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function closeModal(modalId) {
    document.getElementById(modalId).style.display = 'none';
    document.body.style.overflow = 'auto';
}

// Инициализация
document.addEventListener('DOMContentLoaded', function() {
    checkAuth();
});