import crypto from 'node:crypto';
import { v2 as cloudinary } from 'cloudinary';
import {
  ID_PATTERN,
  MAX_IMAGE_BYTES,
  normalizeImageMimeType,
} from '../src/shared/engine';
import type { ReportImageMetadata } from '../src/shared/types';

export const FINDR_CLOUDINARY_FOLDER = 'findr-ai';

export type DetectedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type DetectedImageFormat = 'jpg' | 'png' | 'webp';

export interface ImageBufferValidationResult {
  valid: boolean;
  error?: string;
  detectedMimeType?: DetectedImageMimeType;
  detectedFormat?: DetectedImageFormat;
}

function getCloudinaryCredentials(): {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
} | null {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim() ?? '';
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim() ?? '';
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim() ?? '';

  if (
    !cloudName ||
    !apiKey ||
    !apiSecret ||
    cloudName === 'MY_CLOUDINARY_CLOUD_NAME' ||
    apiKey === 'MY_CLOUDINARY_API_KEY' ||
    apiSecret === 'MY_CLOUDINARY_API_SECRET'
  ) {
    return null;
  }

  return { cloudName, apiKey, apiSecret };
}

export function isCloudinaryConfigured(): boolean {
  return getCloudinaryCredentials() !== null;
}

function configureCloudinaryClient(): { cloudName: string } {
  const creds = getCloudinaryCredentials();
  if (!creds) {
    throw new Error(
      'Cloudinary image storage is not configured on the server. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.',
    );
  }

  cloudinary.config({
    cloud_name: creds.cloudName,
    api_key: creds.apiKey,
    api_secret: creds.apiSecret,
    secure: true,
  });

  return { cloudName: creds.cloudName };
}

/**
 * Validates actual raw image content via magic bytes and container structure
 * rather than trusting file extensions or client-provided Content-Type headers.
 */
export function validateImageBufferContent(
  buffer: Buffer,
  declaredMimeType?: string,
): ImageBufferValidationResult {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, error: 'Image file appears to be empty.' };
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    return {
      valid: false,
      error: 'Image exceeds the 5 MB upload limit. Please select a smaller photograph.',
    };
  }

  // Reject HTML / SVG / XML payloads masquerading as raster images
  const headAscii = buffer.subarray(0, Math.min(64, buffer.length)).toString('utf8').trimStart().toLowerCase();
  if (
    headAscii.startsWith('<svg') ||
    headAscii.startsWith('<?xml') ||
    headAscii.startsWith('<!doctype') ||
    headAscii.startsWith('<html') ||
    headAscii.startsWith('<script')
  ) {
    return {
      valid: false,
      error: 'Unsupported image content. Only real JPEG, JPG, PNG, or WebP photographs are allowed.',
    };
  }

  let detectedMimeType: DetectedImageMimeType | null = null;
  let detectedFormat: DetectedImageFormat | null = null;

  // 1. PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR chunk + valid non-zero dimensions
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    const ihdr = buffer.subarray(12, 16).toString('ascii');
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (ihdr !== 'IHDR' || width < 1 || height < 1 || width > 20000 || height > 20000) {
      return { valid: false, error: 'Corrupted PNG image header detected.' };
    }
    detectedMimeType = 'image/png';
    detectedFormat = 'png';
  }
  // 2. JPEG / JPG: FF D8 FF + valid marker + EOI marker (FF D9)
  else if (
    buffer.length >= 12 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff &&
    buffer[3] >= 0xc0 &&
    buffer[3] <= 0xfe
  ) {
    const hasEoi = buffer.includes(Buffer.from([0xff, 0xd9]));
    if (!hasEoi) {
      return { valid: false, error: 'Corrupted or truncated JPEG image detected.' };
    }
    detectedMimeType = 'image/jpeg';
    detectedFormat = 'jpg';
  }
  // 3. WebP: RIFF....WEBP + VP8 / VP8L / VP8X chunk
  else if (
    buffer.length >= 16 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunkFourCC = buffer.subarray(12, 16).toString('ascii');
    if (chunkFourCC !== 'VP8 ' && chunkFourCC !== 'VP8L' && chunkFourCC !== 'VP8X') {
      return { valid: false, error: 'Corrupted WebP image header detected.' };
    }
    detectedMimeType = 'image/webp';
    detectedFormat = 'webp';
  }

  if (!detectedMimeType || !detectedFormat) {
    return {
      valid: false,
      error:
        'Invalid image content. The file must be a real JPEG, JPG, PNG, or WebP image—renamed non-image files are rejected.',
    };
  }

  if (declaredMimeType && declaredMimeType !== 'application/octet-stream') {
    const normalizedDeclared = normalizeImageMimeType(declaredMimeType);
    if (!normalizedDeclared) {
      return {
        valid: false,
        error: 'Unsupported image format. Please upload a JPEG, JPG, PNG, or WebP photograph.',
      };
    }
    if (normalizedDeclared !== detectedMimeType) {
      return {
        valid: false,
        error: `Image content (${detectedFormat.toUpperCase()}) does not match the declared file type.`,
      };
    }
  }

  return {
    valid: true,
    detectedMimeType,
    detectedFormat,
  };
}

/**
 * SSRF-safe allowlist validation for Cloudinary image URLs before server-side Vision Agent fetches them.
 */
