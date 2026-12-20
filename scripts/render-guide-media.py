"""Render the privacy-safe usage-card illustration used by the user guide.

Every value and account name below is synthetic. The script reads no DSH
profile, screenshots, credentials, usage ledger, or personal data.

Run with a Python environment that includes Pillow 12+:
    python scripts/render-guide-media.py
"""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "plugin" / "assets" / "guide"
OUT.mkdir(parents=True, exist_ok=True)

S = 2
W, H = 920, 580
FONT_REGULAR = r"C:\Windows\Fonts\msyh.ttc"
FONT_BOLD = r"C:\Windows\Fonts\msyhbd.ttc"

BG = "#F7F8FB"
PANEL = "#FCFCFD"
GROUP = "#F2F3F6"
GROUP_HOVER = "#EAEEF8"
INK = "#20242C"
MUTED = "#667085"
FAINT = "#98A2B3"
LINE = "#E7E9EF"
TRACK = "#E3E7EF"
BLUE = "#526FF6"
GREEN = "#22A06B"
PALE_BLUE = "#EAF0FF"

_fonts = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(FONT_BOLD if bold else FONT_REGULAR, size * S)
    return _fonts[key]


class Pen:
    def __init__(self):
        self.image = Image.new("RGB", (W * S, H * S), BG)
        self.draw = ImageDraw.Draw(self.image)

    def rr(self, box, radius, fill=None, outline=None, width=1):
        x, y, r, b = box
        self.draw.rounded_rectangle(
            [x * S, y * S, r * S, b * S], radius=radius * S, fill=fill,
            outline=outline, width=max(1, round(width * S)),
        )

    def ellipse(self, cx, cy, rx, ry=None, fill=None, outline=None, width=1):
        ry = rx if ry is None else ry
        self.draw.ellipse(
            [(cx - rx) * S, (cy - ry) * S, (cx + rx) * S, (cy + ry) * S],
            fill=fill, outline=outline, width=max(1, round(width * S)),
        )

    def line(self, points, fill, width=1):
        self.draw.line([(x * S, y * S) for x, y in points], fill=fill, width=max(1, round(width * S)), joint="curve")

    def arc(self, box, start, end, fill, width=1):
        x, y, r, b = box
        self.draw.arc([x * S, y * S, r * S, b * S], start=start, end=end, fill=fill, width=max(1, round(width * S)))

    def text(self, xy, text, size, fill=INK, bold=False, anchor="la"):
        self.draw.text((xy[0] * S, xy[1] * S), text, font=font(size, bold), fill=fill, anchor=anchor)

    def width(self, text, size, bold=False):
        return self.draw.textlength(text, font=font(size, bold)) / S


def label_with_pill(p, x, y, text, fill, ink):
    width = p.width(text, 12)
    p.rr((x, y, x + width + 22, y + 26), 13, fill=fill)
    p.text((x + 11, y + 13), text, 12, ink, anchor="lm")


def pointer(p, x, y):
    points = [(x, y), (x, y + 17), (x + 4.3, y + 13), (x + 7.4, y + 19.4),
              (x + 10.4, y + 18), (x + 7.5, y + 11.8), (x + 13, y + 11.4)]
    p.draw.polygon([(round(a * S), round(b * S)) for a, b in points], fill="#FFFFFF")
    scaled = [(a * S, b * S) for a, b in points]
    p.draw.line(scaled + [scaled[0]], fill=INK, width=round(1.35 * S), joint="curve")


def arrow_down(p, x, y, color=FAINT):
    p.line([(x - 4, y - 2), (x, y + 2), (x + 4, y - 2)], color, 1.5)


def check(p, cx, cy, color=GREEN):
    p.ellipse(cx, cy, 7, fill=color)
    p.line([(cx - 3.4, cy), (cx - 0.8, cy + 2.6), (cx + 3.7, cy - 2.4)], "#FFFFFF", 1.7)


