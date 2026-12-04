// Builds the Teams app package (appPackage/build/live-chat.zip) to upload in
// Teams: Apps > Manage your apps > Upload an app.
//
//   npm run package                 bot in .env          -> live-chat.zip
//   npm run package -- .env.prod    bot in .env.prod     -> live-chat-prod.zip
// Needs CLIENT_ID in that file; APP_NAME, DEVELOPER_NAME, WEBSITE_URL optional.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const envFile = process.argv[2] || '.env';
if (existsSync(`${root}${envFile}`)) process.loadEnvFile(`${root}${envFile}`);
else if (process.argv[2]) { console.error(`${envFile} not found in ${root}`); process.exit(1); }
const zipName = envFile === '.env' ? 'live-chat.zip' : `live-chat-${envFile.replace(/^\.env\.?/, '')}.zip`;

const vars = {
  CLIENT_ID: process.env.CLIENT_ID,
  APP_NAME: process.env.APP_NAME || 'Live Chat',
  DEVELOPER_NAME: process.env.DEVELOPER_NAME || 'Support',
  WEBSITE_URL: process.env.WEBSITE_URL || 'https://example.com',
};
if (!/^[0-9a-f-]{36}$/i.test(vars.CLIENT_ID ?? '')) {
  console.error(`CLIENT_ID must be the bot's Azure app (client) id, a GUID. Set it in ${envFile}.`);
  process.exit(1);
}

const src = `${root}appPackage/`;
const out = `${src}build/`;
mkdirSync(out, { recursive: true });
rmSync(`${out}${zipName}`, { force: true }); // zip would add to an old one

const manifest = readFileSync(`${src}manifest.json`, 'utf8').replace(/\$\{(\w+)\}/g, (_, k) => vars[k] ?? '');
JSON.parse(manifest); // must still be valid JSON
writeFileSync(`${out}manifest.json`, manifest);
copyFileSync(`${src}color.png`, `${out}color.png`);
copyFileSync(`${src}outline.png`, `${out}outline.png`);

execFileSync('zip', ['-q', '-j', `${out}${zipName}`, `${out}manifest.json`, `${out}color.png`, `${out}outline.png`]);
for (const f of ['manifest.json', 'color.png', 'outline.png']) rmSync(`${out}${f}`);
console.log(`built ${out}${zipName} (${vars.APP_NAME}, bot ${vars.CLIENT_ID})`);
