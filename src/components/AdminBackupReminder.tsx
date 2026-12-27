import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { getAuthUser, getVerifiedUserRole } from '../lib/auth';
import { backupSchedule } from '../lib/backupSchedule';

const changed = 'tejas:backup-reminder';

export function AdminBackupReminder({ indicator = false }: { indicator?: boolean }) {
  if (getVerifiedUserRole() !== 'admin') return null;
  const user = getAuthUser();
  const id = user?.sub || user?.username;
  if (!id) return null;
  return <Reminder key={id} storageKey={`tejas:weekly-backup:${id}`} indicator={indicator} />;
}

function Reminder({ storageKey, indicator }: { storageKey: string; indicator: boolean }) {
  const [now, setNow] = useState(Date.now);
  const [completed, setCompleted] = useState(0);
  const [error, setError] = useState(false);
  const { cycle, done, due, next } = backupSchedule(now, completed);

  useEffect(() => {
    function refresh() {
      setNow(Date.now());
      try {
        setCompleted(Number(localStorage.getItem(storageKey)));
      } catch {
        setError(true);
      }
    }
    refresh();
    const timer = window.setTimeout(refresh, Math.min(next - Date.now(), 604800000));
    window.addEventListener(changed, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(changed, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [storageKey, next]);

  function toggle() {
    try {
      if (done) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(cycle));
      setError(false);
      window.dispatchEvent(new Event(changed));
    } catch {
      setError(true);
    }
  }

  if (indicator) return due ? (
    <span title="Weekly Firestore backup due" className="absolute -right-0.5 -top-0.5 size-3 rounded-full bg-amber-500 ring-2 ring-surface" />
  ) : null;

  const date = new Date(due ? cycle : next).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
  });
  return (
    <section className="liquid-glass premium-border rounded-3xl p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-bold text-on-surface">
          <CalendarClock size={20} aria-hidden="true" /> Weekly Firestore backup
        </h2>
        <span role="status" className="rounded-full bg-surface-container px-3 py-1 text-xs font-bold text-on-surface">
          {due ? 'Due' : done ? 'Marked done · Next' : 'Next'} {date}
        </span>
      </div>
      <p className="mt-2 text-sm font-semibold text-on-surface">Every Monday at 10:00 AM IST</p>
      <p className="mt-2 break-words text-sm leading-6 text-secondary">
        Create the backup manually. Download <code>PRIVATE-firestore.json.gz</code> and <code>PRIVATE.sha256</code>.
        Verify the SHA-256 checksum locally and keep both files private and out of GitHub.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {(due || done) && <button type="button" onClick={toggle}
          className="min-h-11 rounded-xl bg-primary px-4 text-sm font-bold text-on-primary">
          {done ? 'Undo' : 'Mark done'}
        </button>}
        <p className="text-xs text-secondary">{error ? 'Unable to save progress in this browser.' : 'Completion is saved only in this browser.'}</p>
      </div>
    </section>
  );
}
