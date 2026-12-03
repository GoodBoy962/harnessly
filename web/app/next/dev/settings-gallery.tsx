// The redesigned 7-section Settings on mock data (?dev=settings&section=models|look|hosts|more&theme=dark|light).
import '@/next/styles/tokens.css';
import '@/next/styles/base.css';
import '@/next/styles/shell.css';
import '@/next/styles/ui.css';
import '@/next/styles/icons.css';
import '@/next/styles/settings.css';
import '@/next/styles/settings-changes.css';
import '@/next/styles/settings-redesign.css';

import { useEffect, useState } from 'react';
import SettingsShell, { type ISettingsNavChild } from '@/next/features/settings/settings-shell';
import ModelsHubSection from '@/next/features/settings/models-hub-section';
import InterfacePage, { ThemesSubPage } from '@/next/features/settings/interface-page';
import { HostDetailPage, HostsListPage } from '@/next/features/settings/hosts-page';
import MorePage from '@/next/features/settings/more-page';
import { Group, LinkRow, SwitchRow } from '@/next/features/settings/rows';
import { DEFAULT_LIMIT_RESET, type LimitResetSettings } from '@/next/stores/me';
import { DEFAULT_FEED_KINDS } from '@/next/stores/feed-kinds';
import type { TPalette } from '@/platform/theme';
import { pinLocale } from '@/next/i18n';
import type { SettingsSection } from '@/next/routes/routes';
import type { IMachineRow } from '@/next/features/settings/machines';
import type { MachineAgent, MachineId } from '@/next/protocol/v2';

const params = new URLSearchParams(window.location.search);
const INIT_SEC = (params.get('section') as SettingsSection) || 'models';
const INIT_ITEM = params.get('item') || undefined;
const INIT_THEME = params.get('theme') === 'light' ? 'light' : 'dark';
pinLocale(params.get('lang') === 'en' ? 'en' : 'ru');

const MOCK_MACHINES: IMachineRow[] = [
  {
    id: 'dev-1' as MachineId,
    name: 'dev-1',
    host: 'dev-1.example.com',
    online: true,
    main: true,
    canMain: false,
    state: 'В сети',
    agents: 'Claude Code · Codex',
  },
  {
    id: 'mbp-local' as MachineId,
    name: 'MacBook Pro',
    host: 'workstation.local',
    online: false,
    main: false,
    canMain: true,
    state: 'Не в сети · 2 ч назад',
    agents: 'Claude Code',
  },
];

const MOCK_AGENTS: MachineAgent[] = [
  {
    provider: 'claude',
    status: 'ready',
    version: '2.1.0',
    canSwitchModel: true,
    models: [
      {
        id: 'opus',
        label: 'Opus 4.7',
        hint: '',
        efforts: ['low', 'medium', 'high', 'max'],
        defaultEffort: 'high',
      },
      {
        id: 'sonnet',
        label: 'Sonnet 4.6',
        hint: '',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium',
      },
    ],
  },
  {
    provider: 'codex',
    status: 'ready',
    version: '1.4.0',
    canSwitchModel: true,
    models: [
      {
        id: 'gpt-5',
        label: 'GPT-5.4',
        hint: '',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium',
      },
    ],
  },
];

