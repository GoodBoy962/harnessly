// The agent's browser on this computer: in the desktop app on a Mac, a Chromium the shell downloads on first
// use and runs as a separate process. The page carries its CDP between the shell (browser.helper.*) and the runtime of
// the machine the person chose (/api/agent-browser/desktop), where it is the profile «Browser on <computer>» and the
// agent's chrome_* tools drive it like any attached Chrome. Off until the person turns it on in Settings → Browser.
import { createStore, useStore } from '@/next/core/store';
import { runtimeSocket } from '@/next/core/net/machine';
import { nativeShell, type INativeShell } from '@/next/lib/native/native';
import type { NativeMethods } from '@/next/lib/native/schema.gen';
import type { MachineId } from '@/next/protocol/v2';

export type DesktopBrowserStatus = NativeMethods['browser.helper.status']['result'];

export interface IDesktopBrowser {
  /** The shell can run it here (the desktop app on macOS or Linux). */
  available: boolean;
  status: DesktopBrowserStatus | null;
  /** The machine whose agents use it. */
  machine: MachineId | null;
  /** The page's link to that machine is up. */
  linked: boolean;
}

const MACHINE_KEY = 'harnessly.desktopBrowser.machine';
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

export const desktopBrowserStore = createStore<IDesktopBrowser>({
  available: false,
  status: null,
  machine: null,
  linked: false,
});
export const useDesktopBrowser = () => useStore(desktopBrowserStore);

const patch = (next: Partial<IDesktopBrowser>) =>
  desktopBrowserStore.update((prev) => ({ ...prev, ...next }));

const keptMachine = (): MachineId | null => {
  try {
    return (localStorage.getItem(MACHINE_KEY) as MachineId | null) || null;
  } catch {
    return null;
  }
};
const keepMachine = (m: MachineId | null) => {
  try {
    if (m) localStorage.setItem(MACHINE_KEY, m);
    else localStorage.removeItem(MACHINE_KEY);
  } catch {
    /* the choice then lives as long as the page */
  }
};

/** The runtime's socket of this computer's browser. */
export const desktopSocketPath = (status: Pick<DesktopBrowserStatus, 'device' | 'computer'>) =>
  `/api/agent-browser/desktop?device=${encodeURIComponent(status.device)}&name=${encodeURIComponent(status.computer)}` as const;

interface ISocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

/** Carries CDP both ways while the browser runs and the person keeps it on; reconnects after a drop. One per page. */
export class DesktopBrowserRelay {
  private ws: ISocketLike | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tries = 0;
  private stopped = false;
  private offEvent: () => void;

  constructor(
    private native: Pick<INativeShell, 'call' | 'on'>,
    private machine: MachineId,
    private status: DesktopBrowserStatus,
    private socket: (url: string) => ISocketLike = (url) => new WebSocket(url) as unknown as ISocketLike,
  ) {
    this.offEvent = native.on('browser.helper', (payload) => {
      if (payload.status) this.onStatus(payload.status as DesktopBrowserStatus);
      for (const message of payload.messages ?? []) {
        if (this.ws?.readyState === 1) this.ws.send(message);
      }
    });
    this.onStatus(status);
  }

  onStatus(status: DesktopBrowserStatus) {
    this.status = status;
    patch({ status });
    if (status.enabled && status.state === 'running') this.connect();
    else this.disconnect();
  }

  private connect() {
    if (this.stopped || this.ws || this.timer) return;
    const ws = this.socket(runtimeSocket(desktopSocketPath(this.status), this.machine));
    this.ws = ws;
    ws.onopen = () => {
      this.tries = 0;
      patch({ linked: true });
    };
    // A message of the runtime's CDP client goes to the browser as it is.
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string')
        void this.native.call('browser.helper.send', { message: ev.data }).catch(() => {});
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      patch({ linked: false });
      if (this.stopped || this.status.state !== 'running') return;
      const wait = RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)];
      this.timer = setTimeout(() => {
        this.timer = null;
        this.connect();
      }, wait);
    };
  }

  private disconnect() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'browser stopped');
    patch({ linked: false });
  }

  stop() {
    this.stopped = true;
    this.offEvent();
    this.disconnect();
  }
}

let relay: DesktopBrowserRelay | null = null;
let started = false;

/** Starts the relay on page load when this computer's browser is on (the shell then starts it). Called once. */
export async function startDesktopBrowser(): Promise<void> {
  if (started) return;
  started = true;
  const native = await nativeShell();
  if (!native?.has('browser.helper.status') || !native.has('browser.helper')) return;
  const status = await native.call('browser.helper.status');
  const machine = keptMachine();
  patch({ available: status.available, status, machine });
  if (status.enabled && machine) relay = new DesktopBrowserRelay(native, machine, status);
}

/** Turns this computer's browser on for the agents of machine, or off. */
export async function setDesktopBrowser(machine: MachineId, enabled: boolean): Promise<void> {
  const native = await nativeShell();
  if (!native?.has('browser.helper.enable')) throw new Error('not in the desktop app');
  relay?.stop();
  relay = null;
  keepMachine(enabled ? machine : null);
  patch({ machine: enabled ? machine : null });
  const status = await native.call('browser.helper.enable', { enabled });
  patch({ status });
  if (enabled) relay = new DesktopBrowserRelay(native, machine, status);
}
