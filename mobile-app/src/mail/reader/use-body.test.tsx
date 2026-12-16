import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { BodyPart } from '../parts';
import { MAX_INLINE_IMAGES } from '../render/render-body';
import type { FetchImage } from './local-images';
import { useReaderBody } from './use-body';

jest.mock('@/core/runtime', () => ({ getApi: jest.fn() }));

const PART = 'https://mail.example.com/SOGo/so/demo%40example.test/Mail/0/folderINBOX/12';
const PROXY = '/api/sogo/me/Mail/0/folderINBOX/12/2/logo.png';
const OWN = 'demo@example.test';

const html = (markup: string): BodyPart[] => [{ kind: 'html', html: markup }];
const logo = `<p>Hi</p><img src="${PART}/2/logo.png" alt="logo">`;
const remote = '<p>Hi</p><img src="https://cdn.example.com/hero.png" width="600" height="200" alt="hero">';

const fetched: FetchImage = () => Promise.resolve({ contentType: 'image/png', bytes: Uint8Array.from([1, 2, 3]) });

describe('useReaderBody', () => {
  it('shows a text-only message at once, in the colors of the app for plain text', async () => {
    const { result } = await renderHook(() =>
      useReaderBody({ bodies: [{ kind: 'text', html: 'Hello there' }], allowRemote: false, ownUid: OWN }),
    );
    expect(result.current.html).toContain('Hello there');
    expect(result.current.html).toContain('color-scheme:dark');
    expect(result.current.paper).toBe(false);
    expect(result.current.empty).toBe(false);
  });

  it('puts HTML mail on white paper, whatever the theme', async () => {
    const { result } = await renderHook(() =>
      useReaderBody({ bodies: html('<p>Hi</p>'), allowRemote: false, ownUid: OWN }),
    );
    expect(result.current.paper).toBe(true);
    expect(result.current.html).toContain('color-scheme:light');
  });

  it('knows a message without a body, and one that is not loaded yet', async () => {
    const none = await renderHook(() => useReaderBody({ bodies: [], allowRemote: false, ownUid: OWN }));
    expect(none.result.current).toMatchObject({ html: null, empty: true });
    const pending = await renderHook(() => useReaderBody({ bodies: null, allowRemote: false, ownUid: OWN }));
    expect(pending.result.current).toMatchObject({ html: null, empty: false });
  });

  it('holds the page until the message pictures are in, then shows them as data', async () => {
    let finish: (image: Awaited<ReturnType<FetchImage>>) => void = () => undefined;
    const fetchImage = jest.fn<ReturnType<FetchImage>, Parameters<FetchImage>>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const bodies = html(logo);
    const { result } = await renderHook(() => useReaderBody({ bodies, allowRemote: false, ownUid: OWN, fetchImage }));
    expect(result.current.html).toBeNull();
    expect(fetchImage).toHaveBeenCalledTimes(1);
    expect(fetchImage.mock.calls[0]?.[0]).toBe(PROXY);
    await act(async () => {
      finish({ contentType: 'image/png', bytes: Uint8Array.from([1, 2, 3]) });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.html).not.toBeNull();
    });
    expect(result.current.html).toContain('src="data:image/png;base64,AQID"');
  });

  it('shows the alt text of a picture that could not be loaded', async () => {
    const fetchImage: FetchImage = () => Promise.reject(new Error('offline'));
    const bodies = html(logo);
    const { result } = await renderHook(() => useReaderBody({ bodies, allowRemote: false, ownUid: OWN, fetchImage }));
    await waitFor(() => {
      expect(result.current.html).not.toBeNull();
    });
    expect(result.current.html).not.toContain('data:image/png');
    expect(result.current.html).toContain('alt="logo"');
  });

  it('blocks remote images and counts them, until they are allowed, without fetching the local ones again', async () => {
    const fetchImage = jest.fn(fetched);
    const bodies = html(`${remote}<img src="${PART}/2/logo.png" alt="logo">`);
    const { result, rerender } = await renderHook(
      (props: { allowRemote: boolean }) =>
        useReaderBody({ bodies, allowRemote: props.allowRemote, ownUid: OWN, fetchImage }),
      { initialProps: { allowRemote: false } },
    );
    await waitFor(() => {
      expect(result.current.html).not.toBeNull();
    });
    expect(result.current.blocked).toBe(1);
    expect(result.current.html).not.toContain('cdn.example.com');
    expect(result.current.html).toContain('img-src data:;');

    await rerender({ allowRemote: true });
    expect(result.current.html).toContain('cdn.example.com/hero.png');
    expect(result.current.html).toContain('img-src data: https:');
    expect(result.current.blocked).toBe(0);
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  it('reports the trackers it blocked', async () => {
    const bodies = html('<img src="https://example.us1.list-manage.com/track/open.gif" width="1" height="1">');
    const { result } = await renderHook(() => useReaderBody({ bodies, allowRemote: false, ownUid: OWN }));
    expect(result.current.trackers.pixels).toHaveLength(1);
    expect(result.current.trackers.pixels[0]?.loaded).toBe(false);
  });

  it('takes tracking parameters out of the links it shows', async () => {
    const bodies = html('<a href="https://shop.example.com/a?id=7&utm_source=news">Shop</a>');
    const { result } = await renderHook(() => useReaderBody({ bodies, allowRemote: false, ownUid: OWN }));
    expect(result.current.html).toContain('href="https://shop.example.com/a?id=7"');
    expect(result.current.html).toContain('>Shop<');
  });

  it('asks for at most the pictures the web app loads', () => {
    expect(MAX_INLINE_IMAGES).toBe(40);
  });
});
