import { useRef, useState } from 'react';
import { Code2, Eye, PencilLine, Sprout, X } from 'lucide-react';
import { tr } from '../../i18n';
import { Button } from '../ui/Button';

export interface StarterActions {
  isGit: boolean;
  gitTimedOut?: true;
  preview?: () => void;
  edit?: () => void;
  dismiss: () => void;
  suggested?: { name:string; choose:()=>Promise<void> };
}

export function FirstTask({starter, write, connect, team, fill, disabled}:{
  starter: StarterActions;
  write: boolean;
  connect?: () => void;
  team?: () => void;
  fill: (prompt: string) => void;
  disabled: boolean;
}) {
  const lock = useRef(false);
  const [choosing, setChoosing] = useState(false);
  const choose = async () => {
    if (!starter.suggested || lock.current) return;
    lock.current=true;
    setChoosing(true);
    try { await starter.suggested.choose(); }
    finally { lock.current=false; setChoosing(false); }
  };
  const prompt = write
    ? tr("请给专注花园增加浅色和深色主题切换按钮。切换时保留计时进度和任务列表，并检查手机布局。")
    : tr("请解释专注花园的计时器和任务列表是如何工作的，并指出适合添加主题切换的位置。");
  return (
    <section data-first-task="" className="relative max-w-[540px] mx-auto rounded-2xl border border-line bg-surface text-left p-4">
      <header className="flex gap-2 items-center">
        <Sprout size={18} aria-hidden="true" className="text-ok"/>
        <h2 className="text-[15px] flex-1 font-semibold">{tr("专注花园")}</h2>
        <button type="button" className="p-1 cursor-pointer rounded-md text-ink-muted hover:bg-hover"
          onClick={starter.dismiss} aria-label={tr("关闭示例引导")}><X size={15}/></button>
      </header>
      <p className="mt-1 mb-3 text-xs text-ink-secondary leading-5">
        {tr("这是你的独立副本。预览后可开启交互，试试计时器和任务列表。")}
        {!starter.isGit && <> {starter.gitTimedOut
          ? tr("Git 超时，示例已保存，未创建初始提交。仍可预览和编辑。")
          : tr("此示例未启用 Git，可直接预览和编辑。")}</>}
      </p>
      <div className="flex flex-wrap gap-2">
        {starter.preview && <Button type="button" size="sm" variant="primary" data-sample-preview="" onClick={starter.preview}>
          <Eye size={14}/>{tr("预览示例")}
        </Button>}
        {starter.edit && <Button type="button" size="sm" data-sample-edit="" onClick={starter.edit}>
          <Code2 size={14}/>{tr("编辑样式")}
        </Button>}
      </div>
      <div className="border-t border-line mt-3 pt-3 space-y-2">
        <p className="text-[13px] leading-5">{prompt}</p>
        <div className="flex gap-2 items-center flex-wrap">
          {!connect && starter.suggested && <Button type="button" size="sm" data-sample-lead=""
            disabled={disabled || choosing} onClick={()=>void choose()}>
            {tr("将已验证的 {0} 设为示例负责人",starter.suggested.name)}
          </Button>}
          <Button type="button" size="sm" data-sample-prompt="" disabled={disabled || choosing}
            onClick={connect ?? team ?? (()=>fill(prompt))}>
            <PencilLine size={13}/>{connect ? tr("连接 Agent") : team ? tr("选择负责人") : tr("填入示例需求")}
          </Button>
          <span className="text-xs text-ink-muted">{connect ? tr("本地体验无需账号。") :
            team ? tr("选择可用成员后再填写需求。") : tr("只填入草稿，由你确认发送。")}</span>
        </div>
      </div>
    </section>
  );
}
