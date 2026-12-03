import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// Zammad instance the dev server forwards API calls to.
const ZAMMAD = process.env.ZAMMAD_URL || 'http://localhost:8080'

// Make proxied requests look same-origin to Zammad (its CSRF check compares Origin).
const toZammad = {
  target: ZAMMAD,
  changeOrigin: true,
  configure: (proxy) => {
    proxy.on('proxyReq', (req) => {
      req.setHeader('origin', ZAMMAD)
      req.setHeader('referer', ZAMMAD + '/')
    })
  },
}

// Path the board is served under (must match the nginx location).
const BASE = process.env.BOARD_BASE || '/board/'

export default defineConfig({
  base: BASE,
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: { '/api': toZammad, '/graphql': toZammad },
  },
})
