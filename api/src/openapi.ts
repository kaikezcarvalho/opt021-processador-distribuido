/**
 * Especificação OpenAPI 3 da interface HTTP do serviço.
 * Renderizada pelo Swagger UI em /docs e disponível em JSON em /openapi.json.
 */
import { MAX_BATCH, MAX_N, TASK_TYPES } from '../../shared/types';

const taskInput = {
  tipo: { type: 'string', enum: [...TASK_TYPES], example: 'primos', description: 'primos: conta os primos de 1 a n. hash: aplica SHA-256 n vezes.' },
  n: { type: 'integer', minimum: 1, maximum: MAX_N, example: 2_000_000 },
};

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Erro' } } },
});

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Processador Distribuído de Tarefas',
    version: '1.0.0',
    description:
      'API Gateway do sistema. Recebe tarefas, publica no RabbitMQ e consulta o estado no Redis. ' +
      'O processamento é assíncrono: criar uma tarefa retorna 202 e o resultado é consultado depois.',
  },
  servers: [{ url: '/' }],
  tags: [{ name: 'Tarefas' }, { name: 'Sistema' }],
  paths: {
    '/api/tarefas': {
      post: {
        tags: ['Tarefas'],
        summary: 'Cria uma tarefa e a coloca na fila',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['tipo', 'n'], properties: taskInput },
            },
          },
        },
        responses: {
          202: {
            description: 'Tarefa aceita e enfileirada',
            headers: {
              Location: { description: 'URL para consultar a tarefa', schema: { type: 'string' } },
            },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Tarefa' } } },
          },
          400: errorResponse('Entrada inválida'),
        },
      },
      get: {
        tags: ['Tarefas'],
        summary: 'Lista as tarefas mais recentes',
        parameters: [
          { name: 'limite', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 500 } },
        ],
        responses: {
          200: {
            description: 'Lista de tarefas',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Tarefa' } },
              },
            },
          },
          400: errorResponse('"limite" fora da faixa ou não inteiro'),
        },
      },
      delete: {
        tags: ['Tarefas'],
        summary: 'Esvazia a fila e apaga o histórico de tarefas',
        responses: {
          200: {
            description: 'Quantidade de tarefas removidas',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { removidas: { type: 'integer' } } },
              },
            },
          },
        },
      },
    },
    '/api/tarefas/lote': {
      post: {
        tags: ['Tarefas'],
        summary: 'Cria várias tarefas iguais de uma vez',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['tipo', 'n', 'quantidade'],
                properties: {
                  ...taskInput,
                  quantidade: { type: 'integer', minimum: 1, maximum: MAX_BATCH, example: 10 },
                },
              },
            },
          },
        },
        responses: {
          202: {
            description: 'Tarefas aceitas e enfileiradas',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Tarefa' } },
              },
            },
          },
          400: errorResponse('Entrada inválida'),
          503: {
            description: 'Fila indisponível no meio do lote; `criadas` diz quantas foram aceitas',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { erro: { type: 'string' }, criadas: { type: 'integer' } },
                },
              },
            },
          },
        },
      },
    },
    '/api/tarefas/{id}': {
      get: {
        tags: ['Tarefas'],
        summary: 'Consulta o estado de uma tarefa',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: {
            description: 'Tarefa encontrada',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Tarefa' } } },
          },
          404: errorResponse('Tarefa não encontrada'),
        },
      },
    },
    '/api/workers': {
      get: {
        tags: ['Sistema'],
        summary: 'Lista os workers vivos (heartbeat nos últimos segundos)',
        responses: {
          200: {
            description: 'Workers ativos',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Worker' } },
              },
            },
          },
        },
      },
    },
    '/api/estatisticas': {
      get: {
        tags: ['Sistema'],
        summary: 'Números gerais: fila, consumidores, workers e tarefas por status',
        responses: {
          200: {
            description: 'Estatísticas',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Estatisticas' } } },
          },
        },
      },
    },
    '/health': {
      get: {
        tags: ['Sistema'],
        summary: 'Verifica se a API está no ar',
        responses: { 200: { description: 'OK' } },
      },
    },
  },
  components: {
    schemas: {
      Tarefa: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          tipo: { type: 'string', enum: [...TASK_TYPES] },
          n: { type: 'integer' },
          status: { type: 'string', enum: ['pendente', 'processando', 'concluida', 'falhou'] },
          progresso: { type: 'integer', minimum: 0, maximum: 100 },
          tentativas: { type: 'integer', description: 'Vezes que a tarefa foi entregue a um worker' },
          worker: { type: 'string', nullable: true, description: 'Worker atual ou último' },
          workers: { type: 'array', items: { type: 'string' }, description: 'Histórico de workers que pegaram a tarefa' },
          resultado: { type: 'string', nullable: true },
          erro: { type: 'string', nullable: true },
          criadaEm: { type: 'integer', description: 'Epoch em ms' },
          iniciadaEm: { type: 'integer', nullable: true },
          finalizadaEm: { type: 'integer', nullable: true },
        },
      },
      Worker: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Hostname do container' },
          iniciadoEm: { type: 'integer' },
          processadas: { type: 'integer' },
          tarefaAtual: { type: 'string', nullable: true },
          ultimoSinal: { type: 'integer' },
        },
      },
      Estatisticas: {
        type: 'object',
        properties: {
          naFila: { type: 'integer' },
          consumidores: { type: 'integer' },
          workersAtivos: { type: 'integer' },
          porStatus: {
            type: 'object',
            properties: {
              pendente: { type: 'integer' },
              processando: { type: 'integer' },
              concluida: { type: 'integer' },
              falhou: { type: 'integer' },
            },
          },
        },
      },
      Erro: { type: 'object', properties: { erro: { type: 'string' } } },
    },
  },
};
