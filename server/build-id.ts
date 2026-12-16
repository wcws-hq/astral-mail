import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const BUILD_ID_CHARS = 16;
const SCRIPT_FILE = /\.m?js$/;

async function listFiles(directory: string): Promise<string[]> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- webRoot is fixed startup configuration
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => (entry.isDirectory() ? listFiles(path.join(directory, entry.name)) : [path.join(directory, entry.name)])));
  return nested.flat();
}

async function addFiles(hash: Hash, root: string, wholeFile: (file: string) => boolean): Promise<void> {
  for (const file of (await listFiles(root)).sort()) {
    hash.update(path.relative(root, file).split(path.sep).join('/'));
    hash.update('\0');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- paths come from listing a startup directory
    hash.update(wholeFile(file) ? await readFile(file) : String((await stat(file)).size));
    hash.update('\0');
  }
}

/**
 * A short fingerprint of everything the browser app is made of: it changes exactly when a file under `root` changes.
 * The page registers the service worker under this id and compares it with /api/app-version to learn that a newer
 * deployment is live, without a build step to stamp a version into the files.
 *
 * `vendorRoots` are the third-party directories served next to the app (the sanitiser, the font). Their scripts count by
 * content and their other files by name and size, so updating the sanitiser changes the id, and with it the worker's
 * cache: a browser cannot keep the old sanitiser from an earlier deployment.
 */
export async function computeBuildId(root: string, vendorRoots: readonly string[] = []): Promise<string> {
  const hash = createHash('sha256');
  await addFiles(hash, root, () => true);
  for (const vendor of vendorRoots) {
    hash.update('\0vendor\0');
    await addFiles(hash, vendor, (file) => SCRIPT_FILE.test(file));
  }
  return hash.digest('hex').slice(0, BUILD_ID_CHARS);
}
