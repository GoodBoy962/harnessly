# Metis: two steps of a run

Every event Metis takes goes through sorting first and work second. The agents read the same
rules in the skill `metis` (agent-skills, `plugins/harnessly/skills/metis`), loaded by the runs of the feed.

- **Sorting** (`internal/hub/dot/stages.go`, haiku): a quick check of the fact; does it matter, who waits, can Metis
  help; importance 1–5 with a line of why; no deep search.
- **Work step** (sonnet): only for an event the sorting rated `WorkStepFloor` (4) or more. The same event again, with
  the whole environment, looking for context and links in other chats, the lakehouse, the CRM, the tracker and memory
  (the reference: an own question answered from two other chats). Its report rewrites the sorting's message: one event,
  one item; the sorting's text stays if the work step fails. A repeated problem folds into its message and gets no work
  step again.

Both run in the read step's environment below. A task either of them creates goes to the full chat further down.

## The read environment of both (read everything, write nothing but a task)

A run on someone else's words (a message, a mail, an alert, an event of a connection) starts as
`conversations.start.readonly` on the person's machine (`SafetyReadOnlyDraft`, `internal/hub/dot/worker.go`).

- **Reads with the whole environment.** The chat keeps the person's settings, plugins, skills, MCP servers, memory and
  web search (`claude.LaunchConfig.ReadGuardHook`). It finds the numbers itself: sales in the lakehouse, a task in the
  CRM, an error in PostHog, a deploy in Radar.
- **Writes nothing.** The PreToolUse hook `harnessly hook read-guard` (`internal/chatrole`, role `read`) allows a call
  that reads: reading tools, a shell line of looking commands, an MCP call whose tool reads (`mcpconn.ReadOnlyNamedCall`:
  `find_…`/`get_…`/`list_…`, a gateway's call of a read, SQL that is one `SELECT`). It refuses the rest, whatever the
  person's own allow rules say. Edit, Write and WebFetch are denied in the settings too, and `dontAsk` refuses what
  nothing allows. A hook that fails refuses the call.
- **Two writes are allowed:** a task in the tracker (`harnessly issue create`) and the run's report
  (`harnessly dot report`), with the feed text, importance (1–5 with why) and area (work or life).
- The sorting logic itself (what is noise, what is a case, what needs the person) is Roman's process, unchanged here.
- Own outgoing messages are a cause like any other: a question or a promise of the person's is linked to what Metis
  finds elsewhere (the reference is the РАМТ case: the answer was in two other chats).
- Telegram groups come without a filter: one look per thread per 30 minutes on haiku. Only service messages and bots
  are cut in code.

A machine without the `harnessly` command for the hook starts the step in the older restricted mode:
reading tools and the read-only hub only.

## A created task: full chat, outward actions through a card

A task the first step created (or the person's «Взять в работу») starts a visible full chat on the person's machine.
It may create and change files, run code and tools. Anything that reaches people outside (a message, a mail, a
comment, a meeting) goes through the confirmation card (`harnessly connector act`, a draft the person sends).

## Step 2: own request → routine or trigger

A wish the person writes as their own item of the «Можно следить» card (block «Своё»), or as a message to Metis, is a
request to Metis, never the recipe of one connection. The card sends it as the person's message under the card
(`internal/hub/dot/watch_selection.go`, `customWatchRules`), a `user_reply` run answers it, and Metis decides:

- **A schedule, a digest, a report, a reminder** → a routine (`routine_create`), times in Moscow. Two times one cron
  cannot say (Monday 19:00 and Friday 09:00) are two routines with one brief. The brief is for an agent that does not
  see the chat and names every system the answer needs (the lakehouse, PostHog, Grafana, the CRM, the tracker, the
  logs); Metis does not check the connections first, the routine's agent opens them.
- **An event to wait for** → `trigger_add` (a preset or a draft) or `watch_add`. The lakehouse holds data, not events:
  only a routine reads it, never a trigger.
- **Unclear which, or the main thing is missing** (when, what) → one short question in the thread, nothing made.
- **Already watched** (the run's context lists the polls, triggers and routines) → «уже слежу», nothing second.

The answer is one or two lines: what was made, when it fires in words, where the result goes. When the run made
routines, the hub adds a button «Изменить расписание» for each, opening `/routines/<id>`. The card's offers are
de-duplicated by service (one service through several connections is checked once) and leave out what already watches
it, whoever made it. Scenarios: `evals/agent/metis-own-item-*.yaml` (digest, event, vague, multisystem, personal,
already).
