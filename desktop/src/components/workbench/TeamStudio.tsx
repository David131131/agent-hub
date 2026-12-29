import { PixelBoardStudio } from '../pixel/PixelBoardStudio';
import { shouldShowMascot, useMascotMode } from '../pixel/registry';
import { teamDesks, type DeskContext } from '../pixel/teamDesks';
import { useWorkbench } from './index';

export function TeamStudio({compact, ...context}: DeskContext & {compact?: boolean}) {
  const mode = useMascotMode();
  const shell = useWorkbench();
  if (mode === 'off' || !shell?.config || shell.dir !== context.workspace.path) return null;
  const team = teamDesks(shell.config, {...context,
    locate: shell.onStudioTask ? target=>shell.onStudioTask?.({dir:context.workspace.path,...target}) : context.locate,
    onOpen(target) {
      if (target.kind === 'member') shell.request('new', target.agent);
      context.onOpen(target);
    },
  });
  if (!team.length || !shouldShowMascot(mode, team.some(s => s.status === 'running' || s.status === 'queued'))) return null;
  return <div className="app-no-drag shrink-0 min-w-0 mx-4 mt-2 mb-1">
    <PixelBoardStudio key={shell.dir} team={team} compact={compact}/>
  </div>;
}
