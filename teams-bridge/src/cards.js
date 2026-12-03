// Adaptive Cards shown in the Teams channel, one per chat. The card is the
// root of the thread the conversation happens in.
import { languageName, sameLanguage } from './messages.js';
import { contactText } from './text.js';

const tz = process.env.TZ || undefined;
const time = (iso) =>
  iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz }) : '–';
const minutes = (from, to) => Math.max(0, Math.round((new Date(to) - new Date(from)) / 60_000));

export const PICKUP_VERB = 'pickup';

function card(body, actions = []) {
  return {
    type: 'AdaptiveCard',
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    version: '1.5',
    body,
    ...(actions.length ? { actions } : {}),
  };
}

function header(title, subtitle, color = 'Default') {
  return [
    { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', color, wrap: true },
    ...(subtitle ? [{ type: 'TextBlock', text: subtitle, isSubtle: true, spacing: 'None', wrap: true }] : []),
  ];
}

function facts(chat) {
  const list = [
    { title: 'Arrived', value: time(chat.createdAt) },
    chat.url && { title: 'Page', value: chat.url },
    chat.location && { title: 'From', value: chat.location },
    chat.lang && { title: 'Language', value: languageText(chat) },
    contactText(chat.contact) && { title: 'Contact', value: contactText(chat.contact) },
  ].filter(Boolean);
  return [{ type: 'FactSet', facts: list }];
}

/** "French", or "French · Anna: English" when the person answering uses another language. */
function languageText(chat) {
  const visitor = languageName(chat.lang);
  if (!chat.ownerLang || chat.mode === 'away' || sameLanguage(chat.lang, chat.ownerLang)) return visitor;
  return `${visitor} · ${firstName(chat.ownerName)}: ${languageName(chat.ownerLang)}`;
}

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || '?';

/** Summary and team notes: written in the thread, kept on the card. */
function notes(chat) {
  const blocks = [];
  if (chat.ticket) {
    blocks.push({ type: 'TextBlock', text: `Ticket [#${chat.ticket.number}](${chat.ticket.url})`, weight: 'Bolder', spacing: 'Medium' });
  }
  if (chat.summary?.text) {
    blocks.push(
      { type: 'TextBlock', text: 'Summary', weight: 'Bolder', spacing: 'Medium' },
      { type: 'TextBlock', text: chat.summary.text, wrap: true, spacing: 'Small' },
    );
  }
  if (chat.notes?.length) {
    blocks.push({ type: 'TextBlock', text: 'Notes', weight: 'Bolder', spacing: 'Medium' });
    for (const n of chat.notes) {
      blocks.push({
        type: 'TextBlock',
        text: `${n.text}  \n_${firstName(n.by)}, ${time(n.at)}_`,
        wrap: true,
        spacing: 'Small',
      });
    }
  }
  return blocks.length ? [{ type: 'Container', separator: true, spacing: 'Medium', items: blocks }] : [];
}

/**
 * @param chat      the stored chat entry
 * @param position  1 = next in line, 2.. = behind others (only while waiting)
 */
export function chatCard(chat, position = 1) {
  switch (chat.state) {
    case 'waiting':
    case 'starting': {
      const first = position <= 1;
      return card(
        [
          ...header(
            'New chat waiting',
            first ? 'Next in line' : `Position ${position} in the queue: pick up the older chats first`,
            'Attention',
          ),
          ...facts(chat),
        ],
        first
          ? [{ type: 'Action.Execute', title: 'Pick up', verb: PICKUP_VERB, data: { sessionId: chat.sessionId }, style: 'positive' }]
          : [],
      );
    }

    case 'running':
      if (chat.mode === 'away') {
        return card([
          ...header('Taking a message', chat.awayReason ?? 'Nobody was available', 'Warning'),
          ...facts(chat),
          {
            type: 'TextBlock',
            text: contactText(chat.contact)
              ? 'The visitor left contact details. A ticket is made when they are done.'
              : 'The visitor was asked for a mobile number, WhatsApp or email. Type take over in the thread to answer yourself.',
            isSubtle: true,
            wrap: true,
          },
          ...notes(chat),
        ]);
      }
      return card([
        ...header('Chat in progress', `${chat.ownerName} picked it up at ${time(chat.pickedAt)}`, 'Good'),
        ...facts(chat),
        { type: 'TextBlock', text: 'Reply in this thread to answer the visitor. /notes ... adds a note here.', isSubtle: true, wrap: true },
        ...notes(chat),
      ]);

    case 'ended': {
      if (chat.mode === 'away') {
        return card([
          ...header(
            contactText(chat.contact) ? 'Message left' : 'Message left without contact details',
            `Nobody was available · ${time(chat.endedAt)}`,
            contactText(chat.contact) ? 'Default' : 'Warning',
          ),
          ...facts(chat),
          ...notes(chat),
        ]);
      }
      const by = chat.endedBy === 'visitor' ? 'the visitor' : chat.endedBy === 'system' ? 'timeout' : chat.endedBy;
      return card([
        ...header('Chat ended', `Handled by ${chat.ownerName} · ended by ${by} at ${time(chat.endedAt)}`),
        ...facts(chat),
        {
          type: 'TextBlock',
          text: `${minutes(chat.pickedAt, chat.endedAt)} min · ${chat.visitorMessages} from visitor, ${chat.agentMessages} answers`,
          isSubtle: true,
          wrap: true,
        },
        ...notes(chat),
      ]);
    }

    case 'missed':
      return card([
        ...header('Missed chat', `The visitor left after waiting ${minutes(chat.createdAt, chat.endedAt)} min`, 'Warning'),
        ...facts(chat),
        ...notes(chat),
      ]);

    default:
      return card(header(`Chat ${chat.state}`));
  }
}

/** A short card shown in place of the original when a pick-up fails. */
export function noticeCard(text) {
  return card([{ type: 'TextBlock', text, wrap: true }]);
}
