// Exports tickets as a Word requirements document (.docx), built in the browser.
//
// Each ticket is a chapter: its title is the heading, its comments are the text,
// its checklist is the list of requirements (with check boxes), and the tickets
// linked to it (children and related tickets) are its sub-chapters.
// `docx` is only loaded when an export starts.

import DOMPurify from 'dompurify'
import * as api from './api.js'
import { fmtDate, t, tName } from './i18n.js'
import { stripQuoteHeadersHtml, stripQuoteHeadersText } from './quoteHeader.js'
import { agentName } from './richText.js'

const MAX_DEPTH = 4 // ticket chapters 1 … 1.1.1.1; their "Requirements" heading takes level 5
const MAX_IMAGE_WIDTH = 600 // px, about the width of an A4 page between the margins
const PARALLEL = 4

// ----- loading ----------------------------------------------------------------

// Runs fn over items, at most PARALLEL at a time, keeping their order.
async function mapLimited(items, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }))
  return out
}

const SUB_LINKS = ['child', 'normal'] // the other ticket is our child, or simply related

const linksOf = (id) => api.ticketLinks(id).catch((e) => {
  if (e instanceof api.NotLoggedIn) throw e
  return []
})

// Sub-chapters in the order of the ticket's Linked tab: children, then related tickets,
// each group as the agents dragged it (ticket.preferences.board_link_order, see
// TicketPanel); tickets not in that list keep Zammad's order, after the others.
function linkedInOrder(node) {
  const order = (node.ticket.preferences?.board_link_order || []).map(Number)
  const pos = (id) => {
    const i = order.indexOf(Number(id))
    return i === -1 ? Infinity : i
  }
  return SUB_LINKS.flatMap((type) =>
    node.links
      .filter((l) => l.type === type)
      .map((l) => l.ticket)
      .sort((a, b) => pos(a.id) - pos(b.id)),
  ).map((tk) => tk.id)
}

// One ticket with what the chapter needs. Its sub-chapters are loaded by loadTree.
async function loadTicket(id, opts) {
  const [{ ticket, users }, thread, links] = await Promise.all([
    api.ticketFull(id),
    opts.include.comments ? api.articles(id) : [],
    opts.include.linked ? linksOf(id) : [],
  ])
  let checklist = null
  if (opts.include.checklist && opts.checklistsOn && ticket.checklist_id) {
    try {
      checklist = await api.checklist(ticket.checklist_id)
    } catch (e) {
      if (e instanceof api.NotLoggedIn) throw e
    }
  }
  return { ticket, users, articles: thread || [], links, checklist, children: [] }
}

// Loads `ids` and, below each, the tickets linked to it. `seen` keeps every ticket
// to one chapter, so related tickets that point at each other don't loop.
async function loadTree(ids, depth, seen, opts, onLoaded) {
  const fresh = ids.filter((id) => !seen.has(id))
  fresh.forEach((id) => seen.add(id))
  onLoaded(0) // more tickets to load: the total grows
  const nodes = await mapLimited(fresh, async (id) => {
    const node = await loadTicket(id, opts)
    onLoaded()
    return node
  })
  if (depth < MAX_DEPTH) {
    for (const node of nodes) {
      node.children = await loadTree(linkedInOrder(node), depth + 1, seen, opts, onLoaded)
    }
  }
  return nodes
}

// ----- HTML to Word -------------------------------------------------------------

// The comment as the board shows it, minus replies' quotes and older e-mails below it.
function commentRoot(a) {
  let root
  if (a.content_type === 'text/html') {
    root = DOMPurify.sanitize(a.body || '', { FORBID_TAGS: ['style', 'form', 'input'], FORBID_ATTR: ['style'], RETURN_DOM: true })
    stripQuoteHeadersHtml(root)
  } else {
    // Plain text: blank lines start a new paragraph.
    const esc = document.createElement('div')
    esc.textContent = stripQuoteHeadersText(a.body || '').replace(/\r\n?/g, '\n')
    root = document.createElement('div')
    root.innerHTML = esc.innerHTML
      .replace(/^―――$/gm, '<hr class="tp-quote-sep">')
      .split(/\n{2,}/)
      .map((para) => (para.trim() ? `<p>${para.trim().replace(/\n/g, '<br>')}</p>` : ''))
      .join('')
  }
  root.querySelectorAll('blockquote, .tp-quote-sep ~ *, .tp-quote-sep').forEach((el) => el.remove())
  return root
}

