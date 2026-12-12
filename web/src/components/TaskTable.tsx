/**
 * Tabela das tarefas recentes: em processamento primeiro, depois pendentes,
 * depois finalizadas (cada grupo da mais nova para a mais antiga).
 * A coluna "Workers" mostra o histórico: se um worker caiu no meio,
 * aparece "a → b" e tentativas = 2.
 */
import type { Task, TaskStatus } from '../../../shared/types';
import { workerColor } from '../api';

const STATUS_LABEL: Record<TaskStatus, string> = {
  pendente: 'Pendente',
  processando: 'Processando',
  concluida: 'Concluída',
  falhou: 'Falhou',
};

/** Ordem na tabela: o que está acontecendo agora fica em cima. */
const STATUS_ORDER: Record<TaskStatus, number> = { processando: 0, pendente: 1, concluida: 2, falhou: 2 };

/** Duração da última tentativa (em andamento ou finalizada). */
function duration(task: Task): string {
  if (!task.iniciadaEm) return '–';
  const end = task.finalizadaEm ?? Date.now();
  return `${((end - task.iniciadaEm) / 1000).toFixed(1)}s`;
}

export function TaskTable({ tasks }: { tasks: Task[] }) {
  return (
    <section className="card">
      <h2>Tarefas recentes</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Tipo</th>
              <th>n</th>
              <th>Status</th>
              <th>Progresso</th>
              <th>Workers</th>
              <th>Tentativas</th>
              <th>Tempo</th>
              <th>Resultado</th>
            </tr>
          </thead>
          <tbody>
            {tasks.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">Nenhuma tarefa ainda.</td>
              </tr>
            )}
            {[...tasks].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]).map((task) => (
              <tr key={task.id}>
                <td><code>{task.id.slice(0, 8)}</code></td>
                <td>{task.tipo}</td>
                <td>{task.n.toLocaleString('pt-BR')}</td>
                <td><span className={`badge ${task.status}`}>{STATUS_LABEL[task.status]}</span></td>
                <td>
                  <div className="progress">
                    <div style={{ width: `${task.progresso}%` }} />
                  </div>
                </td>
                <td>
                  {task.workers.map((w, i) => (
                    <span key={i}>
                      {i > 0 && ' → '}
                      <code style={{ color: workerColor(w) }}>{w.slice(0, 6)}</code>
                    </span>
                  ))}
                </td>
                <td className={task.tentativas > 1 ? 'warn' : ''}>{task.tentativas}</td>
                <td>{duration(task)}</td>
                <td className="result" title={task.erro ?? task.resultado ?? ''}>
                  {task.erro ? <span className="error">{task.erro}</span> : task.resultado ?? '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
