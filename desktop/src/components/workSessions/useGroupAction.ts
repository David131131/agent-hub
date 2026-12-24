import { useLayoutEffect, useRef, useState } from 'react';
import { failure } from './useWorkState';

export function useGroupAction() {
  const [error, fail] = useState('');
  const [pending, set] = useState(false);
  const lock = useRef(false);
  const alive = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  async function run(operation: () => Promise<void>, done?: () => void) {
    if (lock.current) return;
    lock.current = true;
    set(true);
    fail('');
    try {
      await operation();
      if (alive.current) done?.();
    } catch(e) {
      if (alive.current) fail(failure(e));
    } finally {
      lock.current = false;
      if (alive.current) set(false);
    }
  }
  return {error, pending, run, alive};
}
