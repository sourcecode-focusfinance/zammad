// Builds the Teams app package (appPackage/build/live-chat.zip) to upload in
// Teams: Apps > Manage your apps > Upload an app.
//
//   npm run package     (needs CLIENT_ID in .env; DEVELOPER_NAME, WEBSITE_URL optional)

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);

const vars = {
  CLIENT_ID: process.env.CLIENT_ID,
  DEVELOPER_NAME: process.env.DEVELOPER_NAME || 'Support',
  WEBSITE_URL: process.env.WEBSITE_URL || 'https://example.com',
};
if (!/^[0-9a-f-]{36}$/i.test(vars.CLIENT_ID ?? '')) {
  console.error('CLIENT_ID must be the bot\'s Azure app (client) id, a GUID. Set it in .env.');
  process.exit(1);
}

const src = `${root}appPackage/`;
const out = `${src}build/`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const manifest = readFileSync(`${src}manifest.json`, 'utf8').replace(/\$\{(\w+)\}/g, (_, k) => vars[k] ?? '');
JSON.parse(manifest); // must still be valid JSON
writeFileSync(`${out}manifest.json`, manifest);
copyFileSync(`${src}color.png`, `${out}color.png`);
copyFileSync(`${src}outline.png`, `${out}outline.png`);

execFileSync('zip', ['-q', '-j', `${out}live-chat.zip`, `${out}manifest.json`, `${out}color.png`, `${out}outline.png`]);
console.log(`built ${out}live-chat.zip`);
