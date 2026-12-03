// Checks every link between Teams and the bot, in the order a message travels,
// and says which one is broken.
//
//   npm run doctor -- --url https://support.example.com/api/messages
//   docker compose exec teams-bridge node src/doctor.js --url https://.../api/messages
//
// Options (all optional):
//   --url <https://host/api/messages>   the bot's public messaging endpoint, as set in Azure
//   --local <http://127.0.0.1:3978/api/messages>   where the bot listens on this machine
//   --zip <file.zip> | --manifest <manifest.json>   the Teams app package to compare
//   --send "<text>"   post a test message to the channel the bridge is set up in
//
// It reads CLIENT_ID, CLIENT_SECRET, TENANT_ID (and STATE_FILE for --send) from
// the environment or teams-bridge/.env, like the bridge. To check another bot,
// pass its values on the command line: CLIENT_ID=... CLIENT_SECRET=... node src/doctor.js
//
// Secrets are never printed. Exit code 1 when a check fails.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --- small helpers ---------------------------------------------------------

export function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([\w-]+)(?:=(.*))?$/);
    if (!m) continue;
    opts[m[1]] = m[2] ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  }
  return opts;
}

/** Human hint for an Entra ID (Azure AD) sign-in error. */
export function aadHint(body) {
  const code = String(body?.error_codes?.[0] ?? body?.error_description?.match(/AADSTS(\d+)/)?.[1] ?? '');
  const hints = {
    7000215: 'CLIENT_SECRET is wrong: use the secret\'s Value, not its Secret ID.',
    7000222: 'CLIENT_SECRET has expired: create a new one under Certificates & secrets.',
    700016: 'No app with this CLIENT_ID in this tenant: check CLIENT_ID and TENANT_ID (single tenant bot: the App Tenant ID from the Azure Bot\'s Configuration).',
    90002: 'TENANT_ID not found: copy the App Tenant ID from the Azure Bot\'s Configuration.',
    900023: 'TENANT_ID is not a valid tenant id.',
    700024: 'The client assertion is invalid.',
    50034: 'The app or tenant does not exist.',
    500011: 'The Bot Framework resource is not available in this tenant.',
  };
  return hints[code] ?? (body?.error_description ? body.error_description.split('\r\n')[0] : 'unknown sign-in error');
}

/** What answered at the bot's endpoint, judged by an unsigned POST. */
export function judgeEndpoint(status, headers, body) {
  const server = `${headers.get('server') ?? ''} ${headers.get('x-powered-by') ?? ''}`.trim();
  const isBot = /express/i.test(headers.get('x-powered-by') ?? '');
  if (status === 401 && isBot) return { ok: true, text: 'the bot answered (401 for a message without Teams\' token, as it should)' };
  if (status === 401 || status === 403) return { ok: true, warn: true, text: `${status} from "${server || 'unknown server'}": probably the bot, but not certainly` };
  if (status >= 300 && status < 400) return { ok: false, text: `redirect (${status}) to ${headers.get('location')}: Teams does not follow redirects. Put the final address in Azure.` };
  if (status === 404 && /zammad|<html/i.test(body)) return { ok: false, text: '404 from Zammad (or another web app): /api/messages is not routed to the bot. Add a rule that sends it to port 3978.' };
  if (status === 404) return { ok: false, text: `404 from "${server || 'unknown server'}": nothing is listening on this path. Check the path is exactly /api/messages.` };
  if (status === 405) return { ok: false, text: '405: this address does not accept POST: it is not the bot.' };
  if (status === 502 || status === 504) return { ok: false, text: `${status}: the proxy in front could not reach the bot. Is the bridge running, and does the proxy point at its port?` };
  if (status === 530 || status === 1033) return { ok: false, text: `${status}: Cloudflare cannot reach the tunnel. Is cloudflared running?` };
  if (status === 503) return { ok: false, text: '503: service unavailable (bridge down, or a dev tunnel that is stopped/needs sign-in).' };
  if (status === 200 && /<html/i.test(body)) return { ok: false, text: 'a web page answered (200, HTML): this is not the bot, maybe a login or tunnel warning page. Dev tunnels need --allow-anonymous.' };
  return { ok: false, text: `unexpected ${status} from "${server || 'unknown server'}": ${body.slice(0, 120).replace(/\s+/g, ' ')}` };
}

