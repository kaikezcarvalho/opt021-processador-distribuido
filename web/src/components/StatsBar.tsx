/** Números gerais do sistema, no topo do painel. */
import type { Stats } from '../../../shared/types';

export function StatsBar({ stats }: { stats: Stats | null }) {
  const items = [
    { label: 'Na fila', value: stats?.naFila },
    { label: 'Processando', value: stats?.porStatus.processando },
    { label: 'Concluídas', value: stats?.porStatus.concluida },
    { label: 'Falhas', value: stats?.porStatus.falhou },
    { label: 'Workers ativos', value: stats?.workersAtivos },
  ];

  return (
    <section className="stats">
      {items.map((item) => (
        <div key={item.label} className="card stat">
          <span className="stat-value">{item.value ?? '–'}</span>
          <span className="stat-label">{item.label}</span>
        </div>
      ))}
    </section>
  );
}
