/**
 * Lado produtor do RabbitMQ: a API publica tarefas na fila.
 *
 * Garantias usadas:
 * - fila `durable` e mensagens `persistent`: sobrevivem a um restart do broker;
 * - canal com *publisher confirms*: a API só responde ao cliente depois que o
 *   broker confirmou que recebeu a mensagem.
 */
import amqp from 'amqplib';
import { TASK_QUEUE, type TaskMessage } from '../../shared/types';
import { retry } from '../../shared/retry';
import { config } from './config';

type Connection = Awaited<ReturnType<typeof amqp.connect>>;
type ConfirmChannel = Awaited<ReturnType<Connection['createConfirmChannel']>>;

let connection: Connection;
let channel: ConfirmChannel;
let closing = false;

/** Conecta ao broker e declara a fila (operação idempotente: API e worker declaram a mesma). */
export async function connectQueue(): Promise<void> {
  connection = await retry('RabbitMQ', () => amqp.connect(config.rabbitUrl));
  channel = await connection.createConfirmChannel();
  await channel.assertQueue(TASK_QUEUE, { durable: true });

  connection.on('error', (err) => console.error('[api] erro na conexão com o RabbitMQ:', err.message));
  channel.on('error', (err) => console.error('[api] erro no canal do RabbitMQ:', err.message));
  // Sem broker a API não consegue aceitar tarefas: encerra e deixa o Docker reiniciar.
  connection.on('close', () => {
    if (closing) return;
    console.error('[api] conexão com o RabbitMQ perdida, encerrando');
    process.exit(1);
  });
  console.log('[api] conectado ao RabbitMQ');
}

/** Fecha a conexão com o broker (encerramento da API). */
export async function closeQueue(): Promise<void> {
  closing = true;
  await connection?.close();
}

/**
 * Publica uma tarefa e espera a confirmação do broker *desta* mensagem.
 * O callback por mensagem evita que a falha de uma publicação afete outras
 * requisições que estão publicando ao mesmo tempo no mesmo canal.
 */
export function publishTask(message: TaskMessage): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.sendToQueue(
      TASK_QUEUE,
      Buffer.from(JSON.stringify(message)),
      { persistent: true, messageId: message.id, contentType: 'application/json' },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

/** Quantas mensagens estão esperando na fila e quantos consumidores estão conectados. */
export async function queueInfo(): Promise<{ naFila: number; consumidores: number }> {
  const info = await channel.checkQueue(TASK_QUEUE);
  return { naFila: info.messageCount, consumidores: info.consumerCount };
}

/** Descarta as mensagens ainda não entregues (usado para limpar a demo). */
export async function purgeQueue(): Promise<void> {
  await channel.purgeQueue(TASK_QUEUE);
}
