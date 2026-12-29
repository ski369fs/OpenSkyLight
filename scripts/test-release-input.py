"""Run only under xvfb-run, never against a real user session."""
import ctypes as c
import os
import subprocess
import sys

if "xvfb-run." not in os.environ.get("XAUTHORITY", ""):
    raise SystemExit("This test requires a disposable xvfb-run display")

x = c.CDLL("libX11.so.6")
test = c.CDLL("libXtst.so.6")
x.XOpenDisplay.restype = c.c_void_p
display = c.c_void_p(x.XOpenDisplay(None))
assert display
x.XDefaultRootWindow.restype = c.c_ulong
root = c.c_ulong(x.XDefaultRootWindow(display))
try:
    # Hold Shift and the first mouse button across the cleanup hook.
    test.XTestFakeKeyEvent(display, 50, 1, c.c_ulong(0))
    test.XTestFakeButtonEvent(display, 1, 1, c.c_ulong(0))
    x.XSync(display, 0)
    for remaining, expected in [('1', 0x101), ('0', 0), ('0', 0)]:
        subprocess.run([sys.executable, '-I', 'docker/release-input.py'], check=True,
                       env=dict(os.environ, RFB_CLIENT_COUNT=remaining))
        outputs = [c.c_ulong(), c.c_ulong()] + [c.c_int() for _ in range(4)]
        mask = c.c_uint()
        assert x.XQueryPointer(display, root, *map(c.byref, outputs), c.byref(mask))
        assert mask.value & 0x101 == expected, (remaining, mask.value)
    print("PASS shared viewer preservation and last-viewer key and pointer cleanup")
finally:
    x.XCloseDisplay(display)
