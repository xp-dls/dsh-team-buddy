#!/usr/bin/env python3
"""Richee 视觉设计守门 · 插件级 HTML 产物 lint。

扫描本插件所有 HTML 产物，调用 lint_design 检查视觉规范合规性。
可独立运行（CI/本地），也可被 guardrail 脚本调用。

用法： python3 scripts/run_visual_lint.py
退出码：0 全绿；1 有违规。
"""
from __future__ import annotations

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import lint_design as L  # noqa: E402


def find_plugin_root() -> Path:
    p = HERE
    while p.parent != p:
        if (p / ".codebuddy-plugin").exists():
            return p
        p = p.parent
    return HERE.parent


def main() -> int:
    root = find_plugin_root()
    # legacy 目录：历史模板待技能级重写时降级为警告；现已全部收敛，留空列表备用
    LEGACY_MARKERS = []
    # 扫描所有 HTML，排除测试夹具与 shared-design-system
    all_htmls = [
        p for p in root.rglob("*.html")
        if "tests/fixtures" not in str(p)
        and "shared-design-system" not in str(p)
        and "test" not in p.name.lower()
    ]
    htmls, legacy = [], []
    for p in all_htmls:
        (legacy if any(m in str(p) for m in LEGACY_MARKERS) else htmls).append(p)
    if not htmls and not legacy:
        print(f"✓ {root.name}: 无 HTML 产物可检查")
        return 0
    allowed = L.allowed_hex_set(L.load())
    all_v = []
    for hp in htmls:
        all_v.extend(L.lint_file(hp, allowed))
    # legacy 单独检查，仅警告
    legacy_v = []
    for hp in legacy:
        legacy_v.extend(L.lint_file(hp, allowed))
    if all_v:
        print(f"✗ {root.name}: {len(htmls)} 个 HTML 中发现 {len(all_v)} 处视觉违规：")
        for line in all_v:
            print("  " + line)
        if legacy_v:
            print(f"⚠ 另有 {len(legacy)} 个 legacy HTML（待技能级重写）含 {len(legacy_v)} 处警告（不计退出码）")
        return 1
    msg = f"✓ {root.name}: {len(htmls)} 个 HTML 全绿"
    if legacy_v:
        msg += f"；⚠ {len(legacy)} 个 legacy HTML（待重写）含 {len(legacy_v)} 处警告（不计退出码）"
    print(msg)
    return 0


if __name__ == "__main__":
    sys.exit(main())
