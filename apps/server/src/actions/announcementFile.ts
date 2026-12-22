// oxlint-disable effecttsgo/node-builtin-import -- FileSystem has no flag to refuse links and pipes.
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";

const CHUNK_BYTES = 256 * 1024;
const NEWLINE = 0x0a;

/**
 * Reads the whole lines an action's file gained since `offset`, or null when it is not a regular
 * file. Of a huge one it reads both ends: what the tool is, and how it is doing.
 */
export const readAnnouncementFile = (file: string, offset: number) =>
  Effect.promise(async () => {
    try {
      const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
      const handle = await NodeFSP.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      try {
        const info = await handle.stat();
        if (!info.isFile()) return null;
        let text = "";
        let at = offset;
        const readTo = async (start: number, length: number) => {
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await handle.read(buffer, 0, length, start);
          const end = buffer.lastIndexOf(NEWLINE, bytesRead) + 1;
          text += buffer.toString("utf8", 0, end);
          at = start + end;
        };
        const left = info.size - offset;
        if (left > 0) await readTo(offset, Math.min(left, CHUNK_BYTES));
        if (left > CHUNK_BYTES) {
          text += "\n";
          await readTo(
            Math.max(at, info.size - CHUNK_BYTES),
            Math.min(info.size - at, CHUNK_BYTES),
          );
        }
        return { text, offset: at, createdAt: info.birthtimeMs };
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  });
