// Функции для работы с модальными окнами
function openModal(modalId) {
    document.getElementById(modalId).style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function closeModal(modalId) {
    document.getElementById(modalId).style.display = 'none';
    document.body.style.overflow = 'auto';
}

// Закрытие модального окна при клике вне его
window.onclick = function(event) {
    const modals = document.querySelectorAll('.modal');
    modals.forEach(modal => {
        if (event.target === modal) {
            modal.style.display = 'none';
            document.body.style.overflow = 'auto';
        }
    });
}

// Функция для открытия модального окна записи
function openAppointmentModal(serviceId = null, serviceTitle = null) {
    // Проверяем авторизацию
    checkAuth().then(user => {
        if (!user) {
            openModal('loginModal');
            return;
        }
        
        if (serviceId) {
            document.getElementById('appointmentService').value = serviceId;
        }
        if (serviceTitle) {
            document.getElementById('selectedService').textContent = serviceTitle;
        }
        
        openModal('appointmentModal');
    });
}


async function readJsonResponse(response) {
    const text = await response.text();
    try {
        return text ? JSON.parse(text) : {};
    } catch (error) {
        return { success: false, error: text || `Сервер вернул не JSON. Статус: ${response.status}` };
    }
}

// Проверка авторизации (для использования на других страницах)
async function checkAuth() {
    try {
        const response = await fetch('/api/auth/current');
        const result = await readJsonResponse(response);
        return result.user;
    } catch (error) {
        console.error('Auth check error:', error);
        return null;
    }
}

// Создание заявки
async function createAppointment(appointmentData) {
    try {
        const response = await fetch('/api/appointments', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(appointmentData)
        });
        
        const result = await readJsonResponse(response);
        return result;
    } catch (error) {
        console.error('Error creating appointment:', error);
        return { error: 'Ошибка создания заявки' };
    }
}

// Обработчик формы записи (если есть на странице)
if (document.getElementById('appointmentForm')) {
    document.getElementById('appointmentForm').addEventListener('submit', async function(e) {
        e.preventDefault();
        
        const formData = new FormData(this);
        const appointmentData = {
            service_id: parseInt(formData.get('service')),
            car_model: formData.get('car_model'),
            car_year: parseInt(formData.get('car_year')),
            description: formData.get('description'),
            appointment_date: formData.get('appointment_date')
        };
        
        const result = await createAppointment(appointmentData);
        
        if (result.success) {
            alert('Заявка успешно создана! Мы свяжемся с вами для подтверждения.');
            closeModal('appointmentModal');
            this.reset();
        } else {
            alert(result.error || 'Ошибка создания заявки');
        }
    });
}

// Инициализация проверки авторизации на всех страницах
document.addEventListener('DOMContentLoaded', function() {
    // Если на странице есть auth-buttons, проверяем авторизацию
    if (document.querySelector('.auth-buttons')) {
        checkAuth().then(user => {
            if (user) {
                const authButtons = document.querySelector('.auth-buttons');
                authButtons.innerHTML = `
                    <span class="user-welcome">Привет, ${user.name}!</span>
                    ${['admin', 'moderator'].includes(user.role) ? 
                        '<a href="/admin" class="btn btn-outline">Панель</a>' : 
                        '<a href="/profile" class="btn btn-outline">Личный кабинет</a>'
                    }
                    <button class="btn" onclick="logout()">Выйти</button>
                `;
            }
        });
    }
});

// Функция выхода (для использования на всех страницах)
async function logout() {
    try {
        const response = await fetch('/api/auth/logout', {
            method: 'POST'
        });
        
        const result = await readJsonResponse(response);
        
        if (result.success) {
            window.location.reload();
        }
    } catch (error) {
        console.error('Error logging out:', error);
    }
}
// Универсальное закрытие по атрибуту data-close для новых страниц.
document.addEventListener('click', function (event) {
    const closeTarget = event.target && event.target.dataset ? event.target.dataset.close : null;
    if (closeTarget) closeModal(closeTarget);
});
