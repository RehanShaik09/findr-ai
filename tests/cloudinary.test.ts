import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Response } from 'express';
import { createApp } from '../server';
import type { AuthenticatedRequest } from '../server/security';
import {
  deleteCloudinaryAsset,
  fetchCloudinaryImageAsBase64,
  FINDR_CLOUDINARY_FOLDER,
  isCloudinaryConfigured,
  uploadBufferToCloudinary,
  validateCloudinaryImageUrl,
  validateImageBufferContent,
} from '../server/cloudinary';
import { MAX_IMAGE_BYTES } from '../src/shared/engine';

// Minimal valid 1x1 PNG buffer
const VALID_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

// Minimal valid WebP buffer (RIFF + WEBP + VP8L 1x1 lossless)
const VALID_WEBP_BUFFER = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  'base64',
);

// Real JPEG fixture from bundled assets
const SAMPLE_JPEG_PATH = path.resolve(
  process.cwd(),
  'src/assets/images/discovery_briefcase_leather_1796707874265.jpg',
);
const VALID_JPEG_BUFFER = fs.readFileSync(SAMPLE_JPEG_PATH);

test('[UNIT] magic-byte validator accepts real JPEG, JPG, PNG, and WebP buffers and rejects spoofed or corrupted content', () => {
  // Real JPEG accepted under both image/jpeg and image/jpg
  const jpegCheck = validateImageBufferContent(VALID_JPEG_BUFFER, 'image/jpeg');
  assert.equal(jpegCheck.valid, true);
  assert.equal(jpegCheck.detectedMimeType, 'image/jpeg');

  const jpgAliasCheck = validateImageBufferContent(VALID_JPEG_BUFFER, 'image/jpg');
  assert.equal(jpgAliasCheck.valid, true);
  assert.equal(jpgAliasCheck.detectedMimeType, 'image/jpeg');

  // Real PNG
  const pngCheck = validateImageBufferContent(VALID_PNG_BUFFER, 'image/png');
  assert.equal(pngCheck.valid, true);
  assert.equal(pngCheck.detectedMimeType, 'image/png');

  // Real WebP
  const webpCheck = validateImageBufferContent(VALID_WEBP_BUFFER, 'image/webp');
  assert.equal(webpCheck.valid, true);
  assert.equal(webpCheck.detectedMimeType, 'image/webp');

  // Spoofed text/SVG/HTML disguised as JPEG or PNG must fail
  assert.equal(
    validateImageBufferContent(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/png')
      .valid,
    false,
  );
  assert.equal(
    validateImageBufferContent(Buffer.from('<html><script>alert(1)</script></html>'), 'image/jpeg').valid,
    false,
  );
  assert.equal(
    validateImageBufferContent(Buffer.from('plain text renamed to photo.jpg'), 'image/jpeg').valid,
    false,
  );

  // Declared MIME mismatch (real JPEG claiming image/png) must fail
  assert.equal(validateImageBufferContent(VALID_JPEG_BUFFER, 'image/png').valid, false);

  // Empty buffer and >5 MB buffer must fail
  assert.equal(validateImageBufferContent(Buffer.alloc(0), 'image/jpeg').valid, false);
  const oversized = Buffer.concat([VALID_PNG_BUFFER, Buffer.alloc(MAX_IMAGE_BYTES + 64)]);
  assert.equal(validateImageBufferContent(oversized, 'image/png').valid, false);
});

test('[UNIT] Cloudinary SSRF URL validator allows only HTTPS res.cloudinary.com upload paths', () => {
  assert.equal(
    validateCloudinaryImageUrl('https://res.cloudinary.com/demo-cloud/image/upload/v1/findr-ai/reports/u1/test.jpg')
      .valid,
    true,
  );
  assert.equal(validateCloudinaryImageUrl('http://res.cloudinary.com/demo/image/upload/v1/a.jpg').valid, false);
  assert.equal(validateCloudinaryImageUrl('https://127.0.0.1/image/upload/v1/a.jpg').valid, false);
  assert.equal(validateCloudinaryImageUrl('https://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(validateCloudinaryImageUrl('https://example.com/photo.jpg').valid, false);
  assert.equal(validateCloudinaryImageUrl('javascript:alert(1)').valid, false);
});

test('[MOCKED CLOUDINARY] POST /api/uploads/images enforces auth, email verification, 4-file cap, 5 MB cap, and magic-byte checks', async () => {
  const uploadedCalls: Array<{ uid: string; reportId?: string; size: number }> = [];

  const mockAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const mode = req.headers['x-test-auth'];
    if (mode === 'verified') {
      req.user = { uid: 'uid_test_user_01', email: 'test@example.com', emailVerified: true };
      next();
      return;
    }
    if (mode === 'unverified') {
      req.user = { uid: 'uid_unverified', email: 'unverified@example.com', emailVerified: false };
      next();
      return;
    }
    res.status(401).json({ error: 'Authentication required.' });
  };

  const mockUploader = async (params: { buffer: Buffer; uid: string; reportId?: string }) => {
    uploadedCalls.push({ uid: params.uid, reportId: params.reportId, size: params.buffer.length });
    const id = `${FINDR_CLOUDINARY_FOLDER}/reports/${params.uid}/${params.reportId || 'img'}_${uploadedCalls.length}`;
    return {
      secure_url: `https://res.cloudinary.com/mock-cloud/image/upload/v1/${id}.jpg`,
      public_id: id,
      format: 'jpg',
      width: 1200,
      height: 800,
    };
  };

  const app = createApp({ authMiddleware: mockAuth, cloudinaryUploader: mockUploader });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Unverified email rejected with 403
    const formUnverified = new FormData();
    formUnverified.append('images', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'ok.png');
    const unverifiedRes = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { 'x-test-auth': 'unverified' },
      body: formUnverified,
    });
    assert.equal(unverifiedRes.status, 403);

    // 2. Valid multi-image upload (JPEG + PNG + WebP) succeeds with metadata
    const formValid = new FormData();
    formValid.append('reportId', 'rep_lost_mock_01');
    formValid.append('images', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'watch.jpg');
    formValid.append('images', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'strap.png');
    formValid.append('images', new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }), 'clasp.webp');

    const okRes = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { 'x-test-auth': 'verified' },
      body: formValid,
    });
    assert.equal(okRes.status, 201);
    const okJson = (await okRes.json()) as {
      count: number;
      images: Array<{ secure_url: string; public_id: string; format: string; width: number; height: number }>;
    };
    assert.equal(okJson.count, 3);
    assert.equal(okJson.images.length, 3);
    assert.ok(okJson.images[0].secure_url.startsWith('https://res.cloudinary.com/'));
    assert.ok(okJson.images[0].public_id.startsWith('findr-ai/reports/uid_test_user_01/'));
    assert.equal(okJson.images[0].width, 1200);
    assert.equal(okJson.images[0].height, 800);
    assert.equal(uploadedCalls.length, 3);

    // 3. Spoofed non-image file claiming image/jpeg is rejected BEFORE calling uploader
    const callsBeforeSpoof = uploadedCalls.length;
    const formSpoof = new FormData();
    formSpoof.append('images', new Blob(['not actually a jpeg'], { type: 'image/jpeg' }), 'fake.jpg');
    const spoofRes = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { 'x-test-auth': 'verified' },
      body: formSpoof,
    });
    assert.equal(spoofRes.status, 400);
    assert.equal(uploadedCalls.length, callsBeforeSpoof);

    // 4. More than 4 images rejected with 400
    const formTooMany = new FormData();
    for (let i = 0; i < 5; i += 1) {
      formTooMany.append('images', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), `p${i}.png`);
    }
    const tooManyRes = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { 'x-test-auth': 'verified' },
      body: formTooMany,
    });
    assert.equal(tooManyRes.status, 400);

    // 5. Image larger than 5 MB rejected with 400
    const oversizedBuf = Buffer.concat([VALID_PNG_BUFFER, Buffer.alloc(MAX_IMAGE_BYTES + 1024)]);
    const formOversize = new FormData();
    formOversize.append('images', new Blob([oversizedBuf], { type: 'image/png' }), 'huge.png');
    const oversizeRes = await fetch(`${baseUrl}/api/uploads/images`, {
      method: 'POST',
      headers: { 'x-test-auth': 'verified' },
      body: formOversize,
    });
    assert.equal(oversizeRes.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('[LIVE CLOUDINARY INTEGRATION] real upload, secure_url fetch for Vision Agent, and cleanup', async (t) => {
  if (!isCloudinaryConfigured()) {
    t.skip(
      'LIVE CLOUDINARY INTEGRATION NOT EXECUTED: CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are not present in this test shell environment.',
    );
    return;
  }

  const uploaded = await uploadBufferToCloudinary({
    buffer: VALID_JPEG_BUFFER,
    uid: 'integration_test_user',
    reportId: 'rep_cloudinary_live_test',
    declaredMimeType: 'image/jpeg',
    folderOverride: `${FINDR_CLOUDINARY_FOLDER}/integration-tests`,
  });

  try {
    assert.ok(uploaded.secure_url.startsWith('https://res.cloudinary.com/'));
    assert.ok(uploaded.public_id.startsWith(`${FINDR_CLOUDINARY_FOLDER}/integration-tests/`));
    assert.ok(['jpg', 'jpeg', 'png', 'webp'].includes(uploaded.format));
    assert.ok(uploaded.width > 0);
    assert.ok(uploaded.height > 0);

    // Verify Vision Agent SSRF-safe downloader retrieves the real uploaded Cloudinary image
    const fetched = await fetchCloudinaryImageAsBase64(uploaded.secure_url);
    assert.equal(fetched.mimeType, 'image/jpeg');
    assert.ok(fetched.base64.length > 100);
  } finally {
    await deleteCloudinaryAsset(uploaded.public_id);
  }
});
