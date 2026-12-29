import { useRef, useState } from 'react';
import { Copy, Download, ExternalLink, FileText } from 'lucide-react';
import { tr } from '../../i18n';
import { communityLinks, type CommunityClient, type CommunityLink } from '../../shared/community';
import { Button } from '../ui/Button';
import { report, textLimit } from './model';

type Action = CommunityLink | 'preview' | 'copy' | 'export';

export function Feedback({client}:{client:CommunityClient}) {
  const [draft,edit]=useState<string>();
  const [pending,setPending]=useState<Action>();
  const [note,notify]=useState<string>();
  const [error,fail]=useState<string>();
  const lock=useRef(false);
  const valid=!!draft?.trim() && draft.length<=textLimit;
  const links:Record<CommunityLink,string>={
    bug:tr("报告故障"),feature:tr("建议新功能"),
    known:tr("已知问题"),repository:tr("项目仓库"),security:tr("私下报告安全问题"),
  };

  async function act(action:Action) {
    if (lock.current) return;
    lock.current=true;
    setPending(action);
    notify(undefined);
    fail(undefined);
    try {
      if(action==='preview') {
        if (client.communityInfo && draft===undefined) edit(report(await client.communityInfo()));
      } else if (action==='copy') {
        if (!valid) return;
        await navigator.clipboard.writeText(draft!);
        notify(tr("已复制到剪贴板，尚未提交。"));
      } else if (action==='export') {
        if (!valid || !client.communityExport) return;
        const saved=await client.communityExport(draft!);
        notify(saved ? tr("已保存到所选文件。") : tr("已取消保存。"));
      } else await client.communityOpen?.(action);
    } catch {
      fail(action==='preview' ? tr("无法生成摘要，请重试。") :
        action==='copy' ? tr("复制失败，可选中文字手动复制。") :
        action==='export' ? tr("未能保存，请检查保存位置后重试。") :
        tr("未能打开 GitHub 页面，请稍后重试。"));
    } finally {
      lock.current=false;
      setPending(undefined);
    }
  }
  return <div data-feedback="" aria-busy={!!pending} className="space-y-2.5">
    {client.communityOpen && <>
      <p>{tr("下方链接在浏览器打开 GitHub，不会附带摘要。公开反馈前请移除个人信息、密钥、路径和私有代码。")}</p>
      <div className="flex flex-wrap gap-1.5">
        {communityLinks.map(link=><Button key={link} type="button" size="sm" data-community-link={link}
          disabled={!!pending} variant={link==='bug'||link==='feature'?'secondary':'ghost'} onClick={()=>void act(link)}>
          {links[link]} <ExternalLink size={12} aria-hidden="true"/>
        </Button>)}
      </div>
    </>}
    {!!client.communityInfo && <>
      <p>{tr("可在本机生成版本、系统和近期异常分类摘要。无需调用模型，内容不会自动上传。")}</p>
      {draft===undefined ?
        <Button type="button" data-preview-report="" size="sm" disabled={!!pending} onClick={()=>void act('preview')}>
          <FileText size={14}/>{pending==='preview'?tr("正在生成摘要…"):tr("预览反馈摘要")}
        </Button> :
        <div className="space-y-2">
          <label className="block font-medium text-ink">{tr("反馈摘要（可编辑）")}
            <textarea className="block mt-1 p-3 resize-y w-full min-h-28 bg-canvas rounded-lg border border-line text-xs font-normal leading-relaxed"
              autoFocus value={draft} maxLength={textLimit} rows={8} readOnly={!!pending} spellCheck={false}
              onKeyDown={e=>e.stopPropagation()} onChange={e=>{edit(e.target.value);fail(undefined);notify(undefined);}}/>
          </label>
          <div className="flex items-center gap-1.5 flex-wrap">
            <Button type="button" size="sm" data-copy="" disabled={!!pending || !valid} onClick={()=>void act('copy')}>
              <Copy size={13}/>{tr("复制摘要")}
            </Button>
            {client.communityExport && <Button type="button" size="sm" data-export="" disabled={!!pending || !valid} onClick={()=>void act('export')}>
              <Download size={13}/>{tr("另存为文本")}
            </Button>}
            <span className="ml-auto text-ink-muted tabular-nums">{draft.length} / {textLimit}</span>
            <Button type="button" size="sm" variant="ghost" disabled={!!pending} onClick={()=>{edit(undefined);fail(undefined);notify(undefined);}}>
              {tr("丢弃摘要")}
            </Button>
          </div>
          <p className="text-ink-muted">{tr("收起此栏会清空未保存的摘要。提交时请自行粘贴并再次核对。")}</p>
        </div>}
    </>}
    {error && <p role="alert" className="text-err">{error}</p>}
    {note && <p role="status" className="text-ink-secondary">{note}</p>}
  </div>;
}
