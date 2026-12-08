import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { ALLOWED_IMAGE_MIME_TYPES, MAX_IMAGE_BYTES } from '../src/shared/engine';
import { validateImageBufferContent } from './cloudinary';

export interface AuthenticatedRequest extends Request {
  user?: {
    uid: string;
    email?: string;
    emailVerified?: boolean;
    name?: string;
  };
}

function resolveFirebaseProjectId(): string | undefined {
  if (process.env.FIREBASE_PROJECT_ID) {
    return process.env.FIREBASE_PROJECT_ID;
  }
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { projectId?: string };
      if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
        return parsed.projectId;
      }
    } catch {
      // Ignore malformed config file
    }
  }
  return undefined;
}

function getAdminAuth() {
  const projectId = resolveFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase projectId is not configured on the server.');
  }
  const app = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  return getAuth(app);
}

/**
 * Verifies Firebase ID token from Authorization: Bearer <token>.
 * Uses firebase-admin/auth verifyIdToken(token), which requires no IAM role and
 * works on Starter Tier, user-owned Firebase projects, and Cloud Run.
 */
export async function verifyFirebaseToken(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authentication required. Provide a valid Firebase ID token in the Authorization header.',
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length < 20) {
    res.status(401).json({ error: 'Invalid authentication token format.' });
    return;
  }

  try {
    const decoded = await getAdminAuth().verifyIdToken(token);
    req.user = {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: decoded.email_verified,
      name: decoded.name,
    };
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Token verification failed';
    res.status(401).json({
      error: 'Invalid or expired Firebase ID token.',
      details: process.env.NODE_ENV === 'production' ? undefined : message,
    });
  }
}

// AES-256-GCM symmetric key for sealing private verification rubrics on the server.
// Uses VERIFICATION_SECRET env var in production, with a process-local random 32-byte fallback.
const fallbackKey = crypto.randomBytes(32);
let warnedMissingSecret = false;

export function isVerificationSecretConfigured(): boolean {
  const envSecret = process.env.VERIFICATION_SECRET?.trim();
  return Boolean(envSecret && envSecret.length >= 16);
}

function getSealingKey(): Buffer {
  const envSecret = process.env.VERIFICATION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  if (process.env.NODE_ENV === 'production' && !warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn(
      '[FINDR AI Security] VERIFICATION_SECRET is unset or shorter than 16 characters in production; using an ephemeral in-memory key. Set VERIFICATION_SECRET so sealed verification rubrics survive restarts.',
    );
  }
  return fallbackKey;
}

export function sealPrivateRubric(payload: {
  privateCharacteristics: string;
  questions: string[];
}): string {
  const key = getSealingKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const serialized = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function unsealPrivateRubric(sealed: string): {
  privateCharacteristics: string;
  questions: string[];
} | null {
  try {
    const raw = Buffer.from(sealed, 'base64');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', getSealingKey(), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as {
      privateCharacteristics?: unknown;
      questions?: unknown;
    };
    if (
      typeof parsed.privateCharacteristics === 'string' &&
      Array.isArray(parsed.questions)
    ) {
      return {
        privateCharacteristics: parsed.privateCharacteristics,
        questions: parsed.questions.filter((q): q is string => typeof q === 'string'),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function validateBase64Image(
  imageBase64: string,
  mimeType: string,
): { valid: boolean; error?: string; cleanedBase64?: string; normalizedMimeType?: 'image/jpeg' | 'image/png' | 'image/webp' } {
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(mimeType.trim().toLowerCase() as (typeof ALLOWED_IMAGE_MIME_TYPES)[number])) {
    return { valid: false, error: 'Only JPEG, JPG, PNG, and WebP images are supported.' };
  }

  const cleaned = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
  if (!cleaned || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return { valid: false, error: 'Malformed base64 image payload.' };
  }

  const approxBytes = Math.floor((cleaned.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > MAX_IMAGE_BYTES) {
    return { valid: false, error: 'Image payload exceeds maximum allowed size (5 MB).' };
  }

  const buffer = Buffer.from(cleaned, 'base64');
  const contentCheck = validateImageBufferContent(buffer, mimeType);
  if (!contentCheck.valid || !contentCheck.detectedMimeType) {
    return { valid: false, error: contentCheck.error ?? 'Invalid image content.' };
  }

  return {
    valid: true,
    cleanedBase64: cleaned,
    normalizedMimeType: contentCheck.detectedMimeType,
  };
}

