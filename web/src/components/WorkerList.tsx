/**
 * Workers vivos. Um worker some daqui alguns segundos depois de cair,
 * quando sua chave de heartbeat expira no Redis.
 */
import type { WorkerInfo } from '../../../shared/types';
import { workerColor } from '../api';

export function WorkerList({ workers }: { workers: WorkerInfo[] }) {
  return (
    <div className="card">
      <h2>Workers ({workers.length})</h2>
      {workers.length === 0 && <p className="muted">Nenhum worker ativo.</p>}
      <ul className="workers">
        {workers.map((w) => (
          <li key={w.id} className={w.tarefaAtual ? 'busy' : ''}>
            <span className="dot" style={{ background: workerColor(w.id) }} />
            <code>{w.id}</code>
            <span className="muted">
              {w.tarefaAtual ? `processando ${w.tarefaAtual.slice(0, 8)}` : 'ocioso'}
            </span>
            <span className="count">
              {w.processadas} {w.processadas === 1 ? 'concluída' : 'concluídas'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
