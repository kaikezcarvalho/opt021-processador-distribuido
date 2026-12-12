# Processador Distribuído de Tarefas

Sistema que recebe tarefas pesadas de CPU e as distribui entre vários **workers** independentes por meio de uma **fila de mensagens** (RabbitMQ). O usuário envia tarefas por um painel web e acompanha em tempo real qual worker processou cada uma, o progresso e o resultado.

O foco é mostrar, na prática, os conceitos de sistemas distribuídos:

| Conceito | Como aparece no projeto |
|---|---|
| **Comunicação assíncrona** | A API publica na fila e responde `202 Accepted` na hora. Quem processa é outro processo, em outro container. |
| **Desacoplamento** | API e workers não se conhecem. Só compartilham a fila e o contrato de mensagens (`shared/types.ts`). |
| **Escalabilidade horizontal** | `docker compose up --scale worker=N` adiciona workers sem mudar código. |
| **Balanceamento de carga** | `prefetch(1)`: o RabbitMQ entrega uma tarefa por vez a cada worker, sempre para quem está livre. |
| **Tolerância a falhas** | *Ack* manual: se um worker morre no meio de uma tarefa, a mensagem volta para a fila e outro worker a termina. |
| **Detecção de falhas** | Cada worker envia heartbeat ao Redis com TTL de 5 s. Se parar de enviar, some do painel sozinho. |
| **Estado compartilhado** | O Redis guarda o estado das tarefas. Transações (`MULTI`) e scripts Lua atômicos evitam condições de corrida, como um worker gravar numa tarefa que a API acabou de apagar. |
| **Durabilidade** | Fila `durable`, mensagens `persistent`, *publisher confirms* e volumes com persistência no RabbitMQ e no Redis (`appendonly`): uma tarefa aceita sobrevive ao reinício de qualquer componente. |
| **Recuperação automática** | Se o RabbitMQ, o Redis ou a API reiniciarem, os serviços se reconectam sozinhos (`restart` do Docker e tentativas de reconexão). As tarefas continuam de onde pararam. |
| **Encerramento elegante** | Com `docker stop` (SIGTERM), o worker termina a tarefa atual antes de sair e a API fecha as conexões. |

---

## Arquitetura

```mermaid
flowchart LR
    U([Usuário]) --> W[Web<br/>React + Nginx<br/>:8080]
    W -- HTTP /api --> A[API Gateway<br/>Express<br/>:3000]
    A -- publica tarefa --> Q[(RabbitMQ<br/>fila 'tarefas')]
    Q -- entrega 1 por vez --> W1[Worker 1]
    Q --> W2[Worker 2]
    Q --> WN[Worker N]
    A -- cria / consulta --> R[(Redis<br/>estado + heartbeats)]
    W1 & W2 & WN -- status, progresso,<br/>resultado, heartbeat --> R
```

| Componente | Pasta | Papel |
|---|---|---|
| **Web** | `web/` | Painel React. Envia tarefas e consulta a API a cada 1 s. Em produção é servido pelo Nginx, que também repassa `/api`, `/docs`, `/health` e `/openapi.json` para a API. |
| **API Gateway** | `api/` | Único ponto de entrada HTTP. Valida, grava a tarefa no Redis e publica na fila. Não processa nada. |
| **RabbitMQ** | imagem oficial | Broker de mensagens. Guarda as tarefas até um worker confirmar que terminou. |
| **Workers** | `worker/` | N réplicas idênticas. Consomem a fila, processam e gravam progresso e resultado no Redis. |
| **Redis** | imagem oficial | Estado compartilhado: dados das tarefas e registro de workers vivos. |
| **Contratos** | `shared/` | Tipos e constantes usados pelos três serviços em TypeScript (mensagem, tarefa, chaves do Redis). |

---

## Interface do serviço

Documentação interativa (Swagger): **http://localhost:8080/docs**. Especificação OpenAPI em **http://localhost:8080/openapi.json**, definida em [`api/src/openapi.ts`](api/src/openapi.ts).

Erros sempre vêm em JSON no formato `{ "erro": "mensagem" }`: `400` para entrada inválida (inclusive JSON malformado), `404` para tarefa ou rota inexistente, `503` se a fila cair no meio de um lote (com o campo `criadas`).

### Endpoints HTTP

| Método | Rota | Descrição |
|---|---|---|
| `POST` | `/api/tarefas` | Cria uma tarefa. Corpo: `{ "tipo": "primos" \| "hash", "n": 1..5000000 }`. Responde `202`. |
| `POST` | `/api/tarefas/lote` | Cria várias tarefas iguais. Corpo: `{ tipo, n, "quantidade": 1..100 }`. |
| `GET` | `/api/tarefas?limite=50` | Lista as tarefas mais recentes (`limite` de 1 a 500). |
| `GET` | `/api/tarefas/{id}` | Consulta uma tarefa (`404` se não existir). |
| `DELETE` | `/api/tarefas` | Esvazia a fila e apaga o histórico. Workers que estavam processando uma tarefa apagada interrompem o trabalho. |
| `GET` | `/api/workers` | Workers vivos (heartbeat válido). |
| `GET` | `/api/estatisticas` | Mensagens na fila, consumidores, workers ativos e tarefas por status. |
| `GET` | `/health` | Verifica se a API está no ar. |

