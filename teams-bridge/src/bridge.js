// Core of the bridge: keeps Zammad's chat queue and the Teams channel in step.
//
// It does not talk to Teams directly. It is given a `teams` port with:
//   postCard(card)            -> Promise<messageId>   new post in the channel
//   updateCard(messageId, card) -> Promise
//   postInThread(messageId, html) -> Promise          reply under that post
// so it can be tested without Teams.

import { chatCard } from './cards.js';
import { languageFromUrl, languageName, sameLanguage, t } from './messages.js';
import { contactText, findContact, teamsHtml } from './text.js';

const HELP =
  'Commands (mention me in the channel): <code>status</code>, <code>online</code>, <code>offline</code>.<br>' +
  'In a chat thread: <code>/notes ...</code> adds a note to the card, <code>/summary ...</code> sets its summary, ' +
  '<code>/end</code> or <code>/end summary...</code> finishes the chat, <code>take over</code> makes you the one answering, ' +
  '<code>/ticket [email or phone] [title]</code> turns the chat into a Zammad ticket.';

/** The bot itself, when it takes a message because nobody is available. */
export const AWAY_AGENT = { id: 'away', name: 'Live Chat' };

export const AWAY_DEFAULTS = {
  afterMs: 120_000, // take the chat when nobody picked it up within this time (0 = never)
  idleMs: 120_000, // finish when the visitor wrote nothing for this long
  graceMs: 5_000, // with Teams presence: wait this long before taking a chat nobody can answer
};
// The texts the visitor gets are in src/messages.js, in their language.

export class Bridge {
  constructor({ zammad, teams, store, greet = true, ticketGroup = 'Users', away = {}, presence = null, log = console }) {
    this.ticketGroup = ticketGroup;
    this.away = { ...AWAY_DEFAULTS, ...away };
    this.presence = presence; // { anyoneAvailable(): Promise<boolean|null>, available: [names] } or null
    this.zammad = zammad;
    this.teams = teams;
    this.store = store;
    this.greet = greet;
    this.log = log;
    this.waiting = []; // latest waiting list from Zammad, oldest first
    this.posting = new Map(); // sessionId -> Promise of its card being posted
    this.pickupLock = Promise.resolve();
  }

  start() {
    this.zammad.on('status', (s) => this.onStatus(s).catch((e) => this.fail('status', e)));
    this.zammad.on('message', (id, text) => this.onVisitorMessage(id, text).catch((e) => this.fail('message', e)));
    this.zammad.on('ended', (id, by) => this.onEnded(id, by).catch((e) => this.fail('ended', e)));
    this.zammad.on('notice', (id, text) => this.onNotice(id, text).catch((e) => this.fail('notice', e)));
    this.zammad.on('ready', () => {
      const online = this.shouldBeOnline();
      this.zammad.setOnline(online);
      this.log.info?.(`zammad: connected to live chat, ${online ? 'online' : 'offline'}`);
    });
    this.ticker = setInterval(() => this.tick().catch((e) => this.fail('away check', e)), 5_000);
    this.ticker.unref?.();
  }

  stop() {
    clearInterval(this.ticker);
  }

  get configured() {
    return Boolean(this.store.data.channel);
  }

  /** Online only when a channel is set up, so visitors never wait on nobody. */
  shouldBeOnline() {
    return this.configured && this.store.data.online !== false;
  }

  setOnline(online) {
    this.store.data.online = online;
    this.store.save();
    this.zammad.setOnline(this.shouldBeOnline());
  }

  statusText() {
    const chats = Object.values(this.store.chats);
    const running = chats.filter((c) => c.state === 'running');
    const lines = [
      `Live chat is <b>${this.shouldBeOnline() ? 'online' : 'offline'}</b>${this.configured ? '' : ' (no channel set up)'}.`,
      `Waiting: ${this.waiting.length}. In progress: ${running.length}` +
        (running.length ? ` (${running.map((c) => teamsHtml(c.ownerName)).join(', ')})` : '') +
        '.',
      this.presence?.available
        ? `Available in Teams: ${this.presence.available.length ? this.presence.available.map(teamsHtml).join(', ') : 'nobody'}.`
        : '',
      this.away.afterMs ? `Chats nobody picks up within ${Math.round(this.away.afterMs / 1000)}s get a "leave a message" answer.` : '',
      HELP,
    ];
    return lines.filter(Boolean).join('<br>');
  }

