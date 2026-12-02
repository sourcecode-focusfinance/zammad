// Translations: the board speaks the agent's Zammad language.
//
// Language: the agent's own choice in Zammad (Profile > Language), else the
// system language, else the browser's. Checked again whenever the tab regains
// focus, so a change in Zammad shows up here without a reload.
//
// Strings are written in English with Zammad's "%s" placeholders, and looked up:
//   1. in the board's own catalogue (src/locales/<locale>.json), for wording
//      Zammad doesn't have;
//   2. in Zammad's catalogue (fetched once per language, cached in this browser),
//      which covers state and priority names, field labels and common words;
//   3. otherwise the English text is shown.
import { ref } from 'vue'
import * as api from './api.js'

const STORE = 'board-i18n'
const boardCatalogues = import.meta.glob('./locales/*.json', { import: 'default' })

export const locale = ref('en-us')
const zammad = ref({}) // source -> target, Zammad's catalogue
const board = ref({}) // source -> target, ours

const cached = () => {
  try { return JSON.parse(localStorage.getItem(STORE)) || null } catch { return null }
}

function fill(text, args) {
  let i = 0
  return text.replace(/%s/g, () => (i < args.length ? String(args[i++]) : ''))
}

// t('Moved #%s to %s', 42, 'Open')
export function t(source, ...args) {
  if (!source) return ''
  const text = board.value[source] || zammad.value[source] || source
  return args.length ? fill(text, args) : text
}

// "2 normal" -> "Normal" in the agent's language (Zammad names priorities "1 low", "2 normal" ...).
export const tName = (name) => {
  const s = t(name || '').replace(/^\d+\s*/, '')
  return s ? s.charAt(0).toLocaleUpperCase(locale.value) + s.slice(1) : ''
}

// ----- dates ------------------------------------------------------------------

export const fmtDate = (value, options) =>
  value ? new Date(value).toLocaleString(locale.value, options) : ''
export const fmtTime = (value) => fmtDate(value, { hour: '2-digit', minute: '2-digit' })

// Short age for cards: "now", "5 min", "3 hr", "2 days" (narrow forms where the language has them).
export function fmtAge(value) {
  const mins = Math.round((Date.now() - new Date(value)) / 60000)
  if (mins < 1) return t('now')
  const [n, unit] = mins < 60 ? [mins, 'minute'] : mins < 1440 ? [Math.round(mins / 60), 'hour'] : [Math.round(mins / 1440), 'day']
  try {
    return new Intl.NumberFormat(locale.value, { style: 'unit', unit, unitDisplay: 'narrow' }).format(n)
  } catch {
    return `${n}${unit[0]}`
  }
}

// ----- loading ----------------------------------------------------------------

async function loadBoardCatalogue(code) {
  const lang = code.split('-')[0]
  const file = boardCatalogues[`./locales/${code}.json`] || boardCatalogues[`./locales/${lang}.json`]
  return file ? await file() : {}
}

async function loadZammadCatalogue(code) {
  const c = cached()
  const mine = c?.locale === code ? c : null
  try {
    const res = await api.translations(code, mine?.cacheKey || null)
    if (!res.translations) return mine.translations // still valid
    try {
      localStorage.setItem(STORE, JSON.stringify({ locale: code, cacheKey: res.cacheKey, translations: res.translations }))
    } catch { /* storage full: work without the cache */ }
    return res.translations
  } catch {
    return mine?.translations || {} // offline or refused: cached copy, else English
  }
}

let wanted = null // the language being loaded or shown
let loading = Promise.resolve()
export function setLocale(code) {
  code = String(code || 'en-us').toLowerCase()
  if (code === wanted) return loading
  wanted = code
  try { localStorage.setItem('board-locale', code) } catch { /* blocked */ }
  const english = code.startsWith('en')
  loading = Promise.all([english ? {} : loadZammadCatalogue(code), loadBoardCatalogue(code)]).then(([z, b]) => {
    if (wanted !== code) return // switched again meanwhile
    // Swap everything at once, so the page never shows two languages mid-switch.
    zammad.value = z
    board.value = b
    locale.value = code
    document.documentElement.lang = code
    document.documentElement.dir = /^(ar|he|fa)\b/.test(code) ? 'rtl' : 'ltr' // Zammad's right-to-left languages
  })
  return loading
}

let systemDefault = null
// The language for this agent: their Zammad preference, else the system's.
export async function useUserLocale(user) {
  let code = user?.preferences?.locale
  if (!code) {
    if (systemDefault === null) systemDefault = await api.systemLocale().catch(() => '')
    code = systemDefault || navigator.language || 'en-us'
  }
  await setLocale(code)
}

// Before we know who is signed in (login screen, first paint): the last language used here.
export function initLocale() {
  let code = null
  try { code = localStorage.getItem('board-locale') } catch { /* blocked */ }
  return setLocale(code || navigator.language || 'en-us')
}
