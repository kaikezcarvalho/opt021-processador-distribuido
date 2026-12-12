/**
 * Cliente HTTP da API. Usa caminhos relativos: o Vite (dev) ou o Nginx (Docker)
 * repassa /api para o serviço da API.
 */
import type { Stats, Task, TaskType, WorkerInfo } from '../../shared/types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  // Um erro do Nginx (ex.: 502 com a API fora) vem em HTML, não em JSON.
  const isJson = response.headers.get('content-type')?.includes('application/json');
  const body = isJson ? await response.json() : null;
  if (!response.ok) throw new Error(body?.erro ?? `API indisponível (HTTP ${response.status})`);
  return body as T;
}

export const api = {
  listTasks: (limite = 50) => request<Task[]>(`/api/tarefas?limite=${limite}`),
  listWorkers: () => request<WorkerInfo[]>('/api/workers'),
  getStats: () => request<Stats>('/api/estatisticas'),
  createBatch: (tipo: TaskType, n: number, quantidade: number) =>
    request<Task[]>('/api/tarefas/lote', {
      method: 'POST',
      body: JSON.stringify({ tipo, n, quantidade }),
    }),
  clear: () => request<{ removidas: number }>('/api/tarefas', { method: 'DELETE' }),
};

/** Cores bem distintas entre si, para diferenciar os workers no painel e no vídeo. */
const PALETTE = [
  '#2563eb', '#dc2626', '#16a34a', '#d97706', '#9333ea',
  '#0891b2', '#db2777', '#65a30d', '#4b5563', '#b45309',
];
const assigned = new Map<string, string>();

/**
 * Cor de cada worker, para ver quem processou o quê. Cada worker novo recebe a
 * próxima cor da paleta e a mantém enquanto a página estiver aberta.
 */
export function workerColor(id: string): string {
  let color = assigned.get(id);
  if (!color) {
    color = PALETTE[assigned.size % PALETTE.length];
    assigned.set(id, color);
  }
  return color;
}
