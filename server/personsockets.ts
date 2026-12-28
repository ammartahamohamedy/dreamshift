// Each person's upgraded connections (terminals, the browser live view, the computer's channel, the Chrome bridge,
// shared apps, also through the phone listener): removing the person from the server (Settings › Team) ends them all,
// as a check at the upgrade alone would leave them open.
import type { Duplex } from 'node:stream';
import type { Ctx } from './ctx.ts';
import { getPerson, isMultiplayer, onPersonRemoved } from './people.ts';

const personSockets = new Map<string, Set<Duplex>>();

/** Notes an upgrade of a person's connection; false (and the socket refused) when they are no longer on the server,
 *  e.g. removed while the connection was still opening. */
export function keepUpgrade(ctx: Ctx, socket: Duplex): boolean {
  const id = ctx.person;
  if (!id) return true;
  if (isMultiplayer() && !getPerson(id)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
    return false;
  }
  let set = personSockets.get(id);
  if (!set) personSockets.set(id, (set = new Set()));
  set.add(socket);
  socket.once('close', () => {
    set.delete(socket);
    if (!set.size && personSockets.get(id) === set) personSockets.delete(id);
  });
  return true;
}

onPersonRemoved((id) => {
  for (const s of personSockets.get(id) ?? []) s.destroy();
  personSockets.delete(id);
});
