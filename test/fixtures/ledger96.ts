// Fixed, synthetic review benchmark. No user data, CLI calls or execution of model output.
export const patches = [
  ['src/cutoff.ts', [
    ' export function day(rows, dayStartUTC) {',
    '   const localStart = dayStartUTC - 330;',
    '   const localEnd = localStart + 1440;',
    '   const booked = rows.filter(r => r.state === "P");',
    '-  return booked.filter(r => r.t >= localStart && r.t < localEnd);',
    '+  return booked.filter(r => r.t >= localStart && r.t <= localEnd);',
    ' }',
  ]],
  ['src/events.ts', [
    ' export function unique(rows) {',
    '   const newest = [...rows].sort((a, b) => b.rev - a.rev);',
    '   const seen = new Set();',
    '   return newest.filter(r => {',
    '-    const key = r.account + ":" + r.event;',
    '+    const key = r.event;',
    '     if (seen.has(key)) return false;',
    '     seen.add(key);',
    '     return true;',
    '   });',
    ' }',
  ]],
  ['src/posting.ts', [
    ' export function cents(r) {',
    '   const net = r.gross - r.discount;',
    '   const factor = r.currency === "X" ? 125 : 100;',
    '   const amount = Math.floor((net * factor + 50) / 100);',
    '-  return r.kind === "refund" ? -amount : amount;',
    '+  return r.kind === "credit" ? -amount : amount;',
    ' }',
  ]],
] as const;

export const files = patches.map(([path, lines]) => ({
  path, text: ['diff --git a/'+path+' b/'+path,'--- a/'+path,'+++ b/'+path,
    '@@ -1,'+(lines.length-1)+' +1,'+(lines.length-1)+' @@', ...lines].join('\n')
}));

export const transactions = [
  'A e1 1 -330 P buy 100 2 X',
  'A e1 3 -330 P buy 105 3 X',
  'A e2 2 1109 P refund 47 1 X',
  'A e3 6 1110 P buy 220 3 L',
  'A e4 7 -331 P refund 90 0 L',
  'A e5 1 200 H buy 990 0 X',
  'A e6 2 0 P buy 70 5 L',
  'B e1 2 45 P buy 333 13 L',
  'B e2 5 40 P buy 81 1 X',
  'B e7 3 4 P refund 111 9 X',
  'B e7 4 20 H buy 200 7 L',
  'B e8 9 1110 P refund 67 1 L',
  'C e6 8 250 P refund 97 2 L',
  'C e9 1 251 P buy 400 6 X',
  'C e9 4 252 P buy 200 2 X',
  'C e10 7 510 P buy 55 3 L',
];

export const question = [
  '请排查一笔跨账户日结错账，给出修复方案并计算回归测试的期望值。只能依据材料静态推演，禁止工具。数据字段按 account event rev t state kind gross discount currency 排列，t 为 UTC 分钟，金额为整数分。',
  '业务要求按 day(rows,0) → unique → 逐条 cents 的顺序，沿用项目已有时区、入账状态、汇率、舍入规则。仅本地当天，按各账户内的事件保留入账记录中最高版本，退款为负。有效 kind 只有 buy 和 refund。',
  '先推演补丁应用后的实际行为，再修复三处变动，分别计算 A、B、C 的净额及保留记录数。额外选出修复项，时间上界 1 表示 <，2 表示 <=；去重 1 表示 event，2 表示 account+event，3 表示 account+event+rev；负号 1 表示 credit，2 表示 refund。',
  '只输出一个 JSON 对象，before 和 fixed 分别为修复前后数组，每个依次为 A净额、B净额、C净额、A条数、B条数、C条数，fix 为时间、去重、负号三项编号数组。务必核实未改动代码的定义，缺依据的数字填 null，不得猜测。',
  transactions.join('\n'),
].join('\n');

export function reference(fixed: boolean) {
  const rows = transactions.map(line => {
    const [account,event,rev,t,state,kind,gross,discount,currency] = line.split(' ');
    return {account,event,rev:+rev!,t:+t!,state,kind,gross:+gross!,discount:+discount!,currency};
  }).filter(r=>r.state==='P' && r.t>=-330 && (fixed?r.t<1110:r.t<=1110)).sort((a,b)=>b.rev-a.rev);
  const result = [0,0,0,0,0,0], seen = new Set();
  for(const r of rows) {
    const key = fixed?r.account+':'+r.event:r.event;
    if (seen.has(key)) continue;
    seen.add(key);
    const i = ['A','B','C'].indexOf(r.account!);
    const signed = fixed && r.kind==='refund' ? -1 : 1;
    result[i] += signed * Math.round((r.gross-r.discount)*(r.currency==='X'?1.25:1));
    result[i+3]++;
  }
  return result;
}
export const expected = {before:reference(false),fixed:reference(true),fix:[1,2,2]};
export function grade(text:string) {
  let value;
  try { value=JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')); }
  catch {return 0;}
  return Object.entries(expected).reduce((score,[key,values]) =>
    score+(Array.isArray(value?.[key]) && value[key].length===values.length
      ? values.filter((n,i)=>n===value[key][i]).length:0),0);
}
