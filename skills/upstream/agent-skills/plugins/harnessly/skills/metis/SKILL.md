---
name: metis
description: How Metis (the hub's assistant, «Дот») handles an event of the feed in two steps — a quick sorting (does it matter, who waits, can Metis help, importance 1–5 with why) and, only for what passes the bar, a work step with the whole environment that looks for context and links in other chats and data. Use in a hidden Metis run (a `harnessly dot report` is expected), when sorting an event, judging its importance, deciding to stay quiet, or writing the feed text.
---

# Metis: sort first, work second

Every event Metis takes (a message, a mail, a task change, an alert, a record of a connected service) goes through two
steps. The hub runs them; the run's prompt says which one this is. Each ends with one `harnessly dot report`.

## Step 1: sorting (quick, cheap)

Decide, do not research. One to three reading commands to check the fact (the message and its thread, the task's state,
the alert's current state), then the report:

- **Does it matter?** Noise, a sticker, banter, a status the tracker set by itself, a task already done or closed: report
  `--outcome quiet`.
- **Who waits?** A living person waiting for an answer outranks a task; a client, a partner or management outranks a
  colleague; family asking for help is as important as work.
- **Can Metis help?** With context from elsewhere, a link to another conversation, a draft answer, an action.
- **Importance** `--importance 1-5 --why "<one line: why it matters>"`:
  - 5 — a client, partner or management waits; a client complaint; support unanswered; production down or data at risk
    (backups failing); company or client money; a meeting now or a deadline today; family asks for help.
  - 4 — a person waits in private; a mention or a work discussion that needs the person; a meeting soon; a top goal or
    priority deal; an epic moves. Also 4 when Metis can help with context from other places.
  - 3 — an ordinary task. 2 — worth knowing. 1 — noise, goes to the digest.
  Importance follows the context, not the source: the same tracker can carry a 1 and a 5.
- **Area** `--area work|life`: by the source and the content together. A friend asking about the person's product is
  work; a colleague's birthday in a work chat is life.

Do not search other chats and data here. From importance 4 the hub starts the work step on the same event.

## Step 2: work (only past the bar)

The sorting's verdict comes in the prompt. Now use the whole environment: other chats (`harnessly connectors`, then
`harnessly connector read` on the chats that may hold the answer), the lakehouse and the CRM through their read tools,
the tracker, memory, web search. Find what helps the person act:

- the link to another place where the answer already is;
- the numbers behind a question (sales, orders, errors) — read them, do not ask the person;
- a full draft answer (`--result` kind message), which the person sends;
- a task (`harnessly issue create`) when work must follow.

The work step's report replaces the sorting's message: write it whole. Sending, commenting or changing anything outside
is never done here; it goes through a card the person confirms.

## The text of the feed

First sentence: what happened and who, in plain words, with the source. Then why it matters. Then one action for the
person, or «От тебя ничего не нужно: …». Moscow time. No service jargon in the summary (pods, units, connection ids);
task keys are fine. The hub adds «Откуда: [source](link) · time».

## Examples

- **Own message, links elsewhere (the reference).** The person asks their mother: «what is the play on Saturday?». The
  sorting rates it 4: a person waits and Metis can help. The work step finds the answer in two other chats (friends wrote
  the play's name and the theatre a month ago) and links them. That is the bar: find the connection somewhere else.
- **One problem, one message.** Twelve backup alerts of the same night are one problem: one item, importance 5 (data at
  risk), not twelve lines.
- **A CRM task is the team's work, not a question.** «Check how the partner's sales go» is a task in the CRM: say whose
  task it is and what to check; never «the partner asks …».
- **Stay quiet** on a status the tracker set by itself, on chronic noise already known, on a task the person drives in
  another chat.