  // --- Zammad -> Teams -----------------------------------------------------

  async onStatus({ waiting, running }) {
    this.waiting = waiting;
    const chats = this.store.chats;
    const waitingIds = new Set(waiting.map((w) => w.sessionId));

    // New chats in the queue get a card.
    if (this.configured) {
      for (const w of waiting) {
        if (!chats[w.sessionId]) {
          chats[w.sessionId] = { ...w, lang: languageFromUrl(w.url), state: 'waiting', visitorMessages: 0, agentMessages: 0 };
        }
      }
    }

    // Chats that left the queue without being picked up: the visitor gave up.
    for (const chat of Object.values(chats)) {
      if (chat.state === 'waiting' && !waitingIds.has(chat.sessionId)) {
        chat.state = 'missed';
        chat.endedAt = new Date().toISOString();
      }
      // Chats that ended while we were not listening (only known from our own status).
      if (running && chat.state === 'running' && !running.includes(chat.sessionId)) {
        await this.markEnded(chat, 'visitor', 'The chat ended while the bridge was away.');
      }
    }

    await this.refreshCards();
    this.store.save();
  }

  async onVisitorMessage(sessionId, text) {
    const chat = this.store.chats[sessionId];
    if (!chat?.cardId || chat.state !== 'running') return;
    chat.visitorMessages += 1;
    this.store.save();
    await this.teams.postInThread(chat.cardId, `<b>Visitor:</b> ${teamsHtml(text)}`);
    if (chat.mode === 'away') await this.onAwayMessage(chat, text);
  }

  async onEnded(sessionId, by) {
    const chat = this.store.chats[sessionId];
    if (!chat || chat.state !== 'running') return;
    if (chat.mode === 'away') return this.finishAway(chat, by);
    await this.markEnded(chat, by, by === 'system' ? 'The chat timed out.' : 'The visitor ended the chat.');
  }

  async onNotice(sessionId, text) {
    const chat = this.store.chats[sessionId];
    if (!chat?.cardId || chat.state !== 'running' || !text) return;
    await this.teams.postInThread(chat.cardId, `<i>The visitor is now on ${teamsHtml(text)}</i>`);
  }

  // --- Teams -> Zammad -----------------------------------------------------

  /**
   * Someone pressed "Pick up" on a card. Returns { ok: true, card } with the
   * card to show in its place, or { ok: false, message } to tell only them.
   * Zammad always hands out the oldest waiting chat, so only the oldest card
   * offers the button; a stale click is answered with the current state.
   */
  pickUp(sessionId, agent, away = null) {
    const run = this.pickupLock.then(() => this.doPickUp(sessionId, agent, away));
    this.pickupLock = run.catch(() => {});
    return run;
  }

