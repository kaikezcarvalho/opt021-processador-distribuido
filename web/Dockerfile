# Etapa 1: build do React. Contexto = raiz do repositório (para copiar shared/).
FROM node:22-alpine AS build
WORKDIR /app/web
COPY web/package*.json ./
RUN npm install
COPY shared /app/shared
COPY web/ ./
# Porta do painel do RabbitMQ, usada no link do cabeçalho (vem do docker-compose).
ARG RABBITMQ_UI_PORT=15672
ENV VITE_RABBITMQ_UI_PORT=$RABBITMQ_UI_PORT
RUN npm run build

# Etapa 2: só os arquivos estáticos, servidos pelo Nginx.
FROM nginx:1.27-alpine
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/web/dist /usr/share/nginx/html
