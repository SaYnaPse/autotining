FROM python:3.13-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/vendor

COPY vendor ./vendor
COPY . .

EXPOSE 3000
CMD ["python", "app.py"]
