import { useEffect, useRef, useState } from 'react';
import { ChevronDown, CircleCheck, CircleHelp, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { tr } from '../../i18n';
import { setupTimeouts, type SetupCheck } from '../../shared/gettingStarted';
import { isWindows } from '../../shared/platform';
import type { HubClient } from '../../shared/client';
import type { NodeInfo } from '../../shared/types';
import { Button } from '../ui/Button';
import { WindowsGit } from '../WindowsGit';

function runtimeLabel(info:NodeInfo | undefined) {
  if (!info) return tr("尚未确认运行环境");
  if (info.source !== 'unavailable') return tr("Node.js {0} · npm {1} · {2}",info.node,info.npm,
    info.source === 'managed' ? tr("应用内置") : tr("系统提供"));
  switch (info.issue) {
    case 'development': return tr("源码版需要 Node.js 20 或更高版本及 npm。安装包已包含运行环境。");
    case 'archive': return tr("未找到完整的内置运行环境。请从发布页重新下载应用。");
    case 'space': return tr("磁盘空间不足，请腾出空间后重试。");
    case 'permissions': return tr("应用无法写入运行环境，请检查当前用户的目录权限。");
    default: return tr("无法准备内置运行环境。请重试或重新安装完整应用。");
  }
}

export function SetupReadiness({client,node,retry,scanning,probeFailed,locked,revision}:{
  client:HubClient; node?:NodeInfo; retry:()=>Promise<void>; scanning?:boolean; probeFailed?:boolean; locked?:boolean;
  revision?:number;
}) {
  const [status, setStatus] = useState<SetupCheck>();
  const [notice, setNotice] = useState('');
  const [open,setOpen] = useState(false);
  const [pending, setPending] = useState(true);
  const [action, setAction] = useState(false);
  const [tick, setTick] = useState(0);
  const recheck = () => setTick(t=>t+1);
  const lock = useRef(false);
  const available = !!client.setupCheck;
  useEffect(()=>{
    if (!client.setupCheck) return;
    let active = true;
    let timer:number|undefined;
    setPending(true);
    setStatus(undefined);
    setNotice('');
    const check = async () => {
      try {
        const next = await Promise.race([
          client.setupCheck!(),
          new Promise<never>((_,reject)=> {
            timer=window.setTimeout(()=>reject(Error()),setupTimeouts(isWindows).environmentMs);
          }),
        ]);
        if (active) setStatus(next);
      } catch {
        if (active) { setStatus(undefined); setNotice(tr("环境检测没有完成。请稍后重试。")); }
      } finally {
        window.clearTimeout(timer);
        if (active) setPending(false);
      }
    };
    void check();
    return ()=>{ active=false; window.clearTimeout(timer); };
  },[client,tick,available,revision]);
  if (!available) return <WindowsGit />;
  const run = async (fn:()=>Promise<void>) => {
    if (lock.current) return;
    setAction(true);
    lock.current=true;
    setNotice('');
    try { await fn(); }
    catch { setNotice(tr("操作未完成。请检查系统设置后重试。")); }
    finally { setAction(false);lock.current=false; }
  };
  const gitIssue = !!status && status.git.state!=='ready';
  const gitTimeout = status?.git.state==='timeout';
  const needsNode = node?.source==='unavailable';
  const restricted = status?.storage==='restricted';
  const unknown = status?.storage==='unknown';
  const attention = gitIssue || needsNode || unknown || restricted || status?.moveToApplications || probeFailed || notice;
  const label = pending ? tr("正在检查这台电脑…") : !status ? tr("暂时无法确认环境") :
    restricted ? tr("本机数据目录受限") : status.moveToApplications ? tr("请先将应用移至「应用程序」") :
    gitTimeout ? tr("Git 检测超时，请重新检测") :
    needsNode ? tr("部分成员需要运行环境") : gitIssue ? tr("Git 未就绪，仍可预览和编辑") :
    unknown ? tr("尚未确认数据目录权限") : probeFailed ? tr("请重新检测成员") :
    !node || scanning ? tr("正在准备连接…") : tr("开发环境已就绪");
  const working = pending || (!attention && (scanning || !node));
  const StatusIcon = working ? Loader2 : attention ? CircleHelp : CircleCheck;
  return <div data-setup-check="" className="min-w-0 text-xs text-ink-secondary">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}
      className="flex items-center w-full gap-2 rounded-lg text-left hover:bg-hover cursor-pointer py-1.5 px-1">
      <StatusIcon size={15} className={working ? 'motion-safe:animate-spin' : attention ? 'text-warn' : 'text-ok'}/>
      <span role="status" className="min-w-0 flex-1">{label}</span>
      <ChevronDown size={14} className={open ? 'rotate-180' : ''}/>
    </button>
    {probeFailed && <p className="text-warn leading-5 px-1" role="alert">{tr("成员检测未完成。可以重新检测，或先体验示例项目。")}</p>}
    {open && <div className="mt-1 rounded-xl bg-hover px-3 py-2 space-y-2 leading-5">
      {status?.moveToApplications && <p className="text-warn">{tr("退出后将 Agent Hub 拖入「应用程序」，再从那里打开以便更新。")}</p>}
      {restricted && <p className="text-warn">{tr("请检查当前用户对 Agent Hub 数据目录的读取与写入权限。")}</p>}
      <p>{runtimeLabel(node)}</p>
      {status?.git.state==='missing' && !locked && <WindowsGit onRecheck={recheck}/>}
      {status && <p>{status.git.state==='ready'
        ? tr("Git {0} · 可使用独立开发副本",status.git.version)
        : status.git.state==='tools' ? tr("请安装 Apple 命令行工具以使用 Git，完成后重新检查。")
        : status.git.state==='missing' ? tr("未找到 Git。可以使用编辑器和预览，独立开发副本需要 Git。")
        : gitTimeout ? tr("Git 首次启动可能较慢。请稍后重新检测，仍可预览和编辑。")
        : tr("Git 未返回有效版本，请检查安装后重试。")}</p>}
      {notice && <p role="alert" className="text-warn">{notice}</p>}
      <div className="flex flex-wrap gap-2 items-center">
        <Button size="sm" disabled={locked||action||pending||scanning} onClick={()=>void run(async()=>{
          recheck();
          if (needsNode || !node || probeFailed) await retry();
        })}>
          <RefreshCw size={13}/>{needsNode ? tr("重新准备环境") : tr("检查环境")}
        </Button>
        {gitIssue && !gitTimeout && client.gitInstructions && <Button size="sm" variant="ghost"
          disabled={locked||action} onClick={()=>void run(()=>client.gitInstructions!())}>
          <ExternalLink size={13}/>{tr("Git 官方安装说明")}
        </Button>}
      </div>
    </div>}
  </div>;
}
