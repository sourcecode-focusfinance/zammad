import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bridge, parseCommand } from '../src/bridge.js';
import { chatCard } from '../src/cards.js';
import { Store } from '../src/store.js';

test('thread commands need a slash or a mention; plain words go to the visitor', () => {
  assert.deepEqual(parseCommand('/notes wants a callback\nMonday'), { command: 'notes', rest: 'wants a callback\nMonday' });
  assert.deepEqual(parseCommand('/note: vip'), { command: 'notes', rest: 'vip' });
  assert.deepEqual(parseCommand('/end sent the pricing PDF'), { command: 'end', rest: 'sent the pricing PDF' });
  assert.deepEqual(parseCommand('end'), { command: 'end', rest: '' });
  assert.deepEqual(parseCommand('Take over!'), { command: 'take over', rest: '' });
  assert.deepEqual(parseCommand('summary solved', true), { command: 'summary', rest: 'solved' });
  assert.equal(parseCommand('end of the month works for us').command, null);
  assert.equal(parseCommand('notes are in your email').command, null);
  assert.equal(parseCommand('/shrug').command, null);
});

function bridgeWithChat(state = 'running') {
  const store = new Store(null);
  store.data.channel = { id: 'c' };
  store.chats.s1 = { sessionId: 's1', cardId: 'card1', state, ownerId: 'anna', ownerName: 'Anna Example',
    createdAt: new Date().toISOString(), pickedAt: new Date().toISOString(), visitorMessages: 0, agentMessages: 0 };
  const sent = [];
  const cards = [];
  const zammad = { sendMessage: (id, t) => sent.push(t), close: (id) => sent.push(`close ${id}`), on() {} };
  const teams = { updateCard: async (id, c) => cards.push(c), postInThread: async () => {} };
  return { bridge: new Bridge({ zammad, teams, store, log: {} }), chat: store.chats.s1, sent, cards };
}

const text = (card) => JSON.stringify(card);

test('/notes from anyone lands on the card and never reaches the visitor', async () => {
  const { bridge, chat, sent, cards } = bridgeWithChat();
  await bridge.onThreadMessage('card1', { id: 'ben', name: 'Ben Example' }, '/notes VIP customer');
  await bridge.onThreadMessage('card1', { id: 'anna', name: 'Anna Example' }, '/notes asked about invoices');
  assert.deepEqual(sent, []);
  assert.equal(chat.notes.length, 2);
  assert.match(text(cards.at(-1)), /VIP customer.*Ben.*asked about invoices.*Anna/);
});

test('/end with a summary closes the chat and shows the summary', async () => {
  const { bridge, chat, sent, cards } = bridgeWithChat();
  await bridge.onThreadMessage('card1', { id: 'anna', name: 'Anna Example' }, '/end Sent the pricing PDF');
  assert.deepEqual(sent, ['close s1']);
  assert.equal(chat.state, 'ended');
  assert.match(text(cards.at(-1)), /Chat ended.*Summary.*Sent the pricing PDF/);
});

test('notes and the summary can still be added after the chat ended', async () => {
  const { bridge, chat } = bridgeWithChat('ended');
  await bridge.onThreadMessage('card1', { id: 'ben', name: 'Ben Example' }, '/summary Refund approved');
  await bridge.onThreadMessage('card1', { id: 'ben', name: 'Ben Example' }, '/notes follow up Friday');
  const card = text(chatCard(chat));
  assert.match(card, /Refund approved/);
  assert.match(card, /follow up Friday/);
});

