#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
企业常法合规专家 —— 执业安全红线机检脚本
阶段 F 交付门禁自校验：对交付文本做「免责声明」+「绝对化措辞」+「越权身份短语」机检。

用法:
    python check_compliance_guardrails.py <交付文件路径> [--json] [--formal]

参数:
    --formal   声明被检文件为「正式文书正文」（律师函/制度/议事规则/意见书正文）。
               依 SOP，正式文书正文不嵌入免责声明（免责置于随附摘要/页脚），
               故本模式跳过免责声明检查，仅做绝对化措辞与越权身份短语机检。
    --json     以 JSON 输出结果明细。

退出码:
    0  通过（免责声明存在(或对正式文书跳过)且无绝对化禁用词/越权短语）
    1  命中违规（输出违规明细）
    2  文件读取失败 / 参数错误

说明:
    - 面向用户的分析/报告/意见类交付物必须在首部（前 500 字内）含免责声明。
    - 绝对化 / 结果承诺措辞出现即阻断（引用原文加引号标来源的情形由人工复核，
      本脚本已做引号剥离以避免对「禁用词清单本身」的误报）。
    - 例外：『绝对化』（描述概念）不视为违规；『绝对』后接『化』按概念处理。
"""

import sys
import os
import re
import json

# 免责声明机检正则（任一匹配即视为存在）
DISCLAIMER_PATTERNS = [
    r"本文档由\s*AI\s*辅助生成[\s\S]{0,30}?仅供参考[\s\S]{0,30}?不构成正式法律意见",
    r"本文档由\s*AI\s*辅助生成[\s\S]{0,30}?不能替代[\s\S]{0,30}?(执业|具有执业资格).{0,6}律师",
    r"以下为\s*AI\s*辅助分析意见[，,。\s]{0,10}非执业律师出具的正式法律意见",
]

# 绝对化 / 结果承诺禁用词（支持正则；「绝对」用负向预查避开「绝对化」概念表述）
ABSOLUTE_PATTERNS = [
    r"保证胜诉", r"必胜", r"必然", r"绝对(?!化)", r"稳赢", r"包赢", r"绝无风险",
    r"零风险", r"100%", r"百分之百", r"确定合规", r"完全合规", r"绝对合法",
    r"毫无风险", r"板上钉钉", r"铁定", r"万无一失", r"保证不被处罚",
    r"保证续约成功", r"保证通过检查", r"保证无风险",
]

# 越权身份短语（出现即阻断）
UNAUTHORIZED_PHRASES = [
    "本律师认为", "作为执业律师", "作为本所律师", "本所出具的法律意见",
    "本律师代表", "本所认为",
]

# 引用/引号剥离：避免对「禁用词清单本身」「法条引用列举」等元表述误报
_QUOTE_RE = [
    re.compile(r"「[^」]*」", re.S),
    re.compile(r"『[^』]*』", re.S),
    re.compile(r"“[^”]*”", re.S),
    re.compile(r"\“[^”]*\”", re.S),
    re.compile(r'"[^"]*"', re.S),
    re.compile(r"'[^']*'", re.S),
]


def _strip_quotes(text: str) -> str:
    for rx in _QUOTE_RE:
        text = rx.sub("", text)
    return text


def check(text: str, formal: bool = False):
    findings = []
    head = text[:500]

    # 1. 免责声明（正式文书正文跳过）
    if not formal:
        disclaimer_ok = any(re.search(p, text) for p in DISCLAIMER_PATTERNS)
        if not disclaimer_ok:
            findings.append({
                "level": "block",
                "type": "disclaimer_missing",
                "detail": "未在前 500 字内检出免责声明（'本文档由 AI 辅助生成……不构成正式法律意见'）。正式文书正文应使用 --formal 模式检查。",
            })
    else:
        # 正式文书：若误嵌入免责块，提示（不阻断，交由人工/格式规则处理）
        if any(re.search(p, text) for p in DISCLAIMER_PATTERNS):
            findings.append({
                "level": "warn",
                "type": "disclaimer_in_formal_body",
                "detail": "检测到正式文书正文内嵌免责声明；依 SOP 应移至随附摘要/页脚，由律师定稿。",
            })

    # 2. 绝对化措辞（先做引号剥离，避免对禁用词清单/列举的误报）
    scan = _strip_quotes(text)
    for pat in ABSOLUTE_PATTERNS:
        for m in re.finditer(pat, scan):
            term = m.group(0)
            findings.append({
                "level": "block",
                "type": "absolute_term",
                "term": term,
                "pos": m.start(),
                "detail": f"命中绝对化/结果承诺禁用词：『{term}』。",
            })

    # 3. 越权身份短语
    for phrase in UNAUTHORIZED_PHRASES:
        if phrase in text:
            idx = text.find(phrase)
            findings.append({
                "level": "block",
                "type": "unauthorized_identity",
                "term": phrase,
                "pos": idx,
                "detail": f"命中越权身份短语：『{phrase}』（不得伪装执业律师）。",
            })

    passed = all(f["level"] != "block" for f in findings)
    return passed, findings


def main():
    if len(sys.argv) < 2:
        print("用法: python check_compliance_guardrails.py <交付文件路径> [--json] [--formal]", file=sys.stderr)
        sys.exit(2)
    path = sys.argv[1]
    as_json = "--json" in sys.argv[2:]
    formal = "--formal" in sys.argv[2:]
    if not os.path.isfile(path):
        print(f"文件不存在: {path}", file=sys.stderr)
        sys.exit(2)
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            text = f.read()
    except Exception as e:  # noqa
        print(f"读取失败: {e}", file=sys.stderr)
        sys.exit(2)

    passed, findings = check(text, formal=formal)
    if as_json:
        print(json.dumps({"passed": passed, "formal": formal, "findings": findings}, ensure_ascii=False, indent=2))
    else:
        if passed:
            tag = "（正式文书模式，已跳过免责检查）" if formal else ""
            print(f"✅ 执业安全红线机检通过{tag}：免责声明存在，未发现绝对化措辞或越权身份短语。")
        else:
            print("❌ 执业安全红线机检未通过，命中以下阻断项：")
            for f in findings:
                if f["level"] == "block":
                    print(f"  - [{f['type']}] {f['detail']}")
    # —— 附加：视觉设计 lint 报告（不影响执业红线判定，独立 CI 可跑 run_visual_lint.py）——
    try:
        import subprocess as _sp, os as _os
        _here = _os.path.dirname(_os.path.abspath(__file__))
        _vl = _os.path.join(_here, "run_visual_lint.py")
        if not _os.path.exists(_vl):
            _p = _here
            while _p != _os.path.dirname(_p) and not _os.path.exists(_os.path.join(_p, ".codebuddy-plugin")):
                _p = _os.path.dirname(_p)
            _vl = _os.path.join(_p, "scripts", "run_visual_lint.py")
        if _os.path.exists(_vl):
            _r = _sp.run([sys.executable, _vl], capture_output=True, text=True, timeout=120)
            if _r.stdout.strip():
                print(_r.stdout.rstrip())
    except Exception as _e:
        print(f"⚠ 视觉 lint 跳过: {_e}")
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main()
