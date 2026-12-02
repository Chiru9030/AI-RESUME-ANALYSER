import 'dotenv/config';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './api/server.js';
import { loadConfig } from './config/env.js';
import { PostgresBackend, SqliteBackend, type StorageBackend } from './db/storage.js';
import { logger } from './shared/logger.js';

export async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const storage: StorageBackend = config.databaseUrl
    ? new PostgresBackend(config.databaseUrl, config.postgresSsl)
    : new SqliteBackend(config.sqlitePath);

  await storage.migrate();
  const app = createApp({ config, storage });

  const server = app.listen(config.port, () => {
    logger.info('server_started', {
      port: config.port,
      storage: config.databaseUrl ? 'postgres' : 'sqlite',
      aiConfigured: Boolean(config.geminiApiKey || config.groqApiKey),
    });
  });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info('server_stopping', { signal });
    server.close(async () => {
      await storage.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

function isEntrypoint(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(arg));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(arg);
  }
}

if (isEntrypoint()) {
  bootstrap().catch((err) => {
    logger.error('fatal_startup_error', { reason: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  });
}
