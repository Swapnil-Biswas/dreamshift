import assert from 'node:assert/strict';
import { validateHeaderValue } from 'node:http';
import { test } from 'node:test';
import type { ChatEvent } from './api.ts';
import { eventsToMarkdown, exportDisposition, exportFileName } from './exportmd.ts';
import { answerText, pagesOf } from './multiask.ts';

let n = 0;
const ev = (e: Record<string, unknown>): ChatEvent => ({ id: String(e.id ?? ++n), at: 1000, ...e }) as unknown as ChatEvent;

test('a title in another script keeps its letters in the download name', () => {
  const header = exportDisposition('Исправить вход');
  assert.doesNotThrow(() => validateHeaderValue('content-disposition', header));
  assert.equal(decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(header)![1]), 'исправить-вход.md');
});

test('an interrupted code block does not swallow later turns in the Markdown export', () => {
  const task = { title: 'Example', cwd: '', incognito: false };
  const events = [
    ev({ kind: 'assistant', text: 'Example:\n````md\n```js\nconst a = 1;\n```' }),
    ev({ kind: 'user', by: 'person', mode: 'continue', text: 'Continue' }),
    ev({ kind: 'assistant', text: '  ~~~ts\nconst b = 2;' }),
    ev({ kind: 'done', summary: 'Finished' }),
  ];
  const md = eventsToMarkdown(task, events);
  assert.ok(md.includes('const a = 1;\n```\n````\n\n## You\n\nContinue'));
  assert.ok(md.includes('const b = 2;\n~~~\n\n## Done'));
});

test('an attachment stays outside an unfinished code block in a user message', () => {
  const text = '~~~js\nconst a = 1;\n\nAttached files (open them with the Read tool):\n- /tmp/shot.png (image #1)';
  const md = eventsToMarkdown({ title: 'Example', cwd: '', incognito: false }, [
    ev({ kind: 'user', by: 'person', mode: 'continue', text }),
  ]);
  assert.ok(md.includes('const a = 1;\n~~~\n\nAttached: `/tmp/shot.png`'));
});

test('closed code blocks and inline backticks stay as written', () => {
  const text = 'Example:\n```ts\nconst s = "```";\n````\n\nTry ```a``` or\n```inline```';
  const md = eventsToMarkdown({ title: 'Example', cwd: '', incognito: false }, [ev({ kind: 'assistant', text })]);
  assert.equal(md, '# Example\n\n## Agent\n\n' + text + '\n');
});

test('a fence nested in a list stays inside that list', () => {
  const text = '- ~~~js\n  const x = 1;\n  ~~~';
  const md = eventsToMarkdown({ title: 'Example', cwd: '', incognito: false }, [
    ev({ kind: 'assistant', text }),
    ev({ kind: 'user', by: 'person', mode: 'continue', text: 'Looks good' }),
  ]);
  assert.equal(md, '# Example\n\n## Agent\n\n- ~~~js\n  const x = 1;\n  ~~~\n\n## You\n\nLooks good\n');
});

test('the chat as Markdown: what the chat shows, without tools, rewound events or pick messages', () => {
  assert.equal(exportFileName('  Über: API / v2!  '), 'über-api-v2.md');
  assert.equal(exportFileName('...'), 'chat.md');
  const events = [
    ev({ kind: 'user', by: 'person', person: 'u1', mode: 'continue', text: 'Why does login loop?\n\nAttached files (open them with the Read tool):\n- /tmp/shot.png (image #1)' }),
    ev({ kind: 'assistant', text: 'Let me check.' }),
    ev({ kind: 'tool', name: 'Bash', summary: 'env', input: '{"command":"echo $SECRET"}', result: 'key' }),
    ev({ kind: 'user', by: 'orchestrator', mode: 'continue', text: 'Go on' }),
    ev({ kind: 'assistant', text: 'The cookie domain did not match.' }),
    ev({ kind: 'user', by: 'person', mode: 'continue', text: 'Wrong turn', hidden: 'rewound' }),
    ev({ id: 'a1', kind: 'ask', question: 'Which fix?', options: [{ label: 'Domain', reply: 'Use the domain fix', description: 'Small' }, { label: 'Proxy', reply: 'Proxy' }], links: [], commands: [], answered: true }),
    ev({ kind: 'user', by: 'person', mode: 'continue', text: 'Use the domain fix\n\nKeep it small.' }),
    ev({ kind: 'done', summary: 'Fixed the cookie domain.', links: [], todos: [{ text: 'Check staging', done: false }] }),
  ];
  const md = eventsToMarkdown({ title: 'Fix login', cwd: '/srv/app', incognito: false }, events, { personName: (id) => (id === 'u1' ? 'Alice' : id) });
  assert.equal(
    md,
    [
      '# Fix login',
      '',
      'Folder: `/srv/app`',
      '',
      '## Alice',
      '',
      'Why does login loop?',
      '',
      'Attached: `/tmp/shot.png`',
      '',
      '## Agent',
      '',
      'Let me check.',
      '',
      'The cookie domain did not match.',
      '',
      '## Question',
      '',
      'Which fix?',
      '',
      '- [x] **Domain** — Small',
      '- [ ] Proxy',
      '',
      '> Keep it small.',
      '',
      '## Done',
      '',
      'Fixed the cookie domain.',
      '',
      '- [ ] Check staging',
      '',
    ].join('\n'),
  );
  // An incognito task's folder (its box) stays out.
  assert.ok(!eventsToMarkdown({ title: 'x', cwd: '/home/user', incognito: true }, []).includes('Folder:'));
});

test('a card with several questions exports every question with its own answer', () => {
  const ask = {
    id: 'm1', kind: 'ask', question: 'Which database?', context: 'For the new service.', options: [{ label: 'Postgres' }, { label: 'SQLite' }], links: [], commands: [],
    more: [
      { question: 'Which features?', multi: true, options: [{ label: 'Login', description: 'Email' }, { label: 'Search' }, { label: 'Export' }] },
      { question: 'Deploy where?', options: [{ label: 'Fly' }] },
    ],
  };
  const chat = { title: 'Plan', cwd: '', incognito: false };
  const card = (marks: string[], other: string[] = [], skipped: string[] = []) =>
    ['# Plan', '## Question', 'For the new service.', '### 1. Which database?', `- [${marks[0]}] Postgres\n- [ ] SQLite`, '### 2. Which features?', `- [${marks[1]}] **Login** — Email\n- [ ] Search\n- [${marks[1]}] Export`, ...other, '### 3. Deploy where?', '- [ ] Fly', ...skipped].join('\n\n');
  // Still open: every question is there.
  assert.equal(eventsToMarkdown(chat, [ev(ask)]), `${card([' ', ' '])}\n`);
  // Answered: the card shows the picks, so the message that repeats them is left out.
  const text = answerText(pagesOf(ask as never), [{ picked: [0], other: null, skipped: false }, { picked: [0, 2], other: 'Dark mode', skipped: false }, { picked: [], other: null, skipped: true }]);
  const reply = (t: string) => ev({ kind: 'user', by: 'person', mode: 'continue', text: t });
  assert.equal(eventsToMarkdown(chat, [ev({ ...ask, answered: true }), reply(text)]), `${card(['x', 'x'], ['> Dark mode'], ['*Skipped*'])}\n`);
  // An answer in the person's own words stays a message.
  assert.ok(eventsToMarkdown(chat, [ev({ ...ask, answered: true }), reply('You decide')]).endsWith('## You\n\nYou decide\n'));
});
