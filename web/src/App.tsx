/**
 * Painel principal. Consulta a API a cada segundo (polling) e mostra:
 * estatísticas, workers vivos e as tarefas mais recentes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Stats, Task, WorkerInfo } from '../../shared/types';
import { api } from './api';
import { NewTaskForm } from './components/NewTaskForm';
import { StatsBar } from './components/StatsBar';
import { TaskTable } from './components/TaskTable';
import { WorkerList } from './components/WorkerList';

const REFRESH_MS = 1000;
/** Porta do painel do RabbitMQ, definida no build (RABBITMQ_UI_PORT do docker-compose). */
const RABBITMQ_URL = `http://${window.location.hostname}:${import.meta.env.VITE_RABBITMQ_UI_PORT ?? '15672'}`;

export function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [workers, setWorkers] = useState<WorkerInfo[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [offline, setOffline] = useState(false);
  /** Número da última consulta disparada: respostas antigas que chegam atrasadas são ignoradas. */
  const lastRequest = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++lastRequest.current;
    try {
      const [t, w, s] = await Promise.all([api.listTasks(50), api.listWorkers(), api.getStats()]);
      if (requestId !== lastRequest.current) return;
      setTasks(t);
      setWorkers(w);
      setStats(s);
      setOffline(false);
    } catch {
      if (requestId === lastRequest.current) setOffline(true);
    }
  }, []);

  // Polling: a próxima consulta só é agendada quando a anterior termina,
  // então as requisições não se acumulam se a API estiver lenta.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const loop = async () => {
      await refresh();
      if (active) timer = setTimeout(loop, REFRESH_MS);
    };
    loop();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [refresh]);

  const stuck = stats !== null && stats.workersAtivos === 0 && stats.naFila > 0;

  return (
    <div className="page">
      <header className="header">
        <h1>Processador Distribuído de Tarefas</h1>
        <nav>
          <a href="/docs" target="_blank" rel="noreferrer">Swagger</a>
          <a href={RABBITMQ_URL} target="_blank" rel="noreferrer">RabbitMQ</a>
        </nav>
      </header>

      {offline && <div className="alert">API indisponível. Tentando reconectar…</div>}
      {!offline && stuck && (
        <div className="alert">Nenhum worker ativo: as tarefas vão esperar na fila até um worker subir.</div>
      )}

      <StatsBar stats={stats} />

      <section className="grid">
        <NewTaskForm onSubmitted={refresh} />
        <WorkerList workers={workers} />
      </section>

      <TaskTable tasks={tasks} />
    </div>
  );
}
