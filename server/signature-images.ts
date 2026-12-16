import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError } from './config.ts';

/** The image types a signature may use, by content type, with the extension a stored file carries. SVG is not one of them: it can carry script. */
const IMAGE_EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as const;
export type ImageType = keyof typeof IMAGE_EXTENSIONS;
export const IMAGE_TYPE_OF_EXTENSION: Readonly<Record<string, ImageType>> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** The only names a stored image can have: 32 hex characters of a keyed hash, then the extension. */
export const IMAGE_NAME = /^[0-9a-f]{32}\.(?:png|jpg|gif|webp)$/;

/** Most distinct images one person can have hosted. Bounds the disk one account can use: at most this many files of MAX_IMAGE_BYTES. */
export const MAX_IMAGES_PER_USER = 40;
/** Largest image accepted; the browser sends signature images already resized. */
export const MAX_IMAGE_BYTES = 400 * 1024;

const NAME_HEX_CHARS = 32;
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const TEMP_BYTES = 8;
const OWNERS_DIRECTORY = 'owners';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF = 'RIFF';
const WEBP = 'WEBP';
const RIFF_FORMAT_OFFSET = 8;
const SVG_PROBE_BYTES = 1024;
const SVG_PROLOGUE = /^(?:<\?[^>]*>|<!--[^>]*-->)\s*/;
const SVG_ROOT = /^(?:<!doctype\s+svg\b|<svg[\s/>])/i;
const MAX_PROLOGUE_PARTS = 4;

export type SaveResult = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly reason: 'limit' };

/** One hosted image as its owner sees it. */
export interface StoredImage {
  readonly name: string;
  readonly size: number;
  /** When the file was written, in milliseconds since 1970. */
  readonly uploadedAt: number;
}

export type UploadCheck = { readonly ok: true; readonly type: ImageType } | { readonly ok: false; readonly reason: 'svg' | 'invalid' };

class SignatureImageStoreError extends ConfigError {}

/** The type the first bytes of a file declare, or undefined when they are none of the four. */
function sniffImageType(bytes: Buffer): ImageType | undefined {
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'image/png';
  if (bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) return 'image/jpeg';
  const head = bytes.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  if (bytes.subarray(0, RIFF.length).toString('latin1') === RIFF && bytes.subarray(RIFF_FORMAT_OFFSET, RIFF_FORMAT_OFFSET + WEBP.length).toString('latin1') === WEBP) return 'image/webp';
  return undefined;
}

/** Whether the text starts like an SVG document: an XML declaration or comments may come first, then the doctype or the root element. */
function startsLikeSvg(probe: string): boolean {
  let rest = probe.replace(/^\uFEFF/, '').trimStart();
  for (let part = 0; part < MAX_PROLOGUE_PARTS; part += 1) rest = rest.replace(SVG_PROLOGUE, '');
  return SVG_ROOT.test(rest);
}

/**
 * Whether an upload is acceptable: the first bytes must be PNG, JPEG, GIF or WebP, and must be the type the request
 * says. SVG is refused by name so the person is told why, whether the request calls it an SVG or the file starts like one.
 */
export function checkUpload(bytes: unknown, declaredType: string | undefined): UploadCheck {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { ok: false, reason: 'invalid' };
  const type = sniffImageType(bytes);
  if (type === undefined) {
    const svg = declaredType?.toLowerCase().startsWith('image/svg') === true || startsLikeSvg(bytes.subarray(0, SVG_PROBE_BYTES).toString('utf8'));
    return { ok: false, reason: svg ? 'svg' : 'invalid' };
  }
  return declaredType?.toLowerCase() === type ? { ok: true, type } : { ok: false, reason: 'invalid' };
}

/**
 * Images for email signatures, one file each in a directory on the persistent volume. Mail clients fetch them without a
 * session, so a file is served to anyone who knows its name, and the name is a keyed hash of the owner and the bytes: it
 * cannot be guessed, and the same person uploading the same bytes again gets the same name and no second file. Sent mail
 * refers to these files, so only the owner removes one, and only on purpose (see `remove`).
 *
 * Who owns what is a marker file per image under owners/<keyed hash of the address>/, so the count survives a restart
 * and needs no index to keep in step with the files.
 */
export class SignatureImages {
  private readonly directory: string;
  private readonly secret: string;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(directory: string, secret: string) {
    this.directory = directory;
    this.secret = secret;
  }

