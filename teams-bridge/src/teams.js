// Teams side: the channel where chats show up, and the handlers for what
// people do there (press "Pick up", reply in a thread, mention the bot).

import { PICKUP_VERB } from './cards.js';
import { teamsHtml, teamsMessageText } from './text.js';
import { HELP } from './bridge.js';

const CARD = 'application/vnd.microsoft.card.adaptive';

/** The `teams` port the Bridge posts through. */
export class TeamsChannel {
  /** notify: { id, name } of a Teams tag to @mention on every new chat, or null. */
  constructor(app, store, { notify = null, log = console } = {}) {
    this.app = app;
    this.store = store;
    this.notify = notify;
    this.log = log;
  }

  get channelId() {
    const id = this.store.data.channel?.id;
    if (!id) throw new Error('no Teams channel set up yet (mention the bot with "setup" in a channel)');
    return id;
  }

  async postCard(card) {
    const sent = await this.app.send(this.channelId, cardMessage(card));
    if (this.notify) {
      // Mentioning the tag in the card's thread notifies everyone in it and
      // takes them straight to the chat.
      await this.app.reply(this.channelId, sent.id, tagMention(this.notify, 'a visitor is waiting for a chat.'))
        .catch((err) => this.log.error?.(`teams: could not mention tag ${this.notify.name}: ${err.message}`));
    }
    return sent.id;
  }

  async updateCard(messageId, card) {
    await this.app.api.conversations.activities(this.channelId).update(messageId, cardMessage(card));
  }

  async postInThread(messageId, html) {
    await this.app.reply(this.channelId, messageId, htmlMessage(html));
  }
}

export function registerHandlers(app, bridge, store, log = console) {
  const withLanguage = languageLookup(app, bridge, store, log);

  // One line per activity Teams sends us, before any handler runs: what, from
  // whom, where, and for a command what it says. Replies in chat threads go to
  // website visitors, so only their length is logged, not their content.
  app.use(async (ctx) => {
    log.info?.(`teams: in ${describeActivity(ctx.activity)}`);
    return ctx.next();
  });
  app.on('card.action', async ({ activity }) => {
    const action = activity.value?.action ?? {};
    if (action.verb !== PICKUP_VERB) return messageResponse('Unknown action.');
    try {
      const result = await bridge.pickUp(action.data?.sessionId, await withLanguage(activity));
      if (!result.ok) return messageResponse(result.message);
      return { statusCode: 200, type: CARD, value: result.card };
    } catch (err) {
      log.error?.(`teams: pick-up failed: ${err.stack ?? err}`);
      return messageResponse(`Could not pick up the chat: ${err.message}`);
    }
  });

  app.on('message', async ({ activity, send }) => {
    const reply = async (html) => {
      try {
        return await send(htmlMessage(html));
      } catch (err) {
        log.error?.(`teams: reply failed: ${err.message}`);
      }
    };
    const text = teamsMessageText(activity);
    const kind = activity.conversation?.conversationType;

    if (kind !== 'channel') {
      return reply(
        'I bring website chats into a Teams channel. Add me to a team, then in the channel you want to use, ' +
          'post <b>@me setup</b>.<br>' + HELP,
      );
    }

    const channelId = activity.channelData?.channel?.id ?? activity.conversation.id.split(';')[0];
    const rootId = activity.channelData?.replyChain?.id ?? activity.conversation.id.match(/;messageid=(\d+)/)?.[1];
    const isTopLevel = !rootId || rootId === activity.id;
    const mentioned = (activity.entities ?? []).some(
      (e) => e.type === 'mention' && e.mentioned?.id === activity.recipient?.id,
    );
    const command = text.toLowerCase().replace(/[.!]$/, '');

    if (mentioned && command === 'setup') {
      store.data.channel = {
        id: channelId,
        name: activity.channelData?.channel?.name ?? null,
        teamId: activity.channelData?.team?.id ?? null,
        tenantId: activity.channelData?.tenant?.id ?? activity.conversation?.tenantId ?? null,
      };
      store.save();
      log.info?.(`teams: set up in channel "${store.data.channel.name ?? channelId}"`);
      bridge.setOnline(store.data.online !== false);
      await reply(`Website chats will show up in this channel from now on.<br>${bridge.statusText()}`);
      await bridge.onStatus({ waiting: bridge.waiting, running: null });
      return;
    }

    if (channelId !== store.data.channel?.id) {
      if (mentioned) log.info?.(`teams: mentioned with "${command}" in a channel that isn't set up`);
      if (mentioned) await reply('I am not set up for this channel. Mention me with <b>setup</b> to move website chats here.');
      return;
    }

    if (!isTopLevel) {
      const who = /^\s*(\/\s*)?take\s*over/i.test(text) ? await withLanguage(activity) : person(activity);
      const answer = await bridge.onThreadMessage(rootId, who, text, { mentioned });
      if (answer) await reply(answer);
      return;
    }

    if (!mentioned) return;
    if (command === 'online') {
      bridge.setOnline(true);
      return reply(`Live chat is <b>online</b>: visitors can start chats.`);
    }
    if (command === 'offline') {
      bridge.setOnline(false);
      return reply('Live chat is <b>offline</b>: visitors see that nobody is available.');
    }
    return reply(bridge.statusText());
  });

  app.on('install.add', async ({ activity, send }) => {
    if (activity.conversation?.conversationType === 'channel') {
      await send(htmlMessage(`Hi! To get website chats in a channel, post <b>@${teamsHtml(activity.recipient?.name ?? 'me')} setup</b> there.`));
    }
  });
}

