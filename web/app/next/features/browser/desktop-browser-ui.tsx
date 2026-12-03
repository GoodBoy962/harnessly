// Settings → Browser in the desktop app: «Browser on this computer». Shown only where the shell can run it.
import { useEffect, useState } from 'react';
import type { MachineId } from '@/next/protocol/v2';
import { useMachine } from '@/next/stores/machines';
import { Group } from '@/next/features/settings/rows';
import { bp } from '@/next/features/browser/profile-fields';
import {
  setDesktopBrowser,
  startDesktopBrowser,
  useDesktopBrowser,
} from '@/next/features/browser/desktop-browser';

/** Starts the relay on page load when this computer's browser is on; renders nothing. */
export function DesktopBrowserBoot() {
  useEffect(() => {
    void startDesktopBrowser().catch(() => {});
  }, []);
  return null;
}

export function DesktopBrowserGroup({ machine }: { machine: MachineId }) {
  const { available, status, machine: used, linked } = useDesktopBrowser();
  const other = useMachine(used && used !== machine ? used : null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (!available || !status) return null;
  const here = status.enabled && used === machine;
  const apply = async (enabled: boolean) => {
    setBusy(true);
    setFailure(null);
    try {
      await setDesktopBrowser(machine, enabled);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  let state: string | null = null;
  if (here) {
    if (status.state === 'downloading')
      state = bp('desktopDownloading', { size: Math.round(status.downloaded / 1e6) });
    else if (status.state === 'starting') state = bp('desktopStarting');
    else if (status.state === 'running')
      state = linked
        ? bp('desktopLinked', { profile: `Browser on ${status.computer || 'this computer'}` })
        : bp('desktopLinking');
    else if (status.state === 'failed') state = bp('desktopFailed', { error: status.error ?? '' });
  }
  return (
    <Group title={bp('desktopTitle')}>
      <div className="hx-browser-profiles__form">
        {failure && (
          <p role="alert" className="hx-create__err">
            {failure}
          </p>
        )}
        <p>{bp('desktopNote')}</p>
        <label className="hx-browser-profiles__check">
          <input
            type="checkbox"
            checked={here}
            disabled={busy}
            onChange={(e) => void apply(e.target.checked)}
          />
          {bp('desktopOn')}
        </label>
        {status.enabled && used && used !== machine && (
          <p role="status">{bp('desktopOther', { machine: other?.machine.name ?? used })}</p>
        )}
        {state && <p role="status">{state}</p>}
        {here && status.state === 'failed' && (
          <button type="button" className="hx-btn" disabled={busy} onClick={() => void apply(true)}>
            {bp('desktopRetry')}
          </button>
        )}
      </div>
    </Group>
  );
}
