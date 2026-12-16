import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Session } from './sessions.ts';
import {
  checkUpload,
  IMAGE_NAME,
  IMAGE_TYPE_OF_EXTENSION,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_USER,
  type SignatureImages,
} from './signature-images.ts';

export interface SignatureRouteDeps {
  readonly app: FastifyInstance;
  /** Where uploaded pictures live. Undefined when SIGNATURE_IMAGE_PATH is not set: only the fixed icons are served then. */
  readonly images: SignatureImages | undefined;
  /** Directory of the fixed social icons, served at /sig/icons/. */
  readonly iconDirectory: string;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

const UPLOAD_LIMIT = { max: 30, timeWindow: '10 minutes' } as const;
const MANAGE_LIMIT = { max: 120, timeWindow: '1 minute' } as const;
const ICON_NAME = /^(?:sq|ci)-(?:linkedin|facebook|instagram|x|tiktok|youtube)\.png$/;
const ONE_YEAR_SECONDS = 31_536_000;

/**
 * Where the pictures in email signatures live. Mail clients (Gmail, Outlook, Apple Mail) fetch them straight from the
 * internet with no session, so the two GET routes under /sig/ are public on purpose; everything they serve is an image
 * whose name is fixed (the icons) or unguessable (uploads). The icons are files shipped with the app and need no storage,
 * so they are always served; the rest needs SIGNATURE_IMAGE_PATH. Uploading, listing and deleting need a session and, to
 * change anything, the CSRF token, and only ever touch the signed-in person's own pictures.
 */
export async function registerSignatureRoutes({ app, images, iconDirectory, authorize, apiError }: SignatureRouteDeps): Promise<void> {
  const send = (reply: FastifyReply, name: string, bytes: Buffer | undefined): FastifyReply => {
    if (bytes === undefined) {
      reply.callNotFound();
      return reply;
    }
    return reply
      .type(IMAGE_TYPE_OF_EXTENSION[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream')
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', `public, max-age=${ONE_YEAR_SECONDS}, immutable`)
      .header('content-security-policy', "default-src 'none'; sandbox")
      // The page-wide default is same-origin, which would stop a mail client that loads the picture from its own origin.
      .header('cross-origin-resource-policy', 'cross-origin')
      .send(bytes);
  };

  app.get<{ Params: { name: string } }>('/sig/icons/:name', async (req, reply) => {
    const { name } = req.params;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- name was checked against a fixed list of file names
    const bytes = ICON_NAME.test(name) ? await readFile(path.join(iconDirectory, name)).catch(() => undefined) : undefined;
    return send(reply, name, bytes);
  });

  if (images === undefined) return;

  // Fastify plugins are async by convention; this one only registers routes.
  // eslint-disable-next-line @typescript-eslint/require-await
  await app.register(async (upload) => {
    // The body is the raw image: nothing else may be parsed here, and no other route gets this parser. Any type is
    // buffered (up to the limit) so that checkUpload can answer an SVG or a wrong type with a reason, not a bare 415.
    upload.removeAllContentTypeParsers();
    upload.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES }, (_req, body, done) => {
      done(null, body);
    });
    upload.post(
      '/api/signature-images',
      {
        bodyLimit: MAX_IMAGE_BYTES,
        config: { rateLimit: UPLOAD_LIMIT },
        // Check the session before the body is read, so anonymous clients cannot make us buffer uploads.
        onRequest: (req, reply, done) => {
          if (authorize(req, reply)) done();
        },
      },
      async (req, reply) => {
        const session = authorize(req, reply);
        if (!session) return reply;
        const checked = checkUpload(req.body, req.headers['content-type']);
        if (!checked.ok) {
          const message =
            checked.reason === 'svg'
              ? 'SVG pictures are not accepted, because they can carry script and many mail programs refuse them. Use a PNG, JPEG, WebP or GIF.'
              : 'That file is not a valid PNG, JPEG, WebP or GIF picture.';
          return reply.code(400).send(apiError(checked.reason === 'svg' ? 'svg_refused' : 'invalid_image', message, req.id));
        }
        const saved = await images.save(session.username, req.body as Buffer, checked.type);
        if (!saved.ok) {
          return reply.code(409).send(apiError('limit_reached', `You have reached the limit of ${MAX_IMAGES_PER_USER} signature pictures. Delete one in Settings, Accounts and identities.`, req.id));
        }
        return { path: `/sig/i/${saved.name}` };
      },
    );
  });

  app.get('/api/signature-images', { config: { rateLimit: MANAGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const stored = await images.list(session.username);
    return {
      images: stored.map((image) => ({ name: image.name, path: `/sig/i/${image.name}`, size: image.size, uploadedAt: new Date(image.uploadedAt).toISOString() })),
      limit: MAX_IMAGES_PER_USER,
      maxBytes: MAX_IMAGE_BYTES,
    };
  });

  app.delete<{ Params: { name: string } }>('/api/signature-images/:name', { config: { rateLimit: MANAGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    if (!(await images.remove(session.username, req.params.name))) return reply.code(404).send(apiError('not_found', 'Not found.', req.id));
    return reply.code(204).send();
  });

  app.get<{ Params: { name: string } }>('/sig/i/:name', async (req, reply) => {
    const { name } = req.params;
    return send(reply, name, IMAGE_NAME.test(name) ? await images.read(name) : undefined);
  });
}
