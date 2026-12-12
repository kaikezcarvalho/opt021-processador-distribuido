/**
 * Painel principal. Consulta a API a cada segundo (polling) e mostra:
 * estatísticas, workers vivos e as tarefas mais recentes.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Stats, Task, WorkerInfo } from '../../shared/types';
import { api } from './api';
import { NewTaskForm } from './components/NewTaskForm';
import { StatsBar } from './components/StatsBar';
import { TaskTable } from './components/TaskTable';
import { WorkerList } from './components/WorkerList';

const REFRESH_MS = 1000;

export function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [workers, setWorkers] = useState<WorkerInfo[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [t, w, s] = await Promise.all([api.listTasks(50), api.listWorkers(), api.getStats()]);
      setTasks(t);
      setWorkers(w);
      setStats(s);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <div className="page">
      <header className="header">
        <h1>Processador Distribuído de Tarefas</h1>
        <nav>
          <a href="/docs" target="_blank" rel="noreferrer">Swagger</a>
          <a href="http://localhost:15672" target="_blank" rel="noreferrer">RabbitMQ</a>
        </nav>
      </header>

      {offline && <div className="alert">API indisponível. Tentando reconectar…</div>}

      <StatsBar stats={stats} />

      <section className="grid">
        <NewTaskForm onSubmitted={refresh} />
        <WorkerList workers={workers} />
      </section>

      <TaskTable tasks={tasks} />
    </div>
  );
}