/**
 * The person plus their Zammad language: their Teams email (from the team's
 * member list) is looked up in Zammad. Cached; gives up after 2 seconds so a
 * click is never slowed down much.
 */
function languageLookup(app, bridge, store, log) {
  const languages = new Map(); // person id -> Promise of their language
  return async (activity) => {
    const who = person(activity);
    if (!languages.has(who.id)) {
      const lookup = (async () => {
        const conversation = store.data.channel?.teamId ?? store.data.channel?.id;
        const member = await app.api.conversations.getMemberById(conversation, activity.from.id);
        const email = member.email ?? member.userPrincipalName;
        return email ? await bridge.zammad.userLanguage(email) : null;
      })().catch((err) => {
        log.warn?.(`teams: language of ${who.name} unknown: ${err.message}`);
        languages.delete(who.id); // try again next time
        return null;
      });
      languages.set(who.id, lookup);
    }
    const timeout = new Promise((r) => setTimeout(() => r(null), 2000).unref?.());
    who.lang = await Promise.race([languages.get(who.id), timeout]);
    return who;
  };
}

function person(activity) {
  return {
    id: activity.from?.aadObjectId ?? activity.from?.id,
    name: activity.from?.name ?? 'Someone',
  };
}

function cardMessage(card) {
  return { type: 'message', attachments: [{ contentType: CARD, content: card }] };
}

export function tagMention(tag, text) {
  const at = `<at>${teamsHtml(tag.name)}</at>`;
  return {
    type: 'message',
    text: `${at} ${teamsHtml(text)}`,
    textFormat: 'xml',
    entities: [{ type: 'mention', text: at, mentioned: { id: tag.id, name: tag.name, type: 'tag' } }],
  };
}

function htmlMessage(html) {
  return { type: 'message', text: html, textFormat: 'xml' };
}

function messageResponse(text) {
  return { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: text };
}

/** "message from Ann in channel \"Support\", mentioned: setup" - for the log. */
export function describeActivity(a) {
  const kind = a.conversation?.conversationType ?? '?';
  const where = a.channelData?.channel?.name ? `${kind} "${a.channelData.channel.name}"` : kind;
  let line = `${a.type}${a.name ? `/${a.name}` : ''} from ${a.from?.name ?? '?'} in ${where}`;
  if (a.type !== 'message') return line;
  const mentioned = (a.entities ?? []).some((e) => e.type === 'mention' && e.mentioned?.id === a.recipient?.id);
  const text = teamsMessageText(a);
  const inThread = a.channelData?.replyChain?.id && a.channelData.replyChain.id !== a.id;
  if (mentioned && !inThread) return `${line}, mentioned: ${JSON.stringify(text.slice(0, 40))}`;
  return `${line}${mentioned ? ', mentioned' : ''}${inThread ? ', thread reply' : ''} (${text.length} chars)`;
}
