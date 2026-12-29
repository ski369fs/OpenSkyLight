"""Release held X11 input after the last VNC connection drops."""
import ctypes as c
import os

# Use the existing X11 and XTest libraries. Never take a display name or
# command from the remote viewer, or reset another connected viewer's input.
if os.environ.get("RFB_CLIENT_COUNT") != "0":
    raise SystemExit

x = c.CDLL("libX11.so.6")
test = c.CDLL("libXtst.so.6")
x.XOpenDisplay.restype = c.c_void_p
display = c.c_void_p(x.XOpenDisplay(None))
if not display:
    raise SystemExit("Cannot open the kiosk display to release input")

try:
    keys = (c.c_ubyte * 32)()
    x.XQueryKeymap(display, keys)
    for code in range(8, 256):
        if keys[code // 8] & (1 << (code % 8)):
            test.XTestFakeKeyEvent(display, code, 0, c.c_ulong(0))

    x.XDefaultRootWindow.restype = c.c_ulong
    root = c.c_ulong(x.XDefaultRootWindow(display))
    windows = [c.c_ulong(), c.c_ulong()]
    coords = [c.c_int() for _ in range(4)]
    mask = c.c_uint()
    if x.XQueryPointer(display, root, *map(c.byref, [*windows, *coords, mask])):
        for button in range(1, 6):
            if mask.value & (1 << (button + 7)):
                test.XTestFakeButtonEvent(display, button, 0, c.c_ulong(0))
finally:
    x.XCloseDisplay(display)
