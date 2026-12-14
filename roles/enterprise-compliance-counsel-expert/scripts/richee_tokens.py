"""Richee 共享设计系统 · tokens.py（自动生成，请勿手改）。
source: tokens.json | hash: 4ebcd134397aa1c1
提供 hex 字符串与 (r,g,b) 元组；打印格式（docx/pdf/ppt）仅用浅色。
用法： from richee_tokens import HEX, RGB, to_rgbcolor
"""
from __future__ import annotations

HASH = '4ebcd134397aa1c1'

HEX = {
    '--color-accent': '#029856',
    '--color-accent-bg': '#ecfdf3',
    '--color-accent-light': '#6ee7a8',
    '--color-bg-alt': '#fafafa',
    '--color-bg-primary': '#ffffff',
    '--color-bg-secondary': '#f7f7f7',
    '--color-bg-secondaryHover': '#f2f2f2',
    '--color-bg-tag': '#f2f2f2',
    '--color-bg-tagHover': '#ebebeb',
    '--color-chart-1': '#3E74CA',
    '--color-chart-2': '#3AB7A8',
    '--color-chart-3': '#36D4D9',
    '--color-chart-4': '#185293',
    '--color-chart-5': '#62AAF9',
    '--color-chart-6': '#EBAC64',
    '--color-neutral-0': '#ffffff',
    '--color-neutral-100': '#f2f2f2',
    '--color-neutral-150': '#ebebeb',
    '--color-neutral-200': '#fafafa',
    '--color-neutral-50': '#f7f7f7',
    '--color-notification-danger-bg': '#FCEBEB',
    '--color-notification-danger-fg': '#D54941',
    '--color-notification-info-bg': '#E6F1FB',
    '--color-notification-info-fg': '#185FA5',
    '--color-notification-neutral-bg': '#F7F7F7',
    '--color-risk-good-bg': '#EAF3DE',
    '--color-risk-good-fg': '#2BA471',
    '--color-risk-high-bg': '#FCEBEB',
    '--color-risk-high-fg': '#D54941',
    '--color-risk-warn-bg': '#FAEEDA',
    '--color-risk-warn-fg': '#E37318',
    '--color-status-danger-bg': '#FCEBEB',
    '--color-status-danger-fg': '#D54941',
    '--color-status-info-bg': '#E6F1FB',
    '--color-status-info-fg': '#185FA5',
    '--color-status-success-bg': '#EAF3DE',
    '--color-status-success-fg': '#2BA471',
    '--color-status-warning-bg': '#FAEEDA',
    '--color-status-warning-fg': '#E37318',
    '--color-text-primary-print': '#1A1A1A',
    '--color-text-secondary-print': '#3A3A3A',
    '--color-text-tertiary-print': '#6B6B6B',
}

RGB = {
    '--color-accent': (2, 152, 86),
    '--color-accent-bg': (236, 253, 243),
    '--color-accent-light': (110, 231, 168),
    '--color-bg-alt': (250, 250, 250),
    '--color-bg-primary': (255, 255, 255),
    '--color-bg-secondary': (247, 247, 247),
    '--color-bg-secondaryHover': (242, 242, 242),
    '--color-bg-tag': (242, 242, 242),
    '--color-bg-tagHover': (235, 235, 235),
    '--color-chart-1': (62, 116, 202),
    '--color-chart-2': (58, 183, 168),
    '--color-chart-3': (54, 212, 217),
    '--color-chart-4': (24, 82, 147),
    '--color-chart-5': (98, 170, 249),
    '--color-chart-6': (235, 172, 100),
    '--color-neutral-0': (255, 255, 255),
    '--color-neutral-100': (242, 242, 242),
    '--color-neutral-150': (235, 235, 235),
    '--color-neutral-200': (250, 250, 250),
    '--color-neutral-50': (247, 247, 247),
    '--color-notification-danger-bg': (252, 235, 235),
    '--color-notification-danger-fg': (213, 73, 65),
    '--color-notification-info-bg': (230, 241, 251),
    '--color-notification-info-fg': (24, 95, 165),
    '--color-notification-neutral-bg': (247, 247, 247),
    '--color-risk-good-bg': (234, 243, 222),
    '--color-risk-good-fg': (43, 164, 113),
    '--color-risk-high-bg': (252, 235, 235),
    '--color-risk-high-fg': (213, 73, 65),
    '--color-risk-warn-bg': (250, 238, 218),
    '--color-risk-warn-fg': (227, 115, 24),
    '--color-status-danger-bg': (252, 235, 235),
    '--color-status-danger-fg': (213, 73, 65),
    '--color-status-info-bg': (230, 241, 251),
    '--color-status-info-fg': (24, 95, 165),
    '--color-status-success-bg': (234, 243, 222),
    '--color-status-success-fg': (43, 164, 113),
    '--color-status-warning-bg': (250, 238, 218),
    '--color-status-warning-fg': (227, 115, 24),
    '--color-text-primary-print': (26, 26, 26),
    '--color-text-secondary-print': (58, 58, 58),
    '--color-text-tertiary-print': (107, 107, 107),
}

FONT_SANS = "-apple-system, 'PingFang SC', 'Segoe UI', system-ui, sans-serif"
FONT_MONO = "'SF Mono', 'Menlo', 'Consolas', monospace"
WEIGHT = {'regular': 400, 'medium': 500}
RADIUS = {'sm': 6, 'md': 8, 'lg': 12, 'xl': 16, 'full': 9999}

def to_rgbcolor(name: str):
    """惰性构造 python-docx RGBColor（不硬依赖 docx）。"""
    try:
        from docx.shared import RGBColor
    except Exception:
        return RGB.get(name)
    r, g, b = RGB[name]
    return RGBColor(r, g, b)
