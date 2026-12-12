# Contexto de build = raiz do repositório, para conseguir copiar a pasta shared/.
FROM node:22-alpine
WORKDIR /app/worker
COPY worker/package*.json ./
RUN npm install --omit=dev
COPY shared /app/shared
COPY worker/ ./
# node direto (sem npm) para o processo receber SIGTERM e encerrar com elegância.
CMD ["node", "--import", "tsx", "src/index.ts"]
