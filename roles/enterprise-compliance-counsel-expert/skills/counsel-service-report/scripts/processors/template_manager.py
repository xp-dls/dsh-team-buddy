"""
模板管理器 (Template Manager)
==============================
管理内置模板和用户自定义模板，处理模板选择与优先级。

功能:
- 加载内置模板（3套）
- 加载用户自定义模板
- 按优先级选择模板（用户模板 > 内置模板）
- 根据周期过滤适用模板
- 缓存已加载模板

作者: 律师AI助理团队
版本: v3.0
"""

from typing import Dict, List, Optional
from dataclasses import dataclass
from enum import Enum
import json
import os


class TemplatePriority(Enum):
    """模板优先级"""
    USER = 1        # 用户自定义模板（最高优先级）
    BUILT_IN = 2    # 内置模板


@dataclass
class ManagedTemplate:
    """管理的模板"""
    template_id: str
    template_name: str
    source_path: str
    priority: TemplatePriority
    applicable_periods: List[str]
    template_data: Dict


# 内置模板注册表
BUILT_IN_TEMPLATES = {
    "standard-comprehensive": {
        "template_name": "标准综合报告",
        "description": "适用于月度/季度/年度全周期，九章节+附件+签署页",
        "applicable_periods": ["monthly", "quarterly", "annual"],
        "file": "standard-comprehensive.json",
    },
    "concise-briefing": {
        "template_name": "精简汇报版",
        "description": "五章节精简版，面向管理层快速汇报",
        "applicable_periods": ["monthly", "quarterly"],
        "file": "concise-briefing.json",
    },
    "renewal-focused": {
        "template_name": "续约专版",
        "description": "七章节，侧重价值量化与续约建议",
        "applicable_periods": ["quarterly", "annual"],
        "file": "renewal-focused.json",
    },
}


