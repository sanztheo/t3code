import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

const READ_MAX_BYTES = 256 * 1024;

/** What a background command wrote to its output file since `offset`. */
export const readCommandOutput = Effect.fn("ciRuns.readCommandOutput")(function* (
  file: string,
  offset: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const info = yield* fileSystem.stat(file);
  const writtenAt = Option.getOrUndefined(info.mtime)?.getTime();
  const size = Number(info.size);
  if (size === offset) return { text: "", offset, writtenAt };
  const start = Math.max(size < offset ? 0 : offset, size - READ_MAX_BYTES);
  const handle = yield* fileSystem.open(file, { flag: "r" });
  yield* handle.seek(BigInt(start), "start");
  const bytes = Option.getOrElse(yield* handle.readAlloc(size - start), () => new Uint8Array());
  // What was left out must not join the two parts into one number.
  const gap = start === offset ? "" : "\n";
  return {
    text: gap + new TextDecoder().decode(bytes),
    offset: start + bytes.byteLength,
    writtenAt,
  };
}, Effect.scoped);
