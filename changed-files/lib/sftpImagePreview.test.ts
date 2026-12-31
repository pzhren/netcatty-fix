import test from 'node:test';
import assert from 'node:assert/strict';
import { isPreviewableImageFile, getImagePreviewMimeType } from './sftpFileUtils';

test('previewable image extensions are recognized case-insensitively and MIME matches', () => {
  assert.equal(isPreviewableImageFile('a.png'), true);
  assert.equal(isPreviewableImageFile('b.JPG'), true);
  assert.equal(isPreviewableImageFile('c.jpeg'), true);
  assert.equal(isPreviewableImageFile('d.webp'), true);
  assert.equal(isPreviewableImageFile('e.gif'), true);
  assert.equal(isPreviewableImageFile('f.svg'), true);
  assert.equal(isPreviewableImageFile('d.zip'), false);
  assert.equal(isPreviewableImageFile('e.md'), false);
  assert.equal(isPreviewableImageFile('archive.tar.gz'), false);
  assert.equal(getImagePreviewMimeType('x.jpeg'), 'image/jpeg');
  assert.equal(getImagePreviewMimeType('x.png'), 'image/png');
});
