import { tr } from '../../i18n/index.js';
import type { CommunityInfo, CommunityStorage } from '../../shared/community.js';

export const textLimit = 16000;
export type Group = CommunityStorage['groups'][number];

// Build a short allow-listed report. Never serialize the host response or a caught error.
export function report(info:CommunityInfo) {
  const platform = {darwin:'macOS',win32:'Windows',linux:'Linux',other:'—'}[info.platform];
  const title = /^\d+\.\d+\.\d+(?:-(?:beta|rc|alpha)\.\d+)?$/.test(info.version) ? info.version : '—';
  const channel = info.channel==='stable' ? 'Stable' : info.channel==='beta' ? 'Beta' : '—';
  const arch = ['arm64','x64'].includes(info.arch) ? info.arch : '—';
  const lang = ['en','zh-CN'].includes(info.language) ? info.language : '—';
  const issues = {
    unexpected:tr("上次没有正常退出"),renderer:tr("界面进程意外退出"),memory:tr("进程内存不足"),
    utility:tr("辅助进程意外退出"),main:tr("主进程遇到异常"),
  };
  const phases = {idle:tr("空闲"),thinking:tr("规划"),meeting:tr("讨论"),running:tr("执行"),reviewing:tr("评审"),mixed:tr("多个阶段")};
  const notes = info.diagnostics.slice(0,12).map(row=>{
    const kind = Object.hasOwn(issues,row.issue) && issues[row.issue];
    const phase = row.phase && Object.hasOwn(phases,row.phase) && phases[row.phase];
    const code = Number.isSafeInteger(row.code) ? tr("退出码 {0}", row.code) : '';
    return kind ? [kind,phase,code].filter(Boolean).join(' · ') : '';
  }).filter(Boolean);
  return [
    'Agent Hub '+title+' · '+channel, [platform,arch,lang].join(' · '),'',
    tr("复现步骤"),'',
    tr("预期行为"),'',
    tr("实际表现"),'',
    tr("本机近期异常分类（可能与本次问题无关）"),
    ...new Set(notes.length ? notes : [tr("没有异常记录")]),
  ].join('\n');
}

const count = (n?:number):n is number=>n!=null && Number.isSafeInteger(n) && n>=0;

export function removable(data:CommunityStorage, row:Group) {
  if (data.busy || !data.groups.includes(row) || !['index','trials'].includes(row.group) ||
      !row.token?.trim() || !count(row.count) || !count(row.bytes) ||
      !count(row.removableCount) || !row.removableCount || row.removableCount>row.count ||
      !count(row.removableBytes) || row.removableBytes>row.bytes) return;
  return {token:row.token, count:row.removableCount, bytes:row.removableBytes};
}
