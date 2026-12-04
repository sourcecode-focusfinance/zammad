<script setup>
// Text editor with formatting, for comments and new tickets. v-model is HTML
// ('' when there is nothing in it) that Zammad's own editor can read too.
// - "@" or "@@" at the start of a word opens a list of agents. A picked agent
//   becomes a Zammad mention link, which subscribes and notifies them.
// - Pasted images go into the text; other pasted files are handed to the parent.
import { computed, ref, watch } from 'vue'
import { Node } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { Suggestion } from '@tiptap/suggestion'
import { userProfileUrl } from './api.js'
import { agentName } from './richText.js'
import { t } from './i18n.js'

const props = defineProps({
  modelValue: { type: String, default: '' },
  label: { type: String, required: true },
  placeholder: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  agents: { type: Array, default: () => [] }, // who can be mentioned
  mentions: { type: Boolean, default: true },
  noMatch: { type: Function, default: () => '' }, // (query) => text when no agent matches
})
const emit = defineEmits(['update:modelValue', 'submit', 'files'])

// ----- @mentions -------------------------------------------------------------

const mention = ref(null) // { query, command, caret } while the list is open
const area = ref(null)
const active = ref(0)
const focused = ref(false)
const options = computed(() => {
  const q = (mention.value?.query || '').toLowerCase()
  return props.agents
    .filter((u) => {
      const name = agentName(u).toLowerCase()
      return !q || name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q)) || (u.email || '').toLowerCase().startsWith(q)
    })
    .slice(0, 6)
})
const pick = (u) => mention.value?.command({ id: u.id, label: agentName(u) })
const initialsOf = (name) => name.trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()

function onMentionKey({ event: e }) {
  if (e.key === 'Escape') e.stopPropagation() // closes the list, not the ticket
  const n = options.value.length
  if (!n) return false
  if (e.key === 'ArrowDown') active.value = (active.value + 1) % n
  else if (e.key === 'ArrowUp') active.value = (active.value - 1 + n) % n
  else if (e.key === 'Enter' || e.key === 'Tab') pick(options.value[active.value])
  else return false
  return true
}

const Mention = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes: () => ({
    id: { parseHTML: (el) => Number(el.getAttribute('data-mention-user-id')), rendered: false },
    label: { parseHTML: (el) => el.textContent.trim().replace(/^@/, ''), rendered: false },
  }),
  parseHTML: () => [{ tag: 'a[data-mention-user-id]', priority: 100 }], // before normal links
  renderHTML: ({ node: { attrs } }) => [
    'a',
    { 'data-mention-user-id': attrs.id, rel: 'nofollow noreferrer noopener', href: userProfileUrl(attrs.id), target: '_blank' },
    attrs.label,
  ],
  renderText: ({ node }) => `@${node.attrs.label}`,
  addProseMirrorPlugins() {
    return [
      Suggestion({
        editor: this.editor,
        dismissOnOutsideClick: false, // the list hides when the editor loses focus
        allow: () => props.mentions,
        findSuggestionMatch({ $position }) {
          const m = ($position.nodeBefore?.text || '').match(/(^|[\s(])(@@?)([^\s@]{0,30})$/)
          if (!m) return null
          const text = m[2] + m[3]
          return { range: { from: $position.pos - text.length, to: $position.pos }, query: m[3], text }
        },
        command: ({ editor: ed, range, props: attrs }) =>
          ed.chain().focus().insertContentAt(range, [{ type: 'mention', attrs }, { type: 'text', text: ' ' }]).run(),
        render: () => {
          const show = ({ query, command, range, editor: ed }) => {
            const caret = ed.view.coordsAtPos(range.from).bottom - area.value.getBoundingClientRect().top
            mention.value = { query, command, caret }
            active.value = 0
          }
          return { onStart: show, onUpdate: show, onKeyDown: onMentionKey, onExit: () => (mention.value = null) }
        },
      }),
    ]
  },
})

// ----- images ------------------------------------------------------------------

const MAX_IMAGE_MB = 10
// Zammad only stores these as part of the text; anything else becomes an attachment.
const isInline = (f) => /^image\/(png|jpe?g)$/.test(f.type) && f.size <= MAX_IMAGE_MB * 1048576
const imageInput = ref(null)

async function addFiles(list) {
  const files = Array.from(list || [])
  const rest = files.filter((f) => !isInline(f))
  if (rest.length) emit('files', rest)
  for (const f of files.filter(isInline)) {
    const src = await new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result)
      r.onerror = () => reject(r.error)
      r.readAsDataURL(f)
    })
    editor.value?.chain().focus().setImage({ src, alt: f.name }).run()
  }
  if (imageInput.value) imageInput.value.value = ''
}

