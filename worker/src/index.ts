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
 * - escritas condicionais (scripts Lua): o worker só atualiza uma tarefa que
 *   ainda existe, então uma limpeza feita pela API no meio do processamento
 *   não deixa registros pela metade;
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
import { TaskError, runTask } from './tasks';

/** No Docker o hostname é o id do container: o mesmo que aparece em `docker ps`. */
const WORKER_ID = os.hostname();

const redis = new Redis(config.redisUrl);

/**
 * Scripts Lua rodam de forma atômica dentro do Redis: entre o EXISTS e a escrita
 * nenhum outro cliente (por exemplo, a API apagando tudo) consegue intervir.
 */
const UPDATE_IF_EXISTS = `
  if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
  redis.call('HSET', KEYS[1], unpack(ARGV))
  return 1`;
const INCR_IF_EXISTS = `
  if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end
  return redis.call('HINCRBY', KEYS[1], ARGV[1], 1)`;

/** A tarefa foi apagada (DELETE /api/tarefas) enquanto este worker a processava. */
class TaskDeletedError extends Error {}

/** Estado local deste worker, publicado no heartbeat. */
const state = {
  iniciadoEm: Date.now(),
  processadas: 0,
  tarefaAtual: null as string | null,
};
let shuttingDown = false;

const log = (text: string) => console.log(`[worker ${WORKER_ID}] ${text}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Renova o registro deste worker no Redis. Se parar de ser chamado, a chave expira. */
async function heartbeat(): Promise<void> {
  if (shuttingDown) return;
  const info: WorkerInfo = { id: WORKER_ID, ...state, ultimoSinal: Date.now() };
  await redis.set(redisKeys.worker(WORKER_ID), JSON.stringify(info), 'EX', WORKER_TTL_SECONDS);
}

/** Atualiza campos da tarefa só se ela ainda existir. Retorna false se ela foi apagada. */
async function updateTask(id: string, fields: Partial<Task>): Promise<boolean> {
  const args = Object.entries(encodeTask(fields)).flat();
  return (await redis.eval(UPDATE_IF_EXISTS, 1, redisKeys.task(id), ...args)) === 1;
}

/**
 * Processa uma tarefa do início ao fim, registrando cada mudança de estado no Redis.
 *
 * - Erro da própria tarefa (TaskError): marca "falhou" e a mensagem é confirmada.
 * - Tarefa apagada no meio: interrompe e a mensagem é confirmada (descartada).
 * - Qualquer outro erro (Redis fora, por exemplo): sobe para quem chamou, que
 *   devolve a mensagem para a fila para ser tentada de novo.
 */
async function handle(message: TaskMessage): Promise<void> {
  const key = redisKeys.task(message.id);
  const current = decodeTask(await redis.hgetall(key));

  // Apagada (DELETE /api/tarefas) enquanto esperava na fila.
  if (!current) {
    log(`tarefa ${message.id} não existe mais, descartando`);
    return;
  }

  // Já finalizada: acontece se um worker gravou o resultado e caiu antes do ack.
  if (current.status === 'concluida' || current.status === 'falhou') {
    log(`tarefa ${message.id} já estava ${current.status}, ignorando reentrega`);
    return;
  }

  // Já teve MAX_ATTEMPTS chances e nenhum worker conseguiu terminar.
  if (current.tentativas >= MAX_ATTEMPTS) {
    log(`tarefa ${message.id} falhou ${MAX_ATTEMPTS} vezes, desistindo`);
    await updateTask(message.id, {
      status: 'falhou',
      erro: `nenhum worker concluiu após ${MAX_ATTEMPTS} tentativas`,
      finalizadaEm: Date.now(),
    });
    return;
  }

  const tentativas = Number(await redis.eval(INCR_IF_EXISTS, 1, key, 'tentativas'));
  const started =
    tentativas > 0 &&
    (await updateTask(message.id, {
      status: 'processando',
      worker: WORKER_ID,
      workers: [...current.workers, WORKER_ID],
      progresso: 0,
      iniciadaEm: Date.now(),
    }));
  if (!started) {
    log(`tarefa ${message.id} foi apagada, descartando`);
    return;
  }

  log(`processando ${message.tipo}(${message.n}) id=${message.id} tentativa=${tentativas}`);
  state.tarefaAtual = message.id;
  heartbeat().catch(() => {});

  try {
    const resultado = await runTask(
      message,
      async (progresso) => {
        if (!(await updateTask(message.id, { progresso }))) throw new TaskDeletedError();
      },
      config.stepDelayMs,
    );
    if (await updateTask(message.id, { status: 'concluida', progresso: 100, resultado, finalizadaEm: Date.now() })) {
      state.processadas++;
      log(`concluída id=${message.id}`);
    }
  } catch (err) {
    if (err instanceof TaskDeletedError) {
      log(`tarefa ${message.id} apagada durante o processamento, interrompendo`);
      return;
    }
    if (err instanceof TaskError) {
      await updateTask(message.id, { status: 'falhou', erro: err.message, finalizadaEm: Date.now() });
      log(`falhou id=${message.id}: ${err.message}`);
      return;
    }
    throw err;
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

  let inFlight: Promise<void> | null = null;
  /** Recebeu SIGTERM/SIGINT: não aceita novas tarefas. */
  let stopping = false;

  // Sem broker não há o que fazer: sai com erro e o Docker (restart: on-failure)
  // sobe o worker de novo, que reconecta quando o RabbitMQ voltar.
  connection.on('error', (err) => log(`erro na conexão com o RabbitMQ: ${err.message}`));
  channel.on('error', (err) => log(`erro no canal do RabbitMQ: ${err.message}`));
  connection.on('close', () => {
    if (!shuttingDown) {
      log('conexão com o RabbitMQ perdida, encerrando para ser reiniciado');
      process.exit(1);
    }
  });

  const { consumerTag } = await channel.consume(
    TASK_QUEUE,
    (raw) => {
      if (!raw) {
        // O broker cancelou o consumidor (ex.: fila apagada). Reinicia para redeclarar.
        log('consumidor cancelado pelo broker, encerrando para ser reiniciado');
        process.exit(1);
      }
      if (stopping) {
        channel.nack(raw, false, true); // chegou durante o desligamento: devolve
        return;
      }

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
        .catch(async (err) => {
          // Falha de infraestrutura: espera um pouco e devolve para a fila.
          log(`erro ao processar id=${message.id}: ${err.message}. Devolvendo à fila`);
          await sleep(1000);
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
    if (stopping) return;
    stopping = true;
    log(`${signal} recebido, terminando a tarefa atual antes de sair`);
    await channel.cancel(consumerTag);
    if (inFlight) await inFlight;
    shuttingDown = true;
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
