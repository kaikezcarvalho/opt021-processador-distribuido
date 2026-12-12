/**
 * Implementação das tarefas. É o trabalho "pesado" que justifica distribuir.
 *
 * Cada tarefa é dividida em 20 etapas. Entre uma etapa e outra o worker:
 * - reporta o progresso (o painel mostra a barra andando);
 * - libera o event loop do Node, para o heartbeat continuar sendo enviado.
 */
import { createHash } from 'node:crypto';
import type { TaskMessage } from '../../shared/types';

const STEPS = 20;

export type ProgressCallback = (percent: number) => Promise<void>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Erro da própria tarefa (entrada impossível de processar). Reprocessar não adianta,
 * então ela é marcada como "falhou". Qualquer outro erro é tratado como falha de
 * infraestrutura e a mensagem volta para a fila.
 */
export class TaskError extends Error {}

/** Executa a tarefa e devolve o resultado em texto. Lança TaskError se o tipo for desconhecido. */
export async function runTask(
  message: TaskMessage,
  onProgress: ProgressCallback,
  stepDelayMs: number,
): Promise<string> {
  switch (message.tipo) {
    case 'primos':
      return countPrimes(message.n, onProgress, stepDelayMs);
    case 'hash':
      return iterateHash(message.id, message.n, onProgress, stepDelayMs);
    default:
      throw new TaskError(`tipo de tarefa desconhecido: ${String(message.tipo)}`);
  }
}

/** Intervalo [from, to] da etapa `step` quando 1..n é dividido em STEPS partes. */
function stepRange(n: number, step: number): [number, number] {
  return [Math.floor((n * step) / STEPS) + 1, Math.floor((n * (step + 1)) / STEPS)];
}

/** Teste de primalidade por divisão (propositalmente simples e custoso em CPU). */
function isPrime(x: number): boolean {
  if (x < 2) return false;
  if (x % 2 === 0) return x === 2;
  for (let d = 3; d * d <= x; d += 2) {
    if (x % d === 0) return false;
  }
  return true;
}

/** Conta quantos números primos existem de 1 até n. */
async function countPrimes(n: number, onProgress: ProgressCallback, stepDelayMs: number): Promise<string> {
  let count = 0;
  for (let step = 0; step < STEPS; step++) {
    const [from, to] = stepRange(n, step);
    for (let x = from; x <= to; x++) {
      if (isPrime(x)) count++;
    }
    await onProgress(Math.round(((step + 1) / STEPS) * 100));
    await sleep(stepDelayMs);
  }
  return `${count} primos entre 1 e ${n}`;
}

/** Aplica SHA-256 n vezes em cadeia, começando pelo id da tarefa. */
async function iterateHash(
  seed: string,
  n: number,
  onProgress: ProgressCallback,
  stepDelayMs: number,
): Promise<string> {
  let digest: Buffer = Buffer.from(seed);
  for (let step = 0; step < STEPS; step++) {
    const [from, to] = stepRange(n, step);
    for (let i = from; i <= to; i++) {
      digest = createHash('sha256').update(digest).digest();
    }
    await onProgress(Math.round(((step + 1) / STEPS) * 100));
    await sleep(stepDelayMs);
  }
  return digest.toString('hex');
}
