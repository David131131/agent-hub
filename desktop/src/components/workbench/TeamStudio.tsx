import { PixelBoardStudio } from '../pixel/PixelBoardStudio';
import { shouldShowMascot, useMascotMode } from '../pixel/registry';
import { teamDesks, type DeskContext } from '../pixel/teamDesks';
import { useWorkbench } from './index';

export function TeamStudio({compact, ...context}: DeskContext & {compact?: boolean}) {
  const mode = useMascotMode();
  const shell = useWorkbench();
  if (mode === 'off' || !shell?.config || shell.dir !== context.workspace.path) return null;
  const team = teamDesks(shell.config, {...context, onOpen(target) {
    if (target.kind === 'member') shell.request('new', target.agent);
    context.onOpen(target);
  }});
  if (!team.length || !shouldShowMascot(mode, team.some(s => s.status !== 'idle'))) return null;
  return <div className="app-no-drag shrink-0 min-w-0 mx-4 mt-2 mb-1">
    <PixelBoardStudio team={team} compact={compact}/>
  </div>;
}
