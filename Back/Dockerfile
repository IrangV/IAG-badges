# EventFlow API image (FastAPI). It runs as UID 1000 with a read-only root filesystem:
# only /tmp is writable (emptyDir mounted by the chart).
FROM python:3.13.18-slim-trixie

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt \
 && groupadd --system --gid 1000 app \
 && useradd --system --uid 1000 --gid 1000 --no-create-home app
COPY main.py alembic.ini ./
COPY migrations ./migrations

USER 1000:1000
EXPOSE 8080
# Behind Traefik: X-Forwarded-* headers accepted from the cluster's only proxy.
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers", "--forwarded-allow-ips", "*", "--no-access-log"]
