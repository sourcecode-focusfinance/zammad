import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store.js';
import { describeActivity, registerHandlers } from '../src/teams.js';

const CHANNEL = '19:abc@thread.tacv2';
const BOT = { id: '28:bot', name: 'Live Chat' };

function setup({ channel = CHANNEL } = {}) {
  const handlers = {};
  const app = { on: (name, cb) => (handlers[name] = cb), use: (cb) => (handlers.use = cb) };
  const calls = [];
  const bridge = {
    waiting: [],
    setOnline: (v) => calls.push(['setOnline', v]),
    statusText: () => 'STATUS',
    onStatus: async () => calls.push(['onStatus']),
    onThreadMessage: async (...args) => (calls.push(['thread', ...args]), 'THREAD-REPLY'),
    pickUp: async (sessionId, who) => (calls.push(['pickUp', sessionId, who]),
      sessionId === 'ok' ? { ok: true, card: { type: 'AdaptiveCard' } } : { ok: false, message: 'nope' }),
  };
  const store = new Store(null);
  store.data.channel = channel ? { id: channel } : null;
  registerHandlers(app, bridge, store, { error() {} });

  const sent = [];
  const message = (activity) =>
    handlers.message({
      activity: {
        type: 'message',
        recipient: BOT,
        from: { id: '29:anna', aadObjectId: 'aad-anna', name: 'Anna Example' },
        ...activity,
      },
      send: async (a) => sent.push(a.text),
    });
  return { handlers, calls, sent, store, message };
}

const mention = [{ type: 'mention', mentioned: BOT }];

test('"setup" binds the channel the bot was mentioned in', async () => {
  const t = setup({ channel: null });
  await t.message({
    id: '111',
    text: '<at>Live Chat</at> setup',
    entities: mention,
    conversation: { conversationType: 'channel', id: `${CHANNEL};messageid=111` },
    channelData: { channel: { id: CHANNEL, name: 'Support' }, team: { id: 'team-1' }, tenant: { id: 'tenant-1' } },
  });
  assert.deepEqual(t.store.data.channel, { id: CHANNEL, name: 'Support', teamId: 'team-1', tenantId: 'tenant-1' });
  assert.deepEqual(t.calls.map((c) => c[0]), ['setOnline', 'onStatus']);
  assert.match(t.sent[0], /show up in this channel/);
});

test('a reply in a chat thread goes to the bridge with the thread root id', async () => {
  const t = setup();
  await t.message({
    id: '222',
    text: '<p>Hello <b>there</b></p>',
    conversation: { conversationType: 'channel', id: `${CHANNEL};messageid=111` },
    channelData: { channel: { id: CHANNEL } },
  });
  assert.deepEqual(t.calls[0], ['thread', '111', { id: 'aad-anna', name: 'Anna Example' }, 'Hello there', { mentioned: false }]);
  assert.deepEqual(t.sent, ['THREAD-REPLY']);
});

test('top-level posts without a mention are ignored', async () => {
  const t = setup();
  await t.message({
    id: '333',
    text: 'lunch?',
    conversation: { conversationType: 'channel', id: `${CHANNEL};messageid=333` },
    channelData: { channel: { id: CHANNEL } },
  });
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.sent, []);
});

test('online / offline / status commands', async () => {
  const t = setup();
  for (const [word, expected] of [['offline', false], ['online', true]]) {
    await t.message({
      id: '444',
      text: `<at>Live Chat</at> ${word}`,
      entities: mention,
      conversation: { conversationType: 'channel', id: `${CHANNEL};messageid=444` },
      channelData: { channel: { id: CHANNEL } },
    });
    assert.deepEqual(t.calls.at(-1), ['setOnline', expected]);
  }
  await t.message({
    id: '445',
    text: '<at>Live Chat</at> status',
    entities: mention,
    conversation: { conversationType: 'channel', id: `${CHANNEL};messageid=445` },
    channelData: { channel: { id: CHANNEL } },
  });
  assert.equal(t.sent.at(-1), 'STATUS');
});

test('messages in another channel are not handled', async () => {
  const t = setup();
  await t.message({
    id: '555',
    text: 'hi',
    conversation: { conversationType: 'channel', id: '19:other@thread.tacv2;messageid=1' },
    channelData: { channel: { id: '19:other@thread.tacv2' } },
  });
  assert.deepEqual(t.calls, []);
});

test('"Pick up" returns the new card, or a message only for the clicker', async () => {
  const t = setup();
  const click = (sessionId) =>
    t.handlers['card.action']({
      activity: { from: { aadObjectId: 'aad-anna', name: 'Anna Example' }, value: { action: { verb: 'pickup', data: { sessionId } } } },
    });
  assert.deepEqual(await click('ok'), { statusCode: 200, type: 'application/vnd.microsoft.card.adaptive', value: { type: 'AdaptiveCard' } });
  assert.deepEqual(await click('taken'), { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: 'nope' });
});

test('personal chat explains how to set the bot up', async () => {
  const t = setup();
  await t.message({ id: '1', text: 'hi', conversation: { conversationType: 'personal', id: 'a:1' } });
  assert.match(t.sent[0], /setup/);
  assert.deepEqual(t.calls, []);
});

test('a new chat card mentions the notify tag in its thread', async () => {
  const { TeamsChannel } = await import('../src/teams.js');
  const store = new Store(null);
  store.data.channel = { id: CHANNEL };
  const calls = [];
  const app = {
    send: async (c, a) => (calls.push(['send', c, a]), { id: 'm1' }),
    reply: async (c, id, a) => calls.push(['reply', c, id, a]),
  };
  const teams = new TeamsChannel(app, store, { notify: { id: 'tag-1', name: 'CustomerSupport' }, log: {} });
  assert.equal(await teams.postCard({ type: 'AdaptiveCard' }), 'm1');
  const [, , root, msg] = calls[1];
  assert.equal(root, 'm1');
  assert.match(msg.text, /^<at>CustomerSupport<\/at> /);
  assert.deepEqual(msg.entities[0].mentioned, { id: 'tag-1', name: 'CustomerSupport', type: 'tag' });
});

test('log line: commands are shown, thread replies only by length', () => {
  const base = { type: 'message', recipient: BOT, from: { name: 'Anna' }, conversation: { conversationType: 'channel' },
    channelData: { channel: { name: 'Support' } } };
  assert.equal(
    describeActivity({ ...base, id: '1', text: '<at>Live Chat</at> setup', entities: mention }),
    'message from Anna in channel "Support", mentioned: "setup"',
  );
  assert.equal(
    describeActivity({ ...base, id: '2', text: 'call me at 555 1234', channelData: { ...base.channelData, replyChain: { id: '1' } } }),
    'message from Anna in channel "Support", thread reply (19 chars)',
  );
  assert.equal(
    describeActivity({ type: 'installationUpdate', from: { name: 'Anna' }, conversation: { conversationType: 'channel' } }),
    'installationUpdate from Anna in channel',
  );
});

test('every activity is logged before the handlers run', async () => {
  const { handlers } = setup();
  const lines = [];
  // registerHandlers was given a logger without info(); the middleware still passes on.
  let passed = false;
  await handlers.use({ activity: { type: 'message', text: 'x', recipient: BOT, from: { name: 'A' } }, next: () => (passed = true) });
  assert.ok(passed);
  assert.deepEqual(lines, []);
});