  async doPickUp(sessionId, agent, away) {
    const chat = this.store.chats[sessionId];
    if (!chat) return { ok: false, message: 'This chat is no longer known.' };
    if (chat.state !== 'waiting') return { ok: false, message: describeTaken(chat) };
    if (this.waiting[0]?.sessionId !== sessionId) {
      return { ok: false, message: 'Please pick up the older chats first.' };
    }

    chat.state = 'starting';
    let session;
    try {
      session = await this.zammad.startNext();
    } catch (err) {
      chat.state = 'waiting';
      throw err;
    }

    if (!session) {
      chat.state = 'missed';
      chat.endedAt = new Date().toISOString();
      this.store.save();
      await this.refreshCards();
      return { ok: false, message: 'The visitor already left.' };
    }

    // Zammad gave us a different (older) chat than the card: take that one.
    let started = this.store.chats[session.sessionId];
    if (!started) {
      started = { ...session, lang: languageFromUrl(session.url), state: 'waiting', visitorMessages: 0, agentMessages: 0 };
      this.store.chats[session.sessionId] = started;
    }
    delete started.messages;
    if (started !== chat) chat.state = 'waiting';

    Object.assign(started, {
      state: 'running',
      ownerId: agent.id,
      ownerName: agent.name,
      ownerLang: agent.lang ?? null,
      pickedAt: new Date().toISOString(),
    });
    this.waiting = this.waiting.filter((w) => w.sessionId !== started.sessionId);
    this.store.save();

    if (away) {
      Object.assign(started, { mode: 'away', awayReason: away, lastVisitorAt: Date.now(), contact: {} });
      this.zammad.sendMessage(started.sessionId, t(started.lang, 'away'));
      started.agentMessages += 1;
      await this.ensureCard(started);
      await this.teams.postInThread(
        started.cardId,
        `<i>${teamsHtml(away)}, so I asked the visitor to leave a message and a mobile number, WhatsApp or email. ` +
          'When they are done, I make a Zammad ticket. Type <code>take over</code> to answer them yourself.</i>',
      );
      for (const m of session.messages ?? []) {
        if (m.text && m.fromVisitor) await this.onVisitorMessage(started.sessionId, m.text);
      }
      await this.refreshCards();
      return { ok: true, card: chatCard(chat, this.position(chat.sessionId)), sessionId: started.sessionId };
    }

    const first = firstName(agent.name);
    if (this.greet) {
      this.zammad.sendMessage(started.sessionId, t(started.lang, 'greeting', { name: first }));
      started.agentMessages += 1;
    }

    await this.ensureCard(started);
    await this.teams.postInThread(
      started.cardId,
      `<b>${teamsHtml(agent.name)}</b> picked up this chat. Only ${teamsHtml(first)}'s replies in this thread go to the visitor; ` +
        'everyone else can discuss here safely.<br><code>/notes ...</code> adds a note to the card, ' +
        '<code>/end</code> (or <code>/end summary...</code>) finishes, <code>take over</code> takes it over.' +
        languageHint(started, agent),
    );
    for (const m of session.messages ?? []) {
      if (m.text) await this.teams.postInThread(started.cardId, `<b>${m.fromVisitor ? 'Visitor' : 'Support'}:</b> ${teamsHtml(m.text)}`);
    }

    await this.refreshCards();
    return { ok: true, card: chatCard(chat, this.position(chat.sessionId)), sessionId: started.sessionId };
  }

  /**
   * A message in a chat thread. Returns an optional reply (HTML) for the thread.
   * `mentioned`: the bot was @mentioned, so the first word may be a command
   * without a slash ("@Live Chat notes ...").
   */
  async onThreadMessage(cardId, agent, text, { mentioned = false } = {}) {
    const chat = Object.values(this.store.chats).find((c) => c.cardId === cardId);
    if (!chat) return null;
    const { command, rest } = parseCommand(text, mentioned);

    // Notes and the summary are for the team: anyone may write them, also
    // after the chat ended. They show on the card and never reach the visitor.
    if (command === 'notes') {
      if (!rest) return 'Write the note after the command, e.g. <code>/notes wants a callback on Monday</code>.';
      (chat.notes ??= []).push({ by: agent.name, at: new Date().toISOString(), text: rest });
      this.store.save();
      await this.updateCard(chat);
      return null;
    }
    if (command === 'summary') {
      if (!rest) return 'Write the summary after the command, e.g. <code>/summary sent the pricing PDF</code>.';
      chat.summary = { by: agent.name, text: rest };
      this.store.save();
      await this.updateCard(chat);
      return null;
    }

    if (command === 'ticket') return this.makeTicket(chat, agent, rest);

    if (chat.state !== 'running') return command === 'end' ? 'This chat has already ended.' : null;

    if (command === 'take over') {
      if (chat.ownerId === agent.id) return 'You are already answering this chat.';
      const previous = chat.ownerName;
      chat.ownerId = agent.id;
      chat.ownerName = agent.name;
      chat.ownerLang = agent.lang ?? null;
      if (chat.mode === 'away') {
        // A person answers after all: the visitor gets the normal greeting.
        delete chat.mode;
        if (this.greet) this.zammad.sendMessage(chat.sessionId, t(chat.lang, 'greeting', { name: firstName(agent.name) }));
      }
      this.store.save();
      await this.updateCard(chat);
      return `<b>${teamsHtml(agent.name)}</b> took over from ${teamsHtml(previous)}. Only their replies go to the visitor now.` +
        languageHint(chat, agent);
    }

    if (chat.ownerId !== agent.id) return null; // team discussion, stays in Teams

    if (command === 'end') {
      if (rest) chat.summary = { by: agent.name, text: rest };
      this.zammad.close(chat.sessionId);
      await this.markEnded(chat, agent.name, null);
      return 'Chat ended. The transcript is saved in Zammad.' +
        (rest ? '' : ' Add a summary to the card with <code>/summary ...</code>.');
    }

    if (!text.trim()) return null;
    this.zammad.sendMessage(chat.sessionId, text);
    chat.agentMessages += 1;
    this.store.save();
    return null;
  }

