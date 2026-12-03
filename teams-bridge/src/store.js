// Tiny JSON file store, so a restart keeps the channel binding and the
// mapping between Zammad chats and Teams threads.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const KEEP_ENDED_MS = 7 * 24 * 3600_000;

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { channel: null, online: null, chats: {} };
    this.timer = null;
    if (!file) return;
    try {
      this.data = { ...this.data, ...JSON.parse(readFileSync(file, 'utf8')) };
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  get chats() {
    return this.data.chats;
  }

  save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => this.flush(), 200);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    const cutoff = Date.now() - KEEP_ENDED_MS;
    for (const [id, chat] of Object.entries(this.data.chats)) {
      if (chat.endedAt && new Date(chat.endedAt).getTime() < cutoff) delete this.data.chats[id];
    }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }
}
