// @mentions for a plain textarea, shared by the ticket note box and the
// new-ticket form. "@" or "@@" at the start of a word opens a list of agents.
// Picked agents are written as "@Name" in the textarea and sent as Zammad
// mention links (<a data-mention-user-id="…">), which subscribe and notify them.
import { computed, nextTick, ref } from 'vue'
import { userProfileUrl } from './api.js'

export const agentName = (u) =>
  [u.firstname, u.lastname].filter((x) => x && x !== '-').join(' ') || u.email || u.login || ''

export const escapeHtml = (t) =>
  String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// text: ref to the textarea's value; el: ref to the textarea;
// agents: ref to users with group_ids; canSee(user): may this agent be mentioned here?
export function useMentions({ text, el, agents, canSee = () => true }) {
  const mention = ref(null) // { start, end, query } while the list is open
  const mentionActive = ref(0)
  const picked = ref([]) // [{ id, name }]

  const mentionOptions = computed(() => {
    if (!mention.value) return []
    const q = mention.value.query.toLowerCase()
    return agents.value
      .filter((u) => u.active !== false && canSee(u))
      .filter((u) => {
        const name = agentName(u).toLowerCase()
        return !q || name.split(/\s+/).some((w) => w.startsWith(q)) || name.startsWith(q) || (u.email || '').toLowerCase().startsWith(q)
      })
      .slice(0, 6)
  })

  function updateMention() {
    const area = el.value
    if (!area) return
    const caret = area.selectionStart
    const before = text.value.slice(0, caret)
    // "@" or "@@" after start/space/bracket, then up to 30 name characters (no spaces yet)
    const m = before.match(/(^|[\s(])(@@?)([^\s@]{0,30})$/)
    if (m) {
      mention.value = { start: caret - m[2].length - m[3].length, end: caret, query: m[3] }
      mentionActive.value = 0
    } else mention.value = null
  }

  function onMentionBlur() {
    setTimeout(() => (mention.value = null), 150)
  }

  async function pickMention(u) {
    if (!mention.value) return
    const name = agentName(u)
    const { start, end } = mention.value
    const insert = `@${name} `
    text.value = text.value.slice(0, start) + insert + text.value.slice(end)
    if (!picked.value.some((p) => p.id === u.id)) picked.value.push({ id: u.id, name })
    mention.value = null
    await nextTick()
    const pos = start + insert.length
    el.value?.focus()
    el.value?.setSelectionRange(pos, pos)
  }

  // Arrow keys / Enter / Tab / Esc while the list is open. Returns true if it handled the key.
  function onMentionKey(e) {
    const n = mentionOptions.value.length
    if (mention.value && n) {
      if (e.key === 'ArrowDown') { mentionActive.value = (mentionActive.value + 1) % n; e.preventDefault(); return true }
      if (e.key === 'ArrowUp') { mentionActive.value = (mentionActive.value - 1 + n) % n; e.preventDefault(); return true }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') { pickMention(mentionOptions.value[mentionActive.value]); e.preventDefault(); return true }
    }
    if (e.key === 'Escape' && mention.value) { mention.value = null; e.preventDefault(); e.stopPropagation(); return true }
    return false
  }

  // Plain text -> HTML, turning "@Name" of picked agents into Zammad mention links.
  function toHtml(value) {
    let html = escapeHtml(value)
    const used = picked.value.filter((p) => value.includes(`@${p.name}`))
    for (const p of [...used].sort((a, b) => b.name.length - a.name.length)) {
      const link = `<a data-mention-user-id="${p.id}" rel="nofollow noreferrer noopener" href="${escapeHtml(userProfileUrl(p.id))}" target="_blank">${escapeHtml(p.name)}</a>`
      html = html.split(`@${escapeHtml(p.name)}`).join(link)
    }
    return {
      html: html
        .split(/\n{2,}/)
        .map((para) => `<p>${para.replace(/\n/g, '<br>')}</p>`)
        .join(''),
      hasMentions: used.length > 0,
    }
  }

  function resetMentions(list = []) {
    mention.value = null
    picked.value = list
  }

  return { mention, mentionActive, picked, mentionOptions, updateMention, onMentionBlur, pickMention, onMentionKey, toHtml, resetMentions }
}

// The reverse of toHtml, for drafts saved as HTML (ours or Zammad's own):
// returns { text, picked } with mention links turned back into "@Name".
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html')
  const picked = []
  for (const a of doc.querySelectorAll('a[data-mention-user-id]')) {
    const id = Number(a.getAttribute('data-mention-user-id'))
    const name = a.textContent.trim()
    if (id && name && !picked.some((p) => p.id === id)) picked.push({ id, name })
    a.replaceWith(`@${name}`)
  }
  for (const br of doc.querySelectorAll('br')) br.replaceWith('\n')
  const blocks = [...doc.body.querySelectorAll('p, div')].filter((b) => !b.querySelector('p, div'))
  const text = blocks.length
    ? blocks.map((b) => b.textContent).join('\n\n')
    : doc.body.textContent
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), picked }
}
