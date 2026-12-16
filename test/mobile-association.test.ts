import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startApp } from './helpers.ts';

const IOS = '/.well-known/apple-app-site-association';
const ANDROID = '/.well-known/assetlinks.json';
const FINGERPRINT = `${'AB:'.repeat(31)}CD`;
const SECOND = `${'01:'.repeat(31)}02`;

const configured = {
  MOBILE_IOS_APP_ID: 'ABCDE12345.com.example.mail',
  MOBILE_ANDROID_PACKAGE: 'com.example.mail',
  MOBILE_ANDROID_SHA256_FINGERPRINTS: `${FINGERPRINT},${SECOND}`,
};

describe('app association files', () => {
  it('serves Apple\'s file with webcredentials and applinks for the configured app, as JSON, without a redirect and without a session', async () => {
    const test = await startApp(configured);
    try {
      const response = await test.app.inject({ method: 'GET', url: IOS, remoteAddress: '203.0.113.1' });
      assert.equal(response.statusCode, 200);
      assert.match(String(response.headers['content-type']), /^application\/json(?:; charset=utf-8)?$/);
      assert.equal(response.headers['location'], undefined);
      assert.match(String(response.headers['cache-control']), /public, max-age=\d+/);
      const body = response.json<{ webcredentials: { apps: string[] }; applinks: { details: { appIDs: string[]; components: Record<string, unknown>[] }[] } }>();
      assert.deepEqual(body.webcredentials, { apps: ['ABCDE12345.com.example.mail'] });
      assert.deepEqual(body.applinks.details[0]?.appIDs, ['ABCDE12345.com.example.mail']);
      assert.ok(body.applinks.details[0]?.components.length);
      assert.deepEqual(Object.keys(body).sort(), ['applinks', 'webcredentials']);
    } finally {
      await test.close();
    }
  });

  it('serves Google\'s Digital Asset Links with the package and every fingerprint, for links and for sign-in credentials', async () => {
    const test = await startApp(configured);
    try {
      const response = await test.app.inject({ method: 'GET', url: ANDROID, remoteAddress: '203.0.113.2' });
      assert.equal(response.statusCode, 200);
      assert.match(String(response.headers['content-type']), /^application\/json(?:; charset=utf-8)?$/);
      assert.equal(response.headers['location'], undefined);
      assert.deepEqual(response.json(), [
        {
          relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
          target: { namespace: 'android_app', package_name: 'com.example.mail', sha256_cert_fingerprints: [FINGERPRINT, SECOND] },
        },
      ]);
    } finally {
      await test.close();
    }
  });

  it('answers a HEAD request like a GET, and never redirects a variant of the address', async () => {
    const test = await startApp(configured);
    try {
      const head = await test.app.inject({ method: 'HEAD', url: IOS, remoteAddress: '203.0.113.3' });
      assert.equal(head.statusCode, 200);
      assert.match(String(head.headers['content-type']), /^application\/json(?:; charset=utf-8)?$/);
      for (const url of [`${IOS}/`, `${IOS}.json`, `${ANDROID}/`, '/.well-known/assetlinks', '/apple-app-site-association', `${IOS}/extra`]) {
        const response = await test.app.inject({ method: 'GET', url, remoteAddress: '203.0.113.4' });
        assert.equal(response.statusCode, 404, url);
        assert.equal(response.headers['location'], undefined, url);
      }
      assert.equal((await test.app.inject({ method: 'POST', url: IOS, remoteAddress: '203.0.113.5', payload: {} })).statusCode, 404);
    } finally {
      await test.close();
    }
  });

  it('serves only the file of the app that is configured, and nothing without configuration', async () => {
    const iosOnly = await startApp({ MOBILE_IOS_APP_ID: configured.MOBILE_IOS_APP_ID });
    try {
      assert.equal((await iosOnly.app.inject({ method: 'GET', url: IOS, remoteAddress: '203.0.113.6' })).statusCode, 200);
      assert.equal((await iosOnly.app.inject({ method: 'GET', url: ANDROID, remoteAddress: '203.0.113.6' })).statusCode, 404);
    } finally {
      await iosOnly.close();
    }
    const androidOnly = await startApp({ MOBILE_ANDROID_PACKAGE: configured.MOBILE_ANDROID_PACKAGE, MOBILE_ANDROID_SHA256_FINGERPRINTS: FINGERPRINT });
    try {
      assert.equal((await androidOnly.app.inject({ method: 'GET', url: ANDROID, remoteAddress: '203.0.113.7' })).statusCode, 200);
      assert.equal((await androidOnly.app.inject({ method: 'GET', url: IOS, remoteAddress: '203.0.113.7' })).statusCode, 404);
    } finally {
      await androidOnly.close();
    }
    const none = await startApp();
    try {
      for (const url of [IOS, ANDROID]) assert.equal((await none.app.inject({ method: 'GET', url, remoteAddress: '203.0.113.8' })).statusCode, 404, url);
    } finally {
      await none.close();
    }
  });

  it('has a rate limit, like every other route', async () => {
    const test = await startApp(configured);
    try {
      let limited = false;
      for (let attempt = 0; attempt < 125 && !limited; attempt += 1) {
        const response = await test.app.inject({ method: 'GET', url: IOS, remoteAddress: '203.0.113.9' });
        limited = response.statusCode === 429;
      }
      assert.equal(limited, true);
    } finally {
      await test.close();
    }
  });
});
