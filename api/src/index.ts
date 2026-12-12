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
import { closeQueue, connectQueue } from './queue';
import { router } from './routes';
import { redis } from './store';

/** Erro do Express/body-parser com status HTTP (ex.: 400 para JSON malformado, 413 para corpo grande). */
type HttpError = Error & { status?: number; type?: string };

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

  // Rota da API que não existe: 404 em JSON (e não a página HTML padrão do Express).
  app.use('/api', (_req, res) => {
    res.status(404).json({ erro: 'rota não encontrada' });
  });

  // Handler de erro: erros do cliente (4xx) viram resposta clara; o resto vira 500 genérico.
  app.use((err: HttpError, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status ?? 500;
    if (status < 500) {
      const erro = err.type === 'entity.parse.failed' ? 'corpo da requisição não é um JSON válido' : err.message;
      return res.status(status).json({ erro });
    }
    console.error('[api] erro:', err);
    res.status(500).json({ erro: 'erro interno' });
  });

  const server = app.listen(config.port, () => {
    console.log(`[api] ouvindo na porta ${config.port} (Swagger em /docs)`);
  });

  // Encerramento elegante: para de aceitar conexões, termina as requisições em
  // andamento e fecha as conexões com o broker e o Redis.
  const shutdown = (signal: string) => {
    console.log(`[api] ${signal} recebido, encerrando`);
    server.close(async () => {
      await closeQueue().catch(() => {});
      redis.disconnect();
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[api] falha ao iniciar:', err);
  process.exit(1);
});
