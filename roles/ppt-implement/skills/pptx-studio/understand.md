# 理解已有 PPT / 回答 PPT 相关问题

上级：[SKILL.md](SKILL.md)。

用于读取已有 `.pptx` 并回答内容、结构或诊断问题，**不修改源文件**。若用户要求修改内容，转到 [edit-existing.md](edit-existing.md)。

---

## 读取 PPT

使用内置解析脚本一次性提取全部页面结构（文本、标题、表格、图表数据、讲者备注与形状坐标）：

```bash
python3 scripts/pptx_inspector.py "<file.pptx>"
```

如需将结果保存到临时文件或按 JSON 进一步筛选：

```bash
python3 scripts/pptx_inspector.py "<file.pptx>" --out "<tmp_dir>/slides.md"
python3 scripts/pptx_inspector.py "<file.pptx>" --json "<tmp_dir>/slides.json"
```

如需同时查看嵌入在 PPT 中的图片文件，可使用图片提取脚本导出：

```bash
python3 scripts/doc_image_extractor.py "<file.pptx>" "<tmp_dir>/extracted_images"
```

---

## 分析与回答规范

1. **页码约定**：面向用户回答时一律使用 **1-based 页码**（第 1 页、第 2 页……），多份文件时明确注明文件名和页码。
2. **事实与推断分离**：
   - 明确区分 PPT 中直接写出的文字/数据与基于上下文的归纳总结。
   - 若用户询问某个纯视觉细节（例如图片里的手写细节、复杂箭头指向或配色观感）而文本/XML 结构无法确定，直接如实说明无法仅凭结构确认，绝不凭坐标猜测或臆造结论。
3. **关键数据逐项核对**：回答涉及数字、百分比、单位、日期、同比/环比和逻辑因果方向时，必须回查解析输出确认无误。
4. **简洁直接**：直接回答用户问题或给出结构化大纲/诊断意见，不把冗余的脚本执行日志整段粘贴给用户。
5. **只读保证**：本流程严禁覆盖或修改用户提供的原始 `.pptx` 文件。
