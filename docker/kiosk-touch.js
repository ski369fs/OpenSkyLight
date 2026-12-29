// Kiosk only. Let noVNC translate ordinary mouse and wheel events into RFB.
// Observe the document so the adapter also handles a new canvas after reconnect.
(() => {
  const slop = 10
  const step = 44
  let contact
  let blocked = false

  function mouse(type, point, buttons) {
    contact.canvas.dispatchEvent(new MouseEvent(type, {
      clientX: point.clientX, clientY: point.clientY, buttons, button: 0, bubbles: true, cancelable: true
    }))
  }

  function press(tap = false) {
    // RFB button messages carry the coordinates. A tap needs no hover or drag.
    if (!tap) mouse('mousemove', contact.start, 0)
    contact.mode = 'drag'
    mouse('mousedown', contact.start, 1)
    if (!tap) armWatchdog()
  }

  function armWatchdog() {
    clearTimeout(contact.timer)
    // Bound a missing touchend without shortening the four-second recovery hold.
    contact.timer = setTimeout(interrupt, 15000)
  }

  function release(cancel) {
    if (!contact) return
    clearTimeout(contact.timer)
    if (contact.mode === 'pending' && !cancel) press(true)
    if (contact.mode === 'drag') mouse('mouseup', contact.last, 0)
    contact = undefined
  }

  function handle(event) {
    if (!contact && !blocked && !event.target.matches?.('#noVNC_container canvas')) return
    event.stopImmediatePropagation()
    event.preventDefault()
    if (event.type === 'touchcancel' || event.touches.length > 1 || blocked) {
      release(true)
      blocked = event.touches.length > 0
      return
    }
    if (event.type === 'touchstart') {
      // A fresh single contact supersedes any orphaned touch after a lost end.
      release(true)
      const start = event.touches[0]
      const canvas = event.target
      const rect = canvas.getBoundingClientRect()
      contact = { canvas, start, last: start, mode: 'pending', distance: 0 }
      // The recovery corner needs a real button-down for the full four seconds.
      if ((start.clientX - rect.left) * canvas.width / rect.width < 90 &&
          (start.clientY - rect.top) * canvas.height / rect.height < 90) press()
      else contact.timer = setTimeout(() => {
        if (canvas.isConnected && !document.hidden) press()
        else interrupt()
      }, 380)
      return
    }
    if (!contact) return
    const point = event.changedTouches[0]
    if (!point || point.identifier !== contact.start.identifier) return interrupt()
    if (contact.mode === 'pending') {
      const dx = point.clientX - contact.start.clientX
      const dy = point.clientY - contact.start.clientY
      if (Math.hypot(dx, dy) > slop) {
        clearTimeout(contact.timer)
        contact.mode = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      }
    }
    if (contact.mode === 'drag') {
      if (event.type === 'touchmove') armWatchdog()
      if (point.clientX !== contact.last.clientX || point.clientY !== contact.last.clientY) mouse('mousemove', point, 1)
    }
    if (contact.mode === 'x' || contact.mode === 'y') {
      const horizontal = contact.mode === 'x'
      const axis = horizontal ? 'clientX' : 'clientY'
      contact.distance += contact.last[axis] - point[axis]
      // Anchor the wheel on the original scroll pane even across column boundaries.
      for (let i = 0; i < 6 && Math.abs(contact.distance) >= step; i++) {
        const sign = Math.sign(contact.distance)
        contact.distance -= sign * step
        contact.canvas.dispatchEvent(new WheelEvent('wheel', {
          clientX: contact.start.clientX, clientY: contact.start.clientY,
          deltaX: horizontal ? sign * 100 : 0, deltaY: horizontal ? 0 : sign * 100,
          bubbles: true, cancelable: true
        }))
      }
    }
    if (contact.mode !== 'pending') contact.last = point
    if (event.type === 'touchend') release(false)
  }

  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    document.addEventListener(type, handle, { capture: true, passive: false })
  }
  function interrupt() {
    release(true)
    blocked = false
  }
  for (const type of ['blur', 'pagehide', 'offline']) window.addEventListener(type, interrupt)
  document.addEventListener('visibilitychange', () => { if (document.hidden) interrupt() })
  document.addEventListener('pointercancel', e => {
    if (e.target === contact?.canvas) interrupt()
  }, true)
  // noVNC removes this class on disconnect, even if it reuses the canvas.
  const root = document.documentElement
  new MutationObserver(records => {
    if (records.some(r => r.oldValue?.split(/\s+/).includes('noVNC_connected')) &&
        !root.classList.contains('noVNC_connected')) interrupt()
  }).observe(root, { attributes: true, attributeFilter: ['class'], attributeOldValue: true })
})()
