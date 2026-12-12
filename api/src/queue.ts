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

let channel: ConfirmChannel;

/** Conecta ao broker e declara a fila (operação idempotente: API e worker declaram a mesma). */
export async function connectQueue(): Promise<void> {
  const connection = await retry('RabbitMQ', () => amqp.connect(config.rabbitUrl));
  channel = await connection.createConfirmChannel();
  await channel.assertQueue(TASK_QUEUE, { durable: true });

  // Sem broker a API não consegue aceitar tarefas: encerra e deixa o Docker reiniciar.
  connection.on('close', () => {
    console.error('[api] conexão com o RabbitMQ perdida, encerrando');
    process.exit(1);
  });
  console.log('[api] conectado ao RabbitMQ');
}

/** Publica uma tarefa e espera a confirmação do broker. */
export async function publishTask(message: TaskMessage): Promise<void> {
  channel.sendToQueue(TASK_QUEUE, Buffer.from(JSON.stringify(message)), {
    persistent: true,
    messageId: message.id,
    contentType: 'application/json',
  });
  await channel.waitForConfirms();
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
