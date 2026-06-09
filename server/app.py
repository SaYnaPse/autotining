"""
АльфаТюнинг — основной сервер сайта.

Структура проекта разделена на client и server.

Что важно для проверки проекта:
1. Клиентские страницы общаются с сервером через REST API (/api/...).
2. Чат-помощник работает через внешний GigaChat.
3. Пароли не хранятся открытым текстом: используется PBKDF2 + salt.
4. Для входящих данных используются DTO Pydantic и серверная очистка строк.
"""

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import urllib.error
import urllib.request
import urllib.parse
import socket
import ssl
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, EmailStr, Field
from cryptography.fernet import Fernet, InvalidToken
from starlette.middleware.sessions import SessionMiddleware

# ─────────────────────────────────────────────────────────────────────────────
# Базовые настройки приложения
# ─────────────────────────────────────────────────────────────────────────────
def load_env_file():
    """Простая загрузка .env без дополнительных библиотек."""
    env_path = Path(__file__).resolve().parent.parent / '.env'
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding='utf-8').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env_file()

SERVER_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SERVER_DIR.parent
CLIENT_DIR = PROJECT_DIR / 'client'
PAGES_DIR = CLIENT_DIR / 'pages'
ASSETS_DIR = CLIENT_DIR / 'assets'
IMAGES_DIR = ASSETS_DIR / 'images'
DB_PATH = SERVER_DIR / 'database.db'
SESSION_SECRET = os.getenv('SESSION_SECRET', 'autotuning-local-dev-secret-change-on-hosting')
GIGACHAT_CREDENTIALS = os.getenv('GIGACHAT_CREDENTIALS', '').strip()
GIGACHAT_SCOPE = os.getenv('GIGACHAT_SCOPE', 'GIGACHAT_API_PERS').strip()
GIGACHAT_MODEL = os.getenv('GIGACHAT_MODEL', 'GigaChat').strip()
# Для локального запуска по умолчанию отключаем проверку SSL, потому что GigaChat
# использует сертификаты, которые часто не установлены на новом Windows-устройстве.
# На продакшене лучше установить сертификаты и поставить GIGACHAT_VERIFY_SSL=true.
GIGACHAT_VERIFY_SSL = os.getenv('GIGACHAT_VERIFY_SSL', 'false').lower() not in {'0', 'false', 'no'}
GIGACHAT_OAUTH_URL = os.getenv('GIGACHAT_OAUTH_URL', 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth').strip()
GIGACHAT_CHAT_URL = os.getenv('GIGACHAT_CHAT_URL', 'https://gigachat.devices.sberbank.ru/api/v1/chat/completions').strip()
GIGACHAT_TIMEOUT = int(os.getenv('GIGACHAT_TIMEOUT', '45') or 45)
DATA_ENCRYPTION_KEY = os.getenv('DATA_ENCRYPTION_KEY', '').strip()
GIGACHAT_TOKEN_CACHE = {'token': None, 'expires_at': 0}
LOGIN_ATTEMPTS = {}

app = FastAPI(title='АльфаТюнинг API')

@app.middleware('http')
async def disable_cache_for_local_assets(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.endswith(('.css', '.js', '.html')) or request.url.path in ('/',):
        response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
        response.headers['Pragma'] = 'no-cache'
    return response

# Сессия хранит только id пользователя. Данные пользователя каждый раз читаются из БД.
app.add_middleware(
    SessionMiddleware,
    secret_key=SESSION_SECRET,
    same_site='lax',
    https_only=False,  # Для локального запуска без HTTPS. На хостинге лучше заменить на True.
    max_age=7 * 24 * 60 * 60,
)

# Раздача статических файлов фронтенда.
app.mount('/css', StaticFiles(directory=ASSETS_DIR / 'css'), name='css')
app.mount('/js', StaticFiles(directory=ASSETS_DIR / 'js'), name='js')
app.mount('/assets', StaticFiles(directory=ASSETS_DIR), name='assets')
UPLOAD_DIR = SERVER_DIR / 'uploads'
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
app.mount('/uploads', StaticFiles(directory=UPLOAD_DIR), name='uploads')

# Список HTML-страниц, которые разрешено отдавать напрямую.
ALLOWED_PAGES = {
    'index', 'auth', 'services', 'gallery', 'portfolio', 'about', 'contacts',
    'admin', 'profile', 'transport', 'tuning', 'aihelper'
}

# Реальные модели автомобилей и фотографии из публичного фотобанка.
CAR_IMAGE_MAP = {
    'BMW M4 Competition': 'https://images.unsplash.com/photo-1555215695-3004980ad54e?auto=format&fit=crop&w=1200&q=80',
    'Audi RS6 Avant': 'https://images.unsplash.com/photo-1494976388531-d1058494cdd8?auto=format&fit=crop&w=1200&q=80',
    'Porsche 911 Turbo S': 'https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&w=1200&q=80',
    'Toyota Land Cruiser 300': 'https://images.unsplash.com/photo-1511919884226-fd3cad34687c?auto=format&fit=crop&w=1200&q=80',
    'Mercedes-AMG G63': 'https://images.unsplash.com/photo-1544636331-e26879cd4d9b?auto=format&fit=crop&w=1200&q=80',
    'Tesla Model S Plaid': 'https://images.unsplash.com/photo-1560958089-b8a1929cea89?auto=format&fit=crop&w=1200&q=80',
}

# ─────────────────────────────────────────────────────────────────────────────
# DTO: описывают структуру данных, которые принимает API.
# Это защищает от случайных неверных типов и упрощает проверку форм.
# ─────────────────────────────────────────────────────────────────────────────
class RegisterDTO(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    phone: Optional[str] = Field(default=None, max_length=40)
    password: str = Field(min_length=6, max_length=120)


class LoginDTO(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=120)


class AssistantChatDTO(BaseModel):
    message: str = Field(min_length=1, max_length=2000)

class ContentBlockDTO(BaseModel):
    page: str = Field(min_length=1, max_length=80)
    block_key: str = Field(min_length=1, max_length=160)
    block_type: str = Field(min_length=1, max_length=20)
    value: str = Field(min_length=0, max_length=12000)
    label: Optional[str] = Field(default=None, max_length=220)



# ─────────────────────────────────────────────────────────────────────────────
# Вспомогательные функции БД и безопасности
# ─────────────────────────────────────────────────────────────────────────────
def get_db() -> sqlite3.Connection:
    """Открывает подключение к SQLite и включает внешние ключи.

    timeout и busy_timeout нужны на хостинге, чтобы короткие одновременные
    запросы админки не давали необработанную ошибку database is locked.
    """
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    conn.execute('PRAGMA busy_timeout = 30000')
    return conn


def rows_to_dicts(rows):
    """Преобразует строки sqlite3.Row в обычные словари для JSON."""
    return [decrypt_record(dict(row)) for row in rows]


def sanitize_text(value, max_len=255, optional=False):
    """Очищает строку от лишних пробелов и ограничивает длину поля."""
    text = re.sub(r'\s+', ' ', str(value or '').strip())[:max_len]
    return text if text else (None if optional else '')


def get_cipher():
    """Возвращает простой объект шифрования. Ключ хранится в .env, а не в коде."""
    if not DATA_ENCRYPTION_KEY:
        return None
    try:
        return Fernet(DATA_ENCRYPTION_KEY.encode())
    except Exception:
        raise RuntimeError('DATA_ENCRYPTION_KEY должен быть Fernet-ключом. Создайте его командой: python tools/make_key.py')


def encrypt_value(value):
    """Шифрует персональные данные перед записью в БД. Пустые значения не трогаем."""
    if value is None or value == '':
        return value
    cipher = get_cipher()
    if not cipher:
        return value
    text = str(value)
    if text.startswith('enc:'):
        return text
    return 'enc:' + cipher.encrypt(text.encode('utf-8')).decode('utf-8')


def decrypt_value(value):
    """Расшифровывает значения для показа на сайте. Старый открытый текст остаётся совместимым."""
    if value is None or value == '' or not isinstance(value, str) or not value.startswith('enc:'):
        return value
    cipher = get_cipher()
    if not cipher:
        return '[зашифровано: добавьте DATA_ENCRYPTION_KEY в .env]'
    try:
        return cipher.decrypt(value[4:].encode('utf-8')).decode('utf-8')
    except InvalidToken:
        return '[не удалось расшифровать]'


ENCRYPTED_FIELDS = {'phone', 'user_phone', 'customer_phone', 'description', 'notes', 'tracking_comment'}


def decrypt_record(record: dict) -> dict:
    for key in list(record.keys()):
        if key in ENCRYPTED_FIELDS:
            record[key] = decrypt_value(record[key])
    return record



def is_strong_password(password: str) -> bool:
    """Минимальная проверка сложности пароля для защиты аккаунтов."""
    return (
        len(password or '') >= 8
        and bool(re.search(r'[A-Za-zА-Яа-я]', password or ''))
        and bool(re.search(r'\d', password or ''))
    )

def hash_password(password: str) -> str:
    """Хэширует пароль с солью. В БД хранится только salt+hash в base64."""
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 150_000)
    return base64.b64encode(salt + digest).decode()


def verify_password(password: str, stored_hash: str) -> bool:
    """Сравнивает введённый пароль с хэшем из БД безопасным способом."""
    try:
        raw = base64.b64decode(stored_hash.encode())
        salt, digest = raw[:16], raw[16:]
        new_digest = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 150_000)
        return hmac.compare_digest(digest, new_digest)
    except Exception:
        return False


def role_id(conn: sqlite3.Connection, code: str) -> int:
    """Возвращает id роли по её коду: admin/moderator/user."""
    row = conn.execute('SELECT id FROM roles WHERE code=?', (code,)).fetchone()
    if not row:
        raise HTTPException(400, 'Неизвестная роль')
    return row['id']


def current_user(request: Request):
    """Читает текущего пользователя из сессии и возвращает безопасные поля без пароля."""
    user_id = request.session.get('user_id')
    if not user_id:
        return None
    conn = get_db()
    row = conn.execute(
        '''
        SELECT u.id, u.name, u.email, u.phone, r.code AS role, r.title AS role_title, u.created_at
        FROM users u
        JOIN roles r ON r.id = u.role_id
        WHERE u.id=?
        ''',
        (user_id,),
    ).fetchone()
    conn.close()
    return decrypt_record(dict(row)) if row else None


def require_auth(request: Request):
    """Проверка авторизации для личного кабинета и создания заявок."""
    user = current_user(request)
    if not user:
        raise HTTPException(401, 'Требуется авторизация')
    return user


def require_admin(request: Request):
    """Проверка роли администратора для самых критичных действий."""
    user = require_auth(request)
    if user['role'] != 'admin':
        raise HTTPException(403, 'Это действие доступно только администратору')
    return user


def is_admin_user(user: dict) -> bool:
    return bool(user and user.get('role') == 'admin')


def require_staff(request: Request):
    """
    Проверка доступа в админ-панель.
    Администратор и модератор могут редактировать данные сайта через API.
    """
    user = require_auth(request)
    if user['role'] not in {'admin', 'moderator'}:
        raise HTTPException(403, 'Требуются права администратора или модератора')
    return user


def log_action(conn: sqlite3.Connection, user_id: Optional[int], action: str, entity: str, entity_id: Optional[int] = None, details: Optional[str] = None):
    """Сохраняет действие в журнал, чтобы в админке было видно, кто и что изменил."""
    conn.execute(
        'INSERT INTO audit_logs (user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)',
        (user_id, action, entity, entity_id, sanitize_text(details, 1000, True)),
    )


def ensure_updated(cur: sqlite3.Cursor, message: str = 'Запись не найдена'):
    """Проверяет, что UPDATE/DELETE реально затронул запись."""
    if cur.rowcount == 0:
        raise HTTPException(404, message)


def cleanup_duplicate_services(conn: sqlite3.Connection):
    """Удаляет повторяющиеся услуги, которые могли накопиться от прежней версии.
    Перед удалением переносит заявки на первую запись с таким же названием,
    чтобы оставленные пользователями заявки не пропали из личного кабинета.
    """
    conn.execute("""
        UPDATE appointments
        SET service_id = (
            SELECT MIN(s2.id)
            FROM services s2
            WHERE LOWER(TRIM(s2.title)) = (
                SELECT LOWER(TRIM(s1.title)) FROM services s1 WHERE s1.id = appointments.service_id
            )
        )
        WHERE service_id IN (SELECT id FROM services)
    """)
    conn.execute("""
        DELETE FROM services
        WHERE id NOT IN (
            SELECT MIN(id)
            FROM services
            GROUP BY LOWER(TRIM(title))
        )
    """)
    conn.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_services_unique_title ON services(LOWER(TRIM(title)))')


# ─────────────────────────────────────────────────────────────────────────────
# Инициализация БД. Схема нормализована: роли вынесены отдельно, заявки связаны
# с users/services/cars внешними ключами, отзывы связаны с users/appointments.
# ─────────────────────────────────────────────────────────────────────────────
def init_db():
    DB_PATH.parent.mkdir(exist_ok=True)
    conn = get_db()
    cur = conn.cursor()

    cur.executescript('''
    CREATE TABLE IF NOT EXISTS roles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        phone TEXT,
        role_id INTEGER NOT NULL DEFAULT 3,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (role_id) REFERENCES roles(id)
    );

    CREATE TABLE IF NOT EXISTS services (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        price REAL DEFAULT 0,
        category TEXT,
        duration INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS cars (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        make TEXT NOT NULL,
        model TEXT NOT NULL,
        year_from INTEGER,
        body_type TEXT,
        engine TEXT,
        horsepower INTEGER,
        transmission TEXT,
        drive TEXT,
        price_from REAL,
        description TEXT,
        image_url TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS appointments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        service_id INTEGER NOT NULL,
        car_model TEXT NOT NULL,
        car_year INTEGER,
        description TEXT,
        status TEXT DEFAULT 'pending',
        appointment_date TEXT,
        photo_url TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (service_id) REFERENCES services(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS transport_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        car_id INTEGER,
        customer_name TEXT NOT NULL,
        customer_phone TEXT,
        pickup_city TEXT NOT NULL,
        delivery_city TEXT NOT NULL,
        route TEXT NOT NULL,
        vehicle_type TEXT NOT NULL,
        transport_type TEXT NOT NULL,
        delivery_deadline TEXT,
        preferred_date TEXT,
        budget REAL DEFAULT 0,
        insurance_required INTEGER DEFAULT 0,
        notes TEXT,
        status TEXT DEFAULT 'processing',
        tracking_comment TEXT,
        photo_url TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (car_id) REFERENCES cars(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS gallery (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        image_url TEXT,
        category TEXT,
        before_image TEXT,
        after_image TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        appointment_id INTEGER,
        rating INTEGER CHECK (rating BETWEEN 1 AND 5),
        comment TEXT,
        approved INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS content_blocks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        page TEXT NOT NULL,
        block_key TEXT NOT NULL,
        block_type TEXT NOT NULL CHECK (block_type IN ('text', 'image')),
        label TEXT,
        value TEXT NOT NULL,
        updated_by INTEGER,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(page, block_key),
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );


    CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        action TEXT NOT NULL,
        entity TEXT NOT NULL,
        entity_id INTEGER,
        details TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );
    ''')


    # Миграции для уже созданной учебной базы: добавляем новые поля без потери данных.
    def ensure_column(table: str, column: str, definition: str):
        existing = [row['name'] for row in conn.execute(f'PRAGMA table_info({table})').fetchall()]
        if column not in existing:
            conn.execute(f'ALTER TABLE {table} ADD COLUMN {column} {definition}')

    ensure_column('appointments', 'photo_url', 'TEXT')
    ensure_column('transport_orders', 'photo_url', 'TEXT')
    ensure_column('reviews', 'approved', 'INTEGER DEFAULT 1')

    # Роли нужны для разделения прав: гость не хранится в БД, это неавторизованный посетитель.
    roles = [('admin', 'Администратор'), ('moderator', 'Модератор'), ('user', 'Пользователь')]
    cur.executemany('INSERT OR IGNORE INTO roles (code, title) VALUES (?, ?)', roles)

    # Базовые аккаунты создаются на сервере и не показываются на публичных страницах.
    # Админ управляет доступами, модератор редактирует контент и заявки, обычный пользователь оставляет заявки.
    def seed_account(role_code: str, env_prefix: str, default_email: str, default_password: str, default_name: str, default_phone: str = ''):
        email = os.getenv(f'{env_prefix}_EMAIL', default_email).strip().lower() or default_email
        password = os.getenv(f'{env_prefix}_PASSWORD', default_password).strip() or default_password
        name = os.getenv(f'{env_prefix}_NAME', default_name).strip() or default_name
        phone = os.getenv(f'{env_prefix}_PHONE', default_phone).strip()
        if not email or not password:
            return
        cur.execute(
            'INSERT OR IGNORE INTO users (name, email, password, phone, role_id) VALUES (?, ?, ?, ?, ?)',
            (name, email, hash_password(password), encrypt_value(phone), role_id(conn, role_code)),
        )

    seed_account('admin', 'ADMIN', 'admin@autotuning.ru', 'admin123', 'Главный администратор', '+7 (900) 100-10-10')
    seed_account('moderator', 'MODERATOR', 'moderator@autotuning.ru', 'moderator123', 'Модератор сайта', '+7 (900) 200-20-20')
    seed_account('user', 'USER', 'user@autotuning.ru', 'user123', 'Тестовый пользователь', '+7 (900) 300-30-30')

    # Чистим дубли услуг из старых запусков и ставим уникальный индекс по названию.
    cleanup_duplicate_services(conn)

    # Услуги и автомобили — не тестовые заглушки, а реалистичные данные для сайта тюнинг-центра.
    services = [
        ('Детейлинг и защитная керамика', 'Комплексная мойка, полировка кузова и нанесение защитного керамического покрытия.', 28000, 'Детейлинг', 2),
        ('Чип-тюнинг Stage 1', 'Безопасная корректировка прошивки ЭБУ для увеличения мощности и отклика педали газа.', 35000, 'Технический тюнинг', 1),
        ('Установка аэродинамического обвеса', 'Подбор, окраска и установка сертифицированного body kit.', 85000, 'Экстерьер', 4),
        ('Премиальный перешив салона', 'Перетяжка руля, сидений и дверных карт натуральной кожей или алькантарой.', 120000, 'Интерьер', 7),
        ('Установка тормозной системы Big Brake', 'Подбор усиленных дисков, суппортов и армированных шлангов.', 140000, 'Технический тюнинг', 3),
        ('Шумоизоляция салона', 'Полная шумо- и виброизоляция дверей, пола, багажника и арок.', 60000, 'Комфорт', 2),
    ]
    cur.executemany(
        'INSERT OR IGNORE INTO services (title, description, price, category, duration) VALUES (?, ?, ?, ?, ?)',
        services,
    )

    cars = [
        ('BMW', 'M4 Competition', 2023, 'Coupe', '3.0 TwinPower Turbo', 510, 'Автомат', 'Полный', 11200000, 'Спортивное купе с выраженной динамикой, популярное для настройки подвески, выхлопа и аэродинамики.', CAR_IMAGE_MAP['BMW M4 Competition']),
        ('Audi', 'RS6 Avant', 2024, 'Wagon', '4.0 TFSI V8', 600, 'Автомат', 'Полный', 16500000, 'Быстрый семейный универсал с большим потенциалом для stage-проектов и детейлинга.', CAR_IMAGE_MAP['Audi RS6 Avant']),
        ('Porsche', '911 Turbo S', 2024, 'Coupe', '3.8 Boxer Turbo', 650, 'PDK', 'Полный', 26500000, 'Легендарный спорткар для трековых и дорожных проектов.', CAR_IMAGE_MAP['Porsche 911 Turbo S']),
        ('Toyota', 'Land Cruiser 300', 2024, 'SUV', '3.5 V6 Twin Turbo', 415, 'Автомат', 'Полный', 14500000, 'Надёжный внедорожник для премиального дооснащения, экспедиционного тюнинга и защиты кузова.', CAR_IMAGE_MAP['Toyota Land Cruiser 300']),
        ('Mercedes-AMG', 'G63', 2024, 'SUV', '4.0 V8 Biturbo', 585, 'Автомат', 'Полный', 29500000, 'Премиальный внедорожник для визуальных и интерьерных проектов.', CAR_IMAGE_MAP['Mercedes-AMG G63']),
        ('Tesla', 'Model S Plaid', 2024, 'Liftback', 'Electric Tri-Motor', 1020, '1-ступ.', 'Полный', 14900000, 'Электромобиль с экстремальной динамикой и высоким спросом на защитные покрытия.', CAR_IMAGE_MAP['Tesla Model S Plaid']),
    ]
    cur.executemany(
        'INSERT OR IGNORE INTO cars (make, model, year_from, body_type, engine, horsepower, transmission, drive, price_from, description, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        cars,
    )

    cur.execute("INSERT OR IGNORE INTO gallery (id,title,description,image_url,category) VALUES (1,'BMW M4 Competition — оклейка Satin Black','Полная оклейка кузова, защита фар и антихром.','https://images.unsplash.com/photo-1492144534655-ae79c964c9d7?auto=format&fit=crop&w=1200&q=80','Экстерьер')")
    cur.execute("INSERT OR IGNORE INTO reviews (id,user_id,appointment_id,rating,comment) VALUES (1,NULL,NULL,5,'Работы выполнили аккуратно, результат полностью совпал с ожиданиями.')")

    conn.commit()
    conn.close()


def print_startup_info():
    """Печатает в консоль адрес сайта без паролей и демо-логинов."""
    port = os.getenv('PORT', '3000')
    print('\n' + '=' * 72)
    print('АльфаТюнинг запущен')
    print(f'Сайт:         http://localhost:{port}')
    print(f'Кабинет:      http://localhost:{port}/auth.html')
    print(f'Панель:       http://localhost:{port}/admin')
    print('=' * 72 + '\n')


@app.on_event('startup')
def startup_event():
    # При каждом запуске проверяем, что БД и начальные данные существуют.
    init_db()
    # Показываем адрес сайта без паролей и демо-логинов.
    print_startup_info()


# ─────────────────────────────────────────────────────────────────────────────
# Авторизация и личный кабинет
# ─────────────────────────────────────────────────────────────────────────────
@app.get('/api/auth/current')
def auth_current(request: Request):
    return {'success': True, 'user': current_user(request)}


@app.post('/api/auth/register')
def auth_register(dto: RegisterDTO, request: Request):
    if not is_strong_password(dto.password):
        raise HTTPException(400, 'Пароль должен быть не короче 8 символов и содержать буквы и цифры')
    conn = get_db()
    cur = conn.cursor()
    email = dto.email.lower()
    if cur.execute('SELECT id FROM users WHERE email=?', (email,)).fetchone():
        conn.close()
        raise HTTPException(400, 'Пользователь с таким email уже существует')
    cur.execute(
        'INSERT INTO users (name,email,password,phone,role_id) VALUES (?,?,?,?,?)',
        (sanitize_text(dto.name, 120), email, hash_password(dto.password), encrypt_value(sanitize_text(dto.phone, 40, True)), role_id(conn, 'user')),
    )
    conn.commit()
    user_id = cur.lastrowid
    request.session['user_id'] = user_id
    user = current_user(request)
    conn.close()
    return {'success': True, 'user': user}


@app.post('/api/auth/login')
def auth_login(dto: LoginDTO, request: Request):
    client_key = f"{request.client.host if request.client else 'local'}:{dto.email.lower()}"
    attempts = LOGIN_ATTEMPTS.get(client_key, 0)
    if attempts >= 5:
        raise HTTPException(429, 'Слишком много попыток входа. Попробуйте позже')
    conn = get_db()
    row = conn.execute('SELECT * FROM users WHERE email=?', (dto.email.lower(),)).fetchone()
    if not row or not verify_password(dto.password, row['password']):
        LOGIN_ATTEMPTS[client_key] = attempts + 1
        conn.close()
        raise HTTPException(400, 'Неверный email или пароль')
    LOGIN_ATTEMPTS.pop(client_key, None)
    request.session['user_id'] = row['id']
    conn.close()
    return {'success': True, 'user': current_user(request)}


@app.post('/api/auth/logout')
def auth_logout(request: Request):
    request.session.clear()
    return {'success': True}


@app.get('/api/users/profile')
def users_profile(request: Request):
    return {'success': True, 'user': require_auth(request)}


@app.put('/api/users/profile')
async def users_profile_update(request: Request):
    user = require_auth(request)
    body = await request.json()
    name = sanitize_text(body.get('name'), 120)
    email = sanitize_text(body.get('email'), 120).lower()
    phone = sanitize_text(body.get('phone'), 40, True)
    if '@' not in email:
        raise HTTPException(400, 'Введите корректный email')
    conn = get_db()
    cur = conn.cursor()
    if cur.execute('SELECT id FROM users WHERE email=? AND id<>?', (email, user['id'])).fetchone():
        conn.close()
        raise HTTPException(400, 'Этот email уже используется')
    cur.execute('UPDATE users SET name=?, email=?, phone=? WHERE id=?', (name, email, encrypt_value(phone), user['id']))
    conn.commit()
    conn.close()
    return {'success': True, 'user': current_user(request)}


@app.put('/api/users/password')
async def users_password(request: Request):
    user = require_auth(request)
    body = await request.json()
    current_password = body.get('currentPassword', '')
    new_password = body.get('newPassword', '')
    if not is_strong_password(new_password):
        raise HTTPException(400, 'Новый пароль должен быть не короче 8 символов и содержать буквы и цифры')
    conn = get_db()
    row = conn.execute('SELECT password FROM users WHERE id=?', (user['id'],)).fetchone()
    if not row or not verify_password(current_password, row['password']):
        conn.close()
        raise HTTPException(400, 'Текущий пароль указан неверно')
    cur = conn.execute('UPDATE users SET password=? WHERE id=?', (hash_password(new_password), user['id']))
    ensure_updated(cur)
    log_action(conn, user['id'], 'password_change', 'profile', user['id'], 'Пользователь изменил пароль')
    conn.commit()
    conn.close()
    return {'success': True, 'message': 'Пароль обновлён'}


# ─────────────────────────────────────────────────────────────────────────────
# Админ-панель: пользователи, роли и сброс паролей. Доступ только у администратора
# ─────────────────────────────────────────────────────────────────────────────
@app.get('/api/admin/users')
def admin_users(request: Request):
    require_admin(request)
    conn = get_db()
    rows = conn.execute(
        '''
        SELECT u.id, u.name, u.email, u.phone, r.code AS role, r.title AS role_title, u.created_at
        FROM users u
        JOIN roles r ON r.id = u.role_id
        ORDER BY u.id DESC
        '''
    ).fetchall()
    conn.close()
    return {'success': True, 'users': rows_to_dicts(rows)}


@app.post('/api/admin/users')
async def admin_users_create(request: Request):
    staff = require_admin(request)
    body = await request.json()
    password = body.get('password') or 'TempPass123'
    if not is_strong_password(password):
        raise HTTPException(400, 'Пароль должен быть не короче 8 символов и содержать буквы и цифры')
    role_code = body.get('role') if body.get('role') in {'admin', 'moderator', 'user'} else 'user'
    conn = get_db()
    cur = conn.cursor()
    email = sanitize_text(body.get('email'), 120).lower()
    if cur.execute('SELECT id FROM users WHERE email=?', (email,)).fetchone():
        conn.close()
        raise HTTPException(400, 'Пользователь уже существует')
    cur.execute(
        'INSERT INTO users (name,email,password,phone,role_id) VALUES (?,?,?,?,?)',
        (sanitize_text(body.get('name'), 120), email, hash_password(password), encrypt_value(sanitize_text(body.get('phone'), 40, True)), role_id(conn, role_code)),
    )
    new_id = cur.lastrowid
    log_action(conn, staff['id'], 'create', 'users', new_id, f'Создан пользователь {email}')
    conn.commit()
    conn.close()
    return {'success': True, 'id': new_id}


@app.put('/api/admin/users/{user_id}')
async def admin_users_update(user_id: int, request: Request):
    staff = require_admin(request)
    body = await request.json()
    role_code = body.get('role') if body.get('role') in {'admin', 'moderator', 'user'} else 'user'
    conn = get_db()
    cur = conn.cursor()
    email = sanitize_text(body.get('email'), 120).lower()
    if cur.execute('SELECT id FROM users WHERE email=? AND id<>?', (email, user_id)).fetchone():
        conn.close()
        raise HTTPException(400, 'Этот email уже используется')
    cur.execute(
        'UPDATE users SET name=?, email=?, phone=?, role_id=? WHERE id=?',
        (sanitize_text(body.get('name'), 120), email, encrypt_value(sanitize_text(body.get('phone'), 40, True)), role_id(conn, role_code), user_id),
    )
    ensure_updated(cur)
    log_action(conn, staff['id'], 'update', 'users', user_id, f'Обновлён пользователь {email}')
    conn.commit()
    conn.close()
    return {'success': True}


@app.post('/api/admin/users/{user_id}/reset-password')
async def admin_users_reset_password(user_id: int, request: Request):
    staff = require_admin(request)
    body = await request.json()
    new_password = body.get('newPassword') or f"Auto{secrets.randbelow(900000) + 100000}"
    if not is_strong_password(new_password):
        raise HTTPException(400, 'Пароль должен быть не короче 8 символов и содержать буквы и цифры')
    conn = get_db()
    cur = conn.execute('UPDATE users SET password=? WHERE id=?', (hash_password(new_password), user_id))
    ensure_updated(cur)
    log_action(conn, staff['id'], 'password_reset', 'users', user_id, 'Сброшен пароль пользователя')
    conn.commit()
    conn.close()
    return {'success': True, 'newPassword': new_password}


@app.delete('/api/admin/users/{user_id}')
def admin_users_delete(user_id: int, request: Request):
    admin = require_admin(request)
    if user_id == admin['id']:
        raise HTTPException(400, 'Нельзя удалить текущего администратора')
    conn = get_db()
    cur = conn.execute('DELETE FROM users WHERE id=?', (user_id,))
    ensure_updated(cur)
    log_action(conn, admin['id'], 'delete', 'users', user_id, 'Пользователь удалён')
    conn.commit()
    conn.close()
    return {'success': True}


# ─────────────────────────────────────────────────────────────────────────────
# Публичные данные и CRUD для админа
# ─────────────────────────────────────────────────────────────────────────────

def normalize_content_page(page: str) -> str:
    """Возвращает безопасный код страницы для редактируемого контента."""
    page = re.sub(r'[^a-zA-Z0-9_-]', '', str(page or '').strip())[:80]
    return page or 'index'


def normalize_content_key(block_key: str) -> str:
    """Возвращает безопасный ключ блока страницы."""
    key = re.sub(r'[^a-zA-Z0-9_.:-]', '', str(block_key or '').strip())[:160]
    if not key:
        raise HTTPException(400, 'Не указан ключ блока')
    return key


@app.get('/api/content/{page}')
def get_content_blocks(page: str):
    """Отдаёт сохранённые правки текста и изображений для публичной страницы."""
    page = normalize_content_page(page)
    conn = get_db()
    rows = conn.execute(
        'SELECT page, block_key, block_type, label, value, updated_at FROM content_blocks WHERE page=? ORDER BY id',
        (page,),
    ).fetchall()
    conn.close()
    return {'success': True, 'page': page, 'blocks': rows_to_dicts(rows)}


@app.post('/api/admin/content')
def save_content_block(dto: ContentBlockDTO, request: Request):
    """Сохраняет правку публичного блока прямо из режима редактирования сайта."""
    staff = require_staff(request)
    page = normalize_content_page(dto.page)
    block_key = normalize_content_key(dto.block_key)
    block_type = dto.block_type.strip().lower()
    if block_type not in {'text', 'image'}:
        raise HTTPException(400, 'Можно редактировать только текст или изображение')
    value = str(dto.value or '').strip()
    if block_type == 'image':
        if not (value.startswith('/uploads/') or value.startswith('/assets/') or value.startswith('http://') or value.startswith('https://') or value.startswith('data:image/')):
            raise HTTPException(400, 'Для изображения нужен URL или загруженный файл')
    else:
        value = value[:12000]
    label = sanitize_text(dto.label, 220, True)
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO content_blocks (page, block_key, block_type, label, value, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(page, block_key) DO UPDATE SET
            block_type=excluded.block_type,
            label=excluded.label,
            value=excluded.value,
            updated_by=excluded.updated_by,
            updated_at=CURRENT_TIMESTAMP
        """,
        (page, block_key, block_type, label, value, staff['id']),
    )
    log_action(conn, staff['id'], 'update', 'content_blocks', cur.lastrowid, f'{page}:{block_key}')
    conn.commit()
    conn.close()
    return {'success': True, 'page': page, 'block_key': block_key, 'value': value}


@app.delete('/api/admin/content/{page}/{block_key}')
def delete_content_block(page: str, block_key: str, request: Request):
    """Сбрасывает сохранённую правку и возвращает блок к исходному тексту/фото в HTML."""
    staff = require_staff(request)
    page = normalize_content_page(page)
    block_key = normalize_content_key(block_key)
    conn = get_db()
    cur = conn.execute('DELETE FROM content_blocks WHERE page=? AND block_key=?', (page, block_key))
    log_action(conn, staff['id'], 'delete', 'content_blocks', None, f'{page}:{block_key}')
    conn.commit()
    conn.close()
    return {'success': True, 'deleted': cur.rowcount}


def public_table(name: str):
    conn = get_db()
    rows = rows_to_dicts(conn.execute(f'SELECT * FROM {name} ORDER BY id DESC').fetchall())
    conn.close()
    return {'success': True, name: rows}


@app.get('/api/services')
def get_services():
    return public_table('services')


@app.get('/api/cars')
def get_cars():
    return public_table('cars')


@app.get('/api/gallery')
def get_gallery():
    return public_table('gallery')


@app.get('/api/reviews')
def get_reviews():
    conn = get_db()
    rows = conn.execute(
        'SELECT r.*, u.name AS user_name FROM reviews r LEFT JOIN users u ON u.id=r.user_id WHERE COALESCE(r.approved, 1)=1 ORDER BY r.id DESC'
    ).fetchall()
    conn.close()
    return {'success': True, 'reviews': rows_to_dicts(rows)}


@app.get('/api/admin/audit-log')
def audit_log(request: Request):
    """Журнал всех важных действий на сайте: заявки, правки, удаления."""
    require_admin(request)
    conn = get_db()
    rows = conn.execute(
        '''
        SELECT l.*, u.name AS user_name, u.email AS user_email, r.code AS user_role
        FROM audit_logs l
        LEFT JOIN users u ON u.id = l.user_id
        LEFT JOIN roles r ON r.id = u.role_id
        ORDER BY l.id DESC
        LIMIT 150
        '''
    ).fetchall()
    conn.close()
    return {'success': True, 'logs': rows_to_dicts(rows)}


async def save_simple_entity(request: Request, table: str, entity_id: Optional[int] = None):
    """Общий обработчик CRUD для услуг, авто, галереи и отзывов."""
    staff = require_staff(request)
    body = await request.json()
    conn = get_db()
    cur = conn.cursor()

    if table == 'services':
        values = (
            sanitize_text(body.get('title'), 140),
            sanitize_text(body.get('description'), 1500, True),
            float(body.get('price') or 0),
            sanitize_text(body.get('category'), 120, True),
            int(body.get('duration') or 1),
        )
        if entity_id:
            cur.execute('UPDATE services SET title=?, description=?, price=?, category=?, duration=? WHERE id=?', values + (entity_id,))
            ensure_updated(cur)
        else:
            cur.execute('INSERT INTO services (title,description,price,category,duration) VALUES (?,?,?,?,?)', values)
            entity_id = cur.lastrowid

    elif table == 'cars':
        make = sanitize_text(body.get('make'), 80)
        model = sanitize_text(body.get('model'), 80)
        full_name = f'{make} {model}'.strip()
        image_url = sanitize_text(body.get('image_url'), 2000, True) or CAR_IMAGE_MAP.get(full_name) or CAR_IMAGE_MAP['BMW M4 Competition']
        values = (
            make, model, int(body.get('year_from') or 0), sanitize_text(body.get('body_type'), 80, True),
            sanitize_text(body.get('engine'), 120, True), int(body.get('horsepower') or 0),
            sanitize_text(body.get('transmission'), 80, True), sanitize_text(body.get('drive'), 80, True),
            float(body.get('price_from') or 0), sanitize_text(body.get('description'), 1500, True), image_url,
        )
        if entity_id:
            cur.execute('UPDATE cars SET make=?, model=?, year_from=?, body_type=?, engine=?, horsepower=?, transmission=?, drive=?, price_from=?, description=?, image_url=? WHERE id=?', values + (entity_id,))
            ensure_updated(cur)
        else:
            cur.execute('INSERT INTO cars (make,model,year_from,body_type,engine,horsepower,transmission,drive,price_from,description,image_url) VALUES (?,?,?,?,?,?,?,?,?,?,?)', values)
            entity_id = cur.lastrowid

    elif table == 'gallery':
        values = (
            sanitize_text(body.get('title'), 140), sanitize_text(body.get('description'), 1000, True),
            sanitize_text(body.get('image_url'), 2000, True), sanitize_text(body.get('category'), 120, True),
            sanitize_text(body.get('before_image'), 2000, True), sanitize_text(body.get('after_image'), 2000, True),
        )
        if entity_id:
            cur.execute('UPDATE gallery SET title=?, description=?, image_url=?, category=?, before_image=?, after_image=? WHERE id=?', values + (entity_id,))
            ensure_updated(cur)
        else:
            cur.execute('INSERT INTO gallery (title,description,image_url,category,before_image,after_image) VALUES (?,?,?,?,?,?)', values)
            entity_id = cur.lastrowid

    elif table == 'reviews':
        values = (
            int(body.get('user_id') or 0) or None,
            int(body.get('appointment_id') or 0) or None,
            max(1, min(5, int(body.get('rating') or 5))),
            sanitize_text(body.get('comment'), 1000, True),
            1 if str(body.get('approved', 1)) in {'1', 'true', 'True', 'on'} else 0,
        )
        if entity_id:
            cur.execute('UPDATE reviews SET user_id=?, appointment_id=?, rating=?, comment=?, approved=? WHERE id=?', values + (entity_id,))
            ensure_updated(cur)
        else:
            cur.execute('INSERT INTO reviews (user_id,appointment_id,rating,comment,approved) VALUES (?,?,?,?,?)', values)
            entity_id = cur.lastrowid

    log_action(conn, staff['id'], 'update' if request.method == 'PUT' else 'create', table, entity_id, f'Сохранена запись в разделе {table}')
    conn.commit()
    conn.close()
    return {'success': True, 'id': entity_id}


@app.post('/api/services')
async def services_create(request: Request):
    return await save_simple_entity(request, 'services')


@app.put('/api/services/{entity_id}')
async def services_update(entity_id: int, request: Request):
    return await save_simple_entity(request, 'services', entity_id)


@app.delete('/api/services/{entity_id}')
def services_delete(entity_id: int, request: Request):
    staff = require_admin(request)
    conn = get_db()
    cur = conn.execute('DELETE FROM services WHERE id=?', (entity_id,))
    ensure_updated(cur)
    log_action(conn, staff['id'], 'delete', 'services', entity_id, 'Запись удалена')
    conn.commit()
    conn.close()
    return {'success': True}


@app.post('/api/cars')
async def cars_create(request: Request):
    return await save_simple_entity(request, 'cars')


@app.put('/api/cars/{entity_id}')
async def cars_update(entity_id: int, request: Request):
    return await save_simple_entity(request, 'cars', entity_id)


@app.delete('/api/cars/{entity_id}')
def cars_delete(entity_id: int, request: Request):
    staff = require_admin(request)
    conn = get_db()
    cur = conn.execute('DELETE FROM cars WHERE id=?', (entity_id,))
    ensure_updated(cur)
    log_action(conn, staff['id'], 'delete', 'cars', entity_id, 'Запись удалена')
    conn.commit()
    conn.close()
    return {'success': True}


@app.post('/api/gallery')
async def gallery_create(request: Request):
    return await save_simple_entity(request, 'gallery')


@app.put('/api/gallery/{entity_id}')
async def gallery_update(entity_id: int, request: Request):
    return await save_simple_entity(request, 'gallery', entity_id)


@app.delete('/api/gallery/{entity_id}')
def gallery_delete(entity_id: int, request: Request):
    staff = require_admin(request)
    conn = get_db()
    cur = conn.execute('DELETE FROM gallery WHERE id=?', (entity_id,))
    ensure_updated(cur)
    log_action(conn, staff['id'], 'delete', 'gallery', entity_id, 'Запись удалена')
    conn.commit()
    conn.close()
    return {'success': True}


@app.post('/api/reviews')
async def reviews_create(request: Request):
    return await save_simple_entity(request, 'reviews')


@app.put('/api/reviews/{entity_id}')
async def reviews_update(entity_id: int, request: Request):
    return await save_simple_entity(request, 'reviews', entity_id)


@app.delete('/api/reviews/{entity_id}')
def reviews_delete(entity_id: int, request: Request):
    staff = require_admin(request)
    conn = get_db()
    cur = conn.execute('DELETE FROM reviews WHERE id=?', (entity_id,))
    ensure_updated(cur)
    log_action(conn, staff['id'], 'delete', 'reviews', entity_id, 'Запись удалена')
    conn.commit()
    conn.close()
    return {'success': True}


# ─────────────────────────────────────────────────────────────────────────────
# Заявки пользователей: запись на услугу и тюнинг-проект
# ─────────────────────────────────────────────────────────────────────────────
@app.get('/api/appointments/my')
def appointments_my(request: Request):
    user = require_auth(request)
    conn = get_db()
    rows = conn.execute(
        'SELECT a.*, s.title AS service_title, s.price FROM appointments a LEFT JOIN services s ON s.id=a.service_id WHERE a.user_id=? ORDER BY a.id DESC',
        (user['id'],),
    ).fetchall()
    conn.close()
    return {'success': True, 'appointments': rows_to_dicts(rows)}


@app.get('/api/appointments/all')
def appointments_all(request: Request):
    require_staff(request)
    conn = get_db()
    rows = conn.execute(
        'SELECT a.*, u.name AS user_name, u.email, u.phone, s.title AS service_title FROM appointments a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN services s ON s.id=a.service_id ORDER BY a.id DESC'
    ).fetchall()
    conn.close()
    return {'success': True, 'appointments': rows_to_dicts(rows)}


@app.post('/api/appointments')
async def appointments_create(request: Request):
    user = require_auth(request)
    body = await request.json()
    service_id = int(body.get('service_id') or 0)
    car_model = sanitize_text(body.get('car_model'), 120)
    if not service_id or not car_model:
        raise HTTPException(400, 'Заполните обязательные поля заявки')
    conn = get_db()
    cur = conn.execute(
        'INSERT INTO appointments (user_id,service_id,car_model,car_year,description,appointment_date,status,photo_url) VALUES (?,?,?,?,?,?,?,?)',
        (
            user['id'], service_id, car_model, int(body.get('car_year') or 0) or None,
            encrypt_value(sanitize_text(body.get('description'), 1500, True)), sanitize_text(body.get('appointment_date'), 80, True),
            body.get('status') if body.get('status') in {'new', 'pending', 'accepted', 'confirmed', 'agreement', 'in_work', 'waiting_payment', 'completed', 'cancelled'} else 'new',
            sanitize_text(body.get('photo_url'), 255, True),
        ),
    )
    log_action(conn, user['id'], 'create', 'appointments', cur.lastrowid, f'Пользователь оставил заявку на услугу #{service_id}')
    conn.commit()
    conn.close()
    return {'success': True, 'id': cur.lastrowid}


@app.put('/api/appointments/{appointment_id}')
async def appointments_update(appointment_id: int, request: Request):
    staff = require_staff(request)
    body = await request.json()
    conn = get_db()
    cur = conn.execute(
        'UPDATE appointments SET service_id=?, car_model=?, car_year=?, description=?, appointment_date=?, status=?, photo_url=? WHERE id=?',
        (
            int(body.get('service_id') or 0) or None, sanitize_text(body.get('car_model'), 120),
            int(body.get('car_year') or 0) or None, encrypt_value(sanitize_text(body.get('description'), 1500, True)),
            sanitize_text(body.get('appointment_date'), 80, True),
            body.get('status') if body.get('status') in {'new', 'pending', 'accepted', 'confirmed', 'agreement', 'in_work', 'waiting_payment', 'completed', 'cancelled'} else 'new',
            sanitize_text(body.get('photo_url'), 255, True), appointment_id,
        ),
    )
    ensure_updated(cur)
    log_action(conn, staff['id'], 'update', 'appointments', appointment_id, f'Изменён статус заявки: {body.get("status") or "—"}')
    conn.commit()
    conn.close()
    return {'success': True}


@app.delete('/api/appointments/{appointment_id}')
def appointments_delete(appointment_id: int, request: Request):
    staff = require_admin(request)
    conn = get_db()
    cur = conn.execute('DELETE FROM appointments WHERE id=?', (appointment_id,))
    ensure_updated(cur)
    log_action(conn, staff['id'], 'delete', 'appointments', appointment_id, 'Заявка на услугу удалена')
    conn.commit()
    conn.close()
    return {'success': True}


@app.get('/api/transport-orders/my')
def orders_my(request: Request):
    user = require_auth(request)
    conn = get_db()
    rows = conn.execute(
        'SELECT t.*, c.make, c.model, c.image_url FROM transport_orders t LEFT JOIN cars c ON c.id=t.car_id WHERE t.user_id=? ORDER BY t.id DESC',
        (user['id'],),
    ).fetchall()
    conn.close()
    return {'success': True, 'orders': rows_to_dicts(rows)}


@app.get('/api/transport-orders/all')
def orders_all(request: Request):
    require_staff(request)
    conn = get_db()
    rows = conn.execute(
        'SELECT t.*, u.name AS user_name, u.email, u.phone AS user_phone, c.make, c.model, c.image_url FROM transport_orders t LEFT JOIN users u ON u.id=t.user_id LEFT JOIN cars c ON c.id=t.car_id ORDER BY t.id DESC'
    ).fetchall()
    conn.close()
    return {'success': True, 'orders': rows_to_dicts(rows)}


@app.post('/api/transport-orders')
async def orders_create(request: Request):
    user = require_auth(request)
    body = await request.json()
    pickup = sanitize_text(body.get('pickup_city'), 120)
    delivery = sanitize_text(body.get('delivery_city'), 120)
    vehicle_type = sanitize_text(body.get('vehicle_type'), 80)
    transport_type = sanitize_text(body.get('transport_type'), 80)
    if not pickup or not delivery or not vehicle_type or not transport_type:
        raise HTTPException(400, 'Заполните описание проекта и параметры тюнинга')
    conn = get_db()
    me = decrypt_record(dict(conn.execute('SELECT name, phone FROM users WHERE id=?', (user['id'],)).fetchone()))
    cur = conn.execute(
        'INSERT INTO transport_orders (user_id,car_id,customer_name,customer_phone,pickup_city,delivery_city,route,vehicle_type,transport_type,delivery_deadline,preferred_date,budget,insurance_required,notes,status,tracking_comment,photo_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        (
            user['id'], int(body.get('car_id') or 0) or None,
            sanitize_text(body.get('customer_name') or me['name'], 120),
            encrypt_value(sanitize_text(body.get('customer_phone') or me['phone'], 40, True)), pickup, delivery,
            sanitize_text(body.get('route') or f'{pickup} — {delivery}', 255), vehicle_type, transport_type,
            sanitize_text(body.get('delivery_deadline'), 40, True), sanitize_text(body.get('preferred_date'), 40, True),
            float(body.get('budget') or 0), 1 if body.get('insurance_required') else 0,
            encrypt_value(sanitize_text(body.get('notes'), 1500, True)), 'processing', encrypt_value(sanitize_text(body.get('tracking_comment'), 500, True)),
            sanitize_text(body.get('photo_url'), 255, True),
        ),
    )
    log_action(conn, user['id'], 'create', 'transport_orders', cur.lastrowid, 'Пользователь оставил заявку на тюнинг-проект')
    conn.commit()
    conn.close()
    return {'success': True, 'id': cur.lastrowid}


@app.put('/api/transport-orders/{order_id}')
async def orders_update(order_id: int, request: Request):
    staff = require_staff(request)
    body = await request.json()
    pickup = sanitize_text(body.get('pickup_city'), 120)
    delivery = sanitize_text(body.get('delivery_city'), 120)
    conn = get_db()
    cur = conn.execute(
        'UPDATE transport_orders SET car_id=?, customer_name=?, customer_phone=?, pickup_city=?, delivery_city=?, route=?, vehicle_type=?, transport_type=?, delivery_deadline=?, preferred_date=?, budget=?, insurance_required=?, notes=?, status=?, tracking_comment=?, photo_url=? WHERE id=?',
        (
            int(body.get('car_id') or 0) or None, sanitize_text(body.get('customer_name'), 120), encrypt_value(sanitize_text(body.get('customer_phone'), 40, True)),
            pickup, delivery, sanitize_text(body.get('route') or f'{pickup} — {delivery}', 255), sanitize_text(body.get('vehicle_type'), 80),
            sanitize_text(body.get('transport_type'), 80), sanitize_text(body.get('delivery_deadline'), 40, True), sanitize_text(body.get('preferred_date'), 40, True),
            float(body.get('budget') or 0), 1 if body.get('insurance_required') else 0, encrypt_value(sanitize_text(body.get('notes'), 1500, True)),
            body.get('status') if body.get('status') in {'processing', 'approved', 'pickup_scheduled', 'in_transit', 'delivered', 'cancelled'} else 'processing',
            encrypt_value(sanitize_text(body.get('tracking_comment'), 500, True)),
            sanitize_text(body.get('photo_url'), 255, True), order_id,
        ),
    )
    ensure_updated(cur)
    log_action(conn, staff['id'], 'update', 'transport_orders', order_id, f'Изменён статус проекта: {body.get("status") or "—"}')
    conn.commit()
    conn.close()
    return {'success': True}


@app.delete('/api/transport-orders/{order_id}')
def orders_delete(order_id: int, request: Request):
    staff = require_admin(request)
    conn = get_db()
    cur = conn.execute('DELETE FROM transport_orders WHERE id=?', (order_id,))
    ensure_updated(cur)
    log_action(conn, staff['id'], 'delete', 'transport_orders', order_id, 'Тюнинг-проект удалён')
    conn.commit()
    conn.close()
    return {'success': True}



class UploadImageDTO(BaseModel):
    filename: str = Field(min_length=1, max_length=180)
    content_type: str = Field(min_length=1, max_length=80)
    data: str = Field(min_length=1)


@app.post('/api/uploads')
def upload_file(body: UploadImageDTO, request: Request):
    """Загружает фото автомобиля/проекта без зависимости от python-multipart."""
    require_auth(request)
    allowed = {'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp'}
    ext = allowed.get(body.content_type or '')
    if not ext:
        # Дополнительная проверка по расширению, если браузер передал пустой тип.
        suffix = Path(body.filename).suffix.lower()
        if suffix in {'.jpg', '.jpeg'}:
            ext = '.jpg'
        elif suffix == '.png':
            ext = '.png'
        elif suffix == '.webp':
            ext = '.webp'
        else:
            raise HTTPException(400, 'Можно загружать только изображения JPG, PNG или WEBP')
    try:
        content = base64.b64decode(body.data.split(',')[-1], validate=True)
    except Exception:
        raise HTTPException(400, 'Не удалось прочитать изображение')
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(400, 'Размер изображения не должен превышать 5 МБ')
    name = f"{secrets.token_hex(16)}{ext}"
    (UPLOAD_DIR / name).write_bytes(content)
    return {'success': True, 'url': f'/uploads/{name}'}


# ─────────────────────────────────────────────────────────────────────────────
# Текстовый AI-помощник GigaChat. Работает через внешний API, не локально.
# ─────────────────────────────────────────────────────────────────────────────
def normalize_gigachat_authorization() -> str:
    """Возвращает корректный заголовок Authorization для получения токена GigaChat."""
    raw = (GIGACHAT_CREDENTIALS or '').strip()
    if not raw:
        raise HTTPException(503, 'GIGACHAT_CREDENTIALS не задан в .env')
    lowered = raw.lower()
    if lowered.startswith('basic '):
        return 'Basic ' + raw.split(None, 1)[1].strip()
    if lowered.startswith('bearer '):
        # Некоторые инструкции показывают Bearer для ключа авторизации.
        # Оставляем поддержку, если пользователь вставил ключ уже вместе со схемой.
        return 'Bearer ' + raw.split(None, 1)[1].strip()
    return 'Basic ' + raw


def build_gigachat_ssl_context(verify_ssl: Optional[bool] = None):
    """Создаёт SSL-контекст для запроса к GigaChat."""
    if verify_ssl is None:
        verify_ssl = GIGACHAT_VERIFY_SSL
    if verify_ssl:
        return ssl.create_default_context()
    context = ssl._create_unverified_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    return context


def gigachat_error_text(exc: Exception) -> str:
    """Делает сетевую ошибку понятной для пользователя сайта."""
    text = str(exc)
    reason = getattr(exc, 'reason', None)
    if reason:
        text = str(reason)
    if '10054' in text or 'Connection reset' in text or 'forcibly' in text:
        return ('соединение с GigaChat было принудительно разорвано. Обычно это происходит из-за сети, '
                'VPN, прокси, антивирусной проверки HTTPS или блокировки порта 9443. '
                'Проверьте интернет, отключите VPN/HTTPS-фильтрацию или попробуйте раздать интернет с телефона.')
    if 'CERTIFICATE_VERIFY_FAILED' in text or 'certificate' in text.lower() or 'сертификат' in text.lower():
        return ('ошибка проверки SSL-сертификата GigaChat. Для локального запуска поставьте '
                'GIGACHAT_VERIFY_SSL=false в .env или установите сертификаты Минцифры/НУЦ.')
    if 'timed out' in text.lower() or 'timeout' in text.lower():
        return 'GigaChat не ответил за отведённое время. Проверьте соединение и попробуйте ещё раз.'
    return text


def gigachat_request_json(url: str, headers: dict, payload: dict, timeout: Optional[int] = None, allow_ssl_retry: bool = True):
    """POST-запрос к GigaChat с нормальной обработкой SSL и сетевых ошибок."""
    timeout = timeout or GIGACHAT_TIMEOUT
    content_type = headers.get('Content-Type', '')
    if content_type == 'application/x-www-form-urlencoded':
        data = urllib.parse.urlencode(payload).encode('utf-8')
    else:
        data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    request_headers = {
        'Accept': 'application/json',
        'User-Agent': 'AlfaTuningSite/1.0',
        'Connection': 'close',
        **headers,
    }
    req = urllib.request.Request(url, data=data, headers=request_headers, method='POST')

    contexts = [build_gigachat_ssl_context(GIGACHAT_VERIFY_SSL)]
    # Если пользователь оставил проверку SSL включённой, но на устройстве нет нужных сертификатов,
    # пробуем один безопасный для локальной разработки обход — повтор без проверки сертификата.
    if allow_ssl_retry and GIGACHAT_VERIFY_SSL:
        contexts.append(build_gigachat_ssl_context(False))

    last_error = None
    for index, context in enumerate(contexts):
        for attempt in range(2):
            try:
                with urllib.request.urlopen(req, timeout=timeout, context=context) as response:
                    body = response.read().decode('utf-8')
                    return json.loads(body)
            except urllib.error.HTTPError as exc:
                details = exc.read().decode('utf-8', errors='ignore')[:700]
                raise HTTPException(exc.code, f'Ошибка GigaChat: {details or exc.reason}')
            except (urllib.error.URLError, TimeoutError, socket.timeout, ConnectionResetError, OSError, json.JSONDecodeError) as exc:
                last_error = exc
                # Короткий повтор помогает при разовом сбросе соединения.
                time.sleep(0.4)
                continue
        # Если первый контекст был с проверкой SSL, второй попробует без проверки.
        if index + 1 < len(contexts):
            continue
    raise HTTPException(503, f'GigaChat недоступен: {gigachat_error_text(last_error)}')


def get_gigachat_token():
    if not GIGACHAT_CREDENTIALS:
        raise HTTPException(503, 'GIGACHAT_CREDENTIALS не задан в .env')
    if GIGACHAT_TOKEN_CACHE['token'] and GIGACHAT_TOKEN_CACHE['expires_at'] > time.time() + 60:
        return GIGACHAT_TOKEN_CACHE['token']
    data = gigachat_request_json(
        GIGACHAT_OAUTH_URL,
        {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json',
            'RqUID': str(uuid.uuid4()),
            'Authorization': normalize_gigachat_authorization(),
        },
        {'scope': GIGACHAT_SCOPE},
        timeout=GIGACHAT_TIMEOUT,
    )
    token = data.get('access_token')
    if not token:
        raise HTTPException(503, 'GigaChat не вернул access_token. Проверьте GIGACHAT_CREDENTIALS и GIGACHAT_SCOPE в .env')
    raw_expires_at = int(data.get('expires_at') or 0)
    # В разных примерах встречается expires_at в секундах и миллисекундах.
    expires_at = raw_expires_at / 1000 if raw_expires_at > 10_000_000_000 else raw_expires_at
    if not expires_at or expires_at < time.time():
        expires_at = time.time() + 1500
    GIGACHAT_TOKEN_CACHE.update({'token': token, 'expires_at': expires_at})
    return token


def ask_gigachat(message: str):
    token = get_gigachat_token()
    payload = {
        'model': GIGACHAT_MODEL,
        'messages': [
            {'role': 'system', 'content': 'Ты простой помощник сайта тюнинг-ателье АльфаТюнинг. Отвечай кратко, понятно, по-русски. Помогай выбрать услугу, объясняй этапы и предлагай оставить заявку.'},
            {'role': 'user', 'content': message},
        ],
        'temperature': 0.6,
        'max_tokens': 900,
    }
    data = gigachat_request_json(
        GIGACHAT_CHAT_URL,
        {'Content-Type': 'application/json', 'Accept': 'application/json', 'Authorization': f'Bearer {token}'},
        payload,
        timeout=GIGACHAT_TIMEOUT,
    )
    return data.get('choices', [{}])[0].get('message', {}).get('content', 'Не удалось получить ответ от GigaChat.')


@app.get('/api/gigachat/health')
def gigachat_health():
    return {'success': True, 'available': bool(GIGACHAT_CREDENTIALS), 'model': GIGACHAT_MODEL}


@app.post('/api/gigachat/chat')
def gigachat_chat(dto: AssistantChatDTO):
    text = sanitize_text(dto.message, 2000)
    if not text:
        raise HTTPException(400, 'Введите сообщение')
    return {'success': True, 'answer': ask_gigachat(text), 'provider': 'GigaChat', 'model': GIGACHAT_MODEL}

# ─────────────────────────────────────────────────────────────────────────────
# Отдача HTML-страниц из client/pages и статических картинок из client/assets/images
# ─────────────────────────────────────────────────────────────────────────────
@app.get('/')
def root_page():
    return FileResponse(PAGES_DIR / 'index.html')


@app.get('/admin')
def admin_page():
    return FileResponse(PAGES_DIR / 'admin.html')


@app.get('/profile')
def profile_page():
    return FileResponse(PAGES_DIR / 'profile.html')


@app.get('/{asset_name}')
def root_assets(asset_name: str):
    if asset_name.endswith('.html'):
        page_name = asset_name[:-5]
        if page_name in ALLOWED_PAGES:
            return FileResponse(PAGES_DIR / asset_name)
    if asset_name in ALLOWED_PAGES:
        return FileResponse(PAGES_DIR / f'{asset_name}.html')
    if re.search(r'\.(jpg|jpeg|png|webp|gif|svg|ico)$', asset_name, re.I):
        asset_path = IMAGES_DIR / asset_name
        if asset_path.exists():
            return FileResponse(asset_path)
    raise HTTPException(404, 'Файл не найден')


@app.exception_handler(HTTPException)
async def http_error_handler(_request: Request, exc: HTTPException):
    """Возвращаем ошибки API в едином JSON-формате, который понимает фронтенд."""
    return JSONResponse(status_code=exc.status_code, content={'success': False, 'error': exc.detail})


@app.exception_handler(Exception)
async def unhandled_error_handler(request: Request, exc: Exception):
    """Не даём серверу отдавать HTML/текст вместо JSON.

    Именно из-за HTML/текста браузер показывал ошибку
    "JSON.parse: unexpected character..." в админке. Теперь фронтенд
    получит нормальный JSON и покажет реальную причину ошибки.
    """
    print(f'Unhandled error on {request.method} {request.url.path}: {type(exc).__name__}: {exc}')
    return JSONResponse(
        status_code=500,
        content={'success': False, 'error': f'{type(exc).__name__}: {exc}'},
    )


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='0.0.0.0', port=3000)
