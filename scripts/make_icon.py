"""Generate DailySticky app icon (ico/png) and tray icon."""

import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets")
os.makedirs(OUT, exist_ok=True)

S = 1024
INSET = 34
RADIUS = 190
TOP = (255, 229, 143)
BOT = (255, 194, 61)
INK = (74, 59, 30)
FOLD_LIGHT = (255, 242, 196)


def vertical_gradient(size, top, bot):
    img = Image.new("RGB", (size, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / (size - 1)
        c = tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3))
        d.line([(0, y), (size, y)], fill=c)
    return img


def draw_check(d, pts, width, color):
    d.line(pts, fill=color, width=width, joint="curve")
    r = width / 2
    for (x, y) in pts:
        d.ellipse([x - r, y - r, x + r, y + r], fill=color)


def build_app_icon():
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [INSET, INSET, S - INSET, S - INSET], radius=RADIUS, fill=255
    )
    canvas.paste(vertical_gradient(S, TOP, BOT), (0, 0), mask)

    d = ImageDraw.Draw(canvas)

    # folded bottom-right corner
    fold = 250
    right, bottom = S - INSET, S - INSET
    d.polygon(
        [(right - fold, bottom), (right, bottom - fold), (right, bottom)],
        fill=FOLD_LIGHT,
    )
    d.line([(right - fold, bottom), (right, bottom - fold)], fill=(238, 176, 52), width=10)

    # check mark
    draw_check(d, [(330, 520), (470, 665), (720, 350)], 96, INK)

    # clip everything back into the rounded shape
    clipped = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    clipped.paste(canvas, (0, 0), mask)
    return clipped


def build_tray_icon():
    size = 128
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([2, 2, size - 2, size - 2], radius=30, fill=(255, 201, 60, 255))
    draw_check(d, [(36, 66), (56, 88), (94, 40)], 15, INK)
    return img


app_icon = build_app_icon()
app_icon.resize((256, 256), Image.LANCZOS).save(
    os.path.join(OUT, "icon.ico"),
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
app_icon.resize((512, 512), Image.LANCZOS).save(os.path.join(OUT, "icon.png"))

tray = build_tray_icon()
tray.resize((32, 32), Image.LANCZOS).save(os.path.join(OUT, "tray.png"))
tray.resize((16, 16), Image.LANCZOS).save(os.path.join(OUT, "tray@1x.png"))

print("icons written to", OUT)
for f in ("icon.ico", "icon.png", "tray.png", "tray@1x.png"):
    p = os.path.join(OUT, f)
    print(f, os.path.getsize(p), "bytes")
