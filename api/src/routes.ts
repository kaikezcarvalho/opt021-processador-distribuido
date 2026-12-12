/**
 * Rotas HTTP da API (montadas em /api). A especificação completa está em openapi.ts.
 */
import { randomUUID } from 'node:crypto';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { MAX_BATCH, MAX_N, TASK_TYPES, type Task, type TaskType } from '../../shared/types';
import { publishTask, purgeQueue, queueInfo } from './queue';
import { clearTasks, countByStatus, getTask, listTasks, listWorkers, saveNewTask, updateTask } from './store';

export const router = Router();

/** Express 4 não captura erros de funções async: este wrapper repassa para o handler de erro. */
const asyncRoute =
  (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

/** Valida `tipo` e `n` do corpo da requisição. Retorna a mensagem de erro, ou null se estiver ok. */
function validateInput(body: { tipo?: unknown; n?: unknown }): string | null {
  if (!TASK_TYPES.includes(body.tipo as TaskType)) {
    return `"tipo" deve ser um de: ${TASK_TYPES.join(', ')}`;
  }
  if (!Number.isInteger(body.n) || (body.n as number) < 1 || (body.n as number) > MAX_N) {
    return `"n" deve ser um inteiro entre 1 e ${MAX_N}`;
  }
  return null;
}

/**
 * Cria uma tarefa e a envia para a fila.
 *
 * A ordem importa: primeiro grava no Redis, depois publica. Assim, quando um
 * worker receber a mensagem, o registro da tarefa já existe. Se a publicação
 * falhar, a tarefa fica marcada como falha em vez de ficar "pendente" para sempre.
 */
async function submitTask(tipo: TaskType, n: number): Promise<Task> {
  const task: Task = {
    id: randomUUID(),
    tipo,
    n,
    status: 'pendente',
    progresso: 0,
    tentativas: 0,
    worker: null,
    workers: [],
    resultado: null,
    erro: null,
    criadaEm: Date.now(),
    iniciadaEm: null,
    finalizadaEm: null,
  };

  await saveNewTask(task);
  try {
    await publishTask({ id: task.id, tipo, n });
  } catch (err) {
    await updateTask(task.id, { status: 'falhou', erro: 'falha ao publicar na fila' });
    throw err;
  }
  return task;
}

// POST /api/tarefas: cria uma tarefa. 202 = aceita, mas processada depois (assíncrono).
router.post(
  '/tarefas',
  asyncRoute(async (req, res) => {
    const error = validateInput(req.body ?? {});
    if (error) return res.status(400).json({ erro: error });

    const task = await submitTask(req.body.tipo, req.body.n);
    res.status(202).location(`/api/tarefas/${task.id}`).json(task);
  }),
);

// POST /api/tarefas/lote: cria várias tarefas iguais de uma vez (para gerar carga na demo).
router.post(
  '/tarefas/lote',
  asyncRoute(async (req, res) => {
    const body = req.body ?? {};
    const error = validateInput(body);
    if (error) return res.status(400).json({ erro: error });

    const quantidade = body.quantidade;
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > MAX_BATCH) {
      return res.status(400).json({ erro: `"quantidade" deve ser um inteiro entre 1 e ${MAX_BATCH}` });
    }

    const tasks: Task[] = [];
    try {
      for (let i = 0; i < quantidade; i++) tasks.push(await submitTask(body.tipo, body.n));
    } catch (err) {
      // Falhou no meio: informa quantas já foram aceitas, para o cliente não reenviar todas.
      console.error('[api] falha no lote:', err);
      return res.status(503).json({ erro: 'fila indisponível, lote enviado em parte', criadas: tasks.length });
    }
    res.status(202).json(tasks);
  }),
);

// GET /api/tarefas?limite=50: tarefas mais recentes.
router.get(
  '/tarefas',
  asyncRoute(async (req, res) => {
    const limite = req.query.limite === undefined ? 50 : Number(req.query.limite);
    if (!Number.isInteger(limite) || limite < 1 || limite > 500) {
      return res.status(400).json({ erro: '"limite" deve ser um inteiro entre 1 e 500' });
    }
    res.json(await listTasks(limite));
  }),
);

// GET /api/tarefas/:id: estado de uma tarefa.
router.get(
  '/tarefas/:id',
  asyncRoute(async (req, res) => {
    const task = await getTask(req.params.id);
    if (!task) return res.status(404).json({ erro: 'tarefa não encontrada' });
    res.json(task);
  }),
);

// DELETE /api/tarefas: esvazia a fila e apaga o histórico.
router.delete(
  '/tarefas',
  asyncRoute(async (_req, res) => {
    await purgeQueue();
    res.json({ removidas: await clearTasks() });
  }),
);

// GET /api/workers: workers vivos (com heartbeat válido).
router.get(
  '/workers',
  asyncRoute(async (_req, res) => {
    res.json(await listWorkers());
  }),
);

// GET /api/estatisticas: números do painel.
router.get(
  '/estatisticas',
  asyncRoute(async (_req, res) => {
    const [queue, porStatus, workers] = await Promise.all([queueInfo(), countByStatus(), listWorkers()]);
    res.json({ ...queue, workersAtivos: workers.length, porStatus });
  }),
);
