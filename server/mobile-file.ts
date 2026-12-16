/* eslint-disable security/detect-non-literal-fs-filename -- the paths here are fixed startup configuration */
import { randomBytes } from 'node:crypto';
import { open, readdir, rename, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

export const FILE_MODE = 0o600;
const TEMP_SUFFIX = '.tmp';

/** Writes a temp file next to the target (owner-only), flushes it, then renames it over the target, so a crash leaves the old or the new file. */
export async function writeAtomic(target: string, data: Buffer): Promise<void> {
  const temp = `${target}.${randomBytes(6).toString('hex')}${TEMP_SUFFIX}`;
  const handle = await open(temp, 'wx', FILE_MODE);
  try {
    await handle.writeFile(data);
    await handle.datasync();
  } catch (error) {
    await handle.close();
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  const directory = await open(dirname(target), 'r').catch(() => undefined);
  await directory?.sync().catch(() => undefined);
  await directory?.close();
}

/** Removes the temp files a crash left next to `path`. Rejects when the directory cannot be read. */
export async function removeLeftoverTemps(path: string): Promise<void> {
  const directory = dirname(path);
  const prefix = `${basename(path)}.`;
  const names = await readdir(directory);
  await Promise.all(names.filter((name) => name.startsWith(prefix) && name.endsWith(TEMP_SUFFIX)).map((name) => unlink(`${directory}/${name}`).catch(() => undefined)));
}
