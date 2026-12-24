#!/usr/bin/env python3
"""
pptx_inspector.py

跨平台 PPTX 结构化解析工具（基于 python-pptx）。
提取每页的 1-based 页码、版式名称、形状索引与坐标、文本内容、表格数据、图表数据与讲者备注，
输出人类可读的 Markdown 和/或机器可读的 JSON，支持理解、模板复用与精准改稿前自检。

用法：
    python3 pptx_inspector.py <file.pptx>
    python3 pptx_inspector.py <file.pptx> --out slides.md
    python3 pptx_inspector.py <file.pptx> --json slides.json
    python3 pptx_inspector.py <file.pptx> --pages 1,3-5
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

try:
    from pptx import Presentation
except ImportError:
    print(
        "ERROR: python-pptx is not installed. Install it with: pip install python-pptx",
        file=sys.stderr,
    )
    sys.exit(2)

EMU_PER_PT = 12700.0


def emu_to_pt(val: int | None) -> float | None:
    if val is None:
        return None
    return round(val / EMU_PER_PT, 1)


def parse_page_filter(spec: str | None, total: int) -> set[int]:
    if not spec:
        return set(range(1, total + 1))
    pages: set[int] = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start_s, end_s = part.split("-", 1)
            start, end = int(start_s), int(end_s)
            pages.update(range(max(1, start), min(total, end) + 1))
        else:
            p = int(part)
            if 1 <= p <= total:
                pages.add(p)
    return pages


def extract_chart(shape: Any) -> dict[str, Any]:
    chart = shape.chart
    info: dict[str, Any] = {
        "chart_type": str(chart.chart_type),
        "title": chart.chart_title.text_frame.text.strip() if chart.has_title else "",
        "series": [],
    }
    try:
        for plot in chart.plots:
            categories = []
            try:
                categories = [str(c) for c in plot.categories]
            except Exception:
                categories = []
            if categories:
                info["categories"] = categories
            for ser in plot.series:
                vals = []
                try:
                    vals = [v for v in ser.values]
                except Exception:
                    vals = []
                info["series"].append({"name": str(ser.name or ""), "values": vals})
    except Exception as exc:
        info["error"] = str(exc)
    return info


def extract_table(shape: Any) -> list[list[str]]:
    rows: list[list[str]] = []
    for row in shape.table.rows:
        rows.append([cell.text.strip().replace("\n", " / ") for cell in row.cells])
    return rows


def inspect_pptx(path: Path, page_filter: str | None = None) -> dict[str, Any]:
    prs = Presentation(str(path))
    slide_w = emu_to_pt(prs.slide_width)
    slide_h = emu_to_pt(prs.slide_height)
    total = len(prs.slides)
    selected = parse_page_filter(page_filter, total)

    layouts = [layout.name for layout in prs.slide_layouts]
    slides_data: list[dict[str, Any]] = []

    for idx, slide in enumerate(prs.slides, start=1):
        if idx not in selected:
            continue
        title_text = ""
        if slide.shapes.title is not None and slide.shapes.title.has_text_frame:
            title_text = slide.shapes.title.text_frame.text.strip()

        notes_text = ""
        try:
            if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
                notes_text = slide.notes_slide.notes_text_frame.text.strip()
        except Exception:
            notes_text = ""

        shapes_out: list[dict[str, Any]] = []
        overflow_warnings: list[str] = []

        for s_idx, shape in enumerate(slide.shapes):
            left = emu_to_pt(shape.left)
            top = emu_to_pt(shape.top)
            width = emu_to_pt(shape.width)
            height = emu_to_pt(shape.height)

            if (
                slide_w is not None
                and slide_h is not None
                and left is not None
                and top is not None
                and width is not None
                and height is not None
            ):
                if left < -5 or top < -5 or (left + width) > (slide_w + 5) or (top + height) > (slide_h + 5):
                    overflow_warnings.append(
                        f"shape[{s_idx}] ({shape.name}) extends outside slide bounds: "
                        f"x={left}, y={top}, w={width}, h={height}"
                    )

            entry: dict[str, Any] = {
                "shape_index": s_idx,
                "name": shape.name,
                "shape_type": str(shape.shape_type),
                "bbox_pt": {"left": left, "top": top, "width": width, "height": height},
            }

            if shape.has_text_frame:
                paragraphs = [p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip()]
                if paragraphs:
                    entry["text"] = paragraphs
            if shape.has_table:
                entry["table"] = extract_table(shape)
            if shape.has_chart:
                entry["chart"] = extract_chart(shape)

            shapes_out.append(entry)

        slides_data.append(
            {
                "page": idx,
                "layout": slide.slide_layout.name if slide.slide_layout else "",
                "title": title_text,
                "notes": notes_text,
                "shapes": shapes_out,
                "warnings": overflow_warnings,
            }
        )

    return {
        "file": str(path),
        "slide_width_pt": slide_w,
        "slide_height_pt": slide_h,
        "total_slides": total,
        "layouts": layouts,
        "slides": slides_data,
    }


def render_markdown(data: dict[str, Any]) -> str:
    lines: list[str] = [
        f"# PPTX Inspection: {Path(data['file']).name}",
        "",
        f"- **Total Slides**: {data['total_slides']}",
        f"- **Canvas (pt)**: {data['slide_width_pt']} x {data['slide_height_pt']}",
        f"- **Layouts**: {', '.join(data['layouts']) if data['layouts'] else '(none)'}",
        "",
    ]
    for slide in data["slides"]:
        title_suffix = f" — {slide['title']}" if slide["title"] else ""
        lines.append(f"## Slide {slide['page']}{title_suffix}")
        lines.append(f"- Layout: `{slide['layout']}` | Shapes: {len(slide['shapes'])}")
        for s in slide["shapes"]:
            bbox = s["bbox_pt"]
            pos = f"({bbox['left']}, {bbox['top']}, {bbox['width']}x{bbox['height']} pt)"
            if "text" in s:
                joined = " | ".join(s["text"])
                lines.append(f"  - `[shape {s['shape_index']}] {s['name']}` {pos}: {joined}")
            if "table" in s:
                rows = s["table"]
                lines.append(f"  - `[shape {s['shape_index']}] Table ({len(rows)} rows)` {pos}:")
                for r in rows[:15]:
                    lines.append(f"    - `{' | '.join(r)}`")
                if len(rows) > 15:
                    lines.append(f"    - ... ({len(rows) - 15} more rows)")
            if "chart" in s:
                ch = s["chart"]
                lines.append(f"  - `[shape {s['shape_index']}] Chart ({ch['chart_type']})` {pos}: title={ch.get('title', '')!r}")
                if ch.get("categories"):
                    lines.append(f"    - categories: {ch['categories']}")
                for ser in ch.get("series", []):
                    lines.append(f"    - series `{ser['name']}`: {ser['values']}")
        if slide["notes"]:
            lines.append(f"- **Speaker Notes**: {slide['notes']}")
        for w in slide["warnings"]:
            lines.append(f"- **Warning**: {w}")
        lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Inspect PPTX slides into Markdown / JSON.")
    parser.add_argument("pptx_path", help="Path to the .pptx file")
    parser.add_argument("--out", help="Write Markdown report to this file instead of stdout")
    parser.add_argument("--json", dest="json_out", help="Write structured JSON report to this file")
    parser.add_argument("--pages", help="1-based page filter, e.g. '1,3-5'")
    args = parser.parse_args()

    path = Path(args.pptx_path)
    if not path.is_file():
        print(f"ERROR: File not found: {path}", file=sys.stderr)
        return 1

    data = inspect_pptx(path, args.pages)
    md = render_markdown(data)

    if args.json_out:
        out_j = Path(args.json_out)
        out_j.parent.mkdir(parents=True, exist_ok=True)
        out_j.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.out:
        out_m = Path(args.out)
        out_m.parent.mkdir(parents=True, exist_ok=True)
        out_m.write_text(md, encoding="utf-8")
    else:
        print(md)

    return 0


if __name__ == "__main__":
    sys.exit(main())
