// /usage in a chat that began months ago: the chat's calls are read day by day, so other requests get through
// between the days, and the count is the chat's own over all of them. No Claude Code runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-slashusage-'));
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.HOME = dir;
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const store = await import('./store.ts');
const { callApi } = await import('./tools.ts');
const { LOCAL_CTX } = await import('./ctx.ts');
const { usageDir } = await import('./usagelog.ts');
const { register } = await import('./routes/tasks.ts');
const { Router } = await import('./routes/router.ts');
register(new Router());

test('/usage of a chat that began 60 days ago lets other work run between the days', async () => {
  const days = 60;
  const t = store.createTask({ prompt: 'Weekly report', cwd: dir, model: 'opus', title: 'Weekly report' });
  const began = Date.now() - days * 86_400_000;
  store.updateTask(t.id, { createdAt: began });
  fs.mkdirSync(usageDir(), { recursive: true });
  for (let d = days; d >= 1; d--) {
    const day0 = Date.parse(new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10));
    const rows = [t.id, 'other-chat', 'other-chat'].map((task, i) => JSON.stringify({ t: Math.max(day0 + i * 1000, began), task, k: 'task', m: 'claude-opus-5-5', i: 1, o: 1, cr: 0, cw: 0 }));
    fs.writeFileSync(path.join(usageDir(), `${new Date(day0).toISOString().slice(0, 10)}.jsonl`), rows.join('\n') + '\n');
  }
  // Each read of a day of the ledger notes how many turns other work had had by then.
  let turns = 0;
  let spinning = true;
  const spin = () => {
    if (!spinning) return;
    turns++;
    setImmediate(spin);
  };
  spin();
  const seen: number[] = [];
  const read = fs.readFileSync;
  fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (typeof file === 'string' && file.startsWith(usageDir())) seen.push(turns);
    return (read as (...a: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync;
  try {
    const r = await callApi(LOCAL_CTX, 'POST', `/api/tasks/${t.id}/slash`, { name: 'usage' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  } finally {
    fs.readFileSync = read;
    spinning = false;
  }
  assert.ok(seen.length >= days - 1, `every day was read (${seen.length})`);
  const between = seen.slice(1).filter((n, i) => n > seen[i]).length;
  assert.ok(between >= seen.length - 1, `other work ran between the days (${between} of ${seen.length - 1} gaps)`);
  const text = store.getEvents(t.id).find((e) => e.kind === 'slash')?.text ?? '';
  assert.match(text, new RegExp(`Calls: +${days}\\b`), text);
});
