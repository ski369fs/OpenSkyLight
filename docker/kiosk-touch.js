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

  function press() {
    mouse('mousemove', contact.start, 0)
    mouse('mousedown', contact.start, 1)
    contact.mode = 'drag'
  }

  function release(cancel) {
    if (!contact) return
    clearTimeout(contact.timer)
    if (contact.mode === 'pending' && !cancel) press()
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
      const start = event.touches[0]
      const canvas = event.target
      const rect = canvas.getBoundingClientRect()
      contact = { canvas, start, last: start, mode: 'pending', distance: 0 }
      // The recovery corner needs a real button-down for the full four seconds.
      if ((start.clientX - rect.left) * canvas.width / rect.width < 90 &&
          (start.clientY - rect.top) * canvas.height / rect.height < 90) press()
      else contact.timer = setTimeout(() => {
        if (canvas.isConnected) press()
        else release(true)
      }, 380)
      return
    }
    if (!contact) return
    const point = event.changedTouches[0]
    if (contact.mode === 'pending') {
      const dx = point.clientX - contact.start.clientX
      const dy = point.clientY - contact.start.clientY
      if (Math.hypot(dx, dy) > slop) {
        clearTimeout(contact.timer)
        contact.mode = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      }
    }
    if (contact.mode === 'drag') mouse('mousemove', point, 1)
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
  window.addEventListener('blur', () => { release(true); blocked = false })
})()
