/**
 * Acesso ao Redis pela API.
 *
 * O Redis é o estado compartilhado do sistema: a API grava a tarefa quando ela
 * é criada e os workers atualizam status, progresso e resultado. A API só lê
 * esse estado para responder às consultas.
 */
import { Redis } from 'ioredis';
import {
  decodeTask,
  encodeTask,
  redisKeys,
  type Task,
  type TaskStatus,
  type WorkerInfo,
} from '../../shared/types';
import { config } from './config';

export const redis = new Redis(config.redisUrl);

/** Grava uma tarefa nova e a coloca no índice, numa transação (MULTI/EXEC). */
export async function saveNewTask(task: Task): Promise<void> {
  await redis
    .multi()
    .hset(redisKeys.task(task.id), encodeTask(task))
    .zadd(redisKeys.taskIndex, task.criadaEm, task.id)
    .exec();
}

/** Atualiza só os campos informados. */
export async function updateTask(id: string, fields: Partial<Task>): Promise<void> {
  await redis.hset(redisKeys.task(id), encodeTask(fields));
}

export async function getTask(id: string): Promise<Task | null> {
  return decodeTask(await redis.hgetall(redisKeys.task(id)));
}

/** Tarefas mais recentes primeiro. Usa pipeline para buscar todas numa ida ao Redis. */
export async function listTasks(limit: number): Promise<Task[]> {
  const ids = await redis.zrevrange(redisKeys.taskIndex, 0, limit - 1);
  if (ids.length === 0) return [];

  const pipeline = redis.pipeline();
  ids.forEach((id) => pipeline.hgetall(redisKeys.task(id)));
  const results = (await pipeline.exec()) ?? [];

  return results
    .map(([, hash]) => decodeTask(hash as Record<string, string>))
    .filter((task): task is Task => task !== null);
}

/** Conta as tarefas em cada status. */
export async function countByStatus(): Promise<Record<TaskStatus, number>> {
  const counts: Record<TaskStatus, number> = { pendente: 0, processando: 0, concluida: 0, falhou: 0 };
  const ids = await redis.zrange(redisKeys.taskIndex, 0, -1);
  if (ids.length === 0) return counts;

  const pipeline = redis.pipeline();
  ids.forEach((id) => pipeline.hget(redisKeys.task(id), 'status'));
  for (const [, raw] of (await pipeline.exec()) ?? []) {
    if (typeof raw === 'string') counts[JSON.parse(raw) as TaskStatus]++;
  }
  return counts;
}

/**
 * Workers vivos. Cada worker renova sua chave a cada segundo com TTL de alguns
 * segundos; se ele cair, a chave expira sozinha e ele some desta lista.
 */
export async function listWorkers(): Promise<WorkerInfo[]> {
  const keys: string[] = [];
  let cursor = '0';
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', redisKeys.workerPattern, 'COUNT', 100);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== '0');
  if (keys.length === 0) return [];

  const values = await redis.mget(keys);
  return values
    .filter((value): value is string => value !== null)
    .map((value) => JSON.parse(value) as WorkerInfo)
    .sort((a, b) => a.iniciadoEm - b.iniciadoEm);
}

/**
 * Apaga todas as tarefas. Retorna quantas foram removidas.
 * Remove do índice só os ids lidos (ZREM), para não apagar por engano uma
 * tarefa criada por outra requisição no meio da limpeza.
 * Workers que estiverem processando uma tarefa apagada percebem na próxima
 * escrita (ela não existe mais) e interrompem o trabalho.
 */
export async function clearTasks(): Promise<number> {
  const ids = await redis.zrange(redisKeys.taskIndex, 0, -1);
  if (ids.length === 0) return 0;
  const pipeline = redis.multi();
  ids.forEach((id) => pipeline.del(redisKeys.task(id)));
  pipeline.zrem(redisKeys.taskIndex, ...ids);
  await pipeline.exec();
  return ids.length;
}
