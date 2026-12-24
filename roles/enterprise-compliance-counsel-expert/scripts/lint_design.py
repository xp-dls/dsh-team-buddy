#!/usr/bin/env python3
"""法律合规报告共享设计系统 · 产物 lint。

检查 HTML 产物是否合规：
  - token 外硬编码十六进制色值
  - 禁用字体 Inter / Roboto / Arial / Space Grotesk
  - 字重 600/700（仅允许 400/500）
  - 纯黑 #000 / #000000
  - 缺 prefers-color-scheme: dark 兜底（独立报告类）
  - 嵌套卡片深度 > 1（卡片内再套卡片）

用法： python3 lint_design.py <file.html> [<file2.html> ...]
退出码：0 全绿；1 有违规。
"""
from __future__ import annotations

import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _find_tokens_json() -> Path | None:
    """优先查找同目录或角色包目录下的 tokens.json（可选）。"""
    for cand in (
        ROOT / "tokens.json",
        ROOT.parent / "assets" / "tokens.json",
    ):
        if cand.exists():
            return cand
    return None


TOKENS_JSON = _find_tokens_json()
TOKENS_CSS = ROOT.parent / "assets" / "legal-report-tokens.css"

FORBIDDEN_FONTS = ["Inter", "Roboto", "Arial", "Space Grotesk"]
HEX_RE = re.compile(r"#[0-9a-fA-F]{3,8}\b")
WEIGHT_RE = re.compile(r"font-weight\s*:\s*(\d+)")
PURE_BLACK = re.compile(r"#[0]{3,6}\b", re.I)
DARK_MEDIA = re.compile(r"prefers-color-scheme\s*:\s*dark")
CARD_CLASS_RE = re.compile(r"(card|kpi|conclusion|box|content|panel|callout|notice)", re.I)
HAS_BG = re.compile(r"background", re.I)
HAS_BORDER = re.compile(r"border(?!-?radius)", re.I)  # border-radius 不算边框（避免温度条进度条误报）


def norm_hex(val: str) -> str:
    """归一化为 6 位小写（#fff → #ffffff）。"""
    h = val.lstrip("#").lower()
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return h


def load() -> dict:
    """加载色板 token：优先读取同目录 tokens.json，否则读取同目录 legal_report_tokens.py 与 assets/legal-report-tokens.css。"""
    if TOKENS_JSON is not None and TOKENS_JSON.exists():
        return json.loads(TOKENS_JSON.read_text(encoding="utf-8"))

    colors: dict[str, str] = {}
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    try:
        import legal_report_tokens as token_mod  # noqa: E402

        for key, val in getattr(token_mod, "HEX", {}).items():
            if isinstance(val, str) and val.startswith("#"):
                colors[key] = val
    except Exception:
        pass

    if TOKENS_CSS.exists():
        css_text = TOKENS_CSS.read_text(encoding="utf-8", errors="replace")
        for idx, match in enumerate(HEX_RE.finditer(css_text)):
            colors[f"css_{idx}"] = match.group(0)

    return {"color": colors}


def allowed_hex_set(t: dict) -> set:
    out = set()

    def walk(n):
        if isinstance(n, dict):
            for key in ("l", "d", "print"):
                v = n.get(key)
                if isinstance(v, str) and v.startswith("#"):
                    out.add(norm_hex(v))
            for v in n.values():
                walk(v)
        elif isinstance(n, list):
            for v in n:
                walk(v)
        elif isinstance(n, str) and n.startswith("#"):
            out.add(norm_hex(n))

    walk(t.get("color", {}))
    return out


class NestChecker(HTMLParser):
    """检测卡片内嵌套卡片（深度>1）。"""

    def __init__(self):
        super().__init__()
        self.stack = []  # (tag, is_card)
        self.violations = []

    def handle_starttag(self, tag, attrs):
        if tag != "div":
            self.stack.append((tag, False))
            return
        d = dict(attrs)
        style = d.get("style", "")
        cls = d.get("class", "")
        is_card = bool(
            CARD_CLASS_RE.search(cls)
            or (HAS_BG.search(style) and HAS_BORDER.search(style))
        )
        depth = sum(1 for _, c in self.stack if c)
        if is_card and depth >= 1:
            line, _ = self.getpos()
            self.violations.append(
                f"L{line}: 嵌套卡片深度>1（div class={cls!r} 套在卡片内）"
            )
        self.stack.append((tag, is_card))

    def handle_endtag(self, tag):
        if self.stack and self.stack[-1][0] == tag:
            self.stack.pop()


def lint_file(path: Path, allowed: set) -> list:
    text = path.read_text(encoding="utf-8", errors="replace")
    v = []
    fn = str(path)

    # token 外硬编码 hex
    for m in HEX_RE.finditer(text):
        val = m.group(0)
        if norm_hex(val) not in allowed:
            line = text[: m.start()].count("\n") + 1
            v.append(f"{fn}:L{line}: token 外硬编码色值 {val}")

    # 禁用字体
    for f in FORBIDDEN_FONTS:
        for m in re.finditer(re.escape(f), text):
            line = text[: m.start()].count("\n") + 1
            v.append(f"{fn}:L{line}: 禁用字体 {f}")

    # 字重 600/700
    for m in WEIGHT_RE.finditer(text):
        w = int(m.group(1))
        if w not in (400, 500):
            line = text[: m.start()].count("\n") + 1
            v.append(f"{fn}:L{line}: 字重 {w}（仅允许 400/500）")

    # 纯黑
    for m in PURE_BLACK.finditer(text):
        line = text[: m.start()].count("\n") + 1
        v.append(f"{fn}:L{line}: 纯黑 {m.group(0)}（禁用，用 --color-text-primary）")

    # 缺 dark 兜底（仅当文件含 <style> 且像独立报告）
    if "<style" in text and ":root" in text and not DARK_MEDIA.search(text):
        v.append(f"{fn}: 缺 prefers-color-scheme: dark 兜底")

    # 嵌套卡片
    nc = NestChecker()
    try:
        nc.feed(text)
    except Exception:
        pass
    v.extend(nc.violations)
    return v


def main():
    args = sys.argv[1:]
    if not args:
        print("用法: python3 lint_design.py <file.html> [...]")
        sys.exit(2)
    t = load()
    allowed = allowed_hex_set(t)
    all_v = []
    for a in args:
        p = Path(a)
        if p.is_dir():
            for hp in p.rglob("*.html"):
                all_v.extend(lint_file(hp, allowed))
        elif p.exists():
            all_v.extend(lint_file(p, allowed))
        else:
            print(f"! 不存在: {a}")
    if all_v:
        print(f"✗ 发现 {len(all_v)} 处违规：")
        for line in all_v:
            print("  " + line)
        sys.exit(1)
    print(f"✓ {len(args)} 个文件全绿")
    sys.exit(0)


if __name__ == "__main__":
    main()
