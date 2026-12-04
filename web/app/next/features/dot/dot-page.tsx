import { useEffect, useRef, useState } from 'react';
import { CardReply } from '@/next/bindings/reply-field';
import { ReplyMachine } from '@/next/features/composer/reply-field';
import { chatTarget, openConversation } from '@/next/features/app-views/agents';
import type { MachineId } from '@/next/protocol/v2';
import Icon from '@/next/ui/icon';
import {
  deleteDotWatchItem,
  fetchDotState,
  openDotMessage,
  pinDotMessage,
  pauseDotWatch,
  runDotAction,
  sendDotMessage,
  setDotPaused,
  updateDotSource,
  type IDotAttachment,
  type IDotMessage,
  type IDotState,
  type IDotWatchItem,
} from '@/next/features/dot/api';
import { DotResultCard } from '@/next/features/dot/result-card';
import '@/next/features/dot/dot.css';

export interface IDotPageProps {
  onOpenDrawer?: () => void;
  /** The machine whose voice the composer dictates with; without one the field is text only. */
  machine?: MachineId | null;
}

type TPaneTab = 'detail' | 'watch';

const formatTime = (ms: number): string => {
  try {
    return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
  } catch {
    return '';
  }
};

const formatWake = (ms?: number): string => {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
};

const DotPage = ({ onOpenDrawer, machine = null }: IDotPageProps) => {
  const [state, setState] = useState<IDotState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<IDotMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [paneTab, setPaneTab] = useState<TPaneTab | null>(null);
  const [selectedAtt, setSelectedAtt] = useState<IDotAttachment | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[] | null>(null);
  const feed = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ x: number; y: number; timer: number } | null>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(null);
        setSelection(null);
        setPaneTab(null);
      }
    };
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
      if (gesture.current) window.clearTimeout(gesture.current.timer);
    };
  }, []);
  useEffect(() => {
    if (atBottom.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [state?.messages]);
  const [awaitingReplyUntil, setAwaitingReplyUntil] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchDotState()
      .then((next) => {
        if (!cancelled) {
          setState(next);
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) setError('Не удалось загрузить Дот');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const fastPoll = (state?.activeSlots ?? 0) > 0 || awaitingReplyUntil > 0;
  useEffect(() => {
    let cancelled = false;
    const ms = fastPoll ? 4_000 : 20_000;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchDotState()
        .then((next) => {
          if (cancelled) return;
          setState(next);
          setError(null);
          if (awaitingReplyUntil > 0 && Date.now() >= awaitingReplyUntil) {
            setAwaitingReplyUntil(0);
          } else if (
            awaitingReplyUntil > 0 &&
            next.messages.at(-1)?.role === 'dot' &&
            next.activeSlots === 0
          ) {
            setAwaitingReplyUntil(0);
          }
        })
        .catch(() => {});
    }, ms);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [fastPoll, awaitingReplyUntil]);

  useEffect(() => {
    if (menu) document.getElementById(`dot-message-${menu}`)?.scrollIntoView?.({ block: 'center' });
  }, [menu]);

  const handleSend = async (value = draft, context = replyTo) => {
    const text = value.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const { message, reply, runId } = await (context
        ? sendDotMessage(text, context.id)
        : sendDotMessage(text));
      setDraft('');
      setReplyTo(null);
      if (runId) atBottom.current = true;
      setAwaitingReplyUntil(runId ? Date.now() + 90_000 : 0);
      setState((prev) => {
        if (!prev) return prev;
        const earlier = prev.messages.filter((entry) => entry.id !== message.id && entry.id !== reply?.id);
        return { ...prev, messages: [...earlier, message, ...(reply ? [reply] : [])] };
      });
    } finally {
      setSending(false);
    }
  };

  const handleAction = async (msg: IDotMessage, actionId: string, doneText?: string) => {
    const key = `${msg.id}:${actionId}`;
    if (busyAction === key) return;
    setBusyAction(key);
    setActionError(null);
    try {
      const { message } = await runDotAction(msg.id, actionId, doneText);
      setState((prev) =>
        prev
          ? {
              ...prev,
              messages: prev.messages.map((m) => (m.id === message.id ? message : m)),
            }
          : prev,
      );
    } catch {
      setActionError('Не удалось выполнить действие');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePause = async () => {
    if (!state) return;
    const { paused } = await setDotPaused(!state.paused);
    setState((prev) => (prev ? { ...prev, paused } : prev));
  };

  const handleRemoveWatch = async (id: string) => {
    await deleteDotWatchItem(id);
    setState((prev) => (prev ? { ...prev, watchItems: prev.watchItems.filter((w) => w.id !== id) } : prev));
  };

  const toggleWatch = async (item: IDotWatchItem) => {
    try {
      const updated = await pauseDotWatch(item.id, !item.paused);
      setState(
        (prev) =>
          prev && {
            ...prev,
            watchItems: prev.watchItems.map((it) =>
              it.id === item.id ? { ...it, ...updated, paused: Boolean(updated.paused) } : it,
            ),
          },
      );
    } catch {
      setActionError('Не удалось изменить ожидание');
    }
  };

  const openAttachment = (att: IDotAttachment) => {
    setSelectedAtt(att);
    setPaneTab('detail');
  };

  const messages = state?.messages ?? [];
  const visible = messages.filter((m) => m.attachment?.kind !== 'scout_summary');
  const today = new Date().toDateString();
  const quietToday = !visible.some((m) => new Date(m.createdAt).toDateString() === today);
  const pinned = state?.pinnedMessages ?? visible.filter((m) => m.pinned);
  const sources = state?.sources ?? [];
  const watchItems = state?.watchItems ?? [];
  const hasBroken = sources.some((source) => source.broken);
  const changeSource = async (id: string, kind: string) => {
    try {
      const updated = await updateDotSource(id, kind);
      setState((prev) => prev && { ...prev, sources: updated.sources });
    } catch {
      setActionError('Не удалось изменить источник');
    }
  };
  const chooseReply = (message: IDotMessage) => {
    setMenu(null);
    setReplyTo(message);
    document
      .querySelector<HTMLElement>('.hx-dot__comp textarea, .hx-dot__comp [contenteditable="true"]')
      ?.focus();
  };
  const cancelGesture = () => {
    if (gesture.current) window.clearTimeout(gesture.current.timer);
  };
  const pin = async (m: IDotMessage) => {
    setMenu(null);
    try {
      const { message } = await pinDotMessage(m.id, !m.pinned);
      setState(
        (prev) =>
          prev && {
            ...prev,
            messages: prev.messages.map((entry) => (entry.id === m.id ? message : entry)),
            pinnedMessages: [
              ...(message.pinned ? [message] : []),
              ...(prev.pinnedMessages ?? prev.messages.filter((entry) => entry.pinned)).filter(
                (entry) => entry.id !== message.id,
              ),
            ],
          },
      );
    } catch {
      setActionError('Не удалось закрепить сообщение');
    }
  };
  const open = async (m: IDotMessage) => {
    setMenu(null);
    try {
      const { conversationId } = await openDotMessage(m.id);
      const chat = chatTarget(`chat:${conversationId}`);
      if (chat) openConversation(chat);
    } catch {
      setActionError('Не удалось открыть чат');
    }
  };
  const action = (m: IDotMessage, act: NonNullable<IDotMessage['actions']>[number]) => {
    setMenu(null);
    if (act.kind === 'open_chat' && m.workerChatId) {
      const chat = chatTarget(`chat:${m.workerChatId}`);
      if (chat) openConversation(chat);
    } else if (act.kind === 'open_pane' && m.attachment) {
      openAttachment(m.attachment);
    } else if (act.kind === 'edit') {
      chooseReply(m);
      setDraft(act.payload || '');
    } else {
      void handleAction(m, act.id, act.doneText);
    }
  };

  return (
    <div className="hx-dot" data-testid="dot-page">
      <header className="hx-dot__head hx-dot__column">
        {onOpenDrawer && (
          <button className="hx-dot__ib hx-dot__menu" type="button" aria-label="Меню" onClick={onOpenDrawer}>
            <Icon name="menu" size="sm" />
          </button>
        )}
        <b>{selection ? `Выбрано ${selection.length}` : 'Дот'}</b>
        {selection ? (
          <>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(
                  visible
                    .filter((m) => selection.includes(m.id))
                    .map((m) => m.body)
                    .join('\n'),
                );
                setSelection(null);
              }}
            >
              Копировать
            </button>
            <button type="button" onClick={() => setSelection(null)}>
              Отмена
            </button>
          </>
        ) : (
          <button
            type="button"
            className="hx-dot__watch-button"
            aria-label="На контроле"
            aria-expanded={paneTab === 'watch'}
            onClick={() => setPaneTab('watch')}
          >
            Что отслеживаю{hasBroken && <i aria-label="Есть ошибки" />}
          </button>
        )}
      </header>

      <div
        className="hx-dot__feed"
        ref={feed}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
        }}
      >
        <div className="hx-dot__column hx-dot__stream">
          {loading && <p className="hx-dot__muted">Загрузка…</p>}
          {error && <p role="alert">{error}</p>}
          {!loading && !error && !visible.length && <p className="hx-dot__muted">Пока тихо</p>}
          {visible.map((m, n) => {
            const previous = visible[n - 1];
            const timeBreak = !previous || m.createdAt - previous.createdAt >= 15 * 60_000;
            const own = m.role === 'user';
            const selected = selection?.includes(m.id);
            const opened = menu === m.id;
            const primary =
              m.actions?.find((a) => !a.done && a.primary) ??
              m.actions?.find((a) => !a.done && a.kind !== 'dismiss');
            const completed = m.actions?.find((a) => a.done && a.doneText);
            const firstSentence = !own && /^([^.!?]{1,28}[.!?])\s(.+)/s.exec(m.body);
            const url = m.attachment?.meta?.url;
            const lastUser = visible
              .slice(0, n)
              .filter((entry) => entry.role === 'user')
              .at(-1);
            const quote =
              m.replyTo &&
              (own || lastUser?.id !== m.replyTo) &&
              visible.find((entry) => entry.id === m.replyTo);
            return (
              <div key={m.id} className="hx-dot__group" data-open={opened}>
                {timeBreak && (
                  <div className="hx-dot__time">
                    {previous &&
                    new Date(previous.createdAt).toDateString() === new Date(m.createdAt).toDateString()
                      ? formatTime(m.createdAt)
                      : formatWake(m.createdAt)}
                  </div>
                )}
                <article
                  id={`dot-message-${m.id}`}
                  className={`hx-dot__row ${own ? 'hx-dot__row--own' : ''}`}
                  data-selected={selected}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu(m.id);
                  }}
                  onDoubleClick={() => chooseReply(m)}
                  onPointerDown={(e) => {
                    if (e.pointerType === 'mouse') return;
                    cancelGesture();
                    gesture.current = {
                      x: e.clientX,
                      y: e.clientY,
                      timer: window.setTimeout(() => setMenu(m.id), 500),
                    };
                  }}
                  onPointerMove={(e) => {
                    const start = gesture.current;
                    if (start && (Math.abs(e.clientX - start.x) > 10 || Math.abs(e.clientY - start.y) > 10))
                      cancelGesture();
                  }}
                  onPointerUp={(e) => {
                    const start = gesture.current;
                    cancelGesture();
                    gesture.current = null;
                    if (start && start.x - e.clientX > 56 && Math.abs(start.y - e.clientY) < 40)
                      chooseReply(m);
                  }}
                  onPointerCancel={() => {
                    cancelGesture();
                    gesture.current = null;
                  }}
                >
                  {selection && (
                    <input
                      type="checkbox"
                      aria-label="Выделить сообщение"
                      checked={selected}
                      onChange={(e) =>
                        setSelection(
                          e.target.checked ? [...selection, m.id] : selection.filter((id) => id !== m.id),
                        )
                      }
                    />
                  )}
                  {!own && (!previous || previous.role !== 'dot' || timeBreak) && (
                    <span className="hx-dot__author">
                      <i />
                      Дот
                    </span>
                  )}
                  <div className="hx-dot__bubble">
                    {quote && (
                      <a className="hx-dot__quote" href={`#dot-message-${quote.id}`}>
                        {quote.body}
                      </a>
                    )}
                    <p>
                      {firstSentence ? (
                        <>
                          <strong>{firstSentence[1]}</strong> {firstSentence[2]}
                        </>
                      ) : (
                        m.body
                      )}
                    </p>
                    {m.telegramSentAt && <span className="hx-dot__muted">Продублировано в Telegram</span>}
                    {m.result ? (
                      <DotResultCard
                        result={m.result}
                        onChoice={(value) => void handleSend(value, m)}
                        workerChatId={m.workerChatId}
                        workerMachineId={m.workerMachineId}
                      />
                    ) : m.attachment?.kind === 'doc' && url?.startsWith('https://') ? (
                      <DotResultCard
                        result={{ kind: 'doc', title: m.attachment.title, url }}
                        onChoice={() => {}}
                      />
                    ) : (
                      m.attachment && (
                        <button type="button" onClick={() => openAttachment(m.attachment!)}>
                          {m.attachment.title}
                        </button>
                      )
                    )}
                    {completed ? (
                      <span className="hx-dot__muted">{completed.doneText}</span>
                    ) : (
                      primary && (
                        <button
                          type="button"
                          className="hx-dot__action"
                          disabled={busyAction === `${m.id}:${primary.id}`}
                          onClick={() => action(m, primary)}
                        >
                          {primary.label}
                        </button>
                      )
                    )}
                  </div>
                  {!selection && (
                    <div className="hx-dot__tools">
                      <button
                        className="hx-dot__ib"
                        type="button"
                        aria-label="Ответить"
                        onClick={() => chooseReply(m)}
                      >
                        ↩
                      </button>
                      <button
                        className="hx-dot__ib"
                        type="button"
                        aria-label="Меню сообщения"
                        aria-expanded={opened}
                        onClick={() => setMenu(opened ? null : m.id)}
                      >
                        ⋯
                      </button>
                    </div>
                  )}
                  {opened && (
                    <>
                      <button
                        className="hx-dot__scrim"
                        type="button"
                        aria-label="Закрыть меню"
                        onClick={() => setMenu(null)}
                      />
                      <div className="hx-dot__context" aria-label="Действия с сообщением">
                        <button type="button" onClick={() => chooseReply(m)}>
                          Ответить
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(m.body);
                            setMenu(null);
                          }}
                        >
                          Копировать
                        </button>
                        <button type="button" onClick={() => void pin(m)}>
                          {m.pinned ? 'Открепить' : 'Закрепить'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelection([m.id]);
                            setMenu(null);
                          }}
                        >
                          Выделить
                        </button>
                        <button type="button" onClick={() => void open(m)}>
                          Открыть в чате
                        </button>
                        {m.actions?.some((a) => !a.done) && <hr />}
                        {m.actions
                          ?.filter((a) => !a.done)
                          .map((a) => (
                            <button type="button" key={a.id} onClick={() => action(m, a)}>
                              {a.label}
                            </button>
                          ))}
                      </div>
                    </>
                  )}
                </article>
              </div>
            );
          })}
          {!loading && !error && quietToday && visible.length > 0 && (
            <p className="hx-dot__muted">Сегодня тихо</p>
          )}
        </div>
      </div>
      <footer className="hx-dot__comp hx-dot__column">
        {replyTo && (
          <div className="hx-dot__reply">
            <span>{replyTo.body}</span>
            <button
              className="hx-dot__ib"
              type="button"
              aria-label="Отменить ответ"
              onClick={() => setReplyTo(null)}
            >
              ×
            </button>
          </div>
        )}
        <ReplyMachine.Provider value={machine}>
          <CardReply
            value={draft}
            onChange={setDraft}
            busy={sending}
            placeholder="Написать Доту…"
            onSend={() => void handleSend()}
            sendLabel="Отправить"
          />
        </ReplyMachine.Provider>
        {actionError && <p role="alert">{actionError}</p>}
        {fastPoll && !state?.paused && (
          <p role="status" className="hx-dot__muted">
            {state?.activity || 'Дот работает…'}
          </p>
        )}
      </footer>

      {paneTab && (
        <div className="hx-dot__sheet-layer">
          <button
            className="hx-dot__scrim"
            type="button"
            aria-label="Закрыть лист"
            onClick={() => setPaneTab(null)}
          />
          <aside className="hx-dot__sheet" aria-label={paneTab === 'watch' ? 'Что отслеживаю' : 'Детали'}>
            <header>
              <b>{paneTab === 'watch' ? 'Что отслеживаю' : selectedAtt?.title}</b>
              <button
                type="button"
                className="hx-dot__ib"
                aria-label="Закрыть"
                onClick={() => setPaneTab(null)}
              >
                ×
              </button>
            </header>
            {paneTab === 'detail' ? (
              <div>
                {selectedAtt?.preview}
                {selectedAtt?.lines?.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            ) : (
              <>
                <section>
                  <h2>Источники</h2>
                  {sources.map((source) => (
                    <div className="hx-dot__sheet-row" key={source.id}>
                      <div>
                        <span>
                          {source.name} · {source.label}
                        </span>
                        {source.broken && <p className="hx-dot__muted">Источник не отвечает</p>}
                      </div>
                      <button
                        type="button"
                        className="hx-dot__switch"
                        role="switch"
                        aria-label={source.label}
                        aria-checked={source.enabled}
                        onClick={() =>
                          void changeSource(source.id, source.enabled ? 'scout_off' : 'scout_on')
                        }
                      >
                        <i />
                      </button>
                      <details>
                        <summary aria-label="Частота опроса">⋯</summary>
                        <button type="button" onClick={() => void changeSource(source.id, 'scout_faster')}>
                          Чаще
                        </button>
                        <button type="button" onClick={() => void changeSource(source.id, 'scout_slower')}>
                          Реже
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPaneTab(null);
                            setDraft(`Сузь ${source.name}: `);
                          }}
                        >
                          Сузить
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPaneTab(null);
                            void handleSend(`Перезапусти ${source.name}`, null);
                          }}
                        >
                          Попробовать ещё
                        </button>
                      </details>
                    </div>
                  ))}
                </section>
                <section>
                  <h2>Ожидания</h2>
                  {watchItems
                    .filter((it) => it.kind !== 'routine')
                    .map((it) => (
                      <div className="hx-dot__sheet-row" key={it.id}>
                        <span>{it.title}</span>
                        {it.expectation && (
                          <button
                            type="button"
                            className="hx-dot__switch"
                            role="switch"
                            aria-label={it.title}
                            aria-checked={!it.paused}
                            onClick={() => void toggleWatch(it)}
                          >
                            <i />
                          </button>
                        )}
                        <details>
                          <summary aria-label="Действия с ожиданием">⋯</summary>
                          <button type="button" onClick={() => void handleRemoveWatch(it.id)}>
                            Отменить
                          </button>
                        </details>
                      </div>
                    ))}
                </section>
                <section>
                  <h2>Регулярные задачи</h2>
                  {watchItems
                    .filter((it) => it.kind === 'routine')
                    .map((it) => (
                      <div className="hx-dot__sheet-row" key={it.id}>
                        <span>{it.title}</span>
                        <button
                          type="button"
                          className="hx-dot__switch"
                          role="switch"
                          aria-label={it.title}
                          aria-checked={!it.paused}
                          onClick={() => void toggleWatch(it)}
                        >
                          <i />
                        </button>
                      </div>
                    ))}
                </section>
                {pinned.length > 0 && (
                  <section>
                    <h2>Закреплённое</h2>
                    {pinned.map((m) => (
                      <div key={m.id} className="hx-dot__pinned">
                        <a href={`#dot-message-${m.id}`} onClick={() => setPaneTab(null)}>
                          {m.body}
                        </a>
                        {m.result && (
                          <DotResultCard
                            result={m.result}
                            onChoice={(value) => void handleSend(value, m)}
                            workerChatId={m.workerChatId}
                            workerMachineId={m.workerMachineId}
                          />
                        )}
                      </div>
                    ))}
                  </section>
                )}
                <button type="button" onClick={() => void handleTogglePause()}>
                  {state?.paused ? 'Включить Дот' : 'Поставить Дот на паузу'}
                </button>
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
};

export default DotPage;
