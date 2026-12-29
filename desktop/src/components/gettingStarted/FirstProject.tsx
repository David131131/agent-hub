import { useRef, useState } from 'react';
import { FolderPlus, Plug, Sprout } from 'lucide-react';
import { tr } from '../../i18n';
import type { AgentId } from '../../shared/types';
import { Button } from '../ui/Button';
import { PixelWelcomeRow } from '../pixel/PixelStage';
import { useMascotMode } from '../pixel/registry';
import { starterMessage } from './state';

export function FirstProject({agents, create, connect, sample}:{
  agents: AgentId[];
  create: () => void;
  connect?: () => void;
  sample?: () => Promise<void>;
}) {
  const mode = useMascotMode();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const open = async () => {
    if (lock.current || !sample) return;
    lock.current = true;
    setWaiting(true);
    setError('');
    try { await sample(); }
    catch (err) { setError(starterMessage(err)); }
    finally { lock.current=false; setWaiting(false); }
  };
  return <div data-first-project="" className="h-full flex flex-col justify-center items-center gap-4 px-5 text-sm text-ink-secondary">
    {mode==='always' && !!agents.length && <PixelWelcomeRow agents={agents.slice(0,5)}/>}
    <h2 className="text-lg text-ink font-semibold">{tr("选择项目开始对话")}</h2>
    <div className="flex flex-wrap justify-center items-center gap-2">
      <Button variant="primary" disabled={waiting} onClick={create}>
        <FolderPlus size={15}/>{tr("新建或导入项目")}
      </Button>
      {sample && <Button disabled={waiting} onClick={()=>void open()}>
        <Sprout size={15}/>{tr("创建示例项目")}
      </Button>}
      {connect && <Button variant="ghost" disabled={waiting} onClick={connect}>
        <Plug size={15}/>{tr("继续设置连接")}
      </Button>}
    </div>
    {sample && <p className="max-w-sm text-center text-xs leading-5">{tr("示例可离线预览和编辑，保存在你选择的位置。")}</p>}
    {error && <p className="text-xs text-err" role="alert">{error}</p>}
  </div>;
}
