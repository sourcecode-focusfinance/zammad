// Loaded on Zammad's start page (migration/nginx/board.conf adds it): the bare
// domain - "/" with no #route and no ?query - opens the board. Zammad's own
// pages all carry a #route (/#dashboard, /#ticket/zoom/1, /#login, and "/#"
// after SSO login), which only the browser can see, so they're left alone.
;(function () {
  if (location.pathname !== '/' || location.search || location.href.indexOf('#') !== -1) return
  location.replace('/board')
})()
