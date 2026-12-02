// Who in the support tag is available, from Teams presence (Microsoft Graph).
//
// Needs two application permissions on the bot's app registration, with admin
// consent: TeamworkTag.Read.All (members of the tag) and Presence.Read.All.

const AVAILABLE = new Set(['Available', 'AvailableIdle', 'Busy', 'BusyIdle']);

export class Presence {
  constructor({ tenantId, clientId, clientSecret, tagId, log = console }) {
    Object.assign(this, { tenantId, clientId, clientSecret, tagId, log });
    // A tag id is base64 of "<tenant id>##<team (group) id>##<tag>".
    this.teamId = Buffer.from(tagId, 'base64').toString('utf8').split('##')[1];
    this.token = null;
    this.members = null;
    this.cache = null;
    this.lastWarning = 0;
    this.available = null; // names of the people available at the last check
  }

  /** true / false, or null when Teams could not be asked. */
  async anyoneAvailable() {
    try {
      if (this.cache && Date.now() - this.cache.at < 30_000) return this.cache.value;
      const ids = await this.tagMembers();
      if (!ids.length) return this.remember(false, []);
      const { value } = await this.graph('POST', '/communications/getPresencesByUserId', { ids: ids.map((m) => m.id) });
      const up = new Set(value.filter((p) => AVAILABLE.has(p.availability)).map((p) => p.id));
      return this.remember(up.size > 0, ids.filter((m) => up.has(m.id)).map((m) => m.name));
    } catch (err) {
      if (Date.now() - this.lastWarning > 10 * 60_000) {
        this.lastWarning = Date.now();
        this.log.warn?.(`teams: cannot read who is available (${err.message}); only the pick-up time limit applies`);
      }
      return null;
    }
  }

  remember(value, names) {
    this.cache = { at: Date.now(), value };
    this.available = names;
    return value;
  }

  async tagMembers() {
    if (this.members && Date.now() - this.members.at < 5 * 60_000) return this.members.list;
    const { value } = await this.graph('GET', `/teams/${this.teamId}/tags/${encodeURIComponent(this.tagId)}/members`);
    const list = value.map((m) => ({ id: m.userId, name: m.displayName }));
    this.members = { at: Date.now(), list };
    return list;
  }

  async graph(method, path, body) {
    const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
      method,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.message || `Graph answered ${res.status}`);
    return data;
  }

  async accessToken() {
    if (this.token && Date.now() < this.token.expires) return this.token.value;
    const res = await fetch(`https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.clientId,
        client_secret: this.clientSecret,
        scope: 'https://graph.microsoft.com/.default',
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error_description || data.error || `token request failed (${res.status})`);
    this.token = { value: data.access_token, expires: Date.now() + (data.expires_in - 120) * 1000 };
    return this.token.value;
  }
}
