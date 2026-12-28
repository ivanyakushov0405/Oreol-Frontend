# 1) Build the frontend (web/ -> web/dist)
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
COPY web/vendor/ ./vendor/
RUN npm ci
COPY web/ ./
RUN npm run build

# 2) FastAPI backend + built static files
FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./backend/
COPY --from=web /web/dist ./web/dist
ENV DB_NAME=/data/chat.db
# Port comes from compose (APP_PORT); listens on localhost only, nginx faces the internet
CMD ["sh", "-c", "uvicorn backend.main:app --host 127.0.0.1 --port ${APP_PORT:-8100} --proxy-headers --forwarded-allow-ips=127.0.0.1"]
