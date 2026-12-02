// Message text conversions.
//
// Zammad's chat widget inserts message content as raw HTML on both sides (see
// public/assets/chat/views/message.eco), so everything sent to a visitor must
// be escaped, and visitor HTML (from a contenteditable) is turned into text.
// Teams message text can also contain HTML (<p>, <at>mentions</at>, ...).

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Plain text -> safe HTML for the visitor's chat widget. */
export function textToHtml(text) {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

/** Text of a Teams message, without the mention of the bot. */
export function teamsMessageText(activity) {
  let html = activity.text ?? '';
  html = html.replace(/<at[^>]*>.*?<\/at>/gi, ' ');
  return htmlToText(html).replace(/\s+\n/g, '\n').trim();
}

/** Plain text -> HTML for a Teams message sent with textFormat 'xml'. */
export function teamsHtml(text) {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:\+|\b00)?\d[\d\s().\/-]{6,}\d/g;
const DATE = /^\d{1,4}[-./]\d{1,2}[-./]\d{1,4}$/;

/**
 * Contact details in a message: { email, phone, whatsapp } (each optional).
 * A phone number has 8 to 15 digits; dates are not phone numbers.
 */
export function findContact(text) {
  const found = {};
  const s = String(text ?? '');
  const email = s.match(EMAIL)?.[0];
  if (email) found.email = email;
  for (const m of s.replace(EMAIL, ' ').match(PHONE) ?? []) {
    const raw = m.trim();
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15 || DATE.test(raw)) continue;
    found.phone = normalizePhone(raw);
    break;
  }
  if (/whats\s*app/i.test(s)) found.whatsapp = true;
  return found;
}

/** "+49 (151) 123-45" -> "+4915112345", "0049..." -> "+49..." */
export function normalizePhone(raw) {
  const digits = raw.replace(/\D/g, '');
  if (raw.trim().startsWith('+')) return `+${digits}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  return digits;
}

export function contactText(c = {}) {
  return [c.email, c.phone && `${c.phone}${c.whatsapp ? ' (WhatsApp)' : ''}`].filter(Boolean).join(' · ');
}
