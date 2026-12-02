// Added by nginx to Zammad's start page (board/deploy/nginx-board.conf): a bare
// visit to the site ("/", no #route) opens the board. Zammad's own pages keep
// working because they all carry a #route (/#dashboard, /#ticket/zoom/1, ...).
;(function () {
  if (location.pathname !== '/' || location.hash || location.search) return
  var board = new URL('./', document.currentScript.src).pathname
  location.replace(board)
})()