### Tipos de tarefa

| Tipo | O que faz |
|---|---|
| `primos` | Conta os números primos de 1 até `n` (divisão por tentativa, custosa em CPU). |
| `hash` | Aplica SHA-256 `n` vezes em cadeia, partindo do id da tarefa. |

### Mensagem na fila

A API publica na fila `tarefas` um JSON mínimo. O estado completo fica no Redis.

```json
{ "id": "3f1c…", "tipo": "primos", "n": 2000000 }
```

### Tarefa (resposta da API)

```json
{
  "id": "decb4ec4-2783-46b3-80e7-faa90e5cb73b",
  "tipo": "primos",
  "n": 2000000,
  "status": "concluida",
  "progresso": 100,
  "tentativas": 2,
  "worker": "6419e3278cf5",
  "workers": ["5ce8e7253bfa", "6419e3278cf5"],
  "resultado": "148933 primos entre 1 e 2000000",
  "erro": null,
  "criadaEm": 1797046340000,
  "iniciadaEm": 1797046346000,
  "finalizadaEm": 1797046352000
}
```

Neste exemplo o worker `5ce8…` morreu no meio da tarefa e o `6419…` a terminou (`tentativas: 2`).

Status: `pendente` → `processando` → `concluida` ou `falhou`.

---

## Fluxos principais

### 1. Envio e processamento

```mermaid
sequenceDiagram
    participant U as Web
    participant A as API
    participant R as Redis
    participant Q as RabbitMQ
    participant W as Worker

    U->>A: POST /api/tarefas
    A->>R: grava tarefa (pendente)
    A->>Q: publica mensagem
    Q-->>A: confirmação (publisher confirm)
    A-->>U: 202 Accepted + tarefa
    Q->>W: entrega mensagem
    W->>R: status = processando
    loop 20 etapas
        W->>R: progresso
    end
    W->>R: status = concluida + resultado
    W->>Q: ack (mensagem sai da fila)
    U->>A: GET /api/tarefas (polling)
    A->>R: lê estado
    A-->>U: tarefas atualizadas
```

A API grava no Redis **antes** de publicar, então o worker sempre encontra o registro da tarefa.

### 2. Falha de um worker

```mermaid
sequenceDiagram
    participant Q as RabbitMQ
    participant W1 as Worker 1
    participant W2 as Worker 2
    participant R as Redis

    Q->>W1: entrega tarefa X
    W1->>R: processando (tentativas = 1)
    Note over W1: docker kill (cai sem ack)
    Note over Q: conexão do W1 caiu e X não teve ack,<br/>então X volta para a fila
    Note over R: heartbeat do W1 expira em 5 s,<br/>W1 some do painel
    Q->>W2: reentrega X (redelivered = true)
    W2->>R: processando (tentativas = 2)
    W2->>R: concluida
    W2->>Q: ack
```

Cada tarefa tem até 3 tentativas (`MAX_ATTEMPTS`). Se 3 workers caírem processando a mesma tarefa, a próxima entrega a marca como `falhou` (com `tentativas: 3`), para ela não ficar derrubando workers para sempre. Uma reentrega de tarefa que já tinha sido concluída é só confirmada, sem reprocessar.

### 3. Escalar

`docker compose up -d --scale worker=6`: os novos workers se conectam à fila e passam a receber tarefas na hora. Nenhum outro componente precisa saber que eles existem.

### 4. Reinício da infraestrutura

| O que reinicia | O que acontece |
|---|---|
| **API** | Os workers continuam processando normalmente, porque não dependem dela. O painel mostra "API indisponível" e volta sozinho. |
| **RabbitMQ** | API e workers perdem a conexão, saem com erro e o Docker os reinicia (`restart`). Eles se reconectam quando o broker volta. A fila e as mensagens persistem em volume. |
| **Redis** | O cliente `ioredis` se reconecta sozinho. Os dados persistem (`appendonly`). Se uma escrita falhar no meio de uma tarefa, a mensagem volta para a fila em vez de virar falha. |

---

## Tecnologias

| Tecnologia | Uso |
|---|---|
| **TypeScript** (Node.js 22) | Linguagem de todos os serviços. Os tipos de `shared/` garantem o mesmo contrato em todos. |
| **Express** | API HTTP |
| **Swagger UI** (`swagger-ui-express`) | Documentação interativa da API |
| **RabbitMQ** (`amqplib`) | Fila de mensagens entre API e workers |
| **Redis** (`ioredis`) | Estado compartilhado e heartbeats |
| **React + Vite** | Painel web |
| **Nginx** | Serve o front e faz o proxy para a API |
| **Docker Compose** | Orquestra todos os serviços |
| **tsx** | Executa TypeScript direto no Node, sem etapa de compilação |

---

## Como executar

**Pré-requisito:** Docker com Docker Compose.

```bash
docker compose up --build
```

