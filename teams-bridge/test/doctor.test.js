import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aadHint, judgeEndpoint, manifestProblems, parseArgs } from '../src/doctor.js';

const h = (o) => new Headers(o);
const ID = '11111111-2222-3333-4444-555555555555';

test('the bot is told apart from what else can answer at /api/messages', () => {
  assert.equal(judgeEndpoint(401, h({ 'x-powered-by': 'Express' }), '{}').ok, true);
  assert.match(judgeEndpoint(404, h({ server: 'nginx' }), '<html>Zammad</html>').text, /not routed to the bot/);
  assert.match(judgeEndpoint(301, h({ location: 'https://x/' }), '').text, /does not follow redirects/);
  assert.match(judgeEndpoint(502, h({}), '').text, /could not reach the bot/);
  assert.match(judgeEndpoint(200, h({}), '<html>login</html>').text, /not the bot/);
});

test('sign-in errors get a plain hint', () => {
  assert.match(aadHint({ error_codes: [7000215] }), /Secret ID/);
  assert.match(aadHint({ error_codes: [700016] }), /CLIENT_ID/);
});

test('manifest problems: wrong bot id, placeholders, notification only', () => {
  const m = { bots: [{ botId: ID, scopes: ['personal'] }] };
  assert.deepEqual(manifestProblems(m, ID), []);
  assert.match(manifestProblems(m, ID.replace('1', '9'))[0], /other bot/);
  assert.match(manifestProblems({ bots: [{ botId: '${CLIENT_ID}', scopes: ['team'] }] }, ID).join(), /placeholders/);
  assert.match(manifestProblems({ bots: [{ botId: ID, scopes: ['team'], isNotificationOnly: true }] }, ID).join(), /nobody/);
  assert.match(manifestProblems({}, ID)[0], /no "bots"/);
});

test('arguments', () => {
  assert.deepEqual(parseArgs(['--url', 'https://a/api/messages', '--send', '--zip=x.zip']), { url: 'https://a/api/messages', send: true, zip: 'x.zip' });
});
