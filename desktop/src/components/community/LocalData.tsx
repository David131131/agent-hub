import { useRef, useState } from 'react';
import { ChevronRight, HardDrive, RefreshCw } from 'lucide-react';
import { language, tr } from '../../i18n';
import type { CommunityClient, CommunityGroup, CommunityStorage } from '../../shared/community';
import { Button } from '../ui/Button';
import { removable, type Group } from './model';

function size(value:number) {
  if(!Number.isSafeInteger(value) || value<0) return '—';
  const unit=value>=1024**3 ? 3 : value>=1024**2 ? 2 : value>=1024 ? 1 : 0;
  return (value/1024**unit).toLocaleString(language(),{maximumFractionDigits:1})+' '+['B','KiB','MiB','GiB'][unit];
}

function items(count:number) {
  return count===1 ? tr("1 项") : tr("{0} 项数据", count.toLocaleString(language()));
}

export function LocalData({client}:{client:CommunityClient}) {
  const [data,setData]=useState<CommunityStorage>();
  const [selected,select]=useState<Group>();
  const [pending,setPending]=useState<'inspect'|'clean'>();
  const [error,fail]=useState<string>();
  const [note,notify]=useState<string>();
  const lock=useRef(false);
  const groups:Record<CommunityGroup,string>={
    index:tr("搜索索引"),recovery:tr("未保存的编辑恢复副本"),
    trials:tr("临时试运行目录"),cache:tr("本机缓存"),
    history:tr("对话与项目历史"),media:tr("附件与生成素材"),
    logs:tr("任务日志与本机诊断"),workspaces:tr("工作副本与候选版本"),
  };
  const preview=data && selected && removable(data,selected);
  async function update(action:'inspect'|'clean') {
    if(lock.current || !client.communityStorage) return;
    if(action==='clean' && (!selected || !preview)) return;
    lock.current=true;
    setPending(action);
    fail(undefined);
    notify(undefined);
    // Every attempt spends this preview, including cancel and expired tokens.
    select(undefined);
    setData(undefined);
    try {
      if(action==='inspect') {
        setData(await client.communityStorage({type:'inspect'}));
      } else if(preview && selected) {
        const {result,cancelled}=await client.communityStorage({type:'clean',token:preview.token});
        if (result && result.group===selected.group) {
          notify(result.group==='trials'
            ? tr("已移至回收站 {0}，共 {1}，跳过 {2}。清空回收站后才会释放空间。", items(result.removed),size(result.bytes),items(result.skipped))
            : tr("{0} · 移除 {1}，释放 {2}，跳过 {3}。", groups[result.group],items(result.removed),size(result.bytes),items(result.skipped)));
        } else if (cancelled) {
          notify(tr("已取消清理，没有移除任何文件。"));
        } else {
          notify(tr("未收到清理结果。可重新查看本机数据。"));
        }
      }
    } catch {
      fail(action==='inspect' ? tr("无法读取本机数据，请重试。") :
        tr("无法确认清理结果，请重新查看范围后再试。"));
    } finally {
      lock.current=false;
      setPending(undefined);
    }
  }

  return <div data-local-data="" aria-busy={!!pending} className="space-y-3">
    <p>{tr("对话、历史、附件、工作副本和诊断保存在本机。启用编辑恢复后，未保存的内容可能以明文留在本机。")}</p>
    <p>{tr("原生成员沿用各自的登录与权限。API 连接使用配置的密钥。发送任务、测试连接或授权工具时，所选服务可能收到项目内容并产生费用。请核对成员、附件和写入范围。")}</p>
    {client.communityStorage && <>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" data-inspect="" size="sm" disabled={!!pending} onClick={()=>void update('inspect')}>
          {data?<RefreshCw size={13}/>:<HardDrive size={14}/>}
          {pending==='inspect' ? tr("正在统计…") : data ? tr("重新统计") : tr("查看本机数据")}
        </Button>
        <span className="text-ink-muted">{tr("仅显示可识别的数据，每次可清理一类。")}</span>
      </div>
      {pending==='clean' && <p role="status">{tr("等待系统确认和清理结果…")}</p>}
      {error && <p role="alert" className="text-err">{error}</p>}
      {note && <p role="status">{note}</p>}
      {data && <>
        {data.busy && <p role="status" className="text-warn">{tr("有任务或文件正在使用中，暂时无法清理。请稍后重新统计。")}</p>}
        {data.incomplete && <p role="status" className="text-warn">{tr("部分数据无法统计，以下仅列出已核实的范围。")}</p>}
        {!data.groups.length && !data.incomplete && <p role="status">{tr("暂无可显示的本机数据。")}</p>}
        <ul className="divide-y divide-line">
          {data.groups.map(row=>{
            const current=row===selected;
            const eligible=removable(data,row);
            return <li key={row.group} data-group={row.group} className="py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="grow basis-36">
                  <div className="text-ink font-medium">{groups[row.group]}</div>
                  <div className="tabular-nums">{items(row.count)} · {size(row.bytes)}</div>
                </div>
                {eligible ? <Button type="button" size="sm" aria-expanded={current}
                  aria-label={tr("核对清理范围 · {0}", groups[row.group])}
                  onClick={()=>select(current ? undefined : row)}>
                  {tr("核对范围")}<ChevronRight size={13} className={current?'rotate-90':''}/>
                </Button> : <span className="text-ink-muted">{tr("仅查看")}</span>}
              </div>
              {current && preview && <div data-review-cleanup="" className="mt-2 rounded-xl p-3 bg-hover space-y-2">
                <p className="font-medium text-ink">{groups[row.group]} · {items(preview.count)} · {size(preview.bytes)}</p>
                <p>{row.group==='index' ?
                  tr("只清理可重建的索引。下次搜索可能较慢，编辑恢复副本会保留。") :
                  tr("仅将本次启动后自动清理失败的试运行副本移至回收站。变更过的副本会跳过。")}</p>
                <p>{tr("下一步需在系统窗口确认。正在使用的文件会跳过。")}</p>
                <div className="flex flex-wrap gap-2 justify-end">
                  <Button type="button" size="sm" onClick={()=>select(undefined)}>{tr("取消")}</Button>
                  <Button type="button" data-clean="" size="sm" variant="danger" onClick={()=>void update('clean')}>
                    {tr("继续清理…")}
                  </Button>
                </div>
              </div>}
            </li>;
          })}
        </ul>
      </>}
    </>}
  </div>;
}
