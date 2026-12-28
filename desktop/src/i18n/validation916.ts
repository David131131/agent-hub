export const validation916: Readonly<Record<string, string>> = {
  开发中按需检查网页: 'Let the agent check a page during development',
  '智能或深度模式下，已授权的静态网页分工可在开发中抽查。支持 macOS 上的 Codex 0.179.0，实时补充和局部小改动除外。临时工具可能增加用量。':
    'Smart or Deep mode, approved static page work, Codex 0.179.0 on macOS. Unavailable for live input or focused fixes. This temporary tool may increase usage.',
  '兼容的 Codex 执行可临时使用 validate_page，在开发中离线抽查静态首页并接收精简结果。每次派发最多 4 批，可能产生额外模型用量。':
    'Compatible Codex runs can use a temporary validate_page tool to check the static homepage offline and receive concise results during development. Up to four batches per dispatch. This may add model usage.',
  '同一组 {0} 项检查已连续通过 {1} 轮': 'The same sequence of {0} checks passed {1} times in a row',
  '开发中网页抽查 {0} 批，发现失败 {1} 批，未完整验证 {2} 批':
    'Page checks during development · {0} runs · {1} with failures · {2} incomplete',
  '读取已有结果 {0} 次，其中自动复用 {1} 次': 'Previous results · {0} reads · {1} automatic',
  '交付时独立验收。模型读取工具结果可能产生用量。':
    'Delivery checks run independently. Reading tool results may use model tokens.',
  未缓存输入与输出: 'Uncached input and output',
  连续确认原生续接: 'Verified native resumes in sequence',
  '{0} 轮': '{0} turns',
  输入量与两轮前相比: 'Input vs. two turns ago',
  如何解读用量: 'Reading these numbers',
  '按整轮报告统计，含工具往返。无法据此计算费用或剩余容量。':
    "Whole-turn reports include tool interactions. They don't measure cost or remaining context.",
  '补充目标、限制或已确定的方案（可选）': 'Add goals, constraints or prior decisions (optional)',
  只加入你希望新会话保留的文字: 'Enter only what you want to carry over',
  '仅加入新草稿，原对话和附件不会自动带入。':
    'Added to the new draft only. Conversation history and attachments stay here.',
};
