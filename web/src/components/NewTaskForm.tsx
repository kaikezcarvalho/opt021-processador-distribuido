/** Formulário para enviar um lote de tarefas e botão para limpar tudo. */
import { useState, type FormEvent } from 'react';
import { MAX_BATCH, MAX_N, TASK_TYPES, type TaskType } from '../../../shared/types';
import { api } from '../api';

const DESCRIPTIONS: Record<TaskType, string> = {
  primos: 'Conta os números primos de 1 até n',
  hash: 'Aplica SHA-256 n vezes em cadeia',
};

export function NewTaskForm({ onSubmitted }: { onSubmitted: () => void }) {
  const [tipo, setTipo] = useState<TaskType>('primos');
  const [n, setN] = useState(2_000_000);
  const [quantidade, setQuantidade] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    run(() => api.createBatch(tipo, n, quantidade));
  }

  return (
    <form className="card form" onSubmit={submit}>
      <h2>Nova tarefa</h2>

      <label>
        Tipo
        <select value={tipo} onChange={(e) => setTipo(e.target.value as TaskType)}>
          {TASK_TYPES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <small>{DESCRIPTIONS[tipo]}</small>
      </label>

      <label>
        n
        <input type="number" min={1} max={MAX_N} value={n} onChange={(e) => setN(Number(e.target.value))} />
      </label>

      <label>
        Quantidade
        <input
          type="number"
          min={1}
          max={MAX_BATCH}
          value={quantidade}
          onChange={(e) => setQuantidade(Number(e.target.value))}
        />
      </label>

      {error && <p className="error">{error}</p>}

      <div className="actions">
        <button type="submit" disabled={busy}>Enviar</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => run(api.clear)}>
          Limpar tudo
        </button>
      </div>
    </form>
  );
}
