import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface ActionDock {
  sessionId: string;
  runId: string;
  head?: string;
  node: HTMLElement;
}
export const ActionContext = createContext<ActionDock | null>(null);

// Reuse the original session's command handlers, locks and approvals.
export function RoundActions({ sessionId, runId, head, children }: Omit<ActionDock,'node'> & {children:ReactNode}) {
  const slot = useContext(ActionContext);
  if (!slot || slot.runId !== runId || slot.head !== head || slot.sessionId !== sessionId) return <>{children}</>;
  return createPortal(children, slot.node);
}
