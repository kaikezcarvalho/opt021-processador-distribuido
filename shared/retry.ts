/**
 * Tenta executar `fn` várias vezes antes de desistir.
 *
 * Num sistema distribuído os serviços não sobem todos ao mesmo tempo:
 * a API ou o worker pode iniciar antes do RabbitMQ estar pronto.
 * Em vez de quebrar, o serviço espera e tenta de novo.
 */
export async function retry<T>(
  name: string,
  fn: () => Promise<T>,
  attempts = 30,
  delayMs = 2000,
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= attempts) throw err;
      console.log(`[retry] ${name} indisponível (tentativa ${i}/${attempts}), nova tentativa em ${delayMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
