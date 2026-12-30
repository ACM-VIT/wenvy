import { opaqueIdSchema } from "@wenvy/contracts";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

interface Scope { remoteUrl: string; repo: string; branch: string }
interface Pending { fingerprint: string; commitId: string; idempotencyKey: string }
interface State { head: string | null; pending?: Pending }

export function fingerprint(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function branchState(root: string, { remoteUrl, repo, branch }: Scope) {
  const directory = join(root, "cache", "branches");
  const path = join(directory, fingerprint([remoteUrl, repo, branch]) + ".json");
  async function read(): Promise<State> {
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { head: null };
      throw error;
    }
    try {
      const state = JSON.parse(raw) as State;
      const validId = (value: unknown) => opaqueIdSchema.safeParse(value).success;
      if (state.head !== null && !validId(state.head)) throw Error();
      const pending = state.pending;
      // Older clients could save rejected push flags without changing the confirmed head.
      if (!pending || !validId(pending.commitId) || !validId(pending.idempotencyKey) || !validId(pending.fingerprint)) {
        return { head: state.head };
      }
      return state;
    } catch {
      throw new Error("Invalid branch cache. Move the cache aside and pull before pushing.");
    }
  }

  async function save(state: State) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // Also ignore generated state in projects using explicit flags without init.
    await writeFile(join(directory, ".gitignore"), "*\n", { mode: 0o600 });
    const temporary = path + "." + randomBytes(12).toString("hex") + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: "wx", flush: true });
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  return { read, save };
}
