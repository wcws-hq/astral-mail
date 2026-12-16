import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AssociationConfig } from './mobile-config.ts';
import { clientKey } from './throttle.ts';

const IOS_PATH = '/.well-known/apple-app-site-association';
const ANDROID_PATH = '/.well-known/assetlinks.json';
const ONE_HOUR_SECONDS = 3_600;
/** The CDNs of Apple and Google fetch these files for every domain they are asked about; a generous limit per address keeps them out of the way. */
const LIMIT = { max: 120, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest): string => clientKey(req.ip) } as const;

/**
 * Apple's association file (supporting associated domains): `webcredentials` lets the iOS app use this site's passkeys and saved
 * passwords, and `applinks` lets links into the web app (an address with a # route) open the app. Both name the app by TEAMID.bundleid.
 */
function appleFile(appId: string): string {
  return JSON.stringify({
    applinks: { details: [{ appIDs: [appId], components: [{ '/': '/', '#': '/*', comment: 'Links to a page of the web app open the app when it is installed.' }] }] },
    webcredentials: { apps: [appId] },
  });
}

/** Google's Digital Asset Links statement: the Android app may open this site's links and use its passkeys (Credential Manager). */
function androidFile(packageName: string, fingerprints: readonly string[]): string {
  return JSON.stringify([
    {
      relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
      target: { namespace: 'android_app', package_name: packageName, sha256_cert_fingerprints: fingerprints },
    },
  ]);
}

/**
 * Serves the two files that tie the native apps to this site, only for the app that is configured: `/.well-known/apple-app-site-association`
 * (MOBILE_IOS_APP_ID) and `/.well-known/assetlinks.json` (MOBILE_ANDROID_PACKAGE and MOBILE_ANDROID_SHA256_FINGERPRINTS). They are
 * answered at exactly these addresses, with a JSON content type and never a redirect, as Apple and Google require; without the
 * setting the address answers 404 like any other file that is not there. The content comes from the environment only.
 */
export function registerAssociationRoutes(app: FastifyInstance, association: AssociationConfig): void {
  const serve = (path: string, body: string): void => {
    app.get(path, { config: { rateLimit: LIMIT } }, (_req, reply) =>
      reply.type('application/json').header('cache-control', `public, max-age=${ONE_HOUR_SECONDS}`).send(body),
    );
  };
  if (association.iosAppId !== undefined) serve(IOS_PATH, appleFile(association.iosAppId));
  if (association.androidPackage !== undefined) serve(ANDROID_PATH, androidFile(association.androidPackage, association.androidFingerprints));
}
