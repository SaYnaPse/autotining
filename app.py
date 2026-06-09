"""Точка запуска проекта из корневой папки.

Основная серверная логика находится в server/app.py.
Запуск: python app.py или py -3.13 app.py
"""

import os
import sys
from pathlib import Path

# На Render проект может запускаться не через Docker. Тогда зависимости из папки
# vendor тоже должны быть доступны Python.
VENDOR_DIR = Path(__file__).resolve().parent / 'vendor'
if VENDOR_DIR.exists():
    sys.path.insert(0, str(VENDOR_DIR))

import uvicorn

if __name__ == '__main__':
    uvicorn.run('server.app:app', host='0.0.0.0', port=int(os.getenv('PORT', '3000')))
