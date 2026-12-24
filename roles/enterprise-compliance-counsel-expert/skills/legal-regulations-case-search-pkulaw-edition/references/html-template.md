# HTML 单案详情模板

> 📄 本模板用于**单条案件详情**的交互式展示。如需生成包含 AI 洞察、法规清单、全部案例的**完整检索报告**，请使用 [html-report-template.md](html-report-template.md)。

**仅在用户请求查看某条案件详情时使用，每次只生成一条案件的 HTML artifact。禁止将多条案件一次性嵌入。**

## HTML 模板

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>类案检索结果</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #f5f6fa; color: #333; padding: 20px; }
  h2 { font-size: 16px; color: #555; margin-bottom: 12px; }

  /* 列表区 */
  .case-list { background: #fff; border-radius: 10px; box-shadow: 0 1px 6px rgba(0,0,0,0.07); overflow: hidden; margin-bottom: 20px; }
  .case-item { display: flex; align-items: center; padding: 13px 18px; border-bottom: 1px solid #f0f0f0; cursor: pointer; transition: background 0.15s; }
  .case-item:last-child { border-bottom: none; }
  .case-item:hover { background: #f0f4ff; }
  .case-item.active { background: #e8f0fe; }
  .case-num { font-size: 13px; color: #999; width: 28px; flex-shrink: 0; }
  .case-title { font-size: 14px; color: #1a73e8; font-weight: 500; flex: 1; }
  .case-title a { color: #1a73e8; text-decoration: none; }
  .case-title a:hover { text-decoration: underline; }
  .case-meta { font-size: 12px; color: #888; margin-left: 16px; white-space: nowrap; }
  .case-arrow { font-size: 12px; color: #aaa; margin-left: 12px; transition: transform 0.2s; }
  .case-item.active .case-arrow { transform: rotate(180deg); }
  .case-link-btn { font-size: 11px; color: #1a73e8; margin-left: 10px; text-decoration: none; border: 1px solid #1a73e8; padding: 2px 8px; border-radius: 4px; white-space: nowrap; }
  .case-link-btn:hover { background: #1a73e8; color: #fff; }

  /* 详情区 */
  .detail-panel { display: none; background: #fff; border-radius: 10px; box-shadow: 0 1px 6px rgba(0,0,0,0.07); overflow: hidden; }
  .detail-panel.visible { display: block; }
  .detail-header { background: linear-gradient(135deg, #1a73e8, #4285f4); color: #fff; padding: 20px 24px; }
  .detail-header h1 { font-size: 17px; font-weight: 600; margin-bottom: 6px; }
  .detail-header h1 a { color: #fff; text-decoration: none; }
  .detail-header h1 a:hover { text-decoration: underline; }
  .detail-header .meta { font-size: 13px; opacity: 0.85; }
  .detail-body { padding: 24px; }
  .section { margin-bottom: 22px; }
  .section-title { font-size: 14px; font-weight: 600; color: #1a73e8; border-left: 3px solid #1a73e8; padding-left: 10px; margin-bottom: 10px; }
  .info-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }
  .info-item { background: #f8f9fa; padding: 10px 14px; border-radius: 7px; }
  .info-item label { font-size: 11px; color: #888; display: block; margin-bottom: 3px; }
  .info-item span { font-size: 13px; font-weight: 500; }
  .info-item a { color: #1a73e8; text-decoration: none; }
  .info-item a:hover { text-decoration: underline; }
  .text-block { font-size: 13px; line-height: 1.9; background: #f8f9fa; padding: 14px 16px; border-radius: 7px; white-space: pre-wrap; }
  .verdict-block { background: #e8f5e9; }
</style>
</head>
<body>

<h2>类案检索结果（共 <span id="total"></span> 条）</h2>

<div class="case-list" id="caseList"></div>
<div class="detail-panel" id="detailPanel"></div>

<script>
// ── 将检索结果填入此数组 ──
const cases = [
  /* 每个元素对应一个案件，字段来自 caseDomain */
  {
    caseTitle: "",
    caseNo: "",
    caseCause: "",
    caseType: "",
    trialDate: "",
    trialLevel: "",
    referLevel: "",
    trialCourt: { name: "", commonLevel: "" },
    litigationParticipant: "",
    disputeFocus: "",
    courtFindOut: "",
    courtThink: "",
    verdict: "",
    legalBasis: "",
    sourceContent: "",
    caseUrl: ""
  }
  // ... 其余案件
];

// ── 渲染列表 ──
document.getElementById("total").textContent = cases.length;
const listEl = document.getElementById("caseList");
cases.forEach((c, i) => {
  const item = document.createElement("div");
  item.className = "case-item";
  item.innerHTML = `
    <span class="case-num">${i + 1}</span>
    <span class="case-title"><a href="${c.caseUrl}" target="_blank">${c.caseTitle}</a></span>
    <span class="case-meta">${c.trialCourt.name}</span>
    <span class="case-meta">${c.trialDate}</span>
    <a href="${c.caseUrl}" target="_blank" class="case-link-btn" onclick="event.stopPropagation()" title="跳转北大法宝查看原文">查看原文</a>
    <span class="case-arrow">▼</span>`;
  item.onclick = () => toggleDetail(i, item);
  listEl.appendChild(item);
});

// ── 点击展开详情 ──
let activeIndex = -1;
function toggleDetail(i, itemEl) {
  const panel = document.getElementById("detailPanel");
  document.querySelectorAll(".case-item").forEach(el => el.classList.remove("active"));
  if (activeIndex === i) { panel.classList.remove("visible"); activeIndex = -1; return; }
  activeIndex = i;
  itemEl.classList.add("active");
  const c = cases[i];
  panel.innerHTML = `
    <div class="detail-header">
      <h1><a href="${c.caseUrl}" target="_blank">${c.caseTitle}</a> <span style="font-size:12px;opacity:0.7;">↗</span></h1>
      <div class="meta">${c.trialCourt.name} | ${c.trialDate} | ${c.trialLevel || ""}</div>
    </div>
    <div class="detail-body">
      <div class="section">
        <div class="section-title">基本信息</div>
        <div class="info-grid">
          <div class="info-item"><label>北大法宝链接</label><span><a href="${c.caseUrl}" target="_blank">查看原文 ↗</a></span></div>
          <div class="info-item"><label>案号</label><span>${c.caseNo}</span></div>
          <div class="info-item"><label>案由</label><span>${c.caseCause}</span></div>
          <div class="info-item"><label>案件类型</label><span>${c.caseType}</span></div>
          <div class="info-item"><label>法院层级</label><span>${c.trialCourt.commonLevel}</span></div>
        </div>
      </div>
      ${c.litigationParticipant ? `<div class="section"><div class="section-title">当事人</div><div class="text-block">${c.litigationParticipant}</div></div>` : ""}
      ${c.disputeFocus ? `<div class="section"><div class="section-title">争议焦点</div><div class="text-block">${c.disputeFocus}</div></div>` : ""}
      ${c.courtFindOut ? `<div class="section"><div class="section-title">本院查明</div><div class="text-block">${c.courtFindOut}</div></div>` : ""}
      ${c.courtThink ? `<div class="section"><div class="section-title">本院认为</div><div class="text-block">${c.courtThink}</div></div>` : ""}
      ${c.verdict ? `<div class="section"><div class="section-title">裁判结果</div><div class="text-block verdict-block">${c.verdict}</div></div>` : ""}
      ${c.sourceContent ? `<div class="section"><div class="section-title">判决书全文</div><div class="text-block">${c.sourceContent}</div></div>` : ""}
    </div>`;
  panel.classList.add("visible");
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}
</script>
</body>
</html>
```

## 使用说明

生成时将 `cases` 数组中的占位对象替换为实际检索返回的案件数据（`caseDomain` 字段），有多少条就填多少个对象。空字段会被模板自动隐藏（`${}` 条件渲染）。

每个案件必须填写 `caseUrl` 字段（由 `add-doc-link` 工具生成或手动构造），模板会自动渲染为可点击的超链接和「查看原文」按钮。