test('nobody picks up: the bot asks for contact details and makes a ticket', async () => {
  const store = new Store(null);
  store.data.channel = { id: 'c' };
  const old = new Date(Date.now() - 200_000).toISOString();
  const sent = [];
  const thread = [];
  const tickets = [];
  const zammad = {
    on() {},
    startNext: async () => ({ id: 9, sessionId: 's1', createdAt: old, messages: [] }),
    sendMessage: (id, t) => sent.push(t),
    close: (id) => sent.push(`close ${id}`),
    transcript: async () => [{ fromVisitor: true, text: 'My order is late, whatsapp +49 151 2345678', at: old }],
    createTicket: async (t) => (tickets.push(t), { id: 7, number: '36010', url: 'http://z/#ticket/zoom/7' }),
  };
  let posted = 0;
  const teams = {
    postCard: async () => `card${++posted}`,
    updateCard: async () => {},
    postInThread: async (id, html) => thread.push(html),
  };
  const bridge = new Bridge({ zammad, teams, store, log: {}, away: { afterMs: 120_000, idleMs: 60_000 } });
  await bridge.onStatus({ waiting: [{ id: 9, sessionId: 's1', createdAt: old }], running: null });

  await bridge.tick();
  const chat = store.chats.s1;
  assert.equal(chat.state, 'running');
  assert.equal(chat.mode, 'away');
  assert.match(sent[0], /nobody from our team is available/);
  assert.match(chatCardText(chat), /Taking a message/);

  await bridge.onVisitorMessage('s1', 'My order is late, whatsapp +49 151 2345678');
  assert.deepEqual(chat.contact, { phone: '+491512345678', whatsapp: true });
  assert.match(sent.at(-1), /contact you at \+491512345678 \(WhatsApp\)/);

  chat.lastVisitorAt = Date.now() - 61_000;
  await bridge.tick();
  assert.equal(chat.state, 'ended');
  assert.ok(sent.includes('close s1'));
  assert.equal(tickets[0].contact.phone, '+491512345678');
  assert.deepEqual(tickets[0].tags, ['chat', 'offline', 'whatsapp']);
  assert.equal(tickets[0].title, 'My order is late, whatsapp +49 151 2345678');
  assert.match(chatCardText(chat), /Message left.*36010/);
  assert.match(thread.at(-1), /Created ticket.*36010/);
});

test('without contact details the bot asks once more, then closes without a ticket', async () => {
  const store = new Store(null);
  store.data.channel = { id: 'c' };
  store.chats.s1 = { id: 1, sessionId: 's1', cardId: 'card1', state: 'running', mode: 'away', contact: {},
    lastVisitorAt: Date.now() - 999_999, visitorMessages: 1, agentMessages: 1, createdAt: new Date().toISOString() };
  const sent = [];
  const zammad = { on() {}, sendMessage: (id, t) => sent.push(t), close: () => sent.push('close'), createTicket: async () => assert.fail() };
  const bridge = new Bridge({ zammad, teams: { updateCard: async () => {}, postInThread: async () => {} }, store, log: {}, away: { idleMs: 1000 } });
  await bridge.tick();
  assert.match(sent.at(-1), /mobile number, WhatsApp or email/);
  store.chats.s1.lastVisitorAt = Date.now() - 2000;
  await bridge.tick();
  assert.equal(store.chats.s1.state, 'ended');
  assert.match(sent.at(-2), /cannot reply without contact details/);
  assert.equal(sent.at(-1), 'close');
});

test('nobody available in Teams: the chat is taken at once', async () => {
  const store = new Store(null);
  store.data.channel = { id: 'c' };
  const created = new Date(Date.now() - 6_000).toISOString();
  const zammad = { on() {}, startNext: async () => ({ id: 3, sessionId: 's1', createdAt: created }), sendMessage() {}, close() {} };
  const teams = { postCard: async () => 'card1', updateCard: async () => {}, postInThread: async () => {} };
  let available = true;
  const presence = { anyoneAvailable: async () => available };
  const bridge = new Bridge({ zammad, teams, store, log: {}, presence });
  await bridge.onStatus({ waiting: [{ id: 3, sessionId: 's1', createdAt: created }], running: null });
  await bridge.tick();
  assert.equal(store.chats.s1.state, 'waiting');
  available = false;
  await bridge.tick();
  assert.equal(store.chats.s1.mode, 'away');
  assert.match(store.chats.s1.awayReason, /Nobody in the support tag/);
});

