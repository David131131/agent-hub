import { useEffect, useRef, useState } from 'react';
import { tr } from '../../i18n/index.js';
import type { ReferenceItem } from '../../shared/references.js';
import type { Request } from './ReferencePicker';
import { libraryMessage, pinKey } from './model';

type Listing = { items: ReferenceItem[]; next?: number; error?: string; warning?: string; pending?: boolean };
const empty: Listing = { items: [], pending: true };

export function useListing(request: Request, scope: ReferenceItem['scope'], query: string) {
  const [offset, page] = useState(0);
  const [version, bump] = useState(0);
  const [list, set] = useState<Listing>(empty);
  const [previous, remember] = useState({ scope, query });
  const loading = useRef(false);
  if (previous.scope !== scope || previous.query !== query) {
    remember({ scope, query });
    set(empty);
    page(0);
  }
  const reload = () => { page(0); set(empty); bump(n => n + 1); };
  useEffect(() => {
    let current = true;
    loading.current = true;
    const fetchPage = async () => {
      try {
        const result = await request({ type: 'list', scope, query, offset });
        if (!current) return;
        set(prev => {
          const found = new Map<string, ReferenceItem>();
          if (offset) for (const item of prev.items) found.set(pinKey(item), item);
          for (const item of result.items) found.set(pinKey(item), item);
          return {
            items: [...found.values()], warning: result.warning || (offset ? prev.warning : undefined),
            next: result.next !== undefined && result.next > offset ? result.next : undefined,
          };
        });
      } catch (e) {
        if (current) set(prev => ({ ...prev, pending: false, error: libraryMessage(e, tr("读取素材库失败，请重试。")) }));
      } finally {
        if (current) loading.current = false;
      }
    };
    const timer = window.setTimeout(fetchPage, !offset && query ? 140 : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [scope, query, offset, version, request]);

  function more() {
    if (!loading.current && list.next !== undefined && !list.pending) {
      loading.current = true;
      set(prev => ({ ...prev, pending: true }));
      page(list.next);
    }
  }
  return { ...list, more, reload };
}
