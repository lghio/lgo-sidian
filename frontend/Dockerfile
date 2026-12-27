FROM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json vite.config.js THIRD_PARTY_NOTICES.md ./
RUN npm ci
COPY src ./src
RUN npm run build

FROM nginx:1.29-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/src-tauri/target/frontend-dist /usr/share/nginx/html
EXPOSE 80