test('"take over" during away mode greets the visitor by name', async () => {
  const store = new Store(null);
  store.data.channel = { id: 'c' };
  store.chats.s1 = { id: 1, sessionId: 's1', cardId: 'card1', state: 'running', mode: 'away', ownerId: 'away', ownerName: 'Live Chat',
    contact: {}, lastVisitorAt: Date.now(), visitorMessages: 0, agentMessages: 1, createdAt: new Date().toISOString() };
  const sent = [];
  const zammad = { on() {}, sendMessage: (id, t) => sent.push(t) };
  const bridge = new Bridge({ zammad, teams: { updateCard: async () => {}, postInThread: async () => {} }, store, log: {} });
  await bridge.onThreadMessage('card1', { id: 'anna', name: 'Anna Example' }, 'take over');
  assert.equal(store.chats.s1.mode, undefined);
  assert.deepEqual(sent, ["Hi, I'm Anna from the support team. How can I help?"]);
  await bridge.tick();
  assert.equal(store.chats.s1.state, 'running');
});

function chatCardText(chat) {
  return JSON.stringify(chatCard(chat));
}

test('the page address sets the visitor language; /kr is Korean', async () => {
  const { languageFromUrl, t, languageName } = await import('../src/messages.js');
  assert.equal(languageFromUrl('https://example.com/fr/pricing'), 'fr');
  assert.equal(languageFromUrl('https://example.com/kr'), 'ko');
  assert.equal(languageFromUrl('https://example.com/EN/x'), 'en');
  assert.equal(languageFromUrl('https://example.com/pricing'), 'en');
  assert.equal(languageFromUrl('https://example.com/de/x'), 'en'); // no German texts
  assert.equal(languageFromUrl(null), 'en');
  assert.equal(t('fr', 'greeting', { name: 'Anna' }), "Bonjour, je suis Anna de l'équipe support. Comment puis-je vous aider ?");
  assert.equal(languageName('fr-fr'), 'French');
  assert.equal(languageName('ko'), 'Korean');
});

test('every language has every message', async () => {
  const { MESSAGES } = await import('../src/messages.js');
  for (const [lang, texts] of Object.entries(MESSAGES)) {
    assert.deepEqual(Object.keys(texts).sort(), Object.keys(MESSAGES.en).sort(), lang);
  }
});

test('a French visitor is greeted in French, and the card shows both languages', async () => {
  const store = new Store(null);
  store.data.channel = { id: 'c' };
  const created = new Date().toISOString();
  const url = 'https://example.com/fr/contact';
  const sent = [];
  const thread = [];
  const zammad = { on() {}, startNext: async () => ({ id: 3, sessionId: 's1', createdAt: created, url }), sendMessage: (id, x) => sent.push(x) };
  const teams = { postCard: async () => 'card1', updateCard: async () => {}, postInThread: async (id, h) => thread.push(h) };
  const bridge = new Bridge({ zammad, teams, store, log: {} });
  await bridge.onStatus({ waiting: [{ id: 3, sessionId: 's1', createdAt: created, url }], running: null });
  assert.match(chatCardText(store.chats.s1), /"Language","value":"French"/);
  await bridge.pickUp('s1', { id: 'anna', name: 'Anna Example', lang: 'en-us' });
  assert.match(sent[0], /^Bonjour, je suis Anna/);
  assert.match(thread[0], /visitor's page is in <b>French<\/b>; Anna's Zammad language is English/);
  assert.match(chatCardText(store.chats.s1), /French · Anna: English/);
});

test('no language hint when the agent speaks the visitor language', async () => {
  const store = new Store(null);
  store.data.channel = { id: 'c' };
  const created = new Date().toISOString();
  const url = 'https://example.com/kr/';
  const thread = [];
  const sent = [];
  const zammad = { on() {}, startNext: async () => ({ id: 3, sessionId: 's1', createdAt: created, url }), sendMessage: (id, x) => sent.push(x) };
  const teams = { postCard: async () => 'card1', updateCard: async () => {}, postInThread: async (id, h) => thread.push(h) };
  const bridge = new Bridge({ zammad, teams, store, log: {} });
  await bridge.onStatus({ waiting: [{ id: 3, sessionId: 's1', createdAt: created, url }], running: null });
  await bridge.pickUp('s1', { id: 'min', name: 'Min-jun Kim', lang: 'ko-kr' });
  assert.match(sent[0], /^안녕하세요, 고객지원팀 Min-jun입니다/);
  assert.doesNotMatch(thread[0], /Heads-up/);
  assert.match(chatCardText(store.chats.s1), /"Language","value":"Korean"/);
});
