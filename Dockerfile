# syntax=docker/dockerfile:1
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    DATABASE_PATH=/app/data/garmin.sqlite3
WORKDIR /app

# Dependencies first: this layer is reused from the build cache unless requirements change.
COPY requirements.txt ./
RUN pip install -r requirements.txt && useradd --uid 10001 --no-create-home appuser

COPY app ./app
RUN mkdir -p /app/data && chown 10001 /app/data

USER 10001
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