export function validateCloudinaryImageUrl(rawUrl: string): { valid: boolean; error?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, error: 'Invalid image URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Only HTTPS Cloudinary image URLs are allowed.' };
  }

  if (parsed.username || parsed.password || parsed.port) {
    return { valid: false, error: 'Unexpected credentials or port in image URL.' };
  }

  if (parsed.hostname.toLowerCase() !== 'res.cloudinary.com') {
    return { valid: false, error: 'Image URL host must be res.cloudinary.com.' };
  }

  const creds = getCloudinaryCredentials();
  if (creds) {
    const expectedPrefix = `/${creds.cloudName}/image/upload/`;
    if (!parsed.pathname.startsWith(expectedPrefix)) {
      return {
        valid: false,
        error: 'Image URL does not belong to the configured FINDR AI Cloudinary account.',
      };
    }
  } else if (!/^\/[a-zA-Z0-9_-]+\/image\/upload\/.+/.test(parsed.pathname)) {
    return { valid: false, error: 'Invalid Cloudinary image upload path.' };
  }

  return { valid: true };
}

/**
 * Securely fetches an uploaded Cloudinary image for server-side Gemini Vision analysis,
 * enforcing host allowlist, no redirects, 5 MB cap, timeout, and magic-byte validation.
 */
export async function fetchCloudinaryImageAsBase64(rawUrl: string): Promise<{
  base64: string;
  mimeType: DetectedImageMimeType;
}> {
  const urlCheck = validateCloudinaryImageUrl(rawUrl);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.error ?? 'Blocked image URL.');
  }

  const response = await fetch(rawUrl, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Unable to fetch uploaded photograph from Cloudinary (HTTP ${response.status}).`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredSize = Number(contentLengthHeader);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_IMAGE_BYTES) {
      throw new Error('Remote photograph exceeds the 5 MB analysis limit.');
    }
  }

  const reader = response.body?.getReader();
  let buffer: Buffer;
  if (reader) {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error('Remote photograph exceeds the 5 MB analysis limit.');
      }
      chunks.push(Buffer.from(value));
    }
    buffer = Buffer.concat(chunks, totalBytes);
  } else {
    const arr = await response.arrayBuffer();
    if (arr.byteLength > MAX_IMAGE_BYTES) {
      throw new Error('Remote photograph exceeds the 5 MB analysis limit.');
    }
    buffer = Buffer.from(arr);
  }

  const contentCheck = validateImageBufferContent(buffer);
  if (!contentCheck.valid || !contentCheck.detectedMimeType) {
    throw new Error(contentCheck.error ?? 'Uploaded image failed content validation.');
  }

  return {
    base64: buffer.toString('base64'),
    mimeType: contentCheck.detectedMimeType,
  };
}

export interface UploadBufferParams {
  buffer: Buffer;
  uid: string;
  reportId?: string;
  declaredMimeType?: string;
  folderOverride?: string;
}

export type CloudinaryUploaderFn = (params: UploadBufferParams) => Promise<ReportImageMetadata>;

/**
 * Validates actual image content and streams the buffer directly to the dedicated
 * FINDR AI Cloudinary folder using the official Cloudinary Node.js SDK.
 */
export async function uploadBufferToCloudinary(
  params: UploadBufferParams,
): Promise<ReportImageMetadata> {
  if (!ID_PATTERN.test(params.uid)) {
    throw new Error('Invalid authenticated user identifier.');
  }
  if (params.reportId && !ID_PATTERN.test(params.reportId)) {
    throw new Error('Invalid report identifier.');
  }

  const validation = validateImageBufferContent(params.buffer, params.declaredMimeType);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Invalid image content.');
  }

  configureCloudinaryClient();

  const targetFolder =
    params.folderOverride && params.folderOverride.startsWith(`${FINDR_CLOUDINARY_FOLDER}/`)
      ? params.folderOverride
      : `${FINDR_CLOUDINARY_FOLDER}/reports/${params.uid}`;

  const publicIdPrefix = params.reportId
    ? `${params.reportId}_${crypto.randomBytes(5).toString('hex')}`
    : `img_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;

  const uploaded = await new Promise<ReportImageMetadata>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: targetFolder,
        public_id: publicIdPrefix,
        resource_type: 'image',
        allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
        unique_filename: true,
        overwrite: false,
      },
      (error, result) => {
        if (error || !result) {
          reject(
            new Error(
              error?.message
                ? `Cloudinary upload failed: ${error.message}`
                : 'Cloudinary upload failed without a response.',
            ),
          );
          return;
        }

        if (
          !result.secure_url ||
          !result.public_id ||
          !result.format ||
          typeof result.width !== 'number' ||
          typeof result.height !== 'number'
        ) {
          reject(new Error('Cloudinary returned incomplete image metadata.'));
          return;
        }

        resolve({
          secure_url: result.secure_url,
          public_id: result.public_id,
          format: String(result.format).toLowerCase(),
          width: Math.round(result.width),
          height: Math.round(result.height),
        });
      },
    );

    stream.end(params.buffer);
  });

  return uploaded;
}

export async function deleteCloudinaryAsset(publicId: string): Promise<{ result: string }> {
  if (!publicId.startsWith(`${FINDR_CLOUDINARY_FOLDER}/`)) {
    throw new Error('Refusing to delete Cloudinary asset outside the FINDR AI folder.');
  }
  configureCloudinaryClient();
  const res = (await cloudinary.uploader.destroy(publicId, {
    resource_type: 'image',
    invalidate: true,
  })) as { result?: string };
  return { result: res?.result ?? 'unknown' };
}