class TemplateManager:
    """模板管理器"""

    def __init__(self, built_in_dir: Optional[str] = None, user_dir: Optional[str] = None):
        """
        初始化模板管理器

        Args:
            built_in_dir: 内置模板目录路径
            user_dir: 用户自定义模板目录路径
        """
        # 默认路径相对于当前文件
        base_dir = os.path.dirname(os.path.abspath(__file__))
        # processors -> scripts -> release（上两级）
        project_root = os.path.dirname(os.path.dirname(base_dir))

        self.built_in_dir = built_in_dir or os.path.join(
            project_root, "templates", "built-in"
        )
        self.user_dir = user_dir or os.path.join(
            project_root, "templates", "user"
        )
        self._cache: Dict[str, ManagedTemplate] = {}

    def load_all(self) -> List[ManagedTemplate]:
        """加载所有模板（用户模板 + 内置模板）"""
        templates = []

        # 先加载内置模板
        for tid, info in BUILT_IN_TEMPLATES.items():
            path = os.path.join(self.built_in_dir, info["file"])
            if os.path.exists(path):
                with open(path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                template = ManagedTemplate(
                    template_id=tid,
                    template_name=info["template_name"],
                    source_path=path,
                    priority=TemplatePriority.BUILT_IN,
                    applicable_periods=info["applicable_periods"],
                    template_data=data,
                )
                templates.append(template)
                self._cache[tid] = template

        # 再加载用户模板（会覆盖同名的内置模板）
        if os.path.exists(self.user_dir):
            for filename in os.listdir(self.user_dir):
                if filename.endswith('.json'):
                    path = os.path.join(self.user_dir, filename)
                    try:
                        with open(path, 'r', encoding='utf-8') as f:
                            data = json.load(f)
                        tid = data.get("template", {}).get("template_id", filename)
                        periods = data.get("template", {}).get("applicable_periods", ["monthly", "quarterly", "annual"])
                        tname = data.get("template", {}).get("template_name", filename)

                        template = ManagedTemplate(
                            template_id=f"user-{tid}",
                            template_name=tname,
                            source_path=path,
                            priority=TemplatePriority.USER,
                            applicable_periods=periods,
                            template_data=data,
                        )
                        templates.append(template)
                        self._cache[f"user-{tid}"] = template
                    except (json.JSONDecodeError, KeyError) as e:
                        print(f"警告：无法加载用户模板 {filename}: {e}")

        # 按优先级排序
        templates.sort(key=lambda t: t.priority.value)
        return templates

    def get_template(self, template_id: Optional[str] = None, period: Optional[str] = None) -> Optional[ManagedTemplate]:
        """
        获取模板

        优先级：
        1. 显式指定的 template_id
        2. 用户自定义模板（若有匹配周期的）
        3. 内置默认模板

        Args:
            template_id: 模板 ID（可选）
            period: 报告周期（monthly/quarterly/annual）

        Returns:
            ManagedTemplate 或 None
        """
        if not self._cache:
            self.load_all()

        # 显式指定 ID
        if template_id:
            # 先查用户模板
            user_key = f"user-{template_id}"
            if user_key in self._cache:
                return self._cache[user_key]
            if template_id in self._cache:
                return self._cache[template_id]
            return None

        # 按优先级查找适合周期的模板
        period = period or "annual"

        # 1. 查找用户模板
        for tid, tmpl in self._cache.items():
            if tmpl.priority == TemplatePriority.USER and period in tmpl.applicable_periods:
                return tmpl

        # 2. 查找内置模板
        if period in ["monthly", "quarterly", "annual"]:
            # 优先标准综合报告
            if "standard-comprehensive" in self._cache:
                std = self._cache["standard-comprehensive"]
                if period in std.applicable_periods:
                    return std

            # 退回任何匹配的内置模板
            for tid, tmpl in self._cache.items():
                if tmpl.priority == TemplatePriority.BUILT_IN and period in tmpl.applicable_periods:
                    return tmpl

        return None

    def list_templates(self, period: Optional[str] = None) -> List[Dict]:
        """
        列出可用模板

        Args:
            period: 按周期过滤（可选）

        Returns:
            模板信息列表
        """
        if not self._cache:
            self.load_all()

        result = []
        for tid, tmpl in self._cache.items():
            if period and period not in tmpl.applicable_periods:
                continue
            result.append({
                "template_id": tid,
                "template_name": tmpl.template_name,
                "priority": tmpl.priority.name,
                "applicable_periods": tmpl.applicable_periods,
                "source": "user" if tmpl.priority == TemplatePriority.USER else "built-in",
            })
        return result

    def get_template_data(self, template_id: Optional[str] = None, period: Optional[str] = None) -> Optional[Dict]:
        """
        获取模板的原始 JSON 数据

        Args:
            template_id: 模板 ID
            period: 报告周期

        Returns:
            模板 JSON 字典
        """
        tmpl = self.get_template(template_id, period)
        if tmpl:
            return tmpl.template_data
        return None

    def get_section_titles(self, template_id: Optional[str] = None, period: Optional[str] = None) -> List[str]:
        """
        获取模板的章节标题列表

        Args:
            template_id: 模板 ID
            period: 报告周期

        Returns:
            章节标题列表
        """
        data = self.get_template_data(template_id, period)
        if not data:
            return []

        sections = data.get("sections", [])
        titles = []
        period = period or "annual"

        for sec in sections:
            # 检查周期适用性
            periods = sec.get("periods", ["monthly", "quarterly", "annual"])
            if period not in periods and periods:
                continue

            # 使用周期适配标题
            period_titles = sec.get("period_titles", {})
            if period in period_titles:
                titles.append(period_titles[period])
            else:
                titles.append(sec.get("title_pattern", sec.get("title", "")))

        return titles


if __name__ == "__main__":
    mgr = TemplateManager()

    print("=== 所有模板 ===")
    for t in mgr.list_templates():
        print(f"  [{t['source']}] {t['template_id']}: {t['template_name']} ({', '.join(t['applicable_periods'])})")

    print("\n=== 季度报告可用模板 ===")
    for t in mgr.list_templates(period="quarterly"):
        print(f"  {t['template_id']}: {t['template_name']}")

    print("\n=== 默认模板 ===")
    tmpl = mgr.get_template()
    if tmpl:
        print(f"  {tmpl.template_id}: {tmpl.template_name}")

    print("\n=== 精简版章节标题 ===")
    titles = mgr.get_section_titles("concise-briefing", "monthly")
    for t in titles:
        print(f"  - {t}")