function onPaste(_view, e) {
  const files = e.clipboardData?.files
  if (!files?.length) return false
  // Word and Excel add a picture of the copied text: take the text.
  const html = e.clipboardData.getData('text/html')
  if (html && new DOMParser().parseFromString(html, 'text/html').body.textContent.trim()) return false
  addFiles(files)
  return true
}

// ----- editor --------------------------------------------------------------------

let sent = props.modelValue // what the parent has from us

const editor = useEditor({
  content: props.modelValue,
  editable: !props.disabled,
  extensions: [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, defaultProtocol: 'https', HTMLAttributes: { target: '_blank', rel: 'nofollow noreferrer noopener' } },
    }),
    Image.configure({ inline: true, allowBase64: true }),
    TableKit,
    Placeholder.configure({ placeholder: () => props.placeholder }),
    Mention,
  ],
  editorProps: {
    attributes: () => ({ class: 'rt-text', role: 'textbox', 'aria-multiline': 'true', 'aria-label': props.label }),
    handleKeyDown(_view, e) {
      if (!e.metaKey && !e.ctrlKey) return false
      if (e.key === 'Enter') emit('submit')
      else if (e.key.toLowerCase() === 'k') openLink()
      else return false
      return true
    },
    handlePaste: onPaste,
    handleDrop: (_view, e) => !!e.dataTransfer?.files?.length, // the form around it attaches them
    // Images that only exist on the computer they were copied on.
    transformPastedHTML: (html) => html.replace(/<img[^>]*\ssrc=["']?(file|blob|webkit-fake-url):[^>]*>/gi, ''),
  },
  onFocus: () => (focused.value = true),
  onBlur: () => (focused.value = false),
  onUpdate({ editor: ed }) {
    const html = ed.getHTML()
    sent = ed.getText().trim() || html.includes('<img') ? html : ''
    emit('update:modelValue', sent)
  },
})
watch(() => props.modelValue, (html) => {
  if (html === sent) return
  sent = html
  editor.value?.commands.setContent(html, { emitUpdate: false })
})
watch(() => props.disabled, (off) => editor.value?.setEditable(!off, false))
defineExpose({
  focus() {
    editor.value?.commands.focus('end')
    editor.value?.view.focus() // right away: the command waits a frame
  },
})

// ----- toolbar ---------------------------------------------------------------------

const run = (name, ...args) => editor.value.chain().focus()[name](...args).run()
const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'