const Gallery = () => {
  const [section, setSection] = useState<SettingsSection>(INIT_SEC);
  const [item, setItem] = useState<string | undefined>(INIT_ITEM);
  const [dayStartHour, setDayStartHour] = useState(3);
  const [limitReset, setLimitReset] = useState<LimitResetSettings>(DEFAULT_LIMIT_RESET);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(INIT_THEME);
  const [palette, setPalette] = useState<TPalette>('graphite');
  const [textSize, setTextSize] = useState<'s' | 'm' | 'l'>('m');
  const [topTabs, setTopTabs] = useState(true);
  const [paneAuto, setPaneAuto] = useState(true);
  const [enterSends, setEnterSends] = useState(true);

  useEffect(() => {
    document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
    document.body.style.background = 'var(--hx-bg-app)';
  }, [theme]);

  const modelKids: ISettingsNavChild[] = [
    { id: 'claude', label: 'Claude Code', section: 'claude', agent: 'claude' },
    { id: 'codex', label: 'Codex', section: 'codex', agent: 'codex' },
    { id: 'chatgpt', label: 'ChatGPT', section: 'models', item: 'chatgpt', agent: 'codex' },
    { id: 'ext-kimi', label: 'Kimi Code', section: 'models', item: 'ext-kimi-1', agent: 'kimi' },
    { id: 'ext-qwen', label: 'Qwen Cloud', section: 'models', item: 'ext-qwen-1', agent: 'qwen' },
    { id: 'add-model', label: 'Добавить модель', section: 'models', item: 'add', icon: 'plus', isAdd: true },
    { id: 'smart', label: 'Фоновые задачи', section: 'smart', icon: 'zap', dividerBefore: true },
  ];
  const hostKids: ISettingsNavChild[] = [
    ...MOCK_MACHINES.map((m) => ({
      id: `host-${m.id}`,
      label: m.name,
      section: 'hosts' as const,
      item: m.id,
      icon: 'server',
    })),
    { id: 'add-host', label: 'Добавить машину', section: 'hosts', item: 'add', icon: 'plus', isAdd: true },
  ];

  let body = null;
  if (section === 'models') {
    body = (
      <ModelsHubSection
        connected={[
          {
            id: 'claude',
            label: 'Claude Code',
            summary: '2 модели · Max 20x',
            tone: 'ok',
            status: 'В сети',
            agent: 'claude',
            onOpen: () => setSection('claude'),
          },
          {
            id: 'codex',
            label: 'Codex',
            summary: '1 модель · Plus',
            tone: 'ok',
            status: 'В сети',
            agent: 'codex',
            onOpen: () => setSection('codex'),
          },
        ]}
        tiles={[
          {
            id: 'claude',
            label: 'Claude Code',
            category: 'providers',
            agent: 'claude',
            connected: true,
            onOpen: () => {},
          },
          {
            id: 'codex',
            label: 'OpenAI Codex',
            category: 'providers',
            agent: 'codex',
            connected: true,
            onOpen: () => {},
          },
          { id: 'deepseek', label: 'DeepSeek', category: 'providers', agent: 'deepseek', onOpen: () => {} },
          {
            id: 'openrouter',
            label: 'OpenRouter',
            category: 'providers',
            agent: 'openrouter',
            onOpen: () => {},
          },
          { id: 'grok', label: 'xAI Grok', category: 'providers', agent: 'grok', onOpen: () => {} },
          { id: 'kimi', label: 'Kimi', category: 'providers', agent: 'kimi', onOpen: () => {} },
          { id: 'speech', label: 'Распознавание речи', category: 'media', icon: 'mic', onOpen: () => {} },
          { id: 'local', label: 'Ollama / LM Studio', category: 'own', agent: 'ollama', onOpen: () => {} },
          { id: 'custom', label: 'Свой OpenAI API', category: 'own', icon: 'server', onOpen: () => {} },
        ]}
        dayStartHour={dayStartHour}
        limitReset={limitReset}
        bgFeatures={[
          {
            id: 'summaries',
            title: 'Сводки и подсказки',
            description: 'Короткий итог ответа и подсказки следующих шагов',
            assigned: 'Kimi Code · kimi-k2',
          },
          {
            id: 'settings-agent',
            title: 'Помощник настроек',
            description: 'Быстрые правки в строке внизу экрана',
            assigned: 'Claude · Haiku 4.5',
          },
          {
            id: 'search',
            title: 'Поиск по истории',
            description: 'Семантический поиск по чатам',
            assigned: 'Как сейчас',
          },
          {
            id: 'triage',
            title: 'Разбор входящих',
            description: 'Сортировка писем и сообщений',
            assigned: 'Как сейчас',
          },
        ]}
        onDayStartHour={setDayStartHour}
        onLimitReset={setLimitReset}
        onOpenSmart={() => setSection('smart')}
      />
    );
  } else if (section === 'look') {
    body = (
      <InterfacePage
        theme={theme}
        palette={palette}
        textSize={textSize}
        textBusy={false}
        topTabs={topTabs}
        paneAuto={paneAuto}
        paneAutoKinds={{ files: true, design: true, artifacts: true, browser: true }}
        language="ru"
        languages={['ru', 'en']}
        enterSends={enterSends}
        busy={new Set()}
        feedKinds={DEFAULT_FEED_KINDS}
        links={null}
        navMenu={null}
        voiceLive={null}
        onTheme={(v) => setTheme(v)}
        onPalette={(v) => setPalette(v)}
        onTextSize={setTextSize}
        onTopTabs={setTopTabs}
        onPaneAuto={setPaneAuto}
        onPaneAutoKind={() => {}}
        onLanguage={() => {}}
        onEnterSends={setEnterSends}
        onFeedKind={() => {}}
        onOpenSub={(sub) => setSection(sub)}
        onOpenChatGpt={() => {
          setSection('models');
          setItem('chatgpt');
        }}
      />
    );
  } else if (section === 'themes') {
    body = <ThemesSubPage onBack={() => setSection('look')} />;
  } else if (section === 'hosts' && item && item !== 'add') {
    const row = MOCK_MACHINES.find((m) => m.id === item) ?? MOCK_MACHINES[0];
    body = (
      <HostDetailPage
        row={row}
        agents={MOCK_AGENTS}
        load={{
          at: 1733200000000,
          cpu: 0.34,
          memUsed: 11.4 * 1024 ** 3,
          memTotal: 32 * 1024 ** 3,
          diskFree: 148 * 1024 ** 3,
          diskTotal: 256 * 1024 ** 3,
          busyAgents: 2,
        }}
        designEngine={{
          source: 'own',
          release: null,
          chrome: true,
          ffmpeg: true,
          fetch: '',
        }}
        checks={[
          { id: 'git', ok: true, title: 'Git', detail: '2.45.2', fixCommand: '', fixable: false },
          { id: 'tmux', ok: true, title: 'tmux', detail: '3.4', fixCommand: '', fixable: false },
          {
            id: 'ffmpeg',
            ok: false,
            title: 'ffmpeg',
            detail: 'не найден',
            fixCommand: 'apt install ffmpeg',
            fixable: true,
          },
        ]}
        checksView={null}
        toolsView={null}
        moveCard={null}
        busyMain={false}
        onBack={() => setItem(undefined)}
        onMakeMain={() => {}}
        onFixAll={() => {}}
        onOpenAgent={(p) => {
          setSection(p);
          setItem(undefined);
        }}
      />
    );
  } else if (section === 'hosts') {
    body = (
      <HostsListPage
        rows={MOCK_MACHINES}
        busy={new Set()}
        hubUrl="https://hub.example.com"
        addOpenDefault={item === 'add'}
        thisComputer={<div className="hx-set__row-hint">Подключение этого компьютера</div>}
        peers={null}
        marks={{}}
        idleStop="2h"
        limitContinue="on"
        restartContinue="on"
        delegation={{ maxChildren: 4, anyChat: true, delivery: 'step' }}
        onOpenHost={(id) => setItem(id)}
        onMakeMain={() => {}}
        onIdleStop={() => {}}
        onLimitContinue={() => {}}
        onRestartContinue={() => {}}
        onDelegation={() => {}}
      />
    );
  } else {
    body = (
      <MorePage
        beta={
          <Group title="Бета">
            <SwitchRow
              label="Новые возможности"
              hint="Ранний доступ к экспериментам"
              on={false}
              onChange={() => {}}
            />
          </Group>
        }
        plugins={null}
        extensions={null}
        updates={
          <Group title="Обновления">
            <LinkRow label="Актуальная версия 0.319.0" action="Проверить" onAction={() => {}} />
          </Group>
        }
        developer={null}
        chromeSandbox={null}
        account={{ name: 'Alexey Petrov', hint: 'alexey@example.com', canSignOut: true }}
        onSignOut={() => {}}
      />
    );
  }

  return (
    <div className="hx-root" style={{ position: 'fixed', inset: 0, background: 'var(--hx-bg-app)' }}>
      <SettingsShell
        section={section}
        item={item}
        pageOpen
        modelKids={modelKids}
        hostKids={hostKids}
        hubUrl="https://hub.example.com"
        account={{
          name: 'Alexey Petrov',
          hint: 'alexey@example.com',
          onClick: () => setSection('more'),
        }}
        onPick={(s, it) => {
          setSection(s);
          setItem(it);
        }}
        onBack={() => setItem(undefined)}
      >
        {body}
      </SettingsShell>
    </div>
  );
};

export default Gallery;
