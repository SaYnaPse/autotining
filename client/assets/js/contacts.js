// Обработка формы обратной связи

document.getElementById('contactForm').addEventListener('submit', function(e) {

    e.preventDefault();

    

    const formData = new FormData(this);

    const data = Object.fromEntries(formData);

    

    // Имитация отправки

    console.log('Contact form data:', data);

    

    // Показываем уведомление

    showNotification('Сообщение отправлено! Мы свяжемся с вами в течение 30 минут.', 'success');

    

    // Очищаем форму

    this.reset();

});



// Функция показа уведомления

function showNotification(message, type) {

    const notification = document.createElement('div');

    notification.className = `notification ${type}`;

    notification.textContent = message;

    notification.style.cssText = `

        position: fixed;

        top: 20px;

        right: 20px;

        background: ${type === 'success' ? '#4CAF50' : '#f44336'};

        color: white;

        padding: 1rem 2rem;

        border-radius: 5px;

        z-index: 10000;

        animation: slideIn 0.3s ease;

    `;

    

    document.body.appendChild(notification);

    

    setTimeout(() => {

        notification.remove();

    }, 5000);

}



// Навигация по картам

function openDirections(service) {

    let url = '';

    const address = 'г. Москва, ул. Тюнинговая, 15';

    

    switch(service) {

        case 'yandex':

            url = `https://yandex.ru/maps/?text=${encodeURIComponent(address)}`;

            break;

        case 'google':

            url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

            break;

        case '2gis':

            url = `https://2gis.ru/moscow/search/${encodeURIComponent(address)}`;

            break;

    }

    

    window.open(url, '_blank');

    closeModal('directionsModal');

}



// Добавляем стили для уведомлений

const style = document.createElement('style');

style.textContent = `

    @keyframes slideIn {

        from {

            transform: translateX(100%);

            opacity: 0;

        }

        to {

            transform: translateX(0);

            opacity: 1;

        }

    }

`;

document.head.appendChild(style);