const WORD_IMAGE = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp' }

// Fetches an image and fits it to the page width. Formats Word can't take are drawn as PNG.
async function loadImage(src) {
  try {
    const res = await fetch(src, { credentials: 'same-origin' })
    if (!res.ok) return null
    const blob = await res.blob()
    const bitmap = await createImageBitmap(blob)
    const scale = Math.min(1, MAX_IMAGE_WIDTH / bitmap.width)
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    let type = WORD_IMAGE[blob.type]
    let data = await blob.arrayBuffer()
    if (!type) {
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d').drawImage(bitmap, 0, 0)
      const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!png) return null
      type = 'png'
      data = await png.arrayBuffer()
    }
    bitmap.close?.()
    return { type, data, width, height }
  } catch {
    return null // missing or not an image: left out
  }
}

const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'PRE', 'TABLE', 'HR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'ADDRESS', 'FIGURE', 'DL', 'DT', 'DD'])

// Turns a comment's HTML into Word paragraphs and tables.
function htmlToBlocks(D, root, images, lists) {
  const out = []
  let runs = []
  let listStack = [] // [{ ordered, instance }]

  const flush = (extra = {}) => {
    // Drop leading/trailing spaces left from the HTML's own line breaks.
    while (runs.length && runs[0].isSpace) runs.shift()
    while (runs.length && runs[runs.length - 1].isSpace) runs.pop()
    if (runs.length) out.push(new D.Paragraph({ children: runs.map((r) => r.run), ...extra }))
    runs = []
  }
  const addText = (text, style) => {
    text = text.replace(/\s+/g, ' ')
    if (!text) return
    const isSpace = text === ' '
    const run = new D.TextRun({
      text,
      bold: style.bold || undefined,
      italics: style.italics || undefined,
      underline: style.underline ? {} : undefined,
      strike: style.strike || undefined,
      font: style.code ? 'Consolas' : undefined,
      style: style.link ? 'Hyperlink' : undefined,
    })
    runs.push({ run: style.link ? new D.ExternalHyperlink({ link: style.link, children: [run] }) : run, isSpace })
  }

  const inline = (node, style) => {
    if (node.nodeType === Node.TEXT_NODE) return addText(node.textContent, style)
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const tag = node.tagName
    if (BLOCKS.has(tag)) return block(node, style)
    if (tag === 'BR') return runs.push({ run: new D.TextRun({ break: 1 }), isSpace: false })
    if (tag === 'IMG') {
      const img = images.get(node.getAttribute('src'))
      if (img) runs.push({ run: new D.ImageRun({ type: img.type, data: img.data, transformation: { width: img.width, height: img.height } }), isSpace: false })
      return
    }
    const next = { ...style }
    if (tag === 'B' || tag === 'STRONG') next.bold = true
    if (tag === 'I' || tag === 'EM') next.italics = true
    if (tag === 'U') next.underline = true
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') next.strike = true
    if (tag === 'CODE' || tag === 'KBD') next.code = true
    if (tag === 'A') {
      const href = node.getAttribute('href') || ''
      if (/^(https?:|mailto:)/i.test(href)) next.link = href
    }
    node.childNodes.forEach((c) => inline(c, next))
  }

  const block = (node, style) => {
    const tag = node.tagName
    flush()
    if (tag === 'HR') return
    if (tag === 'UL' || tag === 'OL') {
      const ordered = tag === 'OL'
      listStack.push({ ordered, instance: ordered ? ++lists.instance : 0 })
      node.childNodes.forEach((c) => (c.nodeType === Node.ELEMENT_NODE && c.tagName === 'LI' ? block(c, style) : inline(c, style)))
      listStack.pop()
      return
    }
    if (tag === 'TABLE') {
      const rows = [...node.querySelectorAll(':scope > tr, :scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr')]
      const table = rows.map((tr) => [...tr.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH'))
      const cols = Math.max(0, ...table.map((r) => r.length))
      if (!cols) return
      out.push(new D.Table({
        width: { size: 100, type: D.WidthType.PERCENTAGE },
        rows: table.filter((r) => r.length).map((cells) => new D.TableRow({
          children: cells.map((cell) => {
            const inner = htmlToBlocks(D, cell, images, lists)
            return new D.TableCell({
              children: inner.length ? inner : [new D.Paragraph('')],
              columnSpan: Number(cell.getAttribute('colspan')) || undefined,
              shading: cell.tagName === 'TH' ? { fill: 'F2F3F5', type: D.ShadingType.CLEAR, color: 'auto' } : undefined,
            })
          }),
        })),
      }))
      return
    }
    if (tag === 'LI' && listStack.length) {
      // The item's own text is one numbered paragraph; a list inside it follows, one level in.
      const top = listStack[listStack.length - 1]
      const numbering = { reference: top.ordered ? 'ordered' : 'bullets', level: Math.min(listStack.length - 1, 8), instance: top.instance || undefined }
      let done = false
      const item = () => {
        if (done) return flush()
        if (!runs.some((r) => !r.isSpace)) runs = [{ run: new D.TextRun(''), isSpace: false }] // an empty item keeps its bullet
        flush({ numbering })
        done = true
      }
      node.childNodes.forEach((c) => {
        if (c.nodeType === Node.ELEMENT_NODE && (c.tagName === 'UL' || c.tagName === 'OL')) {
          item()
          block(c, style)
        } else if (c.nodeType === Node.ELEMENT_NODE && c.tagName === 'P' && !done) {
          c.childNodes.forEach((g) => inline(g, style)) // <li><p>text</p></li>, as the editor writes it
        } else inline(c, style)
      })
      if (!done || runs.some((r) => !r.isSpace)) item()
      return
    }
    const next = { ...style }
    if (/^H[1-6]$/.test(tag) || tag === 'DT') next.bold = true
    if (tag === 'PRE') next.code = true
    if (tag === 'PRE') {
      // Keep the line breaks of preformatted text.
      node.textContent.split('\n').forEach((line, i) => {
        if (i) runs.push({ run: new D.TextRun({ break: 1 }), isSpace: false })
        if (line) runs.push({ run: new D.TextRun({ text: line, font: 'Consolas' }), isSpace: false })
      })
      return flush()
    }
    node.childNodes.forEach((c) => inline(c, next))
    flush()
  }

  root.childNodes.forEach((c) => inline(c, {}))
  flush()
  return out
}

// ----- the document -------------------------------------------------------------

const ownerName = (tk, users) => {
  if (!tk.owner_id || tk.owner_id === 1) return ''
  const u = users[tk.owner_id]
  return u ? agentName(u) : ''
}

const MUTED = '6B7280'

const senderName = (a) => (a.from || a.created_by || a.sender || '').replace(/\s*<.*>$/, '').replace(/^"|"$/g, '')

function chapter(D, node, number, depth, ctx) {
  const { ticket: tk, users, articles, checklist, children } = node
  const out = []
  const heading = D.HeadingLevel[`HEADING_${depth}`]

  out.push(new D.Paragraph({
    heading,
    children: [new D.TextRun({ text: `${number}  ` }), new D.TextRun({ text: tk.title || t('Ticket #%s', tk.number) })],
  }))

  // Where it comes from, as chosen: number (linked to Zammad), state, owner, group.
  const inc = ctx.include
  const facts = [
    inc.state && ctx.stateNames[tk.state_id] ? tName(ctx.stateNames[tk.state_id]) : '',
    inc.owner ? ownerName(tk, users) : '',
    inc.group ? ctx.groupNames[tk.group_id] || '' : '',
  ].filter(Boolean)
  const line = [
    ...(inc.number ? [new D.ExternalHyperlink({
      link: new URL(api.ticketUrl(tk.id), window.location.href).href,
      children: [new D.TextRun({ text: `#${tk.number}`, style: 'Hyperlink', size: 18 })],
    })] : []),
    ...facts.map((f, i) => new D.TextRun({ text: `${inc.number || i ? '  ·  ' : ''}${f}`, color: MUTED, size: 18 })),
  ]
  if (line.length) out.push(new D.Paragraph({ spacing: { after: 160 }, children: line }))

  // The comments, one after the other; system messages left out.
  for (const a of articles) {
    if (a.sender === 'System') continue
    if (inc.authors) {
      out.push(new D.Paragraph({
        spacing: { before: 160, after: 60 },
        keepNext: true,
        children: [new D.TextRun({
          text: [senderName(a), fmtDate(a.created_at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join('  ·  '),
          color: MUTED,
          size: 18,
        })],
      }))
    }
    out.push(...htmlToBlocks(D, ctx.roots.get(a.id), ctx.images, ctx.lists))
  }

  // The checklist: the requirements.
  const items = checklist?.items || []
  if (items.length) {
    out.push(new D.Paragraph({
      heading: D.HeadingLevel[`HEADING_${depth + 1}`],
      children: [new D.TextRun(checklist.name || t('Requirements'))],
    }))
    for (const it of items) {
      const linked = it.ticket_id && (checklist.tickets[it.ticket_id] || checklist.tickets[String(it.ticket_id)])
      const text = linked ? `${linked.title} (#${linked.number})` : it.text
      out.push(new D.Paragraph({
        indent: { left: 360, hanging: 360 },
        spacing: { after: 80 },
        children: [
          new D.CheckBox({ checked: it.checked, checkedState: { value: '2612', font: 'MS Gothic' }, uncheckedState: { value: '2610', font: 'MS Gothic' } }),
          new D.TextRun({ text: `\t${text}` }),
        ],
        tabStops: [{ type: D.TabStopType.LEFT, position: 360 }],
      }))
    }
  }

  // Linked tickets: the sub-chapters.
  children.forEach((child, i) => out.push(...chapter(D, child, `${number}.${i + 1}`, depth + 1, ctx)))
  return out
}

function allNodes(nodes) {
  return nodes.flatMap((n) => [n, ...allNodes(n.children)])
}

function safeFileName(name) {
  return name.replace(/[\\/:*?"<>|#\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'tickets'
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

// What goes into the document (the export dialog's choices).
export const DEFAULT_INCLUDE = {
  number: true, // ticket number, linked to Zammad
  state: false,
  owner: false,
  group: false,
  comments: true,
  authors: false, // who wrote each comment, and when
  images: true,
  checklist: true, // as the requirements
  linked: true, // linked tickets as sub-chapters
}

// ids: the tickets to export, in the board's order. Linked tickets follow the order
// of each ticket's Linked tab.
// With `linked`, a ticket that is the child of another one in the list becomes that
// one's sub-chapter instead of a chapter of its own.
// options: { stateNames: { id: name }, groupNames: { id: name }, title?, include?,
//   onProgress?({ step: 'tickets' | 'images' | 'writing', done, total, pct }) }
// Answers the number of tickets in the document.
export async function exportTickets(ids, { stateNames = {}, groupNames = {}, title = '', include = {}, onProgress } = {}) {
  include = { ...DEFAULT_INCLUDE, ...include }
  const [D, checklistsOn] = await Promise.all([import('docx'), api.checklistEnabled()])
  // Loading tickets is most of the work (0-80%), then images (80-95%), then writing the file.
  // Linked tickets turn up as we go, so the total grows: the bar never moves back.
  let pct = 0
  const report = (step, done, total, from, to) => {
    pct = Math.max(pct, from + (total ? (done / total) * (to - from) : to - from))
    onProgress?.({ step, done, total, pct })
  }
  const seen = new Set()
  let loaded = 0
  const tick = (n = 1) => {
    loaded += n
    report('tickets', loaded, seen.size, 0, 80)
  }
  report('tickets', 0, ids.length, 0, 80)

  // Tickets that are children of another listed ticket go below it.
  const listed = new Set(ids)
  const top = include.linked && ids.length > 1
    ? (await mapLimited(ids, async (id) =>
        (await linksOf(id)).some((l) => l.type === 'parent' && listed.has(l.ticket.id)) ? null : id,
      )).filter(Boolean)
    : ids
  const opts = { include, checklistsOn }
  const tree = await loadTree(top.length ? top : ids, 1, seen, opts, tick)
  const nodes = allNodes(tree)

  // Comments first, so their images can be fetched before the document is put together.
  const roots = new Map()
  const srcs = new Set()
  for (const n of nodes) {
    for (const a of n.articles) {
      if (a.sender === 'System') continue
      const root = commentRoot(a)
      roots.set(a.id, root)
      if (include.images) root.querySelectorAll('img[src]').forEach((img) => srcs.add(img.getAttribute('src')))
      else root.querySelectorAll('img').forEach((img) => img.remove())
    }
  }
  const images = new Map()
  let fetched = 0
  if (srcs.size) report('images', 0, srcs.size, 80, 95)
  await mapLimited([...srcs], async (src) => {
    const img = await loadImage(src)
    if (img) images.set(src, img)
    report('images', ++fetched, srcs.size, 80, 95)
  })
  report('writing', 0, 0, 95, 95)

  const ctx = { stateNames, groupNames, include, roots, images, lists: { instance: 0 } }
  const single = tree.length === 1
  const docTitle = title || (single ? tree[0].ticket.title : t('Requirements'))
  const body = tree.flatMap((n, i) => chapter(D, n, String(i + 1), 1, ctx))

  const bulletLevels = Array.from({ length: 9 }, (_, level) => ({
    level,
    format: D.LevelFormat.BULLET,
    text: ['•', '◦', '▪'][level % 3],
    alignment: D.AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 + level * 360, hanging: 360 } } },
  }))
  const orderedLevels = Array.from({ length: 9 }, (_, level) => ({
    level,
    format: [D.LevelFormat.DECIMAL, D.LevelFormat.LOWER_LETTER, D.LevelFormat.LOWER_ROMAN][level % 3],
    text: `%${level + 1}.`,
    alignment: D.AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 + level * 360, hanging: 360 } } },
  }))

  const heading = (size, before) => ({
    run: { font: 'Calibri', size, bold: true, color: '1F2937' },
    paragraph: { spacing: { before, after: 120 }, keepNext: true },
  })

  const doc = new D.Document({
    title: docTitle,
    creator: 'Support board',
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 22 }, paragraph: { spacing: { after: 120, line: 276 } } },
        title: { run: { font: 'Calibri', size: 48, bold: true, color: '111827' }, paragraph: { spacing: { after: 80 } } },
        heading1: heading(32, 360),
        heading2: heading(28, 280),
        heading3: heading(24, 240),
        heading4: heading(22, 200),
        heading5: { ...heading(22, 200), run: { font: 'Calibri', size: 22, bold: true, color: '374151' } },
      },
    },
    numbering: {
      config: [
        { reference: 'bullets', levels: bulletLevels },
        { reference: 'ordered', levels: orderedLevels },
      ],
    },
    sections: [{
      properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
      footers: {
        default: new D.Footer({
          children: [new D.Paragraph({
            alignment: D.AlignmentType.RIGHT,
            children: [new D.TextRun({ children: [D.PageNumber.CURRENT], color: MUTED, size: 18 })],
          })],
        }),
      },
      children: [
        new D.Paragraph({ heading: D.HeadingLevel.TITLE, children: [new D.TextRun(docTitle)] }),
        new D.Paragraph({
          spacing: { after: 360 },
          children: [new D.TextRun({
            text: single
              ? t('Exported %s', fmtDate(new Date(), { day: 'numeric', month: 'long', year: 'numeric' }))
              : t('%s tickets · exported %s', nodes.length, fmtDate(new Date(), { day: 'numeric', month: 'long', year: 'numeric' })),
            color: MUTED,
          })],
        }),
        ...body,
      ],
    }],
  })

  const blob = await D.Packer.toBlob(doc)
  onProgress?.({ step: 'writing', done: 1, total: 1, pct: 100 })
  const date = new Date().toISOString().slice(0, 10)
  download(blob, `${safeFileName(single ? `${tree[0].ticket.number} ${docTitle}` : `${docTitle} ${date}`)}.docx`)
  return nodes.length
}
