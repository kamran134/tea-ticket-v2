import { existsSync } from 'node:fs';
import { createBot } from './bot';
import { Store } from './store';

/** Reads the .env file next to the project. Real environment variables still win. */
function loadEnv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Не задано ${name} в .env`);
  return value;
}

function parseAllowedIds(raw: string): Set<number> {
  const ids = raw.split(',').map(s => s.trim()).filter(Boolean).map(Number);
  if (ids.length === 0 || ids.some(id => !Number.isSafeInteger(id))) {
    throw new Error('ALLOWED_TG_IDS должен быть списком числовых Telegram ID через запятую');
  }
  return new Set(ids);
}

async function main(): Promise<void> {
  loadEnv();
  const token = requireEnv('BOT_TOKEN');
  const allowedIds = parseAllowedIds(requireEnv('ALLOWED_TG_IDS'));
  const store = new Store(process.env.DB_PATH?.trim() || './data/checkin.sqlite');

  const bot = createBot({ token, store, allowedIds });
  process.once('SIGINT', () => void bot.stop());
  process.once('SIGTERM', () => void bot.stop());

  console.log(`checkin-bot запущен, сотрудников в списке: ${allowedIds.size}`);
  await bot.start({
    onStart: info => console.log(`Бот @${info.username} слушает обновления`),
  });
  store.close();
}

main().catch(err => {
  console.error((err as Error).message);
  process.exit(1);
});
