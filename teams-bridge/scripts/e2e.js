// End-to-end check against a running Zammad, without Teams:
// a simulated website visitor talks to the bridge, and a fake Teams port
// records what would be posted in the channel.
//
//   npm run e2e        (needs ZAMMAD_URL/USER/PASSWORD in .env)

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Bridge } from '../src/bridge.js';
import { Store } from '../src/store.js';
import { teamsMessageText } from '../src/text.js';
import { ZammadAgent } from '../src/zammad.js';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const quiet = { info() {}, warn: (m) => console.warn('  warn:', m), error: (m) => console.error('  error:', m) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

class FakeTeams {
  constructor() {
    this.cards = new Map(); // id -> latest card
    this.threads = new Map(); // id -> [html]
    this.next = 1;
  }
  async postCard(card) {
    const id = String(this.next++);
    this.cards.set(id, card);
    this.threads.set(id, []);
    return id;
  }
  async updateCard(id, card) {
    this.cards.set(id, card);
  }
  async postInThread(id, html) {
    this.threads.get(id).push(html);
  }
  title(id) {
    return this.cards.get(id)?.body?.[0]?.text;
  }
  hasPickup(id) {
    return Boolean(this.cards.get(id)?.actions?.length);
  }
}

class Visitor {
  constructor(url, origin) {
    this.ws = new WebSocket(`${url.replace(/^http/, 'ws')}/ws`, { headers: { Origin: origin } });
    this.events = [];
    this.ws.on('message', (raw) => {
      for (const e of [].concat(JSON.parse(raw.toString()))) this.events.push(e);
    });
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }
  send(event, data) {
    this.ws.send(JSON.stringify({ event, data: { chat_id: 1, ...data } }));
  }
  take(event) {
    return until(event, () => {
      const i = this.events.findIndex((e) => e.event === event);
      return i >= 0 ? this.events.splice(i, 1)[0] : null;
    });
  }
  has(event) {
    return this.events.some((e) => e.event === event);
  }
  // A message from the agent (not the echo of the visitor's own message).
  fromAgent() {
    return until('agent message', () => {
      const i = this.events.findIndex((e) => e.event === 'chat_session_message' && e.data.message?.created_by_id);
      return i >= 0 ? this.events.splice(i, 1)[0].data.message.content : null;
    });
  }
  hasFromAgent() {
    return this.events.some((e) => e.event === 'chat_session_message' && e.data.message?.created_by_id);
  }
  close() {
    this.ws.close();
  }
}

const url = process.env.ZAMMAD_URL;
const origin = process.env.ZAMMAD_ORIGIN || new URL(url).origin;
const anna = { id: 'aad-anna', name: 'Anna Example' };
const ben = { id: 'aad-ben', name: 'Ben Example' };

const store = new Store(null);
store.data.channel = { id: 'fake-channel' };
store.data.online = true;
const teams = new FakeTeams();
const zammad = new ZammadAgent({ url, origin, username: process.env.ZAMMAD_USER, password: process.env.ZAMMAD_PASSWORD, log: quiet });
const bridge = new Bridge({ zammad, teams, store, away: { afterMs: 0 }, log: quiet });
bridge.start();

const steps = [];
const step = async (name, fn) => {
  await fn();
  steps.push(name);
  console.log(`ok  ${name}`);
};

try {
  await step('bridge signs in and goes online', async () => {
    await zammad.connect();
    const v = new Visitor(url, origin);
    await v.open();
    await until('online', async () => {
      v.send('chat_status_customer', {});
      const s = await v.take('chat_status_customer');
      return s.data.state === 'online';
    });
    v.close();
  });

  const visitor = new Visitor(url, origin);
  await visitor.open();
  let sessionId;
  let cardId;

  await step('a new website chat shows up as a card with "Pick up"', async () => {
    visitor.send('chat_session_init', { url: 'https://example.test/pricing' });
    sessionId = (await visitor.take('chat_session_queue')).data.session_id;
    cardId = await until('card', () => store.chats[sessionId]?.cardId);
    assert.equal(teams.title(cardId), 'New chat waiting');
    assert.ok(teams.hasPickup(cardId));
  });

  await step('picking it up connects the visitor and greets them', async () => {
    const result = await bridge.pickUp(sessionId, anna);
    assert.equal(result.ok, true, result.message);
    assert.equal(teams.title(cardId), 'Chat in progress');
    const start = await visitor.take('chat_session_start');
    assert.equal(start.data.state, 'ok');
    // Zammad re-sanitizes message HTML, which turns &#39; back into '.
    assert.equal(await visitor.fromAgent(), "Hi, I'm Anna from the support team. How can I help?");
  });

  await step('a second click is refused', async () => {
    const again = await bridge.pickUp(sessionId, ben);
    assert.equal(again.ok, false);
    assert.match(again.message, /Anna Example already picked/);
  });

  await step('visitor messages appear in the thread as plain text', async () => {
    visitor.send('chat_session_message', { session_id: sessionId, content: 'Hello <b>there</b>&nbsp;&amp; thanks<br>2nd line' });
    await until('visitor message in thread', () => teams.threads.get(cardId).some((h) => h.includes('Visitor')));
    const line = teams.threads.get(cardId).find((h) => h.startsWith('<b>Visitor:</b>'));
    assert.equal(line, '<b>Visitor:</b> Hello there &amp; thanks<br>2nd line');
  });

  await step("only the owner's replies reach the visitor, escaped", async () => {
    await bridge.onThreadMessage(cardId, ben, 'internal: is this the pricing customer?');
    await bridge.onThreadMessage(cardId, anna, 'Sure!\n<script>alert(1)</script>');
    assert.equal(await visitor.fromAgent(), 'Sure!<br>&lt;script&gt;alert(1)&lt;/script&gt;');
    await sleep(500);
    assert.ok(!visitor.hasFromAgent(), 'team discussion must not reach the visitor');
  });

  await step('a Teams message is turned into text without the bot mention', async () => {
    const text = teamsMessageText({ text: '<p><at>Support</at> Thanks &amp; bye</p>' });
    assert.equal(text, 'Thanks & bye');
  });

  await step('"take over" hands the chat to someone else', async () => {
    const answer = await bridge.onThreadMessage(cardId, ben, 'take over');
    assert.match(answer, /took over from Anna Example/);
    await bridge.onThreadMessage(cardId, ben, 'Ben here, taking over.');
    assert.equal(await visitor.fromAgent(), 'Ben here, taking over.');
  });

  await step('"end" closes the chat for the visitor and the card', async () => {
    await bridge.onThreadMessage(cardId, ben, 'end');
    await visitor.take('chat_session_closed');
    assert.equal(teams.title(cardId), 'Chat ended');
  });

  console.log(`    (transcript: Zammad chat session ${sessionId})`);
  visitor.close();

  await step('a visitor who leaves before pick-up is shown as missed', async () => {
    const v = new Visitor(url, origin);
    await v.open();
    v.send('chat_session_init', { url: 'https://example.test/contact' });
    const id = (await v.take('chat_session_queue')).data.session_id;
    const card = await until('card', () => store.chats[id]?.cardId);
    v.send('chat_session_close', { session_id: id });
    await until('missed card', () => teams.title(card) === 'Missed chat');
    v.close();
  });

  await step('the oldest chat is offered first', async () => {
    const a = new Visitor(url, origin);
    const b = new Visitor(url, origin);
    await Promise.all([a.open(), b.open()]);
    a.send('chat_session_init', { url: 'https://example.test/a' });
    const idA = (await a.take('chat_session_queue')).data.session_id;
    await sleep(1100); // Zammad orders by created_at (1s resolution in the list)
    b.send('chat_session_init', { url: 'https://example.test/b' });
    const idB = (await b.take('chat_session_queue')).data.session_id;
    const cardA = await until('card A', () => store.chats[idA]?.cardId);
    const cardB = await until('card B', () => store.chats[idB]?.cardId);
    await until('positions', () => teams.hasPickup(cardA) && !teams.hasPickup(cardB));
    const early = await bridge.pickUp(idB, anna);
    assert.equal(early.ok, false);
    assert.match(early.message, /older chats first/);
    assert.equal((await bridge.pickUp(idA, anna)).ok, true);
    await until('B becomes next', () => teams.hasPickup(cardB));
    assert.equal((await bridge.pickUp(idB, ben)).ok, true);
    await bridge.onThreadMessage(cardA, anna, 'end');
    await bridge.onThreadMessage(cardB, ben, 'end');
    a.close();
    b.close();
  });

  await step('nobody picks up: the visitor is asked for contact details, and a ticket is made', async () => {
    bridge.away.afterMs = 1000;
    const v = new Visitor(url, origin);
    await v.open();
    v.send('chat_session_init', { url: 'https://example.test/order' });
    const id = (await v.take('chat_session_queue')).data.session_id;
    await until('card', () => store.chats[id]?.cardId);
    await sleep(1100);
    await bridge.tick();
    assert.match(await v.fromAgent(), /nobody from our team is available/);
    assert.equal(teams.title(store.chats[id].cardId), 'Taking a message');
    v.send('chat_session_message', { session_id: id, content: 'My order 1234 is late. WhatsApp me: +49 151 9876 5432' });
    assert.match(await v.fromAgent(), /contact you at \+4915198765432 \(WhatsApp\)/);
    store.chats[id].lastVisitorAt = 0;
    await bridge.tick();
    await v.take('chat_session_closed');
    const ticket = await until('ticket', () => store.chats[id].ticket);
    assert.equal(teams.title(store.chats[id].cardId), 'Message left');
    const t = await zammad.api('GET', `/tickets/${ticket.id}?all=true`);
    const customer = t.assets.User[t.assets.Ticket[ticket.id].customer_id];
    assert.equal(customer.mobile, '+4915198765432');
    assert.match(t.assets.Ticket[ticket.id].title, /My order 1234 is late/);
    assert.equal(await zammad.customerByPhone('0049 151 98765432'), customer.id, 'same phone, same customer');
    console.log(`    (ticket #${ticket.number})`);
    bridge.away.afterMs = 0;
    v.close();
  });

  await step('a visitor on a /fr page is greeted in French', async () => {
    const v = new Visitor(url, origin);
    await v.open();
    v.send('chat_session_init', { url: 'https://example.test/fr/tarifs' });
    const id = (await v.take('chat_session_queue')).data.session_id;
    await until('card', () => store.chats[id]?.cardId);
    assert.equal((await bridge.pickUp(id, { ...anna, lang: 'en-gb' })).ok, true);
    assert.equal(await v.fromAgent(), "Bonjour, je suis Anna de l'équipe support. Comment puis-je vous aider ?");
    assert.match(teams.threads.get(store.chats[id].cardId)[0], /page is in <b>French<\/b>/);
    await bridge.onThreadMessage(store.chats[id].cardId, anna, 'end');
    v.close();
  });

  await step("a Teams person's language is read from their Zammad account", async () => {
    assert.match(await zammad.userLanguage('admin@mail.pit'), /^[a-z]{2}(-[a-z]{2})?$/);
    assert.equal(await zammad.userLanguage('nicole.braun@zammad.org'), await zammad.defaultLanguage());
    assert.equal(await zammad.userLanguage('nobody@example.test'), null);
  });

  await step('going offline tells visitors nobody is available', async () => {
    bridge.setOnline(false);
    const v = new Visitor(url, origin);
    await v.open();
    await until('offline', async () => {
      v.send('chat_status_customer', {});
      return (await v.take('chat_status_customer')).data.state === 'offline';
    });
    v.close();
  });

  console.log(`\nall ${steps.length} checks passed`);
} catch (err) {
  console.error(`\nFAILED after ${steps.length} checks: ${err.stack}`);
  process.exitCode = 1;
} finally {
  bridge.stop();
  zammad.setOnline(false);
  await sleep(300);
  zammad.stop();
  process.exit();
}