  /**
   * "/ticket [email or phone] [title]": a Zammad ticket with the transcript,
   * summary and notes. The customer is the contact given, or the one the
   * visitor wrote in the chat (email preferred, else phone).
   */
  async makeTicket(chat, agent, rest) {
    if (chat.ticket) return `This chat is already ticket <a href="${chat.ticket.url}">#${chat.ticket.number}</a>.`;
    const result = await this.createTicket(chat, agent, rest);
    if (!result.ticket) return result.message;
    return `Created ticket <a href="${result.ticket.url}">#${result.ticket.number}</a> for ${teamsHtml(contactText(result.contact))}.`;
  }

  /** Returns { ticket, contact } or { message } when it cannot. */
  async createTicket(chat, agent, rest = '', tags = ['chat']) {
    if (!chat.id) return { message: 'This chat started before the bridge could make tickets, so I cannot find its transcript.' };

    const messages = await this.zammad.transcript(chat.id);
    const given = findContact(rest);
    const written = {};
    for (const m of messages.filter((x) => x.fromVisitor)) {
      const c = findContact(m.text);
      written.email ??= c.email;
      written.phone ??= c.phone;
      written.whatsapp ||= c.whatsapp;
    }
    const contact = given.email || given.phone ? given : { ...written, ...chat.contact };
    if (!contact.email && !contact.phone) {
      return { message: "I need the visitor's email or phone number for the ticket: <code>/ticket name@example.com title...</code>" };
    }

    let title = rest;
    for (const v of [given.email, given.phone && rest.match(/(?:\+|\b00)?\d[\d\s().\/-]{6,}\d/)?.[0]]) {
      if (v) title = title.replace(v, '');
    }
    title = title.trim() ||
      chat.summary?.text?.split('\n')[0] ||
      messages.find((m) => m.fromVisitor)?.text.split('\n')[0].slice(0, 80) ||
      'Website chat';

    const ticket = await this.zammad.createTicket({
      title: title.slice(0, 200),
      group: this.ticketGroup,
      contact,
      html: ticketHtml(chat, messages, agent, contact),
      tags: [...tags, ...(contact.whatsapp ? ['whatsapp'] : [])],
    });
    chat.ticket = ticket;
    chat.contact = contact;
    this.store.save();
    await this.updateCard(chat);
    return { ticket, contact };
  }

  // --- Nobody available: take a message ------------------------------------

  /** Every few seconds: take chats nobody answers, and finish idle away chats. */
  async tick() {
    if (!this.configured) return;
    const next = this.store.chats[this.waiting[0]?.sessionId];
    if (next?.state === 'waiting') {
      const waited = Date.now() - new Date(next.createdAt).getTime();
      let reason = null;
      if (this.away.afterMs && waited >= this.away.afterMs) {
        reason = `Nobody picked this chat up within ${Math.round(this.away.afterMs / 60_000) || 1} min`;
      } else if (this.presence && waited >= this.away.graceMs && (await this.presence.anyoneAvailable()) === false) {
        reason = 'Nobody in the support tag is available in Teams';
      }
      if (reason) await this.pickUp(next.sessionId, AWAY_AGENT, reason);
    }

    for (const chat of Object.values(this.store.chats)) {
      if (chat.state !== 'running' || chat.mode !== 'away') continue;
      if (Date.now() - chat.lastVisitorAt < this.away.idleMs) continue;
      if (!hasContact(chat.contact) && !chat.reminded) {
        chat.reminded = true;
        chat.lastVisitorAt = Date.now();
        this.zammad.sendMessage(chat.sessionId, t(chat.lang, 'reminder'));
        chat.agentMessages += 1;
        this.store.save();
      } else {
        await this.finishAway(chat, 'away');
      }
    }
  }

