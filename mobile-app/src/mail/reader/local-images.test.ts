import { MAX_IMAGE_BYTES, resolveLocalImages, toDataUrl, type FetchImage } from './local-images';

const PATH = (n: number): string => `/api/sogo/me/Mail/0/folderINBOX/12/${n}/pic${n}.png`;
const png = (length = 4): Uint8Array => Uint8Array.from({ length }, (_, index) => index + 1);
const signal = (): AbortSignal => new AbortController().signal;

describe('toDataUrl', () => {
  it('makes a data URL from a raster image', () => {
    expect(toDataUrl({ contentType: 'image/png', bytes: Uint8Array.from([1, 2, 3]) })).toBe(
      'data:image/png;base64,AQID',
    );
    expect(toDataUrl({ contentType: 'Image/JPEG; charset=binary', bytes: png() })).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('refuses vector images, other types, empty files and files over 8 MB', () => {
    expect(toDataUrl({ contentType: 'image/svg+xml', bytes: png() })).toBeNull();
    expect(toDataUrl({ contentType: 'text/html', bytes: png() })).toBeNull();
    expect(toDataUrl({ contentType: '', bytes: png() })).toBeNull();
    expect(toDataUrl({ contentType: 'image/png', bytes: new Uint8Array(0) })).toBeNull();
    expect(toDataUrl({ contentType: 'image/png', bytes: new Uint8Array(MAX_IMAGE_BYTES + 1) })).toBeNull();
    expect(toDataUrl({ contentType: 'image/png', bytes: new Uint8Array(MAX_IMAGE_BYTES) })).not.toBeNull();
  });
});

describe('resolveLocalImages', () => {
  it('fetches each picture once and maps its address to a data URL', async () => {
    const fetchImage = jest.fn<ReturnType<FetchImage>, Parameters<FetchImage>>((path) =>
      Promise.resolve({ contentType: 'image/png', bytes: path === PATH(1) ? png(3) : png(6) }),
    );
    const map = await resolveLocalImages([PATH(1), PATH(2)], fetchImage, signal());
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect([...map.keys()].sort()).toEqual([PATH(1), PATH(2)]);
    expect(map.get(PATH(1))).toMatch(/^data:image\/png;base64,/);
  });

  it('leaves out a picture that fails, is missing or is not acceptable, and keeps the others', async () => {
    const fetchImage: FetchImage = (path) => {
      if (path === PATH(1)) return Promise.reject(new Error('offline'));
      if (path === PATH(2)) return Promise.resolve(null);
      if (path === PATH(3)) return Promise.resolve({ contentType: 'image/svg+xml', bytes: png() });
      return Promise.resolve({ contentType: 'image/gif', bytes: png() });
    };
    const map = await resolveLocalImages([PATH(1), PATH(2), PATH(3), PATH(4)], fetchImage, signal());
    expect([...map.keys()]).toEqual([PATH(4)]);
  });

  it('never fetches an address that is not a message part', async () => {
    const fetchImage = jest.fn<ReturnType<FetchImage>, Parameters<FetchImage>>(() =>
      Promise.resolve({ contentType: 'image/png', bytes: png() }),
    );
    const map = await resolveLocalImages(
      ['/api/sogo/me/Mail/0/folderINBOX/12/markMessageRead', 'https://evil.test/a.png', '/api/sessions'],
      fetchImage,
      signal(),
    );
    expect(fetchImage).not.toHaveBeenCalled();
    expect(map.size).toBe(0);
  });

  it('loads at most 40 pictures', async () => {
    const fetchImage = jest.fn<ReturnType<FetchImage>, Parameters<FetchImage>>(() =>
      Promise.resolve({ contentType: 'image/png', bytes: png() }),
    );
    const paths = Array.from({ length: 55 }, (_, index) => PATH(index + 1));
    const map = await resolveLocalImages(paths, fetchImage, signal());
    expect(fetchImage).toHaveBeenCalledTimes(40);
    expect(map.size).toBe(40);
  });

  it('stops when the reader is closed', async () => {
    const controller = new AbortController();
    const fetchImage = jest.fn<ReturnType<FetchImage>, Parameters<FetchImage>>(() => {
      controller.abort();
      return Promise.resolve({ contentType: 'image/png', bytes: png() });
    });
    const paths = Array.from({ length: 20 }, (_, index) => PATH(index + 1));
    await resolveLocalImages(paths, fetchImage, controller.signal);
    expect(fetchImage.mock.calls.length).toBeLessThanOrEqual(4);
  });
});
