// The bridge with Microsoft 365 Agents Playground (a local imitation of Teams)
// instead of Teams: no tenant, Azure bot or tunnel needed.
//
//   npm run playground        (needs ZAMMAD_URL/USER/PASSWORD in .env)
//
// Anyone who can reach this bridge can command it: requests are not
// authenticated. So it only listens on this computer, and not on port 3978,
// which the dev tunnel makes public.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { App, ExpressAdapter } from '@microsoft/teams.apps';
import { Bridge } from '../src/bridge.js';
import { Store } from '../src/store.js';
import { TeamsChannel, registerHandlers } from '../src/teams.js';
import { ZammadAgent } from '../src/zammad.js';

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
if (existsSync(path('../.env'))) process.loadEnvFile(path('../.env'));
// The SDK would use the real bot's credentials if it found them.
for (const name of ['CLIENT_ID', 'CLIENT_SECRET', 'TENANT_ID']) delete process.env[name];

const BRIDGE_PORT = 3979;
const PLAYGROUND_PORT = 56150;
// The SDK insists on a token it can parse; the playground does not check it.
const TOKEN = `${['{"alg":"none"}', '{}'].map((s) => Buffer.from(s).toString('base64url')).join('.')}.`;
const log = { info: console.log, warn: console.warn, error: console.error };

const server = createServer();
const app = new App({
  clientId: 'playground',
  token: async () => TOKEN,
  serviceUrl: `http://localhost:${PLAYGROUND_PORT}/_connector`,
  httpServerAdapter: new ExpressAdapter(server),
  dangerouslyAllowUnauthenticatedRequests: true,
});
// The playground lacks the endpoint the SDK uses to post in a thread.
app.reply = (channelId, messageId, activity) => app.send(`${channelId};messageid=${messageId}`, activity);

const store = new Store(path('../state/playground.json'));
store.data.chats = {}; // the playground forgets its cards when it stops
if (store.data.online === null) store.data.online = true;
const zammad = new ZammadAgent({
  url: process.env.ZAMMAD_URL,
  origin: process.env.ZAMMAD_ORIGIN,
  username: process.env.ZAMMAD_USER,
  password: process.env.ZAMMAD_PASSWORD,
  log,
});
const bridge = new Bridge({
  zammad,
  teams: new TeamsChannel(app, store, { log }),
  store,
  ticketGroup: process.env.TICKET_GROUP || 'Users',
  away: {
    afterMs: Number(process.env.AWAY_AFTER_SECONDS || 120) * 1000,
    idleMs: Number(process.env.AWAY_IDLE_SECONDS || 120) * 1000,
  },
  greet: process.env.GREETING !== 'off',
  log,
});
bridge.start();
registerHandlers(app, bridge, store, log);

await app.initialize();
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(BRIDGE_PORT, '127.0.0.1', resolve);
});

const playground = spawn(
  process.execPath,
  ['--require', path('./playground-patch.cjs'), path('../node_modules/@microsoft/m365agentsplayground/cli.js'),
    '-e', `http://127.0.0.1:${BRIDGE_PORT}/api/messages`, '-c', 'msteams', '-p', PLAYGROUND_PORT, '--disable-telemetry'],
  { cwd: path('..'), stdio: 'inherit' }, // the folder with .m365agentsplayground.yml
);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  playground.kill();
  zammad.setOnline(false);
  store.flush();
  await new Promise((r) => setTimeout(r, 300));
  zammad.stop();
  process.exit(0);
}
playground.on('exit', stop);
playground.on('error', (err) => {
  log.error(`playground: ${err.message} (run "npm install")`);
  stop();
});
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

// Chats that are already waiting get their card right away, so the playground must be up.
while (!stopping && !(await fetch(`http://localhost:${PLAYGROUND_PORT}`).catch(() => null))) {
  await new Promise((r) => setTimeout(r, 200));
}
if (!stopping) await zammad.connect();
