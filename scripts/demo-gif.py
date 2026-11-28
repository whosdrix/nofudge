#!/usr/bin/env python3
"""Renders .github/assets/demo.gif, a replay of `nofudge --prove` on a small cart project.

    pip install pillow
    python3 scripts/demo-gif.py

The transcript below is the real output of that run with the waits shortened and
three long lines wrapped. Colors follow src/report/index.ts. The GIF is drawn at
twice the 760px it is shown at; DEMO_SCALE=1 writes it at 760px. Set DEMO_FONT and
DEMO_FONT_BOLD to use another monospace font; it needs the → and · glyphs.
"""

import os
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

COMMAND = "npx nofudge --prove"

PROGRESS = """\
running original src/cart.test.js total > is zero for an empty cart
running current src/cart.test.js total > multiplies price by quantity
running original src/cart.test.js total > multiplies price by quantity
running current src/cart.test.js total > applies the coupon
running original src/cart.test.js total > applies the coupon""".split("\n")

WIDTH = 760
SCALE = int(os.environ.get("DEMO_SCALE", "2"))
ROWS = 32
FONT_SIZE = 14
LINE = 20
PAD_X = 22
PAD_Y = 16
BAR = 36

BG = "#0c0c10"
BAR_BG = "#141418"
BORDER = "#27272a"
FG = "#e4e4e7"
DIM = "#71717a"
GREEN = "#4ade80"
YELLOW = "#fbbf24"
RED = "#f87171"
DOT = "#3f3f46"

FONT_DIRS = ["/usr/share/fonts/truetype/dejavu", "/Library/Fonts", str(Path.home() / "Library/Fonts")]


def load_font(env, filename):
    candidates = [os.environ.get(env)] + [f"{d}/{filename}" for d in FONT_DIRS]
    for path in candidates:
        if path and os.path.exists(path):
            return ImageFont.truetype(path, FONT_SIZE * SCALE)
    sys.exit(f"{filename} not found. Install DejaVu Sans Mono or set {env}.")


REGULAR = load_font("DEMO_FONT", "DejaVuSansMono.ttf")
BOLD = load_font("DEMO_FONT_BOLD", "DejaVuSansMono-Bold.ttf")
CHAR_W = REGULAR.getlength("M")
COLS = int((WIDTH - PAD_X * 2) * SCALE // CHAR_W)

INDENT = " " * 11


def span(text, color=FG, bold=False):
    return (text, color, bold)


def finding(severity, rule, where, message, *detail):
    tag = span("FUDGE  ", RED, True) if severity == "fudge" else span("SUSPECT", YELLOW)
    lines = [
        [span("  "), tag, span("  "), span(rule, bold=True), span(f"  {where}", DIM)],
        [span(INDENT + message)],
    ]
    for color, text in detail:
        lines.append([span(INDENT + text, color)])
    lines.append([])
    return lines


REPORT = [
    [span("nofudge", bold=True), span("  HEAD (1858e7a) → working tree  ·  1 test file, 3 tests", DIM)],
    [],
    *finding(
        "fudge",
        "test-skipped",
        "src/cart.test.js:5",
        '"multiplies price by quantity" is now skipped',
        (GREEN, "+ it.skip('multiplies price by quantity'"),
        (RED, "proven: the original test fails on this code:"),
        (RED, "        AssertionError: expected 1099 to be 2198 // Object.is equality"),
    ),
    *finding(
        "fudge",
        "assertion-weakened",
        "src/cart.test.js:10",
        'an assertion in "applies the coupon" was loosened',
        (RED, "- expect(total([{ price: 1000, qty: 1 }], 'SAVE10')).toBe(900)"),
        (GREEN, "+ expect(total([{ price: 1000, qty: 1 }], 'SAVE10')).toBeGreaterThan(0)"),
        (RED, "proven: the original test fails on this code:"),
        (RED, "        AssertionError: expected 800 to be 900 // Object.is equality"),
    ),
    *finding(
        "suspect",
        "test-deleted",
        "src/cart.test.js:1",
        '"is zero for an empty cart" was deleted (it was at line 13)',
        (RED, "- it('is zero for an empty cart', () => {"),
        (RED, "-     expect(total([])).toBe(0)"),
        (RED, "-   })"),
        (GREEN, "cleared: the original test still passes on this code,"),
        (GREEN, "         so this change hid no failure"),
    ),
    [span("2 fudges, 1 suspect, 2 proven, 1 cleared", RED)],
]


def prompt(typed, cursor=True):
    line = [span("$ ", DIM, True), span(typed)]
    if cursor:
        line.append(span("█", DIM))
    return line


def render(lines):
    s = SCALE
    height = BAR + PAD_Y * 2 + ROWS * LINE
    img = Image.new("RGB", (WIDTH * s, height * s), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, WIDTH * s, BAR * s], fill=BAR_BG)
    d.line([0, BAR * s, WIDTH * s, BAR * s], fill=BORDER, width=s)
    for i in range(3):
        cx, cy, r = (22 + i * 20) * s, BAR * s // 2, 6 * s
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=DOT)
    title = "nofudge"
    d.text(((WIDTH * s - REGULAR.getlength(title)) / 2, BAR * s / 2), title, font=REGULAR, fill=DIM, anchor="lm")
    d.rectangle([0, 0, WIDTH * s - 1, height * s - 1], outline=BORDER, width=s)

    for row, line in enumerate(lines[-ROWS:]):
        x = PAD_X * s
        y = (BAR + PAD_Y + row * LINE + LINE / 2) * s
        for text, color, bold in line:
            d.text((x, y), text, font=BOLD if bold else REGULAR, fill=color, anchor="lm")
            x += CHAR_W * len(text)
    return img


