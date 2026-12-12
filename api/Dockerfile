# Contexto de build = raiz do repositório, para conseguir copiar a pasta shared/.
FROM node:22-alpine
WORKDIR /app/api
COPY api/package*.json ./
RUN npm install --omit=dev
COPY shared /app/shared
COPY api/ ./
EXPOSE 3000
# node direto (sem npm) para o processo receber SIGTERM do Docker.
CMD ["node", "--import", "tsx", "src/index.ts"]
