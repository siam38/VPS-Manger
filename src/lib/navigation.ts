import { useEffect, useRef } from 'react';
import { useBlocker } from 'react-router-dom';
import { useToast } from './toast';

export interface NavigationWarning {
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
}
const warnings = new Map<symbol, NavigationWarning>();

/** Logout sits outside the router, but must honor the same unsaved-work guard. */
export function getNavigationWarning(): NavigationWarning | undefined {
  return Array.from(warnings.values())[0];
}

/** Protect client-side links and browser Back/Forward before a workspace unmounts. */
export function useNavigationGuard(when: boolean, warning: NavigationWarning) {
  const toast = useToast();
  const key = useRef(Symbol('workspace'));
  const currentWarning = useRef(warning);
  const confirming = useRef(false);
  const mounted = useRef(true);
  currentWarning.current = warning;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => when && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; warnings.delete(key.current); };
  }, []);
  useEffect(() => {
    if (when) warnings.set(key.current, warning);
    else warnings.delete(key.current);
    return () => { warnings.delete(key.current); };
  }, [when, warning.title, warning.description, warning.confirmLabel, warning.danger]);
  useEffect(() => {
    if (blocker.state !== 'blocked' || confirming.current) return;
    confirming.current = true;
    void toast.confirm(currentWarning.current).then(leave => {
      if (!mounted.current) return;
      if (leave) blocker.proceed();
      else blocker.reset();
    }).finally(() => { confirming.current = false; });
  }, [blocker, toast]);
}