function netError(err) {
  const c = err.cause ?? err;
  const code = c.code ?? c.name ?? '';
  const hints = {
    ENOTFOUND: 'the host name does not resolve (DNS)',
    EAI_AGAIN: 'DNS lookup failed (no network or no DNS)',
    ECONNREFUSED: 'connection refused: nothing listens there',
    ECONNRESET: 'connection reset',
    ETIMEDOUT: 'timed out: a firewall may block it',
    UND_ERR_CONNECT_TIMEOUT: 'timed out: a firewall may block it',
    CERT_HAS_EXPIRED: 'the HTTPS certificate has expired: Teams refuses it',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'self-signed HTTPS certificate: Teams refuses it',
    SELF_SIGNED_CERT_IN_CHAIN: 'self-signed certificate in the chain: Teams refuses it',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'incomplete certificate chain: Teams refuses it (serve the full chain)',
    ERR_TLS_CERT_ALTNAME_INVALID: 'the certificate is for another host name',
    TimeoutError: 'no answer within 10 seconds',
  };
  return `${hints[code] ?? (c.message || String(c))}${code ? ` [${code}]` : ''}`;
}

async function request(url, init = {}) {
  return fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), ...init });
}

export function readManifest({ zip, manifest }) {
  if (manifest) return JSON.parse(readFileSync(manifest, 'utf8'));
  return JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json'], { encoding: 'utf8' }));
}

