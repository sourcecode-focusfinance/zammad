// What the bot writes to website visitors, per language. The language comes
// from the page the chat starts on: https://example.com/fr/... -> French.
//
// To add a language, add a block below with the same keys, and the path
// prefix your site uses in PATH_LANGUAGES if it isn't the language code.
// {name} = first name of the person answering; {contact} = the contact
// details the visitor left.

export const MESSAGES = {
  en: {
    greeting: "Hi, I'm {name} from the support team. How can I help?",
    away:
      'Sorry, nobody from our team is available right now. Please leave your message and how we can reach you: ' +
      'your mobile number, WhatsApp or email. We will get back to you as soon as we can.',
    reminder: 'Could you leave a mobile number, WhatsApp or email address, so we can get back to you?',
    received: 'Thank you, we will contact you at {contact}. You can add anything else you want to tell us.',
    thanks: 'Thank you for your message. We will get back to you soon. This chat will close now.',
    noContact: 'Thank you for your message. Unfortunately we cannot reply without contact details. This chat will close now.',
  },
  fr: {
    greeting: "Bonjour, je suis {name} de l'équipe support. Comment puis-je vous aider ?",
    away:
      "Désolé, personne de notre équipe n'est disponible pour le moment. Laissez-nous votre message et un moyen " +
      'de vous joindre : votre numéro de mobile, WhatsApp ou e-mail. Nous vous recontacterons dès que possible.',
    reminder: 'Pourriez-vous nous laisser un numéro de mobile, WhatsApp ou une adresse e-mail, afin que nous puissions vous recontacter ?',
    received: 'Merci, nous vous contacterons au {contact}. Vous pouvez ajouter tout ce que vous souhaitez nous dire.',
    thanks: 'Merci pour votre message. Nous vous recontacterons bientôt. Cette conversation va maintenant se fermer.',
    noContact:
      'Merci pour votre message. Malheureusement, nous ne pouvons pas vous répondre sans coordonnées. ' +
      'Cette conversation va maintenant se fermer.',
  },
  ko: {
    greeting: '안녕하세요, 고객지원팀 {name}입니다. 무엇을 도와드릴까요?',
    away:
      '죄송합니다. 지금은 상담 가능한 직원이 없습니다. 메시지와 함께 연락받으실 휴대폰 번호, WhatsApp 또는 ' +
      '이메일 주소를 남겨 주시면 최대한 빨리 연락드리겠습니다.',
    reminder: '다시 연락드릴 수 있도록 휴대폰 번호, WhatsApp 또는 이메일 주소를 남겨 주시겠어요?',
    received: '감사합니다. {contact}(으)로 연락드리겠습니다. 더 전하실 말씀이 있으면 남겨 주세요.',
    thanks: '메시지를 남겨 주셔서 감사합니다. 곧 연락드리겠습니다. 이제 채팅이 종료됩니다.',
    noContact: '메시지를 남겨 주셔서 감사합니다. 연락처가 없어 답변을 드릴 수 없습니다. 이제 채팅이 종료됩니다.',
  },
};

/** Path prefixes that are not the language code itself. */
export const PATH_LANGUAGES = { kr: 'ko' };

export const DEFAULT_LANGUAGE = process.env.DEFAULT_LANGUAGE || 'en';

/** "https://example.com/fr/pricing" -> "fr"; no or unknown prefix -> the default. */
export function languageFromUrl(url) {
  let first;
  try {
    first = new URL(url).pathname.split('/')[1]?.toLowerCase();
  } catch {
    return DEFAULT_LANGUAGE;
  }
  const lang = PATH_LANGUAGES[first] ?? first?.split(/[-_]/)[0];
  return MESSAGES[lang] ? lang : DEFAULT_LANGUAGE;
}

/** A visitor message in their language, with {placeholders} filled in. */
export function t(lang, key, values = {}) {
  const text = MESSAGES[lang]?.[key] ?? MESSAGES[DEFAULT_LANGUAGE]?.[key] ?? MESSAGES.en[key];
  return text.replace(/\{(\w+)\}/g, (m, k) => values[k] ?? m);
}

/** "fr" / "fr-fr" -> "French" (in English, for the team). */
export function languageName(code) {
  if (!code) return null;
  const base = String(code).toLowerCase().split(/[-_]/)[0];
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(base) ?? base;
  } catch {
    return base;
  }
}

/** Same language? Compares only the base code ("fr-ca" = "fr"). */
export function sameLanguage(a, b) {
  return String(a).toLowerCase().split(/[-_]/)[0] === String(b).toLowerCase().split(/[-_]/)[0];
}
