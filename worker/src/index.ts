/**
 * Worker: consome tarefas da fila, processa e grava o resultado no Redis.
 *
 * Várias réplicas deste processo rodam ao mesmo tempo (docker compose --scale).
 * Elas não se conhecem: quem distribui o trabalho é o RabbitMQ.
 *
 * Pontos de sistemas distribuídos neste arquivo:
 * - prefetch(1): cada worker recebe uma tarefa por vez, então o broker manda a
 *   próxima para quem estiver livre (balanceamento de carga justo);
 * - ack manual: a mensagem só sai da fila depois que a tarefa terminou. Se o
 *   worker morrer no meio, o RabbitMQ devolve a mensagem para outro worker;
 * - heartbeat com TTL no Redis: o painel sabe quais workers estão vivos sem
 *   nenhum worker precisar avisar que caiu;
 * - limite de tentativas: uma tarefa que derruba workers repetidamente é
 *   marcada como falha em vez de circular para sempre.
 */
import os from 'node:os';
import amqp from 'amqplib';
import { Redis } from 'ioredis';
import {
  MAX_ATTEMPTS,
  TASK_QUEUE,
  WORKER_TTL_SECONDS,
  decodeTask,
  encodeTask,
  redisKeys,
  type Task,
  type TaskMessage,
  type WorkerInfo,
} from '../../shared/types';
import { retry } from '../../shared/retry';
import { config } from './config';
import { runTask } from './tasks';

/** No Docker o hostname é o id do container: o mesmo que aparece em `docker ps`. */
const WORKER_ID = os.hostname();

const redis = new Redis(config.redisUrl);

/** Estado local deste worker, publicado no heartbeat. */
const state = {
  iniciadoEm: Date.now(),
  processadas: 0,
  tarefaAtual: null as string | null,
};

const log = (text: string) => console.log(`[worker ${WORKER_ID}] ${text}`);

/** Renova o registro deste worker no Redis. Se parar de ser chamado, a chave expira. */
async function heartbeat(): Promise<void> {
  const info: WorkerInfo = { id: WORKER_ID, ...state, ultimoSinal: Date.now() };
  await redis.set(redisKeys.worker(WORKER_ID), JSON.stringify(info), 'EX', WORKER_TTL_SECONDS);
}

async function updateTask(id: string, fields: Partial<Task>): Promise<void> {
  await redis.hset(redisKeys.task(id), encodeTask(fields));
}

/**
 * Processa uma tarefa do início ao fim, registrando cada mudança de estado no Redis.
 * Erros da própria tarefa viram status "falhou". Erros de infraestrutura (Redis fora)
 * sobem para quem chamou, que devolve a mensagem para a fila.
 */
async function handle(message: TaskMessage): Promise<void> {
  const key = redisKeys.task(message.id);

  // A tarefa pode ter sido apagada (DELETE /api/tarefas) enquanto esperava na fila.
  if (!(await redis.exists(key))) {
    log(`tarefa ${message.id} não existe mais, descartando`);
    return;
  }

  // HINCRBY é atômico: conta quantas vezes esta tarefa já foi entregue.
  const tentativas = await redis.hincrby(key, 'tentativas', 1);
  const task = decodeTask(await redis.hgetall(key))!;

  if (tentativas > MAX_ATTEMPTS) {
    log(`tarefa ${message.id} excedeu ${MAX_ATTEMPTS} tentativas, marcando como falha`);
    await updateTask(message.id, {
      status: 'falhou',
      erro: `excedeu ${MAX_ATTEMPTS} tentativas`,
      finalizadaEm: Date.now(),
    });
    return;
  }

  log(`processando ${message.tipo}(${message.n}) id=${message.id} tentativa=${tentativas}`);
  await updateTask(message.id, {
    status: 'processando',
    worker: WORKER_ID,
    workers: [...task.workers, WORKER_ID],
    progresso: 0,
    iniciadaEm: Date.now(),
  });
  state.tarefaAtual = message.id;
  await heartbeat();

  try {
    const resultado = await runTask(
      message,
      (progresso) => updateTask(message.id, { progresso }),
      config.stepDelayMs,
    );
    await updateTask(message.id, { status: 'concluida', progresso: 100, resultado, finalizadaEm: Date.now() });
    state.processadas++;
    log(`concluída id=${message.id}`);
  } catch (err) {
    const erro = err instanceof Error ? err.message : String(err);
    await updateTask(message.id, { status: 'falhou', erro, finalizadaEm: Date.now() });
    log(`falhou id=${message.id}: ${erro}`);
  } finally {
    state.tarefaAtual = null;
  }
}

async function main(): Promise<void> {
  const connection = await retry('RabbitMQ', () => amqp.connect(config.rabbitUrl));
  const channel = await connection.createChannel();
  await channel.assertQueue(TASK_QUEUE, { durable: true });
  await channel.prefetch(1);

  await heartbeat();
  const heartbeatTimer = setInterval(() => {
    heartbeat().catch((err) => log(`falha no heartbeat: ${err.message}`));
  }, 1000);

  let shuttingDown = false;
  let inFlight: Promise<void> | null = null;

  connection.on('close', () => {
    if (!shuttingDown) {
      log('conexão com o RabbitMQ perdida, encerrando');
      process.exit(1);
    }
  });

  const { consumerTag } = await channel.consume(
    TASK_QUEUE,
    (raw) => {
      if (!raw) return; // o broker cancelou o consumidor

      let message: TaskMessage;
      try {
        message = JSON.parse(raw.content.toString());
      } catch {
        log('mensagem inválida descartada');
        channel.ack(raw);
        return;
      }

      // `redelivered` = o RabbitMQ já entregou esta mensagem a alguém que não confirmou.
      if (raw.fields.redelivered) log(`mensagem reentregue (outro worker caiu?) id=${message.id}`);

      inFlight = handle(message)
        .then(() => channel.ack(raw))
        .catch((err) => {
          // Falha de infraestrutura: devolve para a fila para ser tentada de novo.
          log(`erro ao processar id=${message.id}: ${err.message}. Devolvendo à fila`);
          channel.nack(raw, false, true);
        })
        .finally(() => {
          inFlight = null;
        });
    },
    { noAck: false },
  );

  log(`pronto, consumindo a fila "${TASK_QUEUE}"`);

  /**
   * Encerramento elegante (docker stop / Ctrl+C): para de receber novas tarefas,
   * termina a atual e só então sai. Um `docker kill` pula tudo isso, e aí entra
   * a reentrega do RabbitMQ.
   */
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`${signal} recebido, terminando a tarefa atual antes de sair`);
    await channel.cancel(consumerTag);
    if (inFlight) await inFlight;
    clearInterval(heartbeatTimer);
    await redis.del(redisKeys.worker(WORKER_ID));
    await channel.close();
    await connection.close();
    redis.disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(`[worker ${WORKER_ID}] falha ao iniciar:`, err);
  process.exit(1);
});