  async onAwayMessage(chat, text) {
    chat.lastVisitorAt = Date.now();
    const had = hasContact(chat.contact);
    const c = findContact(text);
    chat.contact = { ...c, ...chat.contact, whatsapp: chat.contact?.whatsapp || c.whatsapp };
    this.store.save();
    if (!had && hasContact(chat.contact)) {
      this.zammad.sendMessage(chat.sessionId, t(chat.lang, 'received', { contact: contactText(chat.contact) }));
      chat.agentMessages += 1;
      await this.updateCard(chat);
    }
  }

  /** The visitor is done (or left): close the chat and make the ticket. */
  async finishAway(chat, by) {
    if (chat.state !== 'running') return;
    const withContact = hasContact(chat.contact);
    if (by === 'away') {
      this.zammad.sendMessage(chat.sessionId, t(chat.lang, withContact ? 'thanks' : 'noContact'));
      this.zammad.close(chat.sessionId);
    }
    await this.markEnded(chat, by, null);
    if (!chat.cardId) return;
    if (!withContact) {
      await this.teams.postInThread(chat.cardId, '<i>The visitor left no contact details, so no ticket was made. ' +
        'If you know them, use <code>/ticket name@example.com</code> or <code>/ticket +49...</code>.</i>');
      return;
    }
    try {
      const result = await this.createTicket(chat, AWAY_AGENT, '', ['chat', 'offline']);
      await this.teams.postInThread(chat.cardId, result.ticket
        ? `Created ticket <a href="${result.ticket.url}">#${result.ticket.number}</a> for ${teamsHtml(contactText(result.contact))}.`
        : `<i>${result.message}</i>`);
    } catch (err) {
      this.fail('away ticket', err);
      await this.teams.postInThread(chat.cardId, `<i>Could not make the ticket: ${teamsHtml(err.message)}. Try <code>/ticket</code>.</i>`);
    }
  }

  // --- helpers -------------------------------------------------------------

  position(sessionId) {
    const i = this.waiting.findIndex((w) => w.sessionId === sessionId);
    return i < 0 ? 1 : i + 1;
  }

  async markEnded(chat, by, note) {
    chat.state = 'ended';
    chat.endedBy = by;
    chat.endedAt = new Date().toISOString();
    this.store.save();
    await this.updateCard(chat);
    if (note && chat.cardId) await this.teams.postInThread(chat.cardId, `<i>${note}</i>`);
  }

  /** Post cards for new chats and update the ones whose look changed. */
  async refreshCards() {
    if (!this.configured) return;
    for (const chat of Object.values(this.store.chats)) {
      if (chat.state === 'waiting' || chat.state === 'starting') await this.ensureCard(chat);
      else if (chat.cardId) await this.updateCard(chat);
    }
  }

  async ensureCard(chat) {
    if (chat.cardId) return this.updateCard(chat);
    if (!this.posting.has(chat.sessionId)) {
      const card = chatCard(chat, this.position(chat.sessionId));
      const key = renderKey(chat, this.position(chat.sessionId));
      this.posting.set(
        chat.sessionId,
        this.teams.postCard(card).then((id) => {
          chat.cardId = id;
          chat.renderKey = key;
          this.store.save();
        }).finally(() => this.posting.delete(chat.sessionId)),
      );
    }
    await this.posting.get(chat.sessionId);
    return this.updateCard(chat);
  }

  async updateCard(chat) {
    if (!chat.cardId) return;
    const position = this.position(chat.sessionId);
    const key = renderKey(chat, position);
    if (chat.renderKey === key) return;
    chat.renderKey = key;
    this.store.save();
    await this.teams.updateCard(chat.cardId, chatCard(chat, position));
  }