def avatar(p, cx, cy):
    p.ellipse(cx, cy - 4.5, 3.7, outline=FAINT, width=1.5)
    p.draw.arc(
        [(cx - 8) * S, (cy + 1.5) * S, (cx + 8) * S, (cy + 15) * S],
        start=184, end=356, fill=FAINT, width=round(1.5 * S),
    )
    p.line([(cx - 7.8, cy + 8.6), (cx - 7.8, cy + 9.2)], FAINT, 1.5)
    p.line([(cx + 7.8, cy + 8.6), (cx + 7.8, cy + 9.2)], FAINT, 1.5)


def provider_badge(p, glyph, cx, cy):
    if glyph == "O":
        p.rr((cx - 8, cy - 9, cx + 8, cy + 9), 3, fill="#161A22")
        p.rr((cx - 3.4, cy - 4.6, cx + 3.4, cy + 4.6), 1.2, outline="#FFFFFF", width=1.5)
    else:
        p.ellipse(cx, cy, 9, fill="#3D4658")
        p.text((cx, cy - 0.3), glyph, 11, "#FFFFFF", bold=True, anchor="mm")


def meter(p, cy, fraction, label):
    p.rr((648, cy - 2, 848, cy + 2), 2, fill=TRACK)
    p.rr((648, cy - 2, 648 + 200 * fraction, cy + 2), 2, fill=BLUE)
    p.text((874, cy), label, 11, MUTED, anchor="rm")


def row(p, email, cy, fraction, summary):
    avatar(p, 611, cy)
    p.text((626, cy), email, 14, INK)
    chevron_x = 626 + p.width(email, 14) + 12
    arrow_down(p, chevron_x, cy + 1)
    check(p, 869, cy)
    meter(p, cy + 27, fraction, f"{round(fraction * 100)}%")
    p.text((626, cy + 48), summary, 12, MUTED)


def base_panel(hovered=False, pointer_pos=None):
    p = Pen()
    label_with_pill(p, 32, 46, "DSH PROVIDER HUB", PALE_BLUE, BLUE)
    p.text((32, 86), "账号用了多少，", 28, INK, bold=True)
    p.text((32, 126), "悬停就能看清", 28, INK, bold=True)
    p.rr((32, 176, 64, 179), 1.5, fill=BLUE)
    steps = [
        ("1", "在「用量与余额」里", "找到想了解的账号"),
        ("2", "把鼠标移到账号行", "打开完整用量卡片"),
        ("3", "在左侧查看配额、", "重置时间与今日用量"),
    ]
    for i, (number, line1, line2) in enumerate(steps):
        y = 205 + i * 67
        p.ellipse(44, y + 8, 11, fill=PALE_BLUE)
        p.text((44, y + 7), number, 12, BLUE, bold=True, anchor="mm")
        p.text((65, y - 3), line1, 14, INK)
        p.text((65, y + 17), line2, 12, MUTED)

    # Right-hand official-style usage panel, drawn entirely from scratch.
    p.rr((579, 44, 899, 516), 17, fill=PANEL, outline=LINE, width=1)
    p.text((604, 60), "用量与余额", 17, INK, bold=True)
    p.text((604, 86), "刚刚更新", 11, FAINT)
    p.arc((862, 62, 874, 74), 35, 325, MUTED, 1.5)
    p.line([(872, 62), (872.5, 66.2), (868.4, 65.2)], MUTED, 1.5)

    p.rr((590, 112, 888, 238), 13, fill=GROUP)
    provider_badge(p, "C", 608, 128)
    p.text((626, 128), "ChatGPT", 16, INK, bold=True, anchor="lm")
    arrow_down(p, 870, 129)
    if hovered:
        p.rr((594, 143, 884, 234), 10, fill=GROUP_HOVER)
    row(p, "work@example.com", 160, 0.32, "今日 128.4 万 Token · 1,284 次请求")

    p.rr((590, 248, 888, 476), 13, fill=GROUP)
    provider_badge(p, "O", 608, 267)
    p.text((626, 267), "OpenCode Go", 16, INK, bold=True, anchor="lm")
    arrow_down(p, 870, 268)
    row(p, "team@example.com", 300, 0.18, "今日 42.6 万 Token · 518 次请求")
    p.line([(606, 376), (872, 376)], LINE, 1)
    row(p, "backup@example.com", 399, 0.07, "今日 8.9 万 Token · 96 次请求")

    p.text((W / 2, 553), "界面示意 · 账号、额度与数字均为虚构示例，不含真实账户数据", 12, MUTED, anchor="mm")
    if pointer_pos is not None:
        pointer(p, *pointer_pos)
    return p.image