const BUTTONS = [
  { name: 'bold', title: 'Bold', key: 'B', icon: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z', run: () => run('toggleBold') },
  { name: 'italic', title: 'Italic', key: 'I', icon: 'M10 5h8M6 19h8M14 5l-4 14', run: () => run('toggleItalic') },
  { name: 'underline', title: 'Underline', key: 'U', icon: 'M7 4v7a5 5 0 0 0 10 0V4M5 20h14', run: () => run('toggleUnderline') },
  { name: 'strike', title: 'Strikethrough', icon: 'M4 12h16M17 7.5C16.5 5.5 14.5 4.5 12 4.5c-3 0-5 1.3-5 3.5 0 1.5 1 2.5 2.5 3M7 16.5c.5 2 2.5 3 5 3 3 0 5-1.3 5-3.5 0-.8-.2-1.5-.7-2', run: () => run('toggleStrike') },
  { name: 'bulletList', title: 'Bullet list', gap: true, icon: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01', run: () => run('toggleBulletList') },
  { name: 'orderedList', title: 'Numbered list', icon: 'M10 6h10M10 12h10M10 18h10M4 5l1.5-1v5M4 15.5c.3-1.3 2.5-1.3 2.5.2 0 1-2.5 2-2.5 3.3h2.7', run: () => run('toggleOrderedList') },
  { name: 'blockquote', title: 'Quote', icon: 'M5 5v14M10 8h10M10 12h10M10 16h6', run: () => run('toggleBlockquote') },
  { name: 'codeBlock', title: 'Code', icon: 'M8 7l-5 5 5 5M16 7l5 5-5 5', run: () => run('toggleCodeBlock') },
  { name: 'link', title: 'Link', key: 'K', gap: true, icon: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17', run: () => openLink() },
  { name: 'image', title: 'Image', icon: 'M4 5h16v14H4zM4 16l4.5-4.5 4 4L15 13l5 4.5M15.5 9h.01', run: () => imageInput.value.click() },
  { name: 'table', title: 'Table', icon: 'M4 5h16v14H4zM4 10h16M4 14.5h16M12 5v14', run: () => editor.value.isActive('table') || run('insertTable', { rows: 3, cols: 3, withHeaderRow: true }) },
  { name: 'clear', title: 'Clear formatting', icon: 'M6 5h13M12.5 5l-2 8M9.5 17l-.5 2M4 4l16 16', run: () => editor.value.chain().focus().unsetAllMarks().clearNodes().run() },
]
const TABLE_BUTTONS = [
  ['Add row', 'addRowAfter'], ['Add column', 'addColumnAfter'],
  ['Delete row', 'deleteRow'], ['Delete column', 'deleteColumn'], ['Delete table', 'deleteTable'],
]

const heading = computed(() => [1, 2, 3].find((level) => editor.value?.isActive('heading', { level })) || 0)
const setHeading = (level) => (level ? run('setHeading', { level }) : run('setParagraph'))

// ----- link --------------------------------------------------------------------------

const link = ref(null) // the address while it is being edited
const vFocus = { mounted: (el) => el.focus() }

function openLink() {
  link.value = editor.value.getAttributes('link').href || ''
}
function closeLink() {
  link.value = null
  editor.value.commands.focus()
}
function saveLink() {
  let href = link.value.trim()
  if (href && !/^([a-z][a-z\d+.-]*:|\/|#)/i.test(href)) href = (/^[^\s/]+@[^\s/]+$/.test(href) ? 'mailto:' : 'https://') + href
  const chain = editor.value.chain().focus()
  if (!href) chain.extendMarkRange('link').unsetLink().run()
  else if (editor.value.state.selection.empty && !editor.value.isActive('link')) {
    chain.insertContent([
      { type: 'text', text: link.value.trim(), marks: [{ type: 'link', attrs: { href } }] },
      { type: 'text', text: ' ' }, // what is typed next isn't part of the link
    ]).run()
  } else chain.extendMarkRange('link').setLink({ href }).run()
  link.value = null
}
</script>

<template>
  <div class="rt">
    <div v-if="link !== null" class="rt-bar">
      <input
        v-model="link"
        v-focus
        class="rt-link"
        type="text"
        inputmode="url"
        placeholder="https://"
        :aria-label="t('Link address')"
        @keydown.enter.prevent.stop="saveLink"
        @keydown.esc.prevent.stop="closeLink"
      />
      <button type="button" class="tp-quiet" @click="saveLink">{{ t('Apply') }}</button>
      <button type="button" class="tp-quiet" @click="closeLink">{{ t('Cancel') }}</button>
    </div>
    <div v-else-if="editor" class="rt-bar" role="toolbar" :aria-label="t('Formatting')">
      <select class="rt-style" :value="heading" :disabled="disabled" :aria-label="t('Text style')" @change="setHeading(Number($event.target.value))">
        <option :value="0">{{ t('Text') }}</option>
        <option v-for="n in 3" :key="n" :value="n">{{ t('Heading %s', n) }}</option>
      </select>
      <button
        v-for="b in BUTTONS"
        :key="b.name"
        type="button"
        class="rt-btn"
        :class="{ 'has-gap': b.gap }"
        :title="b.key ? `${t(b.title)} (${mod}${b.key})` : t(b.title)"
        :aria-label="t(b.title)"
        :aria-pressed="editor.isActive(b.name)"
        :disabled="disabled"
        @mousedown.prevent
        @click="b.run()"
      >
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path :d="b.icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <input ref="imageInput" type="file" accept="image/*" multiple hidden @change="addFiles($event.target.files)" />
      <div v-if="editor.isActive('table')" class="rt-table">
        <button v-for="[title, command] in TABLE_BUTTONS" :key="command" type="button" class="tp-quiet" @mousedown.prevent @click="run(command)">{{ t(title) }}</button>
      </div>
    </div>

    <div ref="area" class="rt-area" :style="{ '--caret': `${mention?.caret || 0}px` }">
      <EditorContent :editor="editor" class="rt-content" />
      <template v-if="mention && focused">
        <ul v-if="options.length" class="tp-mentions" role="listbox" :aria-label="t('Mention an agent')">
          <li
            v-for="(u, i) in options"
            :key="u.id"
            role="option"
            :aria-selected="i === active"
            :class="{ 'is-active': i === active }"
            @mouseenter="active = i"
            @mousedown.prevent="pick(u)"
          >
            <span class="op-avatar">{{ initialsOf(agentName(u)) }}</span>
            <span class="tp-mention-name">{{ agentName(u) }}</span>
            <span class="tp-mention-mail">{{ u.email }}</span>
          </li>
        </ul>
        <p v-else class="tp-mentions is-empty">{{ noMatch(mention.query) }}</p>
      </template>
    </div>
  </div>
</template>
