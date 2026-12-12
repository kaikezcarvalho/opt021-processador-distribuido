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
  const body = await response.json();
  if (!response.ok) throw new Error(body.erro ?? `HTTP ${response.status}`);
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

/** Cor fixa por worker (derivada do id), para ver no painel quem processou o quê. */
export function workerColor(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 65% 45%)`;
}
