import { useEffect, useRef, useState, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import {
  checkForUpdate, snoozeUpdate, skipUpdateVersion,
  type UpdateCheck, type SnoozeDuration,
} from './update';

// These routes usually contain work in progress that must keep keyboard focus.
const SUPPRESSED = ['/terminal', '/files'];

export function useUpdatePrompt() {
  const location = useLocation();
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [open, setOpen] = useState(false);
  const shownFor = useRef<string | null>(null);
  const pending = useRef(false);
  const suppressed = SUPPRESSED.some(path => location.pathname === path || location.pathname.startsWith(`${path}/`));

  useEffect(() => {
    let alive = true;
    checkForUpdate().then(result => { if (alive) setCheck(result); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!check?.updateAvailable || !check.notify?.notify || !check.latestVersion || suppressed) return;
    if (shownFor.current === check.latestVersion) return;
    shownFor.current = check.latestVersion;
    setOpen(true);
  }, [check, suppressed]);

  // Close only after the server has stored the choice. Rejections reach the
  // modal, which keeps the release visible with an error and a retry action.
  const snooze = useCallback(async (duration: SnoozeDuration) => {
    if (pending.current) return;
    pending.current = true;
    try {
      const config = await snoozeUpdate(duration);
      setCheck(previous => previous ? { ...previous, config } : previous);
      setOpen(false);
    } finally {
      pending.current = false;
    }
  }, []);

  const skip = useCallback(async () => {
    if (pending.current || !check?.latestVersion) return;
    pending.current = true;
    try {
      const config = await skipUpdateVersion(check.latestVersion);
      setCheck(previous => previous ? { ...previous, config } : previous);
      setOpen(false);
    } finally {
      pending.current = false;
    }
  }, [check?.latestVersion]);

  const close = useCallback(() => setOpen(false), []);
  return { check, open: open && !suppressed, close, snooze, skip };
}
