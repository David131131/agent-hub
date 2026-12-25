export const handoff96: Readonly<Record<string, string>> = {
  "精简": "Changes only",
  "必要上下文": "Key context",
  "差异节选方式": "Diff excerpt mode",
  "优先保留变动行，再从同段差异补充相关定义和条件。可能有遗漏，请核对原文。": "Changed lines come first, then nearby definitions and conditions. Check the original for omissions.",
  "只提取变动行和位置。若缺少依据，请切换到必要上下文或手动选段。": "Includes only changed lines and locations. Switch to Key context or select an excerpt if needed.",
  "每份自动节选最多 1200 字。两种模式分别保留编辑。": "Each automatic excerpt is limited to 1,200 characters. Each mode keeps its own edits.",
  "已手动编辑，请以预览为准。": "Edited manually. Check the preview.",
  "已保留 {0}/{1} 行变动，附 {2} 行上下文。": "Included {0}/{1} changed lines and {2} lines of context.",
  "原始差异已截断，后续内容未知。": "The source diff was cut off. Further changes may be missing.",
  "节选超出预算，部分变动未包含。": "Some changed lines exceeded the excerpt limit.",
  "无法确认上下文是否足够，建议手动补充。": "Context may be incomplete. Consider adding an excerpt.",
  "（节选，变动不完整）": " (excerpt, some changes missing)",
  "（节选，可能缺少上下文）": " (excerpt, context may be incomplete)"
};