  /** Creates the directory (owner only) when it is missing. Fails when it cannot be written, so a bad volume stops the start. */
  public static async open(directory: string, secret: string): Promise<SignatureImages> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      await mkdir(path.join(directory, OWNERS_DIRECTORY), { recursive: true, mode: DIRECTORY_MODE });
    } catch (error) {
      throw new SignatureImageStoreError(`SIGNATURE_IMAGE_PATH: cannot create the directory, is the volume writable? (${errorCode(error)})`);
    }
    return new SignatureImages(directory, secret);
  }

  /** Stores the image for this person. The caller has checked that the bytes are what `type` says. */
  public save(username: string, bytes: Buffer, type: ImageType): Promise<SaveResult> {
    return this.serialized(() => this.write(username, bytes, type));
  }

  /** The images this person has hosted, newest first. */
  public async list(username: string): Promise<StoredImage[]> {
    const images = await this.owned(this.ownerDirectory(username));
    return images.sort((left, right) => right.uploadedAt - left.uploadedAt);
  }

  /**
   * Deletes one of this person's images, for good: the file goes, so mail that was sent with it stops showing it. Only
   * the owner can: a name that is not in the person's own list is refused, which is also what stops one account from
   * deleting another's file. Resolves to whether something was removed.
   */
  public remove(username: string, name: string): Promise<boolean> {
    return this.serialized(() => this.erase(username, name));
  }

  /** The stored file, or undefined when there is none. `name` must already match IMAGE_NAME. */
  public async read(name: string): Promise<Buffer | undefined> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- name was checked against IMAGE_NAME
      return await readFile(path.join(this.directory, name));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private keyed(...parts: readonly (string | Buffer)[]): string {
    const mac = createHmac('sha256', this.secret);
    parts.forEach((part, index) => {
      if (index > 0) mac.update('\0');
      mac.update(part);
    });
    return mac.digest('hex').slice(0, NAME_HEX_CHARS);
  }

  private ownerDirectory(username: string): string {
    return path.join(this.directory, OWNERS_DIRECTORY, this.keyed('owner', username));
  }

  /**
   * What this person has, from their marker files. A marker whose image is gone (an administrator removed the file) is
   * dropped here, so it does not use up the person's count for nothing.
   */
  private async owned(ownerDirectory: string): Promise<StoredImage[]> {
    let names: string[];
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the configured directory plus a keyed hash
      names = await readdir(ownerDirectory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }
    const images: StoredImage[] = [];
    for (const name of names.filter((entry) => IMAGE_NAME.test(entry))) {
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- name was checked against IMAGE_NAME
        const file = await stat(path.join(this.directory, name));
        images.push({ name, size: file.size, uploadedAt: file.mtimeMs });
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- see above
        await unlink(path.join(ownerDirectory, name)).catch(() => undefined);
      }
    }
    return images;
  }

  private async write(username: string, bytes: Buffer, type: ImageType): Promise<SaveResult> {
    const name = `${this.keyed(username, bytes)}.${IMAGE_EXTENSIONS[type]}`;
    const ownerDirectory = this.ownerDirectory(username);
    const marker = path.join(ownerDirectory, name);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- paths are the configured directory plus keyed hashes
    await mkdir(ownerDirectory, { recursive: true, mode: DIRECTORY_MODE });
    if (!(await exists(marker)) && (await this.owned(ownerDirectory)).length >= MAX_IMAGES_PER_USER) return { ok: false, reason: 'limit' };
    const file = path.join(this.directory, name);
    if (!(await exists(file))) await this.writeAtomically(file, bytes);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- see above
    await writeFile(marker, '', { mode: FILE_MODE });
    return { ok: true, name };
  }

  private async erase(username: string, name: string): Promise<boolean> {
    if (!IMAGE_NAME.test(name)) return false;
    const marker = path.join(this.ownerDirectory(username), name);
    if (!(await exists(marker))) return false;
    // The file first: if that fails the marker stays and the person can try again.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- name was checked against IMAGE_NAME
    await unlink(path.join(this.directory, name)).catch((error: unknown) => {
      if (errorCode(error) !== 'ENOENT') throw error;
    });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- see above
    await unlink(marker);
    return true;
  }

  /** A temp file in the same directory, then a rename: a reader never sees half an image, and a crash leaves no broken file under a real name. */
  private async writeAtomically(file: string, bytes: Buffer): Promise<void> {
    const temp = path.join(this.directory, `.${randomBytes(TEMP_BYTES).toString('hex')}.tmp`);
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- see above
      await writeFile(temp, bytes, { mode: FILE_MODE, flag: 'wx' });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- see above
      await rename(temp, file);
    } catch (error) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- see above
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- callers pass the configured directory plus keyed hashes
    await stat(file);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown error';
}
