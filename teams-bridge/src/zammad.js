// Connects to Zammad's live chat as an agent, over the same websocket the
// Zammad desktop app uses (lib/sessions/event/chat_*.rb on the server).
//
// Events emitted:
//   'ready'                           logged in and on the websocket
//   'status'   ({ waiting, running }) waiting list (oldest first) and the ids of
//                                     the chats this agent is in, every ~30s and on change
//   'message'  (sessionId, text)      the visitor wrote something (plain text)
//   'ended'    (sessionId, by)        a running chat ended ('visitor' or 'system')
//   'notice'   (sessionId, text)      e.g. the visitor moved to another page
//   'disconnected' (error)            lost the websocket; it reconnects by itself

import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { htmlToText, textToHtml, normalizePhone } from './text.js';

const STATUS_INTERVAL_MS = 30_000; // Zammad drops agents after 2 minutes without it
const START_TIMEOUT_MS = 15_000;

export class ZammadAgent extends EventEmitter {
  constructor({ url, origin, username, password, log = console }) {
    super();
    this.url = url.replace(/\/$/, '');
    this.origin = origin || new URL(this.url).origin;
    this.username = username;
    this.password = password;
    this.log = log;

    this.ws = null;
    this.cookie = null;
    this.userId = null;
    this.online = false;
    this.stopped = false;
    this.retryMs = 1_000;
    this.statusTimer = null;
    this.pendingStarts = []; // FIFO of { resolve, reject, timer }
  }

  // --- lifecycle -----------------------------------------------------------