/** Problems in a Teams app manifest for this bot. */
export function manifestProblems(m, clientId) {
  const out = [];
  const bot = m.bots?.[0];
  if (!bot) return ['the manifest has no "bots" entry: Teams has nothing to send messages to'];
  if (/\$\{/.test(JSON.stringify(m))) out.push('placeholders like ${CLIENT_ID} are still in it: build it with "npm run package"');
  if (clientId && bot.botId !== clientId) out.push(`bots[0].botId is ${bot.botId}, but CLIENT_ID is ${clientId}: Teams sends the messages to the other bot`);
  if (!GUID.test(bot.botId ?? '')) out.push(`bots[0].botId "${bot.botId}" is not a GUID`);
  if (!bot.scopes?.length) out.push('bots[0].scopes is empty');
  if (bot.isNotificationOnly) out.push('isNotificationOnly is true: Teams lets nobody write to the bot');
  if (m.webApplicationInfo && m.webApplicationInfo.id !== bot.botId) out.push('webApplicationInfo.id differs from botId');
  return out;
}

// --- the checks ------------------------------------------------------------

async function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);
  const opts = parseArgs(process.argv.slice(2));
  const { CLIENT_ID: id, CLIENT_SECRET: secret, TENANT_ID: tenant } = process.env;
  let failed = 0;
  const ok = (m) => console.log(`  ✅ ${m}`);
  const warn = (m) => console.log(`  ⚠️  ${m}`);
  const bad = (m) => { failed++; console.log(`  ❌ ${m}`); };
  const head = (m) => console.log(`\n${m}`);

  head('1. Settings');
  if (GUID.test(id ?? '')) ok(`CLIENT_ID ${id}`); else bad(`CLIENT_ID is ${id ? `"${id}", not a GUID` : 'not set'}: the Azure Bot's Microsoft App ID`);
  if (GUID.test(tenant ?? '')) ok(`TENANT_ID ${tenant}`); else bad(`TENANT_ID is ${tenant ? `"${tenant}", not a GUID` : 'not set'}: the Azure Bot's App Tenant ID (single tenant bots need it)`);
  if (!secret) bad('CLIENT_SECRET is not set');
  else if (GUID.test(secret)) bad('CLIENT_SECRET looks like a GUID: that is the Secret ID. Use the secret\'s Value');
  else ok(`CLIENT_SECRET set (${secret.length} characters)`);

  head('2. Microsoft sign-in (the bot\'s credentials, needed to answer Teams)');
  let token = null;
  if (id && secret && tenant) {
    try {
      const res = await request(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret, scope: 'https://api.botframework.com/.default' }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.access_token) { token = body.access_token; ok('got a Bot Framework token: CLIENT_ID, CLIENT_SECRET and TENANT_ID belong together'); }
      else bad(`sign-in refused: ${aadHint(body)}`);
    } catch (err) { bad(`login.microsoftonline.com unreachable: ${netError(err)}`); }
  } else warn('skipped: settings missing');

  head('3. Microsoft endpoints the bot calls (from this machine)');
  // The bot checks each incoming message's signature with these keys; if it
  // can't fetch them, every message from Teams is refused.
  for (const [what, url] of [
    ['Teams token keys (to check incoming messages)', 'https://login.botframework.com/v1/.well-known/openidconfiguration'],
    ['Entra ID token keys', `https://login.microsoftonline.com/${GUID.test(tenant ?? '') ? tenant : 'common'}/v2.0/.well-known/openid-configuration`],
    ['Teams connector (to send replies)', 'https://smba.trafficmanager.net/teams/'],
  ]) {
    try { const res = await request(url); ok(`${what}: reachable (${res.status})`); }
    catch (err) { bad(`${what}: ${netError(err)}`); }
  }

  head('4. The bot on this machine');
  const local = opts.local ?? `http://127.0.0.1:${process.env.PORT || 3978}/api/messages`;
  try {
    const res = await request(local, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"message"}' });
    const j = judgeEndpoint(res.status, res.headers, await res.text());
    (j.ok ? ok : bad)(`${local}: ${j.text}`);
  } catch (err) { bad(`${local}: ${netError(err)}. Is the bridge running (docker compose ps / npm start)?`); }

  head('5. The public address Teams sends to');
  if (!opts.url) warn('skipped: pass --url https://<host>/api/messages (exactly what the Azure Bot\'s Configuration says)');
  else {
    const url = String(opts.url);
    if (!url.startsWith('https://')) bad(`${url}: Teams only calls https:// addresses`);
    if (!/\/api\/messages\/?$/.test(new URL(url).pathname)) warn(`${url}: the bridge listens on /api/messages; this path differs`);
    try {
      const res = await request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"message"}' });
      const j = judgeEndpoint(res.status, res.headers, await res.text());
      (j.ok ? (j.warn ? warn : ok) : bad)(`${url}: ${j.text}`);
    } catch (err) { bad(`${url}: ${netError(err)}`); }
  }

  head('6. The Teams app package');
  const zip = opts.zip ?? (existsSync(`${root}appPackage/build/live-chat.zip`) ? `${root}appPackage/build/live-chat.zip` : null);
  if (!zip && !opts.manifest) warn('skipped: pass --zip <app.zip> or --manifest <manifest.json> (the one uploaded to Teams)');
  else {
    try {
      const m = readManifest({ zip, manifest: opts.manifest });
      const problems = manifestProblems(m, id);
      if (problems.length) problems.forEach(bad);
      else ok(`"${m.name?.short}" ${m.version}: botId matches CLIENT_ID, scopes ${m.bots[0].scopes.join(', ')}`);
      warn(`Teams must have this version (${m.version}) or the same botId installed: after a change, raise "version" and upload again`);
    } catch (err) { bad(`could not read ${opts.manifest ?? zip}: ${err.message}`); }
  }

  if (opts.send) {
    head('7. Sending a test message (bot → Teams)');
    const stateFile = process.env.STATE_FILE ?? `${root}state/state.json`;
    const channel = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')).channel : null;
    if (!token) bad('no token (see 2)');
    else if (!channel?.id) bad('no channel set up yet: "@Live Chat setup" never reached the bot');
    else {
      const service = (process.env.SERVICE_URL ?? 'https://smba.trafficmanager.net/teams/').replace(/\/?$/, '/');
      const res = await request(`${service}v3/conversations/${encodeURIComponent(channel.id)}/activities`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'message', text: String(opts.send === true ? 'Test from the doctor' : opts.send) }),
      }).catch((err) => ({ ok: false, status: netError(err), text: async () => '' }));
      if (res.ok) ok(`posted in "${channel.name ?? channel.id}": sending works`);
      else bad(`sending failed (${res.status}): ${(await res.text()).slice(0, 200)}. 403: the app is not in that team any more`);
    }
  }

  head('Not checkable from here (Azure portal → your Azure Bot):');
  console.log('  • Configuration → Messaging endpoint is exactly the --url above');
  console.log('  • Configuration → Microsoft App ID is CLIENT_ID, App Tenant ID is TENANT_ID, type Single Tenant');
  console.log('  • Channels → Microsoft Teams is listed and "Healthy" (open it to see recent errors)');
  console.log('  • "Test in Web Chat": an answer there proves Azure → endpoint → bot works');
  console.log('  • Then watch the bot log while writing in Teams: every message logs "teams: in ...",');
  console.log('    a refused one logs "inbound activity rejected" with the reason');

  console.log(failed ? `\n${failed} problem(s) found. Fix the first one first: later ones often follow from it.` : '\nAll checks passed.');
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