def card():
    """White material card with synthetic ChatGPT subscription usage."""
    layer = Image.new("RGB", (W * S, H * S), BG)
    p = Pen()
    p.image = layer
    p.draw = ImageDraw.Draw(layer)
    x, y, w, h = 306, 142, 268, 342
    p.rr((x - 1, y + 2, x + w - 1, y + h + 2), 18, fill="#EBEEF4")
    p.rr((x - 2, y + 1, x + w + 2, y + h + 3), 18, fill="#E3E7EF")
    p.rr((x, y, x + w, y + h), 17, fill="#FEFEFE", outline=LINE, width=1)
    left, right = x + 20, x + w - 20
    p.text((left, y + 19), "work@example.com", 16, INK, bold=True)
    p.text((left, y + 46), "ChatGPT", 13, MUTED)
    p.ellipse(left + 4, y + 79, 3.5, fill=GREEN)
    p.text((left + 15, y + 79), "可用", 13, "#16825B", bold=True, anchor="lm")
    p.line([(left, y + 101), (right, y + 101)], LINE, 1)

    def quota(label, percent, fraction, top, reset):
        p.text((left, top), label, 13, MUTED)
        p.text((right, top), f"{percent}%", 13, INK, bold=True, anchor="ra")
        p.rr((left, top + 22, right, top + 27), 2.5, fill=TRACK)
        p.rr((left, top + 22, left + (right - left) * fraction, top + 27), 2.5, fill=BLUE)
        p.text((right, top + 34), reset, 12, MUTED, anchor="ra")

    quota("5 小时额度", 32, 0.32, y + 116, "约 3 小时后重置")
    quota("每周额度", 48, 0.48, y + 176, "约 4 天后重置")
    p.line([(left, y + 233), (right, y + 233)], LINE, 1)

    def stat(label, value, yy):
        p.text((left, yy), label, 13, MUTED, anchor="lm")
        p.text((right, yy), value, 13, INK, anchor="rm")

    stat("今日总 Token", "128.4 万", y + 256)
    stat("输入 / 输出", "98.2 万 / 30.2 万", y + 280)
    stat("请求 / 失败", "1,284 / 2", y + 304)
    return layer


def compose(base, overlay=None):
    if overlay is not None:
        # The card is opaque inside its rounded silhouette. Its exterior is BG,
        # which masks the pointer only where the card genuinely covers it.
        mask = Image.new("L", (W * S, H * S), 0)
        draw = ImageDraw.Draw(mask)
        x, y, w, h = 304, 139, 272, 348
        draw.rounded_rectangle([x * S, y * S, (x + w) * S, (y + h) * S], radius=20 * S, fill=255)
        base.paste(overlay, (0, 0), mask)
    return base


def down(image):
    return image.resize((W, H), Image.Resampling.LANCZOS)


def main():
    idle = down(base_panel(False, (358, 420)))
    moving1 = down(base_panel(False, (494, 328)))
    moving2 = down(base_panel(False, (624, 238)))
    arrived = down(base_panel(True, (736, 178)))
    opened = down(compose(base_panel(True, (736, 178)), card()))

    frames = [idle, moving1, moving2, arrived, opened]
    durations = [900, 85, 85, 280, 2300]
    palette = opened.quantize(colors=128, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    indexed = [frame.quantize(palette=palette, dither=Image.Dither.NONE) for frame in frames]
    gif = OUT / "usage-hover.gif"
    indexed[0].save(
        gif, save_all=True, append_images=indexed[1:], duration=durations, loop=0,
        disposal=2, optimize=False,
    )
    poster = OUT / "usage-hover.png"
    opened.save(poster, optimize=True)
    print(f"{gif.relative_to(ROOT)}: {gif.stat().st_size} bytes, {W}x{H}, {len(frames)} frames")
    print(f"{poster.relative_to(ROOT)}: {poster.stat().st_size} bytes, {W}x{H}")


if __name__ == "__main__":
    main()
