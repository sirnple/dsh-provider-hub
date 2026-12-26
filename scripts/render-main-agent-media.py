"""Render the privacy-safe main-agent illustration used by the user guide.

Demonstrates using Antigravity (agy / Google AI Plan) and Grok Build directly
as the main Agent inside DeepSeek Harness, matching the visual grammar of
scripts/render-guide-media.py (920x580, 2x supersampled, synthetic data only).

Run with a Python environment that includes Pillow 12+:
    python scripts/render-main-agent-media.py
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
SURFACE = "#FFFFFF"
GROUP = "#F2F3F6"
GROUP_HOVER = "#EAEEF8"
INK = "#20242C"
MUTED = "#667085"
FAINT = "#98A2B3"
LINE = "#E7E9EF"
BLUE = "#526FF6"
BLUE_SOFT = "#EEF2FF"
PALE_BLUE = "#EAF0FF"
GREEN = "#22A06B"
GREEN_DARK = "#16825B"
PALE_GREEN = "#E6F6EE"
DARK_BADGE = "#181D27"
AMBER_BG = "#FEF6E7"
AMBER_INK = "#B4690E"

_fonts = {}


def font(size, bold=False):
    key = (size, bold)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(FONT_BOLD if bold else FONT_REGULAR, round(size * S))
    return _fonts[key]


class Pen:
    def __init__(self):
        self.image = Image.new("RGB", (W * S, H * S), BG)
        self.draw = ImageDraw.Draw(self.image)

    def rr(self, box, radius, fill=None, outline=None, width=1):
        x, y, r, b = box
        self.draw.rounded_rectangle(
            [x * S, y * S, r * S, b * S],
            radius=radius * S,
            fill=fill,
            outline=outline,
            width=max(1, round(width * S)),
        )

    def ellipse(self, cx, cy, rx, ry=None, fill=None, outline=None, width=1):
        ry = rx if ry is None else ry
        self.draw.ellipse(
            [(cx - rx) * S, (cy - ry) * S, (cx + rx) * S, (cy + ry) * S],
            fill=fill,
            outline=outline,
            width=max(1, round(width * S)),
        )

    def line(self, points, fill, width=1):
        self.draw.line(
            [(x * S, y * S) for x, y in points],
            fill=fill,
            width=max(1, round(width * S)),
            joint="curve",
        )

    def text(self, xy, text, size, fill=INK, bold=False, anchor="la"):
        self.draw.text((xy[0] * S, xy[1] * S), text, font=font(size, bold), fill=fill, anchor=anchor)

    def width(self, text, size, bold=False):
        return self.draw.textlength(text, font=font(size, bold)) / S


def pill(p, x, y, text, fill, ink, size=11, pad_x=10, height=24, bold=False, outline=None):
    w = p.width(text, size, bold=bold) + pad_x * 2
    p.rr((x, y, x + w, y + height), height / 2, fill=fill, outline=outline, width=1)
    p.text((x + pad_x, y + height / 2), text, size, ink, bold=bold, anchor="lm")
    return w


def pointer(p, x, y):
    points = [
        (x, y),
        (x, y + 17),
        (x + 4.3, y + 13),
        (x + 7.4, y + 19.4),
        (x + 10.4, y + 18),
        (x + 7.5, y + 11.8),
        (x + 13, y + 11.4),
    ]
    p.draw.polygon([(round(a * S), round(b * S)) for a, b in points], fill="#FFFFFF")
    scaled = [(a * S, b * S) for a, b in points]
    p.draw.line(scaled + [scaled[0]], fill=INK, width=round(1.35 * S), joint="curve")


def chevron_down(p, x, y, color=MUTED, up=False):
    dy = -2 if up else 2
    p.line([(x - 4, y - dy), (x, y + dy), (x + 4, y - dy)], color, 1.5)


def check_circle(p, cx, cy, color=GREEN, r=6.5):
    p.ellipse(cx, cy, r, fill=color)
    p.line([(cx - 3.1, cy), (cx - 0.7, cy + 2.4), (cx + 3.4, cy - 2.3)], "#FFFFFF", 1.6)


def agent_icon(p, kind, cx, cy):
    if kind == "agy":
        p.rr((cx - 9, cy - 9, cx + 9, cy + 9), 5, fill=BLUE)
        p.text((cx, cy - 0.5), "A", 11, "#FFFFFF", bold=True, anchor="mm")
    else:
        p.rr((cx - 9, cy - 9, cx + 9, cy + 9), 5, fill=DARK_BADGE)
        p.text((cx, cy - 0.5), "G", 11, "#FFFFFF", bold=True, anchor="mm")


def draw_left_column(p, active_step=1):
    pill(p, 32, 46, "AGENT 提供商 · 免反代直连", PALE_BLUE, BLUE, size=11, pad_x=11, height=26, bold=True)
    p.text((32, 86), "不让反代的 Agent", 26, INK, bold=True)
    p.text((32, 124), "原生接入 DSH", 26, INK, bold=True)
    p.rr((32, 174, 64, 177), 1.5, fill=BLUE)

    steps = [
        ("1", "免反代、不提令牌", "以 agy / Grok Build 为例"),
        ("2", "同会话切换模型", "保留上下文，支持交接会话"),
        ("3", "复用 DSH 工具与账本", "子代理委派与用量统一展示"),
    ]
    for i, (num, line1, line2) in enumerate(steps, start=1):
        y = 204 + (i - 1) * 74
        is_active = i == active_step
        circle_bg = BLUE if is_active else PALE_BLUE
        circle_fg = "#FFFFFF" if is_active else BLUE
        p.ellipse(44, y + 9, 11.5, fill=circle_bg)
        p.text((44, y + 8.5), num, 12, circle_fg, bold=True, anchor="mm")
        p.text((66, y - 3), line1, 14, INK, bold=is_active)
        p.text((66, y + 18), line2, 12, MUTED)

    # Compact feature footnote chip in left rail
    p.rr((32, 444, 272, 514), 12, fill=SURFACE, outline=LINE, width=1)
    p.text((46, 458), "模型提供商 + Agent 提供商", 12, INK, bold=True)
    p.text((46, 479), "必需依赖 @sirnple/dsh-acp-adapter", 10.5, BLUE)
    p.text((46, 496), "由 npm 装入，bundle patch 自动挂载", 11, MUTED)


def draw_workspace(p, mode="agy", menu_open=False, hover_target=None, selector_hover=False):
    # Main DSH conversation window container
    wx, wy, wr, wb = 298, 44, 898, 516
    p.rr((wx, wy, wr, wb), 17, fill=PANEL, outline=LINE, width=1)

    # Window top bar
    p.line([(wx, wy + 50), (wr, wy + 50)], LINE, 1)
    p.text((wx + 20, wy + 16), "重构自动压缩策略并执行回归", 15, INK, bold=True)
    p.text((wx + 20, wy + 36), "DeepSeek Harness · 主会话", 11, FAINT)

    # Top-right active ACP status badge
    if mode == "agy":
        badge_text = "Antigravity · agy ACP"
        badge_bg, badge_ink, dot_color = PALE_BLUE, BLUE, BLUE
    else:
        badge_text = "Grok Build · acp-grok"
        badge_bg, badge_ink, dot_color = PALE_GREEN, GREEN_DARK, GREEN

    bw = p.width(badge_text, 11, bold=True) + 30
    bx = wr - 18 - bw
    p.rr((bx, wy + 13, bx + bw, wy + 37), 12, fill=badge_bg)
    p.ellipse(bx + 12, wy + 25, 3.3, fill=dot_color)
    p.text((bx + 21, wy + 25), badge_text, 11, badge_ink, bold=True, anchor="lm")

    # Conversation content area
    cx = wx + 20
    cw = wr - wx - 40

    if mode == "agy":
        # User bubble (right-aligned)
        ub_text = "检查 compaction.js 百分比阈值投影，并委派子代理跑回归"
        ub_w = p.width(ub_text, 12.5) + 28
        ub_x = wr - 20 - ub_w
        p.rr((ub_x, wy + 68, wr - 20, wy + 104), 12, fill=BLUE_SOFT)
        p.text((ub_x + 14, wy + 86), ub_text, 12.5, INK, anchor="lm")

        # Antigravity main-agent response card
        p.rr((cx, wy + 118, cx + cw, wy + 286), 13, fill=SURFACE, outline=LINE, width=1)
        agent_icon(p, "agy", cx + 22, wy + 141)
        agy_title = "Google AI Plan · gemini-4-neon"
        p.text((cx + 39, wy + 141), agy_title, 13.5, INK, bold=True, anchor="lm")
        px1 = cx + 39 + p.width(agy_title, 13.5, bold=True) + 12
        w1 = pill(p, px1, wy + 130, "主 Agent", PALE_BLUE, BLUE, size=10.5, pad_x=8, height=22, bold=True)
        pill(p, px1 + w1 + 8, wy + 130, "dev@example.com", GROUP, MUTED, size=10.5, pad_x=8, height=22)

        # Native DSH MCP tool execution pills
        p.rr((cx + 14, wy + 164, cx + cw - 14, wy + 196), 8, fill=GROUP)
        check_circle(p, cx + 28, wy + 180, GREEN, 5.5)
        p.text((cx + 40, wy + 180), "DSH MCP · read (plugin/compaction.js)", 11.5, INK, anchor="lm")
        check_circle(p, cx + 318, wy + 180, GREEN, 5.5)
        p.text((cx + 330, wy + 180), "DSH MCP · subagent (回归验证)", 11.5, INK, anchor="lm")

        p.text((cx + 16, wy + 212), "已完成投影逻辑检查与 20 项外部压缩回归，全部退出码 0：", 12.5, INK)
        p.text((cx + 16, wy + 236), "• AGY_CLI_AUTO_COMPACT_OVERRIDE → 40%", 12, MUTED)
        p.text((cx + 16, wy + 258), "• GROK_AUTO_COMPACT_THRESHOLD_PERCENT → 40", 12, MUTED)

        # Context & usage ribbon
        p.rr((cx, wy + 300, cx + cw, wy + 336), 10, fill=GROUP)
        p.text((cx + 14, wy + 318), "DSH 工具桥已放行 mcp(dshteam_*/*)", 11.5, MUTED, anchor="lm")
        p.text((cx + cw - 14, wy + 318), "今日用量已归账 · 压缩阈值 40%", 11.5, GREEN_DARK, bold=True, anchor="rm")
    else:
        # Compact previous Antigravity turn summary
        p.rr((cx, wy + 64, cx + cw, wy + 112), 11, fill=GROUP)
        agent_icon(p, "agy", cx + 20, wy + 88)
        p.text((cx + 36, wy + 81), "Google AI Plan · gemini-4-neon", 12, INK, bold=True, anchor="lm")
        p.text((cx + 36, wy + 98), "已完成百分比阈值检查与 20/20 回归验证", 11, MUTED, anchor="lm")
        pill(p, cx + cw - 72, wy + 77, "已完成", PALE_GREEN, GREEN_DARK, size=10.5, pad_x=8, height=22, bold=True)

        # Session handoff divider banner
        p.line([(cx, wy + 134), (cx + 108, wy + 134)], LINE, 1)
        p.line([(cx + cw - 108, wy + 134), (cx + cw, wy + 134)], LINE, 1)
        hb_text = "已交接会话摘要 · 获准读取交接前历史轮次"
        hb_w = p.width(hb_text, 11, bold=True) + 22
        hb_x = cx + (cw - hb_w) / 2
        pill(p, hb_x, wy + 122, hb_text, PALE_BLUE, BLUE, size=11, pad_x=11, height=24, bold=True)

        # Grok Build continuing the conversation
        p.rr((cx, wy + 158, cx + cw, wy + 344), 13, fill=SURFACE, outline="#C7D7FE", width=1.4)
        agent_icon(p, "grok", cx + 22, wy + 182)
        grok_title = "Grok Build · grok-4.7"
        p.text((cx + 39, wy + 182), grok_title, 13.5, INK, bold=True, anchor="lm")
        px2 = cx + 39 + p.width(grok_title, 13.5, bold=True) + 12
        w2 = pill(p, px2, wy + 171, "主 Agent", PALE_GREEN, GREEN_DARK, size=10.5, pad_x=8, height=22, bold=True)
        pill(p, px2 + w2 + 8, wy + 171, "xai@example.com", GROUP, MUTED, size=10.5, pad_x=8, height=22)

        p.rr((cx + 14, wy + 205, cx + cw - 14, wy + 237), 8, fill=GROUP)
        check_circle(p, cx + 28, wy + 221, GREEN, 5.5)
        p.text((cx + 40, wy + 221), "DSH MCP · read_handoff_history", 11.5, INK, anchor="lm")
        check_circle(p, cx + 288, wy + 221, GREEN, 5.5)
        p.text((cx + 300, wy + 221), "DSH MCP · subagent (文档校对)", 11.5, INK, anchor="lm")

        p.text((cx + 16, wy + 255), "已接续原任务上下文，并经 DSH 成员树派发子任务：", 12.5, INK)
        p.text((cx + 16, wy + 279), "• 同会话可随时切换 grok-4.7-build-fast → grok-4.7", 12, MUTED)
        p.text((cx + 16, wy + 301), "• 审批超时断线后支持直接恢复 Goal，无需先发手动消息", 12, MUTED)
        p.text((cx + 16, wy + 324), "• 提示轮次与 Token 已记入 xai@example.com 本地账本", 11.5, GREEN_DARK, bold=True)

    # Bottom Composer Bar
    cb_x, cb_y, cb_r, cb_b = wx + 18, wb - 82, wr - 18, wb - 14
    p.rr((cb_x, cb_y, cb_r, cb_b), 14, fill=SURFACE, outline=LINE, width=1.2)
    p.text((cb_x + 14, cb_y + 10), "输入下一条指令，或随时切换主 Agent 模型…", 11.5, FAINT)

    # Model Selector Pill inside Composer
    ms_x, ms_y, ms_r, ms_b = cb_x + 10, cb_b - 34, cb_x + 264, cb_b - 8
    ms_bg = GROUP_HOVER if (selector_hover or menu_open) else GROUP
    ms_outline = BLUE if (selector_hover or menu_open) else LINE
    p.rr((ms_x, ms_y, ms_r, ms_b), 8, fill=ms_bg, outline=ms_outline, width=1.2)
    if mode == "agy":
        p.ellipse(ms_x + 13, (ms_y + ms_b) / 2, 3.6, fill=BLUE)
        p.text((ms_x + 23, (ms_y + ms_b) / 2), "Google AI Plan · gemini-4-neon", 11.5, INK, bold=True, anchor="lm")
    else:
        p.ellipse(ms_x + 13, (ms_y + ms_b) / 2, 3.6, fill=GREEN)
        p.text((ms_x + 23, (ms_y + ms_b) / 2), "Grok Build · grok-4.7", 11.5, INK, bold=True, anchor="lm")
    chevron_down(p, ms_r - 13, (ms_y + ms_b) / 2, BLUE if menu_open else MUTED, up=menu_open)

    # Right side controls inside Composer
    p.text((cb_r - 52, (ms_y + ms_b) / 2), "自动压缩 40%", 11, MUTED, anchor="rm")
    p.ellipse(cb_r - 22, (ms_y + ms_b) / 2, 13, fill=BLUE)
    p.line([(cb_r - 22, (ms_y + ms_b) / 2 + 4.5), (cb_r - 22, (ms_y + ms_b) / 2 - 4.5)], "#FFFFFF", 1.8)
    p.line([(cb_r - 26, (ms_y + ms_b) / 2 - 1), (cb_r - 22, (ms_y + ms_b) / 2 - 5), (cb_r - 18, (ms_y + ms_b) / 2 - 1)], "#FFFFFF", 1.8)

    # Open Model Picker Popover (positioned cleanly above composer with 12px gap)
    if menu_open:
        mx, my, mw, mh = cb_x + 8, wy + 106, 424, 276
        # Soft layered shadow matching render-guide-media.py
        p.rr((mx - 2, my + 3, mx + mw + 2, my + mh + 5), 16, fill="#E3E7EF")
        p.rr((mx - 1, my + 2, mx + mw + 1, my + mh + 3), 16, fill="#EBEEF4")
        p.rr((mx, my, mx + mw, my + mh), 15, fill=SURFACE, outline="#D7DCE7", width=1.2)

        p.text((mx + 16, my + 14), "切换主会话模型 / ACP 主 Agent", 12.5, INK, bold=True)
        b_tag = "自动挂载适配器"
        b_tag_w = p.width(b_tag, 10, bold=True) + 16
        pill(p, mx + mw - 14 - b_tag_w, my + 11, b_tag, PALE_BLUE, BLUE, size=10, pad_x=8, height=20, bold=True)
        p.line([(mx + 14, my + 40), (mx + mw - 14, my + 40)], LINE, 1)

        # Group 1: Google AI Plan (agy)
        g1y = my + 50
        agent_icon(p, "agy", mx + 24, g1y + 10)
        p.text((mx + 40, g1y + 10), "Google AI Plan · dev@example.com", 12, INK, bold=True, anchor="lm")
        t1_w = p.width("agy ACP", 10, bold=True) + 16
        pill(p, mx + mw - 14 - t1_w, g1y, "agy ACP", PALE_BLUE, BLUE, size=10, pad_x=8, height=20, bold=True)

        # Model row 1a: gemini-4-neon (active)
        r1a_y = g1y + 26
        p.rr((mx + 12, r1a_y, mx + mw - 12, r1a_y + 31), 8, fill="#F4F6FB")
        p.text((mx + 24, r1a_y + 15.5), "gemini-4-neon", 12.5, INK, bold=True, anchor="lm")
        check_circle(p, mx + mw - 56, r1a_y + 15.5, GREEN, 5.5)
        p.text((mx + mw - 20, r1a_y + 15.5), "当前", 11, GREEN_DARK, bold=True, anchor="rm")

        # Model row 1b: gemini-4-carbon
        r1b_y = r1a_y + 35
        if hover_target == "carbon":
            p.rr((mx + 12, r1b_y, mx + mw - 12, r1b_y + 31), 8, fill=GROUP_HOVER)
        p.text((mx + 24, r1b_y + 15.5), "gemini-4-carbon", 12.5, INK, anchor="lm")
        p.text((mx + mw - 20, r1b_y + 15.5), "同会话切换", 11, MUTED, anchor="rm")

        # Divider between groups
        div_y = r1b_y + 40
        p.line([(mx + 14, div_y), (mx + mw - 14, div_y)], LINE, 1)

        # Group 2: Grok Build
        g2y = div_y + 10
        agent_icon(p, "grok", mx + 24, g2y + 10)
        p.text((mx + 40, g2y + 10), "Grok Build · xai@example.com（当前）", 12, INK, bold=True, anchor="lm")
        t2_w = p.width("acp-grok", 10, bold=True) + 16
        pill(p, mx + mw - 14 - t2_w, g2y, "acp-grok", GROUP, INK, size=10, pad_x=8, height=20, bold=True)

        # Model row 2a: grok-4.7-build-fast
        r2a_y = g2y + 26
        p.text((mx + 24, r2a_y + 15.5), "grok-4.7-build-fast", 12.5, INK, anchor="lm")
        p.text((mx + mw - 20, r2a_y + 15.5), "同会话切换", 11, MUTED, anchor="rm")

        # Model row 2b: grok-4.7
        r2b_y = r2a_y + 35
        if hover_target == "grok":
            p.rr((mx + 12, r2b_y, mx + mw - 12, r2b_y + 32), 8, fill=GROUP_HOVER, outline="#C7D7FE", width=1)
        p.text((mx + 24, r2b_y + 16), "grok-4.7", 12.5, INK, bold=(hover_target == "grok"), anchor="lm")
        if hover_target == "grok":
            hb_lbl = "交接会话 →"
            hb_pw = p.width(hb_lbl, 10.5, bold=True) + 18
            pill(p, mx + mw - 20 - hb_pw, r2b_y + 5, hb_lbl, BLUE, "#FFFFFF", size=10.5, pad_x=9, height=22, bold=True)
        else:
            p.text((mx + mw - 20, r2b_y + 16), "支持交接会话", 11, MUTED, anchor="rm")


def render_frame(mode="agy", menu_open=False, hover_target=None, selector_hover=False, pointer_pos=None, active_step=1):
    p = Pen()
    draw_left_column(p, active_step=active_step)
    draw_workspace(
        p,
        mode=mode,
        menu_open=menu_open,
        hover_target=hover_target,
        selector_hover=selector_hover,
    )
    p.text((W / 2, 553), "界面示意 · 账号、模型交互与数字均为虚构示例，不含真实账户数据", 12, MUTED, anchor="mm")
    if pointer_pos is not None:
        pointer(p, *pointer_pos)
    return p.image.resize((W, H), Image.Resampling.LANCZOS)


def main():
    f_idle = render_frame(mode="agy", menu_open=False, pointer_pos=(690, 340), active_step=1)
    f_move1 = render_frame(mode="agy", menu_open=False, pointer_pos=(565, 412), active_step=1)
    f_hover_btn = render_frame(mode="agy", menu_open=False, selector_hover=True, pointer_pos=(445, 480), active_step=1)
    f_menu_open = render_frame(mode="agy", menu_open=True, hover_target=None, pointer_pos=(445, 480), active_step=2)
    f_move_menu = render_frame(mode="agy", menu_open=True, hover_target="carbon", pointer_pos=(480, 272), active_step=2)
    f_hover_grok = render_frame(mode="agy", menu_open=True, hover_target="grok", pointer_pos=(510, 398), active_step=2)
    f_grok_active = render_frame(mode="grok", menu_open=False, pointer_pos=(510, 398), active_step=3)
    f_grok_rest = render_frame(mode="grok", menu_open=False, pointer_pos=(690, 340), active_step=3)

    frames = [
        f_idle,
        f_move1,
        f_hover_btn,
        f_menu_open,
        f_move_menu,
        f_hover_grok,
        f_grok_active,
        f_grok_rest,
    ]
    durations = [1500, 110, 320, 950, 520, 1900, 260, 2200]

    # Build a shared palette from a composite containing both agy menu & grok active states
    # so every color stays clean without palette shifting.
    swatch = Image.new("RGB", (W, H * 2), BG)
    swatch.paste(f_hover_grok, (0, 0))
    swatch.paste(f_grok_rest, (0, H))
    palette = swatch.quantize(colors=160, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    indexed = [frame.quantize(palette=palette, dither=Image.Dither.NONE) for frame in frames]

    gif = OUT / "main-agent.gif"
    indexed[0].save(
        gif,
        save_all=True,
        append_images=indexed[1:],
        duration=durations,
        loop=0,
        disposal=2,
        optimize=False,
    )
    poster = OUT / "main-agent.png"
    f_hover_grok.save(poster, optimize=True)

    # Also save two extra preview frames to .release for visual QA
    qa_dir = ROOT / ".release" / "qa-frames"
    qa_dir.mkdir(parents=True, exist_ok=True)
    f_idle.save(qa_dir / "main-agent-f1-agy.png", optimize=True)
    f_hover_grok.save(qa_dir / "main-agent-f6-menu.png", optimize=True)
    f_grok_rest.save(qa_dir / "main-agent-f8-grok.png", optimize=True)

    print(f"{gif.relative_to(ROOT)}: {gif.stat().st_size} bytes, {W}x{H}, {len(frames)} frames")
    print(f"{poster.relative_to(ROOT)}: {poster.stat().st_size} bytes, {W}x{H}")


if __name__ == "__main__":
    main()