  async connect() {
    this.stopped = false;
    await this.signIn();
    await this.openSocket();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.statusTimer);
    this.ws?.close();
  }

  async signIn() {
    // Zammad wants a CSRF token (and the session cookie it belongs to) first.
    const show = await fetch(`${this.url}/api/v1/signshow`, { headers: { Origin: this.origin } });
    const csrf = show.headers.get('csrf-token');
    let cookie = cookieFrom(show);

    const res = await fetch(`${this.url}/api/v1/signin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrf ?? '',
        Origin: this.origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify({ username: this.username, password: this.password, fingerprint: 'teams-bridge' }),
    });
    if (!res.ok) {
      throw new Error(`Zammad sign-in failed: HTTP ${res.status} ${await res.text()}`);
    }
    cookie = cookieFrom(res) ?? cookie;
    const body = await res.json();
    this.cookie = cookie;
    this.userId = body?.session?.id ?? null;
    this.log.info?.(`zammad: signed in as ${this.username} (user ${this.userId})`);
  }

  openSocket() {
    const wsUrl = `${this.url.replace(/^http/, 'ws')}/ws`;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { headers: { Cookie: this.cookie, Origin: this.origin } });
      this.ws = ws;
      let opened = false;

      ws.on('open', () => {
        opened = true;
        this.retryMs = 1_000;
        this.send('login');
        this.send('chat_agent_state', { active: this.online });
        this.send('chat_status_agent');
        clearInterval(this.statusTimer);
        this.statusTimer = setInterval(() => this.send('chat_status_agent'), STATUS_INTERVAL_MS);
        this.emit('ready');
        resolve();
      });

      ws.on('message', (raw) => this.onRaw(raw));

      ws.on('close', () => {
        clearInterval(this.statusTimer);
        this.failPendingStarts(new Error('websocket closed'));
        if (!opened) return reject(new Error(`could not open ${wsUrl}`));
        if (this.stopped) return;
        this.emit('disconnected');
        this.reconnectLater();
      });

      ws.on('error', (err) => {
        this.log.warn?.(`zammad: websocket error: ${err.message}`);
      });
    });
  }

  reconnectLater() {
    const delay = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 60_000);
    this.log.warn?.(`zammad: reconnecting in ${delay / 1000}s`);
    setTimeout(async () => {
      if (this.stopped) return;
      try {
        await this.connect();
      } catch (err) {
        this.log.warn?.(`zammad: reconnect failed: ${err.message}`);
        this.reconnectLater();
      }
    }, delay);
  }

  // --- actions -------------------------------------------------------------

  /** Go online (visitors can start chats) or offline. */
  setOnline(online) {
    this.online = online;
    this.send('chat_agent_state', { active: online });
    this.send('chat_status_agent');
  }

  /**
   * Picks up the oldest waiting chat. Zammad always hands out the oldest one;
   * it cannot pick a specific chat. Resolves with the session (including any
   * messages so far), or null when nobody is waiting.
   */
  startNext() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.pendingStarts.findIndex((p) => p.timer === timer);
        if (i >= 0) this.pendingStarts.splice(i, 1);
        reject(new Error('Zammad did not answer the pick-up in time'));
      }, START_TIMEOUT_MS);
      this.pendingStarts.push({ resolve, reject, timer });
      this.send('chat_session_start');
    });
  }

  /** Send plain text to the visitor. */
  sendMessage(sessionId, text) {
    this.send('chat_session_message', { session_id: sessionId, content: textToHtml(text) });
  }

  /** End the chat for the visitor. */
  close(sessionId) {
    this.send('chat_session_close', { session_id: sessionId });
  }

  send(event, data = {}) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ event, data }));
    return true;
  }

  // --- incoming ------------------------------------------------------------

  onRaw(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw.toString());
    } catch {
      return;
    }
    for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
      try {
        this.onEvent(msg);
      } catch (err) {
        this.log.error?.(`zammad: failed to handle ${msg?.event}: ${err.stack}`);
      }
    }
  }

  onEvent({ event, data = {} }) {
    switch (event) {
      case 'chat_status_agent': {
        if (data.state === 'chat_disabled') {
          this.log.error?.('zammad: live chat is turned off (run migration/scripts/run.sh 002)');
          return;
        }
        const waiting = (data.waiting_chat_session_list ?? [])
          .slice()
          .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
          .map(toWaitingSession);
        // Only the periodic/own status carries active_sessions; broadcasts
        // triggered by other agents' changes do not.
        const running = data.active_sessions ? data.active_sessions.map((x) => x.session_id) : null;
        this.emit('status', { waiting, running });
        return;
      }

      case 'chat_session_start': {
        const pending = this.pendingStarts.shift();
        if (!pending) return;
        clearTimeout(pending.timer);
        if (data.state === 'failed' || !data.session) return pending.resolve(null);
        const s = data.session;
        pending.resolve({
          sessionId: s.session_id,
          chatId: s.chat_id,
          ...toWaitingSession(s),
          messages: (s.messages ?? []).map((m) => ({
            fromVisitor: !m.created_by_id,
            text: htmlToText(m.content),
          })),
        });
        return;
      }

      case 'chat_session_message': {
        if (data.self_written) return;
        const m = data.message ?? {};
        if (m.created_by_id) return; // written by an agent, not the visitor
        const text = htmlToText(m.content);
        if (text) this.emit('message', data.session_id, text);
        return;
      }

      case 'chat_session_closed':
      case 'chat_session_left':
        this.emit('ended', data.session_id, data.realname === 'System' ? 'system' : 'visitor');
        return;

      case 'chat_session_notice':
        this.emit('notice', data.session_id, htmlToText(data.message));
        return;

      case 'chat_error':
        this.log.warn?.(`zammad: chat error: ${JSON.stringify(data)}`);
        return;

      default:
        return; // app version, typing, pong, ...
    }
  }

  // --- REST (tickets) -------------------------------------------------------

  async api(method, path, body) {
    const res = await fetch(`${this.url}/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.username}:${this.password}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error_human || data.error || `Zammad answered ${res.status}`);
    return data;
  }

  /** The chat's messages, oldest first: [{ fromVisitor, text, at }]. */
  async transcript(chatSessionId) {
    const data = await this.api('GET', `/chat_sessions/${chatSessionId}?full=true`);
    const session = data.assets?.ChatSession?.[chatSessionId] ?? {};
    return (session.messages ?? [])
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
      .map((m) => ({ fromVisitor: !m.created_by_id, text: htmlToText(m.content), at: m.created_at }));
  }

  /** Creates a ticket; returns { id, number, url }. contact: { email, phone }. */
  async createTicket({ title, group, contact, html, tags = [] }) {
    const t = await this.api('POST', '/tickets', {
      title,
      group,
      customer_id: contact.email ? `guess:${contact.email}` : await this.customerByPhone(contact.phone),
      article: { type: 'note', internal: false, sender: 'Agent', content_type: 'text/html', subject: title, body: html },
      ...(tags.length ? { tags: tags.join(',') } : {}),
    });
    return { id: t.id, number: t.number, url: `${this.origin}/#ticket/zoom/${t.id}` };
  }

  /** The Zammad language ("fr-fr") of the user with this email, or null if there is no such user. */
  async userLanguage(email) {
    const found = await this.api('GET', `/users/search?query=${encodeURIComponent(email)}&limit=10`);
    const user = [].concat(found).find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (!user) return null;
    return user.preferences?.locale ?? (await this.defaultLanguage());
  }

  /** Zammad's system language, which users get when they chose none. */
  async defaultLanguage() {
    this.systemLocale ??= this.api('GET', '/signshow')
      .then((d) => d.config?.locale_default ?? null)
      .catch(() => ((this.systemLocale = null), null));
    return this.systemLocale;
  }

  /** The customer with this mobile/phone number, created if there is none. */
  async customerByPhone(raw) {
    const phone = normalizePhone(raw);
    const digits = (v) => String(v ?? '').replace(/\D/g, '');
    const tail = digits(phone).slice(-8);
    // Numbers are written in many ways (+49..., 0049 ..., 0151 ...): match the last 8 digits.
    const found = await this.api('GET', `/users/search?query=${encodeURIComponent(`*${tail}`)}&limit=50`).catch(() => []);
    const match = [].concat(found).find((u) => [u.mobile, u.phone, u.lastname].some((v) => digits(v).endsWith(tail)));
    if (match) return match.id;
    const user = await this.api('POST', '/users', {
      firstname: 'Website visitor',
      lastname: phone,
      mobile: phone,
      roles: ['Customer'],
    });
    return user.id;
  }

  failPendingStarts(err) {
    for (const p of this.pendingStarts.splice(0)) {
      clearTimeout(p.timer);
      p.reject(err);
    }
  }
}

function toWaitingSession(s) {
  const prefs = s.preferences ?? {};
  const geo = prefs.geo_ip ?? {};
  return {
    id: s.id,
    sessionId: s.session_id,
    chatId: s.chat_id,
    createdAt: s.created_at,
    url: prefs.url ?? null,
    location: [geo.city_name, geo.country_name].filter(Boolean).join(', ') || null,
  };
}

function cookieFrom(res) {
  const cookies = res.headers.getSetCookie?.() ?? [];
  const session = cookies.find((c) => c.startsWith('_zammad_session'));
  return session ? session.split(';')[0] : null;
}
