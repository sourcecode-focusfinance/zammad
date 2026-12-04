// The text editor (RichText.vue) and helpers for the HTML it makes.
import { defineAsyncComponent } from 'vue'

// The editor is twice the size of the rest of the board: main.js loads it once the board is up.
export const loadRichText = () => import('./RichText.vue')
export const RichText = defineAsyncComponent(loadRichText)

export const agentName = (u) =>
  [u.firstname, u.lastname].filter((x) => x && x !== '-').join(' ') || u.email || u.login || ''

// What to send to Zammad: no empty lines at the end, and the ones in between keep their height.
export const toBody = (html) => html.replace(/(<p><\/p>)+$/, '').replace(/<p><\/p>/g, '<p><br></p>')

export const hasMentions = (html) => html.includes('data-mention-user-id=')

const escapeHtml = (t) =>
  String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// Drafts kept in the browser before there was formatting: plain text, with the
// mentioned agents ([{ id, name }]) written as "@Name".
export function textToHtml(text, picked = []) {
  let html = escapeHtml(text)
  for (const p of [...picked].sort((a, b) => b.name.length - a.name.length)) {
    const name = escapeHtml(p.name)
    html = html.split(`@${name}`).join(`<a data-mention-user-id="${Number(p.id)}">${name}</a>`)
  }
  return html.split(/\n{2,}/).map((para) => (para ? `<p>${para.replace(/\n/g, '<br>')}</p>` : '')).join('')
}
