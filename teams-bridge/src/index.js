// Zammad <-> Teams live chat bridge.
//
// Configuration comes from the environment, or from teams-bridge/.env
// (see .env.example).

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { App } from '@microsoft/teams.apps';
import { Bridge } from './bridge.js';
import { Presence } from './graph.js';
import { Store } from './store.js';
import { TeamsChannel, registerHandlers } from './teams.js';
import { ZammadAgent } from './zammad.js';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = (name, fallback) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') throw new Error(`${name} is not set (see .env.example)`);
  return value;
};

const log = {
  info: (m) => console.log(new Date().toISOString(), m),
  warn: (m) => console.warn(new Date().toISOString(), 'WARN', m),
  error: (m) => console.error(new Date().toISOString(), 'ERROR', m),
};

const store = new Store(env('STATE_FILE', fileURLToPath(new URL('../state/state.json', import.meta.url))));
if (store.data.online === null) store.data.online = env('START_ONLINE', 'true') !== 'false';

const zammad = new ZammadAgent({
  url: env('ZAMMAD_URL'),
  origin: process.env.ZAMMAD_ORIGIN,
  username: env('ZAMMAD_USER'),
  password: env('ZAMMAD_PASSWORD'),
  log,
});

// CLIENT_ID, CLIENT_SECRET and TENANT_ID are read by the SDK from the environment.
env('CLIENT_ID');
env('CLIENT_SECRET');
const app = new App();

const bridge = new Bridge({
  zammad,
  teams: new TeamsChannel(app, store, {
    notify: process.env.NOTIFY_TAG_ID
      ? { id: process.env.NOTIFY_TAG_ID, name: process.env.NOTIFY_TAG_NAME || 'Support' }
      : null,
    log,
  }),
  store,
  ticketGroup: process.env.TICKET_GROUP || 'Users',
  away: {
    afterMs: Number(env('AWAY_AFTER_SECONDS', '120')) * 1000,
    idleMs: Number(env('AWAY_IDLE_SECONDS', '120')) * 1000,
  },
  presence:
    process.env.NOTIFY_TAG_ID && env('PRESENCE_CHECK', 'true') !== 'false'
      ? new Presence({
          tenantId: env('TENANT_ID'),
          clientId: env('CLIENT_ID'),
          clientSecret: env('CLIENT_SECRET'),
          tagId: process.env.NOTIFY_TAG_ID,
          log,
        })
      : null,
  greet: process.env.GREETING !== 'off',
  log,
});
bridge.start();
registerHandlers(app, bridge, store, log);

const port = Number(env('PORT', '3978'));
await app.start(port);
log.info(`teams: listening on :${port}/api/messages`);
if (!store.data.channel) log.warn('teams: no channel set up yet: post "@<bot> setup" in the channel to use');

for (let delay = 1_000; ; delay = Math.min(delay * 2, 60_000)) {
  try {
    await zammad.connect();
    break;
  } catch (err) {
    log.warn(`zammad: ${err.message}; retrying in ${delay / 1000}s`);
    await new Promise((r) => setTimeout(r, delay));
  }
}

const shutdown = async () => {
  log.info('shutting down: going offline in Zammad');
  zammad.setOnline(false);
  store.flush();
  await new Promise((r) => setTimeout(r, 300));
  zammad.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
