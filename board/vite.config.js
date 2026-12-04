import { randomUUID } from 'node:crypto'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

// Path the board is served under (must match the nginx location).
const BASE = process.env.BOARD_BASE || '/board/'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '')

  // Zammad instance the dev server forwards API calls to.
  const ZAMMAD = (env.ZAMMAD_URL || env.VITE_ZAMMAD_URL || 'http://localhost:8080').replace(/\/$/, '')

  // A Zammad on another site: its session cookie doesn't reach localhost, so the
  // dev server trades the code from the board's "Sign in" for an access token.
  // One per browser, found by a cookie. Kept in memory only (on globalThis:
  // survives Vite's own restarts).
  const REMOTE = !['localhost', '127.0.0.1'].includes(new URL(ZAMMAD).hostname)
  const sessions = (globalThis.__boardSessions ??= new Map())
  const sessionId = (req) => /(?:^|;\s*)board_dev=([^;]+)/.exec(req.headers.cookie || '')?.[1]
  const session = (req) => {
    const s = sessions.get(sessionId(req))
    return s?.zammad === ZAMMAD && s.expires > Date.now() ? s : null
  }

  const remoteSignIn = {
    name: 'board-remote-sign-in',
    configureServer(server) {
      if (!REMOTE) return
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, `http://${req.headers.host}`)
        // /board/?signout forgets this browser's account, to sign in as another one.
        if (url.pathname.startsWith(BASE.replace(/\/$/, '')) && url.searchParams.has('signout')) {
          sessions.delete(sessionId(req))
          res.writeHead(302, { Location: url.pathname })
          return res.end()
        }
        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')
        if (!url.pathname.startsWith(BASE.replace(/\/$/, '')) || !code || !state) return next()

        let error
        try {
          const answer = await fetch(`${ZAMMAD}/oauth/token`, {
            method: 'POST',
            body: new URLSearchParams({
              grant_type: 'authorization_code',
              client_id: env.VITE_OAUTH_CLIENT_ID || 'focus-board',
              redirect_uri: url.origin + url.pathname, // same as in signIn(), src/api.js
              code,
            }),
          })
          const data = await answer.json()
          if (data.access_token) {
            const expires = Date.now() + (data.expires_in || 7200) * 1000
            const id = randomUUID()
            sessions.delete(sessionId(req))
            sessions.set(id, { zammad: ZAMMAD, token: data.access_token, expires })
            res.setHeader('Set-Cookie', `board_dev=${id}; Path=/; HttpOnly; SameSite=Strict`)
            return next()
          }
          error = data.error || `http_${answer.status}`
        } catch (e) {
          error = e.message
        }
        server.config.logger.error(`Zammad sign-in failed: ${error}`)
        res.writeHead(302, { Location: `${url.pathname}?${new URLSearchParams({ error, state })}` })
        res.end()
      })
    },
  }

  // Make proxied requests look same-origin to Zammad (its CSRF check compares Origin).
  const toZammad = {
    target: ZAMMAD,
    changeOrigin: true,
    configure: (proxy) => {
      proxy.on('proxyReq', (req, browserReq) => {
        req.setHeader('origin', ZAMMAD)
        req.setHeader('referer', ZAMMAD + '/')
        if (!REMOTE) return
        // Cookies on localhost belong to the local Zammad.
        req.removeHeader('cookie')
        // Only for the board itself: other websites must not get to use the token.
        const s = session(browserReq)
        if (s && browserReq.headers['sec-fetch-site'] === 'same-origin') {
          req.setHeader('authorization', `Bearer ${s.token}`)
        }
      })
      proxy.on('proxyRes', (res) => {
        if (REMOTE) delete res.headers['set-cookie']
      })
    },
  }

  return {
    base: BASE,
    plugins: [vue(), remoteSignIn],
    server: {
      port: 5173,
      proxy: { '/api': toZammad, '/graphql': toZammad },
    },
  }
})
