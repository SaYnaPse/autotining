"""Точка запуска проекта из корневой папки.

Основная серверная логика находится в server/app.py.
Запуск: python app.py или py -3.13 app.py
"""

import os
import uvicorn

if __name__ == '__main__':
    uvicorn.run('server.app:app', host='0.0.0.0', port=int(os.getenv('PORT', '3000')))
