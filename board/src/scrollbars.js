// Firefox can't style its scrollbars (on Windows: wide, square, with arrows), so
// there the board hides them and draws the slim one Chrome gets from board.css:
// shown for the area under the mouse, and draggable.

const MIN_THUMB = 24
const AXES = {
  y: { pos: 'scrollTop', size: 'scrollHeight', view: 'clientHeight', overflow: 'overflowY', mouse: 'clientY' },
  x: { pos: 'scrollLeft', size: 'scrollWidth', view: 'clientWidth', overflow: 'overflowX', mouse: 'clientX' },
}

export function slimScrollbars() {
  if (CSS.supports('selector(::-webkit-scrollbar)') || !matchMedia('(hover: hover)').matches) return
  document.documentElement.classList.add('own-scrollbars')
  const bars = Object.entries(AXES).map(([axis, a]) => createBar(axis, a))
  const update = () => bars.forEach((b) => b.update())

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'touch') bars.forEach((b) => b.follow(e.target))
  })
  document.documentElement.addEventListener('pointerleave', () => bars.forEach((b) => b.follow(null)))
  document.addEventListener('scroll', update, { capture: true, passive: true })
  addEventListener('resize', update)
}

function createBar(axis, a) {
  const thumb = document.createElement('div')
  thumb.className = `sb-thumb is-${axis}`
  thumb.hidden = true
  thumb.setAttribute('aria-hidden', 'true')
  document.body.append(thumb)

  let area = null // the element this bar scrolls
  let drag = null

  const scrolls = (el) =>
    el[a.size] > el[a.view] + 1 && ['auto', 'scroll'].includes(getComputedStyle(el)[a.overflow])

  // Where the thumb is and how far it can go, in pixels.
  function measure() {
    const view = area[a.view]
    const length = Math.max(MIN_THUMB, (view * view) / area[a.size])
    return { length, travel: view - length, range: area[a.size] - view }
  }

  function update() {
    thumb.hidden = !area?.isConnected || !scrolls(area)
    if (thumb.hidden) return
    const box = area.getBoundingClientRect()
    const { length, travel, range } = measure()
    const offset = (area[a.pos] / range) * travel
    // 9px to grab, of which the middle 3px show, along the area's edge.
    const [left, top] = axis === 'y' ? [box.right - 6, box.top + offset] : [box.left + offset, box.bottom - 6]
    thumb.style.transform = `translate(${left}px, ${top}px)`
    thumb.style[axis === 'y' ? 'height' : 'width'] = `${length}px`
  }

  function follow(target) {
    if (drag || target?.classList?.contains('sb-thumb')) return
    let el = target
    while (el && el !== document.body && !(el instanceof HTMLElement && scrolls(el))) el = el.parentElement
    area = el === document.body ? null : el
    update()
  }

  // Not a click "outside" for open menus, and the focus stays where it is.
  for (const type of ['pointerdown', 'mousedown', 'click']) {
    thumb.addEventListener(type, (e) => {
      e.stopPropagation()
      if (type === 'mousedown') e.preventDefault()
    })
  }
  thumb.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    drag = { from: e[a.mouse], pos: area[a.pos] }
    thumb.setPointerCapture(e.pointerId)
  })
  thumb.addEventListener('pointermove', (e) => {
    if (!drag) return
    const { travel, range } = measure()
    area[a.pos] = drag.pos + ((e[a.mouse] - drag.from) / travel) * range
  })
  thumb.addEventListener('lostpointercapture', () => (drag = null))
  thumb.addEventListener('wheel', (e) => area?.scrollBy(e.deltaX, e.deltaY), { passive: true })

  return { follow, update }
}
