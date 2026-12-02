const { loadConfig } = require('../src/config');
const { createStore } = require('../src/db');
const { createTelegramService } = require('../src/telegram');
const { createApp } = require('../src/app');

let bootPromise = null;

async function getApp() {
  if (!bootPromise) {
    bootPromise = (async () => {
      const config = loadConfig();
      const store = await createStore({
        sqlitePath: config.sqlitePath,
        databaseUrl: config.databaseUrl
      });
      const telegramService = createTelegramService({ store, config });
      await telegramService.ensureBotUsername().catch(() => {});
      return createApp({ store, config, telegramService });
    })().catch((err) => {
      bootPromise = null;
      throw err;
    });
  }
  return bootPromise;
}

module.exports = async function handler(req, res) {
  const app = await getApp();
  return app(req, res);
};