  fail(what, err) {
    this.log.error?.(`bridge: ${what} failed: ${err.stack ?? err}`);
  }
}

function renderKey(chat, position) {
  return JSON.stringify([
    chat.state,
    chat.state === 'waiting' ? position : 0,
    chat.ownerName ?? '',
    chat.endedBy ?? '',
    chat.notes?.length ?? 0,
    chat.summary?.text ?? '',
    chat.ticket?.number ?? '',
    chat.mode ?? '',
    contactText(chat.contact),
    chat.lang ?? '',
    chat.ownerLang ?? '',
  ]);
}

const COMMANDS = new Map([
  ['notes', 'notes'],
  ['note', 'notes'],
  ['summary', 'summary'],
  ['end', 'end'],
  ['takeover', 'take over'],
  ['ticket', 'ticket'],
]);

const hasContact = (c) => Boolean(c?.email || c?.phone);

/** A heads-up when the visitor's page language is not the agent's Zammad language. */
function languageHint(chat, agent) {
  if (!chat.lang || !agent.lang || sameLanguage(chat.lang, agent.lang)) return '';
  return `<br><i>Heads-up: the visitor's page is in <b>${languageName(chat.lang)}</b>; ` +
    `${teamsHtml(firstName(agent.name))}'s Zammad language is ${languageName(agent.lang)}.</i>`;
}

const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: process.env.TZ || undefined });

function ticketHtml(chat, messages, agent, contact) {
  const esc = (t) => teamsHtml(t ?? '');
  const where = `${chat.url ? ` on ${esc(chat.url)}` : ''}${chat.location ? ` from ${esc(chat.location)}` : ''}`;
  const parts = [
    chat.mode === 'away'
      ? `<p>Message left in the website chat${where} while nobody was available.</p>`
      : `<p>Website chat${where}, answered by ${esc(chat.ownerName ?? '–')}. Ticket made by ${esc(agent.name)} in Teams.</p>`,
    `<p><b>Contact</b><br>${esc(contactText(contact))}</p>`,
  ];
  if (chat.summary?.text) parts.push(`<p><b>Summary</b><br>${esc(chat.summary.text)}</p>`);
  if (chat.notes?.length) {
    parts.push(`<p><b>Notes</b><br>${chat.notes.map((n) => `${esc(n.text)} <i>(${esc(n.by)})</i>`).join('<br>')}</p>`);
  }
  parts.push(
    '<p><b>Transcript</b><br>' +
      messages.map((m) => `${clock(m.at)} <b>${m.fromVisitor ? 'Visitor' : 'Support'}:</b> ${esc(m.text)}`).join('<br>') +
      '</p>',
  );
  return parts.join('');
}

/**
 * Thread commands: "/notes text", "/summary text", "/end [summary]",
 * "take over". Plain "end" and "take over" also work on their own. Anything
 * else is a normal message, so "end of month works" still reaches the visitor.
 */
export function parseCommand(text, mentioned = false) {
  const trimmed = String(text ?? '').trim();
  const plain = trimmed.toLowerCase().replace(/[.!]$/, '');
  if (plain === 'end') return { command: 'end', rest: '' };
  if (plain === 'take over') return { command: 'take over', rest: '' };

  const m = trimmed.match(/^(\/)?\s*(take\s+over|[a-z]+)\b[:\s]*([\s\S]*)$/i);
  if (!m || (!m[1] && !mentioned)) return { command: null, rest: trimmed };
  const command = COMMANDS.get(m[2].toLowerCase().replace(/\s+/g, ''));
  return command ? { command, rest: m[3].trim() } : { command: null, rest: trimmed };
}

function describeTaken(chat) {
  switch (chat.state) {
    case 'starting':
      return 'Someone is picking this chat up right now.';
    case 'running':
      return `${chat.ownerName} already picked this chat up.`;
    case 'missed':
      return 'The visitor already left.';
    default:
      return 'This chat has ended.';
  }
}

function firstName(name) {
  return String(name ?? '').trim().split(/\s+/)[0] || 'our team';
}

export { HELP };
