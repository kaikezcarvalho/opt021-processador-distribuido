/**
 * Contratos compartilhados entre API, workers e front-end.
 *
 * Este arquivo não importa nenhuma biblioteca: tem só tipos, constantes e
 * funções puras. Por isso pode ser usado no Node e no navegador.
 * Se o formato de uma mensagem mudar aqui, o TypeScript acusa o erro
 * em todos os serviços ao mesmo tempo.
 */

/** Nome da fila no RabbitMQ onde a API publica as tarefas. */
export const TASK_QUEUE = 'tarefas';

/**
 * Quantos workers podem tentar processar uma tarefa. Se todos caírem no meio,
 * a próxima entrega a marca como falha (tentativas fica igual a este valor).
 */
export const MAX_ATTEMPTS = 3;

/** Tempo (segundos) que o registro de um worker dura no Redis sem novo heartbeat. */
export const WORKER_TTL_SECONDS = 5;

/** Limites do parâmetro `n` e do tamanho de um lote. */
export const MAX_N = 5_000_000;
export const MAX_BATCH = 100;

/** Tipos de tarefa que os workers sabem executar. */
export const TASK_TYPES = ['primos', 'hash'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

/** Ciclo de vida: pendente → processando → concluida | falhou. */
export type TaskStatus = 'pendente' | 'processando' | 'concluida' | 'falhou';

/** Mensagem publicada na fila. Leva só o necessário para processar a tarefa. */
export interface TaskMessage {
  id: string;
  tipo: TaskType;
  n: number;
}

/** Estado completo de uma tarefa, guardado no Redis e devolvido pela API. */
export interface Task {
  id: string;
  tipo: TaskType;
  n: number;
  status: TaskStatus;
  /** 0 a 100, atualizado pelo worker durante o processamento. */
  progresso: number;
  /** Quantas vezes a tarefa foi entregue a um worker (passa de 1 quando um worker cai). */
  tentativas: number;
  /** Worker que está processando ou processou por último. */
  worker: string | null;
  /** Todos os workers que já pegaram a tarefa, em ordem. */
  workers: string[];
  resultado: string | null;
  erro: string | null;
  /** Datas em milissegundos desde a época Unix. */
  criadaEm: number;
  iniciadaEm: number | null;
  finalizadaEm: number | null;
}

/** Registro de um worker vivo. Expira no Redis se o worker parar de mandar heartbeat. */
export interface WorkerInfo {
  id: string;
  iniciadoEm: number;
  processadas: number;
  tarefaAtual: string | null;
  ultimoSinal: number;
}

/** Visão geral do sistema, usada no painel. */
export interface Stats {
  /** Mensagens esperando na fila (ainda não entregues a nenhum worker). */
  naFila: number;
  /** Consumidores conectados à fila, segundo o RabbitMQ. */
  consumidores: number;
  /** Workers com heartbeat válido no Redis. */
  workersAtivos: number;
  porStatus: Record<TaskStatus, number>;
}

/** Chaves do Redis, centralizadas para a API e o worker não divergirem. */
export const redisKeys = {
  task: (id: string) => `tarefa:${id}`,
  /** Sorted set com os ids das tarefas ordenados pela data de criação. */
  taskIndex: 'tarefas:indice',
  worker: (id: string) => `worker:${id}`,
  workerPattern: 'worker:*',
};

/**
 * Converte campos de uma tarefa para um hash do Redis (cada valor vira JSON).
 * Gravar campo a campo permite que o worker atualize só `progresso`, por exemplo,
 * sem reescrever a tarefa inteira.
 */
export function encodeTask(fields: Partial<Task>): Record<string, string> {
  const hash: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) hash[key] = JSON.stringify(value);
  }
  return hash;
}

/** Converte o hash do Redis de volta para uma tarefa. Retorna null se a chave não existe. */
export function decodeTask(hash: Record<string, string> | null | undefined): Task | null {
  if (!hash || Object.keys(hash).length === 0) return null;
  const task: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(hash)) task[key] = JSON.parse(value);
  return task as unknown as Task;
}
