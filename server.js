const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const envPath = path.join(__dirname, '.env');
if (typeof process.loadEnvFile === 'function' && fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

const { loadConfig } = require('./src/config');
const { createStore } = require('./src/db');
const { createApp } = require('./src/app');
const { createTelegramService } = require('./src/telegram');

function listLanIpv4Addresses() {
  const ips = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const item of entries || []) {
      if (item.family === 'IPv4' && !item.internal) {
        ips.push(item.address);
      }
    }
  }
  return ips;
}

async function main() {
  const config = loadConfig();
  const store = await createStore(config);
  const telegramService = createTelegramService({ store, config });
  const app = createApp({ store, config, telegramService });
  const adminSlug = await app.locals.getAdminSlug();

  const server = app.listen(config.port, config.host, () => {
    const mode = config.databaseUrl ? 'PostgreSQL' : `SQLite (${config.sqlitePath})`;
    console.log(`Тайный Санта запущен: http://localhost:${config.port}`);
    if (config.host === '0.0.0.0' || config.host === '::') {
      for (const ip of listLanIpv4Addresses()) {
        console.log(`Открыть с телефона (Wi-Fi): http://${ip}:${config.port}`);
      }
    }
    console.log(`Секретная панель организатора: http://localhost:${config.port}/${adminSlug}`);
    console.log(`Хранилище: ${mode}`);
  });

  if (telegramService.isEnabled()) {
    void telegramService.start();
  }

  const shutdown = async () => {
    await telegramService.stop();
    server.close(async () => {
      await store.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Ошибка запуска сервера:', err);
  process.exit(1);
});