| Endereço | O que é |
|---|---|
| http://localhost:8080 | Painel |
| http://localhost:8080/docs | Swagger |
| http://localhost:15672 | Painel do RabbitMQ (usuário `guest`, senha `guest`) |

Sobe com 3 workers. Se a porta 15672 já estiver em uso (por outro RabbitMQ, por exemplo), troque-a. O link "RabbitMQ" do painel acompanha a troca:

```bash
RABBITMQ_UI_PORT=15673 docker compose up --build
```

Se usar outra porta, passe a mesma variável nos demais comandos `docker compose` (como o `--scale`), senão o compose tenta recriar o RabbitMQ na porta padrão.

Para parar e apagar os dados: `docker compose down -v`.

### Roteiro de demonstração

1. **Distribuição:** no painel, envie 10 tarefas `primos` com `n = 2000000`. Cada worker tem uma cor, e a tabela mostra quem pegou cada tarefa. As tarefas em processamento ficam no topo.
2. **Escalar:** `docker compose up -d --scale worker=6`. Os novos workers aparecem no painel e a fila esvazia mais rápido. (O `--scale` também religa workers que você tiver derrubado antes, com o mesmo ID.)
3. **Derrubar um worker no meio de uma tarefa:**
   ```bash
   docker ps --filter name=worker      # o ID do container é o nome do worker no painel
   docker kill <id-do-container>
   ```
   A tarefa dele volta para a fila e é concluída por outro worker (coluna *Workers* mostra `a → b`, *Tentativas* = 2). O worker morto some do painel em até 5 s e não volta sozinho, porque foi uma parada manual.
4. **Encerramento elegante:** `docker stop <id>` faz o worker terminar a tarefa atual antes de sair.
5. **Reiniciar o broker:** `docker compose restart rabbitmq`. Os workers caem, o Docker os sobe de novo e eles voltam a consumir a fila sem intervenção.
6. **Logs:** `docker compose logs -f worker` mostra cada worker processando e as reentregas.
7. **Fila:** no painel do RabbitMQ (aba *Queues* → `tarefas`) dá para ver as mensagens *Ready* e *Unacked* e os consumidores.

### Variáveis de ambiente

| Variável | Serviço | Padrão | Descrição |
|---|---|---|---|
| `PORT` | api | `3000` | Porta HTTP |
| `RABBITMQ_URL` | api, worker | `amqp://guest:guest@localhost:5672` | Conexão com o broker |
| `REDIS_URL` | api, worker | `redis://localhost:6379` | Conexão com o Redis |
| `STEP_DELAY_MS` | worker | `250` | Pausa entre as 20 etapas de uma tarefa. Faz cada tarefa durar alguns segundos, o que dá tempo de derrubar um worker no meio na demo. |
| `RABBITMQ_UI_PORT` | compose | `15672` | Porta do painel do RabbitMQ no host (também usada no link do painel web) |

### Verificar tipos

```bash
cd api && npm install && npm run typecheck
```

O mesmo vale para `worker/` e `web/`.

---

## Estrutura

```
.
├── docker-compose.yml        # orquestra todos os serviços
├── shared/
│   ├── types.ts              # contrato: mensagem, tarefa, worker, chaves do Redis
│   └── retry.ts              # reconexão com espera (serviços sobem fora de ordem)
├── api/src/
│   ├── index.ts              # inicialização do Express e do Swagger
│   ├── routes.ts             # endpoints HTTP
│   ├── openapi.ts            # especificação da interface (Swagger)
│   ├── queue.ts              # produtor RabbitMQ (publisher confirms)
│   └── store.ts              # leitura e escrita no Redis
├── worker/src/
│   ├── index.ts              # consumidor: ack, prefetch, heartbeat, shutdown
│   └── tasks.ts              # implementação das tarefas (primos, hash)
└── web/src/
    ├── App.tsx               # painel e polling
    ├── api.ts                # cliente HTTP
    └── components/           # formulário, estatísticas, workers, tabela
```

## Decisões de projeto

- **Fila em vez de chamada direta (RPC):** a API não precisa saber quantos workers existem nem se estão vivos. O broker guarda as tarefas até alguém processar.
- **Ack só no fim:** garante a entrega *at-least-once*. Uma tarefa pode ser processada mais de uma vez se um worker cair, mas nunca se perde. As tarefas são determinísticas, então reprocessar dá o mesmo resultado.
- **Erro da tarefa × erro de infraestrutura:** se a entrada da tarefa é inválida, ela vira `falhou` (reprocessar não adianta). Se o problema é a infraestrutura (Redis fora, por exemplo), a mensagem volta para a fila para ser tentada de novo.
- **Escritas condicionais no Redis:** o worker só grava numa tarefa que ainda existe (script Lua atômico). Assim, "Limpar tudo" no meio do processamento não deixa registros pela metade.
- **Redis para o estado:** a fila serve para distribuir trabalho, não para consultar. O Redis permite que a API responda "como está a tarefa X?" sem tocar na fila.
- **Polling no front:** simples e suficiente para atualizar a cada 1 s. WebSocket/SSE seria a evolução natural.
