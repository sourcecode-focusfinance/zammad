import { createApp } from 'vue'
import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto/700.css'
import './focus-ui.css'
import './board.css'
import App from './App.vue'
import { initLocale } from './i18n.js'
import { loadRichText } from './richText.js'
import { slimScrollbars } from './scrollbars.js'

const saved = localStorage.getItem('board-theme')
if (saved) document.documentElement.dataset.theme = saved

slimScrollbars()

// Mount in the last language used here (no flash of English); don't wait long if Zammad is slow.
Promise.race([initLocale(), new Promise((r) => setTimeout(r, 1500))]).finally(() => {
  createApp(App).mount('#app')
  setTimeout(() => loadRichText().catch(() => {}), 2000)
})
