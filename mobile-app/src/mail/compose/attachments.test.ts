import { must } from '../test-support';
import {
  describeItem,
  existingItem,
  fromDocument,
  fromImage,
  isUploading,
  newItem,
  removeItem,
  setDone,
  setFailed,
  setProgress,
  setRetrying,
  sizeProblem,
  storedOf,
} from './attachments';

const file = { uri: 'file:///a.pdf', name: 'a.pdf', type: 'application/pdf', size: 2048 };

describe('picked files', () => {
  it('reads a document', () => {
    expect(fromDocument({ uri: 'file:///a.pdf', name: 'a.pdf', size: 5, mimeType: 'application/pdf' })).toEqual({
      uri: 'file:///a.pdf',
      name: 'a.pdf',
      type: 'application/pdf',
      size: 5,
    });
    expect(fromDocument({ uri: 'file:///b', name: 'b' })).toMatchObject({ type: 'application/octet-stream', size: 0 });
  });

  it('names a photo without a file name from the time', () => {
    const at = Date.UTC(2030, 0, 3, 4, 5, 6);
    expect(fromImage({ uri: 'file:///p', mimeType: 'image/jpeg' }, at).name).toBe('photo-20300103-040506.jpg');
    expect(fromImage({ uri: 'file:///v', type: 'video' }, at)).toMatchObject({
      name: 'video-20300103-040506.mp4',
      type: 'video/mp4',
    });
    expect(fromImage({ uri: 'file:///p', fileName: 'IMG_1.heic', fileSize: 9 }, at)).toMatchObject({
      name: 'IMG_1.heic',
      size: 9,
    });
  });

  it('says plainly when a file is over the limit and leaves an unknown size to the server', () => {
    expect(sizeProblem({ name: 'big.zip', size: 30_000_000 }, 25 * 1024 * 1024)).toBe('big.zip is larger than 25 MB.');
    expect(sizeProblem({ name: 'x', size: 0 }, 1000)).toBeNull();
    expect(sizeProblem({ name: 'x', size: 99 }, 0)).toBeNull();
  });
});

describe('attachment list', () => {
  it('follows an upload from start to done, and the server may rename the file', () => {
    let items = [newItem(file, 'u1')];
    expect(isUploading(items)).toBe(true);
    expect(describeItem(must(items[0]))).toBe('0%');
    items = setProgress(items, 'u1', 0.426);
    expect(describeItem(must(items[0]))).toBe('43%');
    items = setDone(items, 'u1', { filename: 'a-1.pdf', size: 4096 });
    expect(items[0]).toMatchObject({ status: 'done', filename: 'a-1.pdf', size: 4096, progress: 1 });
    expect(isUploading(items)).toBe(false);
    expect(storedOf(items)).toEqual([{ filename: 'a-1.pdf' }]);
  });

  it('keeps the failure, can retry and can remove', () => {
    let items = [newItem(file, 'u1'), existingItem('e1', 'old.txt', 10)];
    items = setFailed(items, 'u1', 'Check your connection.');
    expect(items[0]).toMatchObject({ status: 'error', error: 'Check your connection.' });
    expect(describeItem(must(items[0]))).toBe('Not uploaded');
    expect(storedOf(items)).toEqual([{ filename: 'old.txt' }]);
    items = setRetrying(items, 'u1');
    expect(items[0]).toMatchObject({ status: 'uploading', progress: 0 });
    expect(items[0]?.error).toBeUndefined();
    expect(removeItem(items, 'u1').map((item) => item.id)).toEqual(['e1']);
  });

  it('keeps progress between 0 and 1', () => {
    const items = [newItem(file, 'u1')];
    expect(setProgress(items, 'u1', 7)[0]?.progress).toBe(1);
    expect(setProgress(items, 'u1', -1)[0]?.progress).toBe(0);
  });
});
