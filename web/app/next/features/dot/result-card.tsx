import Icon from '@/next/ui/icon';
import { AppViewHost } from '@/next/features/app-views/host';
import ChatWidget from '@/next/features/app-views/chat-widget';
import { chatTarget } from '@/next/features/app-views/agents';
import type { MachineId } from '@/next/protocol/v2';
import type { IDotResult } from '@/next/features/dot/api';

function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const path = points
    .map((point, index) => {
      const x = (index * 240) / (points.length - 1);
      const y = 33 - ((point - min) * 28) / (max - min || 1);
      return `${index === 0 ? 'M' : 'L'} ${x} ${y}`;
    })
    .join(' ');
  return (
    <svg viewBox="0 0 240 36" aria-label="Динамика показателя" role="img">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function DotResultCard({
  result,
  onChoice,
  workerChatId,
  workerMachineId,
}: {
  result: IDotResult;
  onChoice: (choice: string) => void;
  workerChatId?: string;
  workerMachineId?: string;
}) {
  const title = result.title;
  const url = result.url?.startsWith('https://') ? result.url : undefined;

  if (result.kind === 'digest') {
    return (
      <div className="hx-dot__digest">
        {result.topics?.map(({ title, lines }, index) => (
          <section aria-label={title} key={index}>
            <strong>{title}</strong>
            <ul>
              {lines.map((text, i) => (
                <li key={i}>{text}</li>
              ))}
            </ul>
          </section>
        ))}
        {url && (
          <a href={url} target="_blank" rel="noreferrer">
            Открыть документ
          </a>
        )}
      </div>
    );
  }
  if (result.kind === 'choice') {
    return (
      <div className="hx-dot__choices">
        {result.choices?.map((choice) => (
          <button type="button" className="hx-dot__action" key={choice} onClick={() => onChoice(choice)}>
            {choice}
          </button>
        ))}
      </div>
    );
  }
  if (result.kind === 'ticket') {
    return (
      <div className="hx-dot__object hx-dot__ticket">
        <div className="hx-dot__ticket-main">
          <b>{title}</b>
          <div className="hx-dot__route">
            <div>
              <strong>{result.from}</strong>
              <span>{result.departure}</span>
            </div>
            <div className="hx-dot__route-line">
              <span>{result.duration}</span>
              <Icon name="plane" size="sm" />
            </div>
            <div>
              <strong>{result.to}</strong>
              <span>{result.arrival}</span>
            </div>
          </div>
          {result.text && <span>{result.text}</span>}
        </div>
        {(result.value || result.subtitle || url) && (
          <div className="hx-dot__ticket-stub">
            <strong>{result.value}</strong>
            <span>{result.subtitle}</span>
            {url && (
              <a href={url} target="_blank" rel="noreferrer">
                Открыть рейс
              </a>
            )}
          </div>
        )}
      </div>
    );
  }
  if (result.kind === 'deal') {
    return (
      <div className="hx-dot__object hx-dot__deal">
        <div className="hx-dot__object-head">
          <span className="hx-dot__object-icon" aria-hidden="true">
            {(title ?? 'С').slice(0, 1)}
          </span>
          <div>
            <b>{title}</b>
            <span>{result.subtitle}</span>
          </div>
          <strong>{result.value}</strong>
        </div>
        {!!result.stages?.length && (
          <ol className="hx-dot__stages">
            {result.stages.map((stage, i) => (
              <li
                key={stage}
                aria-current={i === result.stage ? 'step' : undefined}
                data-past={i < (result.stage ?? 0)}
              >
                {stage}
              </li>
            ))}
          </ol>
        )}
        {url && (
          <a href={url} target="_blank" rel="noreferrer">
            Открыть сделку
          </a>
        )}
      </div>
    );
  }
  if (result.kind === 'metric' || result.kind === 'alert') {
    return (
      <div className="hx-dot__object hx-dot__metric">
        <div>
          <b>{title}</b>
          <strong>{result.value}</strong>
          <span>{result.subtitle || result.text}</span>
        </div>
        <Sparkline points={result.points ?? []} />
      </div>
    );
  }
  if (result.kind === 'message') {
    return (
      <div className="hx-dot__object hx-dot__draft">
        <b>{result.recipient || title}</b>
        <p>{result.text}</p>
      </div>
    );
  }
  if (result.kind === 'widget') {
    const conversation = chatTarget(`chat:${workerChatId ?? ''}`);
    if (!conversation || !workerMachineId || !result.widgetId) return null;
    return (
      <div className="hx-dot__object hx-dot__widget">
        <AppViewHost.Provider value={{ machine: workerMachineId as MachineId, conversation }}>
          <ChatWidget id={result.widgetId} readOnly />
        </AppViewHost.Provider>
      </div>
    );
  }
  const description = (
    <>
      <span className="hx-dot__object-icon">
        <Icon
          name={
            result.kind === 'mr'
              ? 'git-pull-request'
              : result.kind === 'issue'
                ? 'square-check-big'
                : 'file-text'
          }
          size="sm"
        />
      </span>
      <span>
        <b>{title || 'Документ'}</b>
        <span>{result.subtitle || result.text}</span>
      </span>
      {result.status && <span>{result.status}</span>}
    </>
  );
  const style = `hx-dot__object hx-dot__object-head ${result.kind === 'doc' ? 'hx-dot__doc' : ''}`;
  return url ? (
    <a className={style} href={url} target="_blank" rel="noreferrer">
      {description}
    </a>
  ) : (
    <div className={style}>{description}</div>
  );
}
