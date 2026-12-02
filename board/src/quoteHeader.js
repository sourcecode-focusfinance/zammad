// Strips the "From: / Date: / To: / Cc: / Subject:" block (and "On … wrote:"
// lines) that mail clients put above the quoted message in a reply or forward.
// The quoted text itself stays; a thin rule marks where it starts.

const FROM = /^\s*(from|de|von|van|da|od|från|fra)\s*:/i
const SUBJECT = /(^|\s)(subject|objet|betreff|onderwerp|oggetto|asunto|assunto|ämne|emne)\s*:/i
const DIVIDER = /^\s*-{2,}\s*(original message|message d'origine|ursprüngliche nachricht|forwarded message|message transféré|mensaje original)\s*-{2,}\s*$/i
const WROTE = /^\s*(on|le|am|el|il|op)\s.{4,200}\s(wrote|a écrit|schrieb|escribió|ha scritto|schreef)\s*:\s*$/i
const HEADER_LINE = /^\s*(from|de|von|van|da|sent|envoyé|gesendet|date|datum|to|à|an|aan|a|cc|bcc|subject|objet|betreff|onderwerp|oggetto|asunto)\s*:/i

const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
// Starts with From:, and nothing much follows the Subject: line (so the quoted
// message itself is never inside the element we drop).
function isHeaderBlock(text) {
  if (text.length > 1500 || !FROM.test(text)) return false
  const m = SUBJECT.exec(text)
  return !!m && text.length - (m.index + m[0].length) < 250
}

export function stripQuoteHeadersHtml(root) {
  const doc = root.ownerDocument
  const rule = () => {
    const hr = doc.createElement('hr')
    hr.className = 'tp-quote-sep'
    return hr
  }
  // <br> adds no text, so "Charles<br>Subject:" would read as "CharlesSubject:".
  root.querySelectorAll('br').forEach((br) => br.after(doc.createTextNode(' ')))

  const replace = (el) => {
    // Climb wrappers that hold nothing but the header.
    const text = norm(el.textContent)
    while (el.parentElement && el.parentElement !== root && norm(el.parentElement.textContent) === text) {
      el = el.parentElement
    }
    el.replaceWith(rule())
  }

  root.querySelectorAll('#divRplyFwdMsg, .gmail_attr, .moz-cite-prefix, [class*="OutlookMessageHeader"]').forEach(replace)

  // The innermost element whose text is a whole From … Subject block.
  const all = [...root.querySelectorAll('div, p, td, span, font')]
  const hits = all.filter((el) => isHeaderBlock(norm(el.textContent)))
  const innermost = hits.filter((el) => !hits.some((o) => o !== el && el.contains(o)))
  innermost.forEach(replace)

  // Header lines spread over sibling paragraphs: From: … through Subject:.
  root.querySelectorAll('p, div').forEach((el) => {
    if (!el.isConnected || el.children.length > 3 || !FROM.test(norm(el.textContent))) return
    const run = [el]
    let next = el.nextElementSibling
    while (next && run.length < 8 && HEADER_LINE.test(norm(next.textContent))) {
      run.push(next)
      if (SUBJECT.test(norm(next.textContent))) {
        run.slice(1).forEach((n) => n.remove())
        el.replaceWith(rule())
        return
      }
      next = next.nextElementSibling
    }
  })

  // Leftover "-----Original Message-----" and "On … wrote:" lines.
  root.querySelectorAll('p, div, span').forEach((el) => {
    if (!el.isConnected || el.children.length > 2) return
    const text = norm(el.textContent)
    if (DIVIDER.test(text)) el.remove()
    else if (WROTE.test(text)) el.replaceWith(rule())
  })

  // Collapse rules that ended up next to each other.
  root.querySelectorAll('hr.tp-quote-sep + hr.tp-quote-sep').forEach((hr) => hr.remove())
  return root
}

export function stripQuoteHeadersText(body) {
  const lines = body.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (DIVIDER.test(lines[i])) continue
    if (WROTE.test(lines[i])) {
      out.push('―――')
      continue
    }
    if (FROM.test(lines[i])) {
      let j = i + 1
      while (j < lines.length && j - i < 8 && HEADER_LINE.test(lines[j]) && !SUBJECT.test(lines[j])) j++
      if (j < lines.length && SUBJECT.test(lines[j])) {
        out.push('―――')
        i = j
        continue
      }
    }
    out.push(lines[i])
  }
  return out.join('\n')
}
