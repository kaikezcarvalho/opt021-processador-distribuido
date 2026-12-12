/** Configuração da API, lida de variáveis de ambiente (com padrões para rodar local). */
export const config = {
  port: Number(process.env.PORT ?? 3000),
  rabbitUrl: process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
};