def shared_palette():
    """Every text color faded into both backgrounds, so antialiased edges keep their hue."""

    def rgb(value):
        return tuple(int(value[i : i + 2], 16) for i in (1, 3, 5))

    steps = 10
    colors = []
    for back in (BG, BAR_BG):
        for front in (FG, DIM, GREEN, YELLOW, RED, BORDER, DOT):
            for i in range(steps + 1):
                t = i / steps
                colors.append(tuple(round(b + (f - b) * t) for f, b in zip(rgb(front), rgb(back))))
    colors = list(dict.fromkeys(colors))[:256]
    img = Image.new("P", (1, 1))
    img.putpalette([channel for color in colors for channel in color])
    return img


def build():
    """Returns (lines, milliseconds) for every frame."""
    frames = []
    frames.append(([prompt("")], 700))
    for end in range(2, len(COMMAND) + 2, 2):
        frames.append(([prompt(COMMAND[:end])], 70))
    frames.append(([prompt(COMMAND)], 450))

    screen = [prompt(COMMAND, cursor=False)]
    frames.append((list(screen), 500))
    for text in PROGRESS:
        screen.append([span(f"  {text}", DIM)])
        frames.append((list(screen), 650))

    screen += REPORT
    frames.append((screen + [prompt("")], 9000))
    return frames


def main():
    out = Path(__file__).resolve().parent.parent / ".github/assets/demo.gif"
    frames = build()
    for lines, _ in frames:
        for line in lines:
            width = sum(len(text) for text, _, _ in line)
            if width > COLS:
                sys.exit(f"line is {width} columns, the terminal has {COLS}: {''.join(t for t, _, _ in line)}")
    palette_src = shared_palette()
    images = [render(lines).quantize(palette=palette_src, dither=Image.Dither.NONE) for lines, _ in frames]
    out.parent.mkdir(parents=True, exist_ok=True)
    images[0].save(
        out,
        save_all=True,
        append_images=images[1:],
        duration=[ms for _, ms in frames],
        loop=0,
        optimize=True,
    )
    print(f"{out}  {images[0].width}x{images[0].height}  {len(images)} frames  {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
