/*
 * Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
 *
 * This file is part of OpenCursor, AI coding agent chat inside VS Code.
 * https://github.com/PawanOsman/OpenCursor
 *
 * Licensed under the MIT License. See LICENSE file in the project root.
 */

// Realistic sample conversation used by the README screenshot scripts.
const now = Date.now() - 5 * 60_000;
const DAY = 86_400_000;
const code = [
  'const [query, setQuery] = useState("");',
  'const search = useDebouncedValue(query, 250);',
  'const rows = useMemo(() => filterProjects(projects, search), [projects, search]);',
  '',
  'return (',
  '  <input',
  '    type="search"',
  '    aria-label="Search projects"',
  '    value={query}',
  '    onChange={(event) => setQuery(event.target.value)}',
  '    onKeyDown={(event) => event.key === "Escape" && setQuery("")}',
  '  />',
  ');',
].join('\n');

const turns = [
  { role: 'user', text: 'Add debounced search to the ProjectTable and make it keyboard accessible.' },
  { role: 'assistant', durationMs: 94000, blocks: [
    { kind: 'text', text: 'I will look at how ProjectTable renders its rows, then add a debounced search field with a clear shortcut.' },
    { kind: 'tool', name: 'Grep', callId: 'g1', status: 'completed', input: { pattern: 'ProjectTable', path: 'src' }, output: 'src/components/ProjectTable.tsx\nsrc/pages/Projects.tsx' },
    { kind: 'tool', name: 'Read', callId: 'r1', status: 'completed', input: { path: 'src/components/ProjectTable.tsx' }, output: 'Read 112 lines from src/components/ProjectTable.tsx' },
    { kind: 'tool', name: 'Shell', callId: 's1', status: 'completed', input: { command: 'pnpm vitest run src/components/ProjectTable' }, output: 'Test Files  1 passed (1)\n     Tests  14 passed (14)' },
    { kind: 'text', text: 'Search now filters the table 250 ms after you stop typing.\n\n- The input has an accessible label.\n- **Escape** clears the query.\n- Filtering is memoized, so large tables stay responsive.\n\n```tsx\n' + code + '\n```\n\nAll **14 tests** pass.' },
  ] },
];

const models = [
  { id: 'anthropic::claude-opus-5-5', name: 'Claude Opus 5.5', kind: 'anthropic', providerName: 'Anthropic', options: [{ key: 'reasoning_effort', label: 'Reasoning effort', type: 'select', value: 'high', values: ['low', 'medium', 'high'] }] },
  { id: 'openai::gpt-5', name: 'GPT-5', kind: 'openai', providerName: 'OpenAI', options: [{ key: 'reasoning_effort', label: 'Reasoning effort', type: 'select', value: 'medium', values: ['low', 'medium', 'high'] }] },
  { id: 'ollama::qwen3-coder:30b', name: 'Qwen3-Coder 30B', kind: 'ollama', providerName: 'Ollama', options: [] },
];

const conversations = [
  { id: 'p', title: 'Debounced project search', updatedAt: now },
  { id: 'c2', title: 'Explain the session refresh flow', updatedAt: now - DAY },
  { id: 'c3', title: 'Migrate the billing page to React Query', updatedAt: now - 3 * DAY },
  { id: 'c4', title: 'Fix flaky invoice export test', updatedAt: now - 6 * DAY },
];

const changes = [
  { path: 'src/components/ProjectTable.tsx', existedBefore: true, added: 24, removed: 6 },
  { path: 'src/hooks/useDebouncedValue.ts', existedBefore: false, added: 14, removed: 0 },
  { path: 'src/components/ProjectTable.test.tsx', existedBefore: true, added: 31, removed: 2 },
];

const queue = [
  { id: 'q1', text: 'Add keyboard navigation tests for the table rows.', status: 'queued', createdAt: now },
  { id: 'q2', text: 'Update the CHANGELOG with the new search behavior.', status: 'queued', createdAt: now },
];
const goal = { objective: 'Make the project table fast and accessible', status: 'active', tokenBudget: 60000, tokensUsed: 21480, updatedAt: now };

const initialState = ({ type: 'initialState', activeId: 'p', mode: 'agent', selectedModel: models[0].id, turns, personas: [], activePersonaId: 'default', hasProviders: true, runningConvIds: [], workspaceState: { openTabs: ['p'], drafts: {} } });
module.exports = { now, turns, models, conversations, changes, queue, goal, initialState, WORKSPACE: 'C:/Users/dev/acme-dashboard' };
