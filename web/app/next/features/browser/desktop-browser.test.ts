import { describe, expect, it, vi } from 'vitest';
import {
  DesktopBrowserRelay,
  desktopBrowserStore,
  desktopSocketPath,
  type DesktopBrowserStatus,
} from './desktop-browser';
import { flush } from '@/next/core/store';
import type { MachineId } from '@/next/protocol/v2';

const status = (state: DesktopBrowserStatus['state'], enabled = true): DesktopBrowserStatus => ({
  available: true,
  enabled,
  state,
  downloaded: 0,
  device: 'a1b2c3d4e5f60718',
  computer: "Studio's MacBook",
});

class FakeSocket {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor(public url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({});
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
}

const shell = () => {
  let listener: ((p: { status?: Record<string, unknown>; messages?: string[] }) => void) | null = null;
  const call = vi.fn(() => Promise.resolve(undefined));
  return {
    native: {
      call,
      on: (_: string, cb: typeof listener) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
    } as never,
    call,
    emit: (p: { status?: DesktopBrowserStatus; messages?: string[] }) => listener?.(p as never),
    listening: () => listener !== null,
  };
};

describe('desktop browser relay', () => {
  it('names the computer to the runtime', () => {
    expect(desktopSocketPath(status('running'))).toBe(
      "/api/agent-browser/desktop?device=a1b2c3d4e5f60718&name=Studio's%20MacBook",
    );
  });

  it('carries CDP both ways while the browser runs, and reconnects after a drop', () => {
    vi.useFakeTimers();
    const s = shell();
    const sockets: FakeSocket[] = [];
    const relay = new DesktopBrowserRelay(s.native, 'm1' as MachineId, status('starting'), (url) => {
      const ws = new FakeSocket(url);
      sockets.push(ws);
      return ws;
    });
    expect(sockets).toHaveLength(0);
    s.emit({ status: status('running') });
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toContain('/api/agent-browser/desktop?device=a1b2c3d4e5f60718');
    sockets[0].open();
    flush();
    expect(desktopBrowserStore.get().linked).toBe(true);

    sockets[0].onmessage?.({ data: '{"id":7,"method":"Browser.getVersion"}' });
    expect(s.call).toHaveBeenCalledWith('browser.helper.send', {
      message: '{"id":7,"method":"Browser.getVersion"}',
    });
    s.emit({ messages: ['{"id":7,"result":{}}', '{"method":"Target.targetCreated"}'] });
    expect(sockets[0].sent).toEqual(['{"id":7,"result":{}}', '{"method":"Target.targetCreated"}']);

    // The runtime went away: the page tries again.
    sockets[0].readyState = 3;
    sockets[0].onclose?.({});
    flush();
    expect(desktopBrowserStore.get().linked).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);

    // The browser crashed: no link until it runs again.
    s.emit({ status: status('failed') });
    expect(sockets[1].closed).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);

    relay.stop();
    expect(s.listening()).toBe(false);
    vi.useRealTimers();
  });
});
