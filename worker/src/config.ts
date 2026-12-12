/** Configuração do worker, lida de variáveis de ambiente (com padrões para rodar local). */
export const config = {
  rabbitUrl: process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  /**
   * Pausa (ms) entre as 20 etapas de cada tarefa. Deixa as tarefas durarem
   * alguns segundos para dar tempo de derrubar um worker no meio delas na demo.
   */
  stepDelayMs: Number(process.env.STEP_DELAY_MS ?? 250),
};
