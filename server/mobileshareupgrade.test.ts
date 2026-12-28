// A shared app's WebSocket on the phones (mobile.ts mobileUpgrade, meshshare.ts upgradeShare): the phone's share
// listener (mesh/meshclient/preview.go) sends a share page's WebSocket upgrades too (a dev server's live reload,
// Streamlit, a chat app) to `/s/<id>/…` of the phone listener with the person's bearer token.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'td-mobileshareupgrade-'));
process.env.TASKDESK_DATA = path.join(TMP, 'data');
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_BROWSER = 'off';
// The people's homes belong to the user who runs the test, as the shared port does (checkPortOwnership on Linux).
process.env.TASKDESK_PEOPLE_HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.TASKDESK_DATA, { recursive: true });
for (const id of ['ann', 'bob']) fs.mkdirSync(path.join(TMP, 'home', `td-${id}`), { recursive: true });

const person = (id: string, name: string) => ({
  id,
  name,
  linuxUser: `td-${id}`,
  admin: id === 'ann',
  git: { name, email: `${id}@example.com` },
  gateway: { port: 7400 },
  accountOrder: [],
  allowAgentWake: 'no',
});
fs.writeFileSync(path.join(process.env.TASKDESK_DATA, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann'), person('bob', 'Bob')] }));

const { dropPerson, reloadPeople } = await import('./people.ts');
const { mobileHandler, mobileTokenFor, mobileUpgrade } = await import('./mobile.ts');
const { createShare } = await import('./meshshare.ts');
const { WebSocket, WebSocketServer } = await import('ws');
const { until } = await import('./testuntil.ts');

let server: http.Server;
let app: http.Server;
let base = '';
let bobToken = '';
let annToken = '';
let shareId = '';
/** What the shared app saw of each upgrade: its path and the headers that reached it. */
const seen: { url: string; headers: http.IncomingHttpHeaders }[] = [];

before(async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    reloadPeople();
  } finally {
    console.error = orig;
  }
  bobToken = mobileTokenFor('bob');
  annToken = mobileTokenFor('ann');
  // The shared app: a WebSocket that answers each message.
  app = http.createServer((_req, res) => res.end('page'));
  const wss = new WebSocketServer({ server: app });
  wss.on('connection', (ws, req) => {
    seen.push({ url: req.url ?? '', headers: req.headers });
    ws.on('message', (m) => ws.send(`echo ${String(m)}`));
  });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  shareId = createShare({ port: (app.address() as net.AddressInfo).port, label: 'Live', owner: 'bob' }).id;
  server = http.createServer(mobileHandler(async (_ctx, _req, res) => void res.writeHead(404).end(), (_req, res) => res.end()));
  server.on(
    'upgrade',
    mobileUpgrade((_req, socket) => {
      socket.end('HTTP/1.1 418 Teapot\r\ncontent-length: 0\r\n\r\n');
    }),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
});

after(() => {
  server?.close();
  app?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

/** Opens a WebSocket to the phone listener with a bearer token: the answer to a message once it is open, else the
 *  refusal's status; `closed` says whether the connection has ended since. */
const open = (p: string, token: string) =>
  new Promise<{ status: number; reply?: string; closed: () => boolean }>((resolve) => {
    let closed = false;
    const ws = new WebSocket(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } });
    const done = (r: { status: number; reply?: string }) => resolve({ ...r, closed: () => closed });
    ws.on('close', () => (closed = true));
    ws.on('unexpected-response', (_req, res) => {
      done({ status: res.statusCode ?? 0 });
      ws.terminate();
    });
    ws.on('error', (e) => done({ status: 0, reply: String(e) }));
    ws.on('open', () => ws.send('hi'));
    ws.on('message', (m) => done({ status: 101, reply: String(m) }));
  });

test("a shared app's WebSocket opens from the phone for the share's owner, at its own path and without the bearer token, and ends once they are removed from the server; not for someone off the share", async () => {
  const bob = await open(`/s/${shareId}/live/socket?room=1`, bobToken);
  assert.deepEqual([bob.status, bob.reply], [101, 'echo hi']);
  assert.equal(seen[0]?.url, '/live/socket?room=1');
  assert.equal(seen[0].headers.authorization, undefined, 'the bearer token stays on the server');
  assert.equal((await open(`/s/${shareId}/live`, annToken)).status, 403, 'not named on the share');
  assert.equal(seen.length, 1, 'nothing more reached the app');
  dropPerson('bob');
  await until("Bob's socket ends with Bob's removal", () => bob.closed());
});
