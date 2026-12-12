/**
 * Ponto de entrada da API Gateway.
 *
 * Responsabilidades:
 * - receber tarefas por HTTP e publicá-las no RabbitMQ;
 * - consultar o estado das tarefas e dos workers no Redis;
 * - servir a documentação da interface (Swagger) em /docs.
 *
 * A API não processa nenhuma tarefa: ela só enfileira e consulta.
 * Por isso responde rápido mesmo com milhares de tarefas pendentes.
 */
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { config } from './config';
import { openapi } from './openapi';
import { connectQueue } from './queue';
import { router } from './routes';
import { redis } from './store';

async function main(): Promise<void> {
  await connectQueue();
  await redis.ping();
  console.log('[api] conectado ao Redis');

  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/openapi.json', (_req, res) => {
    res.json(openapi);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  app.use('/api', router);

  // Handler de erro: qualquer exceção não tratada vira 500 com mensagem genérica.
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[api] erro:', err);
    res.status(500).json({ erro: 'erro interno' });
  });

  app.listen(config.port, () => {
    console.log(`[api] ouvindo na porta ${config.port} (Swagger em /docs)`);
  });
}

main().catch((err) => {
  console.error('[api] falha ao iniciar:', err);
  process.exit(1);
});
