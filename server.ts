import 'dotenv/config';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import {
  isVerificationSecretConfigured,
  verifyFirebaseToken,
  type AuthenticatedRequest,
} from './server/security';
import {
  deleteCloudinaryAsset,
  FINDR_CLOUDINARY_FOLDER,
  isCloudinaryConfigured,
  uploadBufferToCloudinary,
  validateCloudinaryImageUrl,
  validateImageBufferContent,
  type CloudinaryUploaderFn,
} from './server/cloudinary';
import {
  WorkflowError,
  runChatMessageValidationAgent,
  runChatVerificationAssistAgent,
  runContactInitiationAgent,
  runContactRequestResponseAgent,
  runConversationBlockAgent,
  runDualHandoverConfirmationAgent,
  runFinderVerificationActionAgent,
  runMatchingAgent,
  runMeetingCoordinationAgent,
  runNotificationAgent,
  runRecoveryTransitionAgent,
  runSafetyReportAgent,
  runVerificationEvaluationAgent,
  runVerificationQuestionsAgent,
  runVisionAgent,
} from './server/agents/orchestrator';
import {
  CONTACT_REQUEST_STATUSES,
  CONVERSATION_LIFECYCLE_STATUSES,
  MATCH_LIFECYCLE_STATUSES,
  RECOVERY_STATUSES,
  REPORT_CATEGORIES,
  SAFETY_REPORT_REASONS,
  type ItemReport,
  type ReportImageMetadata,
} from './src/shared/types';
import { LOCATION_TYPES } from './src/shared/geo';
import {
  ID_PATTERN,
  MAX_CHAT_MESSAGE_LENGTH,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_REPORT,
} from './src/shared/engine';

const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || (isProduction ? 8080 : 3000));

const reportImageMetadataSchema = z.object({
  secure_url: z.string().min(10).max(1000).refine((val) => validateCloudinaryImageUrl(val).valid, {
    message: 'Image URL must be a valid HTTPS Cloudinary asset URL.',
  }),
  public_id: z
    .string()
    .min(3)
    .max(300)
    .regex(/^findr-ai\/[a-zA-Z0-9_/-]+$/),
  format: z.enum(['jpg', 'jpeg', 'png', 'webp']),
  width: z.number().int().min(1).max(20000),
  height: z.number().int().min(1).max(20000),
});

const reportPayloadSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  type: z.enum(['lost', 'found']),
  reporterUid: z.string().regex(ID_PATTERN),
  reporterName: z.string().min(1).max(120),
  itemName: z.string().min(2).max(120),
  description: z.string().min(10).max(1500),
  category: z.enum(REPORT_CATEGORIES as unknown as [string, ...string[]]),
  location: z.string().min(2).max(200),
  locationName: z.string().min(2).max(200).optional(),
  locationType: z.enum(LOCATION_TYPES as unknown as [string, ...string[]]).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  geohash: z.string().regex(/^[0-9b-hjkmnp-z]{4,12}$/).optional(),
  occurredAt: z.string().min(4).max(40),
  reportedAt: z.string().max(40).optional(),
  imageUrl: z.string().max(1000).default(''),
  images: z.array(reportImageMetadataSchema).max(MAX_IMAGES_PER_REPORT).optional(),
  visualFeatures: z
    .object({
      category: z.string().max(80),
      primaryColor: z.string().max(60),
      secondaryColors: z.array(z.string().max(40)).max(5),
      shape: z.string().max(80),
      brand: z.string().max(80),
      visibleCharacteristics: z.array(z.string().max(100)).max(10),
      clarity: z.enum(['clear', 'partial', 'unclear']),
      summary: z.string().max(500),
    })
    .optional(),
  hasPrivateCharacteristics: z.boolean().default(true),
  status: z.enum(['open', 'matched', 'recovered', 'closed']).default('open'),
  createdAt: z.string().max(40).default(() => new Date().toISOString()),
  updatedAt: z.string().max(40).default(() => new Date().toISOString()),
});

export interface CreateAppOptions {
  authMiddleware?: RequestHandler;
  cloudinaryUploader?: CloudinaryUploaderFn;
  cloudinaryDeleter?: (publicId: string) => Promise<{ result: string }>;
}

function resolveConfiguredAppOrigin(): string | null {
  const raw = process.env.APP_URL?.trim() ?? '';
  if (!raw || raw === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isGeminiApiKeyConfigured(): boolean {
  const raw = process.env.GEMINI_API_KEY?.trim() ?? '';
  return Boolean(raw && raw !== 'MY_GEMINI_API_KEY' && raw.length >= 16);
}

function getAllowedCorsOrigins(): Set<string> {
  const allowed = new Set<string>();
  const appOrigin = resolveConfiguredAppOrigin();
  if (appOrigin) allowed.add(appOrigin);

  const extra = process.env.ALLOWED_ORIGINS?.trim() ?? '';
  for (const item of extra.split(',')) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }

  if (!isProduction) {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }

  return allowed;
}

function requireVerifiedEmail(req: AuthenticatedRequest, res: Response): boolean {
  if (req.user?.emailVerified === false) {
    res.status(403).json({
      error: 'A verified email address is required for this action.',
    });
    return false;
  }
  return true;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  app.set('trust proxy', 1);

  const authGuard: RequestHandler = options.authMiddleware ?? verifyFirebaseToken;
  const uploaderFn: CloudinaryUploaderFn = options.cloudinaryUploader ?? uploadBufferToCloudinary;
  const deleterFn = options.cloudinaryDeleter ?? deleteCloudinaryAsset;

  app.use(
    helmet({
      frameguard: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      contentSecurityPolicy: isProduction
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'", "'unsafe-inline'", 'https://apis.google.com'],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
              fontSrc: ["'self'", 'https://fonts.gstatic.com'],
              imgSrc: [
                "'self'",
                'data:',
                'blob:',
                'https://res.cloudinary.com',
                'https://*.googleusercontent.com',
              ],
              connectSrc: [
                "'self'",
                'https://*.googleapis.com',
                'https://*.firebaseio.com',
                'https://identitytoolkit.googleapis.com',
                'https://securetoken.googleapis.com',
                'https://nominatim.openstreetmap.org',
              ],
              frameSrc: ["'self'", 'https://*.firebaseapp.com', 'https://accounts.google.com'],
            },
          }
        : false,
    }),
  );

  app.use(express.json({ limit: '8mb' }));

  // Strict origin-allowlist CORS protection on /api routes
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (!origin) {
      next();
      return;
    }

    res.setHeader('Vary', 'Origin');
    const allowedOrigins = getAllowedCorsOrigins();
    const requestHost = req.headers.host;
    let isSameHost = false;
    try {
      const parsedOrigin = new URL(origin);
      isSameHost = Boolean(requestHost && parsedOrigin.host === requestHost);
    } catch {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }

    if (!isSameHost && !allowedOrigins.has(origin)) {
      res.status(403).json({ error: 'Cross-origin request blocked by CORS policy.' });
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  });

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 240,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many API requests from this client. Please try again shortly.' },
  });

  const aiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 40,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'AI agent rate limit reached. Please wait a few minutes before retrying.' },
  });

  const uploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 40,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Image upload rate limit reached. Please wait a few minutes before retrying.' },
  });

  const chatLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 80,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Messaging rate limit reached. Please pause briefly before sending more messages.' },
  });

  const contactRequestLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Contact request rate limit reached. Please wait a few minutes before sending more requests.' },
  });

  const imageUploadMiddleware = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_IMAGE_BYTES,
      files: MAX_IMAGES_PER_REPORT,
      fields: 5,
    },
  });

  app.use('/api', apiLimiter);

  // Cloud Run Health Endpoint (returns non-sensitive configuration booleans only)
  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'findr-ai',
      environment: isProduction ? 'production' : 'development',
      geminiConfigured: isGeminiApiKeyConfigured(),
      cloudinaryConfigured: isCloudinaryConfigured(),
      verificationSecretConfigured: isVerificationSecretConfigured(),
      appUrlConfigured: resolveConfiguredAppOrigin() !== null,
      timestamp: new Date().toISOString(),
    });
  });

  // Dynamic robots.txt and sitemap.xml reflecting APP_URL when configured
  app.get('/robots.txt', (_req: Request, res: Response) => {
    const staticPath = path.resolve(process.cwd(), 'public', 'robots.txt');
    const raw = fs.existsSync(staticPath) ? fs.readFileSync(staticPath, 'utf-8') : '';
    const appOrigin = resolveConfiguredAppOrigin();
    const content = appOrigin
      ? raw.replace(/https:\/\/your-findr-domain\.example/g, appOrigin)
      : raw;
    res.status(200).type('text/plain; charset=utf-8').send(content);
  });

  app.get('/sitemap.xml', (_req: Request, res: Response) => {
    const staticPath = path.resolve(process.cwd(), 'public', 'sitemap.xml');
    const raw = fs.existsSync(staticPath) ? fs.readFileSync(staticPath, 'utf-8') : '';
    const appOrigin = resolveConfiguredAppOrigin();
    const content = appOrigin
      ? raw.replace(/https:\/\/your-findr-domain\.example/g, appOrigin)
      : raw;
    res.status(200).type('application/xml; charset=utf-8').send(content);
  });

  // Authenticated Server-Side Cloudinary Image Upload Endpoint
  app.post(
    '/api/uploads/images',
    uploadLimiter,
    authGuard,
    (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!requireVerifiedEmail(req, res)) return;

      imageUploadMiddleware.array('images', MAX_IMAGES_PER_REPORT)(req, res, (err: unknown) => {
        if (!err) {
          next();
          return;
        }
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            res.status(400).json({
              error: 'Each photograph must be 5 MB or smaller. Please resize or select a smaller image.',
            });
            return;
          }
          if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
            res.status(400).json({
              error: `You can upload a maximum of ${MAX_IMAGES_PER_REPORT} photographs per report.`,
            });
            return;
          }
          res.status(400).json({ error: `Image upload error: ${err.message}` });
          return;
        }
        res.status(400).json({ error: 'Unable to parse uploaded image files.' });
      });
    },
    async (req: AuthenticatedRequest, res: Response) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length === 0) {
        res.status(400).json({ error: 'Please attach at least one JPEG, JPG, PNG, or WebP photograph.' });
        return;
      }
      if (files.length > MAX_IMAGES_PER_REPORT) {
        res.status(400).json({
          error: `You can upload a maximum of ${MAX_IMAGES_PER_REPORT} photographs per report.`,
        });
        return;
      }

      const rawReportId = typeof req.body?.reportId === 'string' ? req.body.reportId.trim() : '';
      if (rawReportId && !ID_PATTERN.test(rawReportId)) {
        res.status(400).json({ error: 'Invalid report identifier format.' });
        return;
      }

      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const contentCheck = validateImageBufferContent(file.buffer, file.mimetype);
        if (!contentCheck.valid) {
          res.status(400).json({
            error: `Photo ${i + 1}: ${contentCheck.error ?? 'Invalid image content.'}`,
          });
          return;
        }
      }

      const uploadedImages: ReportImageMetadata[] = [];
      try {
        for (const file of files) {
          const uploaded = await uploaderFn({
            buffer: file.buffer,
            uid: req.user!.uid,
            reportId: rawReportId || undefined,
            declaredMimeType: file.mimetype,
          });
          uploadedImages.push(uploaded);
        }

        res.status(201).json({
          images: uploadedImages,
          count: uploadedImages.length,
        });
      } catch (err) {
        if (!options.cloudinaryUploader && uploadedImages.length > 0) {
          await Promise.allSettled(
            uploadedImages.map((img) => deleteCloudinaryAsset(img.public_id)),
          );
        }
        const message =
          err instanceof Error ? err.message : 'Unable to upload photographs to image storage.';
        const statusCode = message.includes('not configured') ? 503 : 502;
        res.status(statusCode).json({ error: message });
      }
    },
  );

  // Authenticated Owner-Scoped Cloudinary Image Cleanup Endpoint
  app.delete(
    '/api/uploads/images',
    uploadLimiter,
    authGuard,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        publicId: z
          .string()
          .min(10)
          .max(255)
          .regex(/^[a-zA-Z0-9/_-]+$/, 'Invalid Cloudinary public_id format.'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid Cloudinary publicId is required.' });
        return;
      }

      const ownerPrefix = `${FINDR_CLOUDINARY_FOLDER}/reports/${req.user!.uid}/`;
      if (!parsed.data.publicId.startsWith(ownerPrefix)) {
        res.status(403).json({
          error: 'Unauthorized: you may only delete photographs belonging to your own account.',
        });
        return;
      }

      try {
        const result = await deleterFn(parsed.data.publicId);
        res.status(200).json({ deleted: true, publicId: parsed.data.publicId, result: result.result });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to delete photograph.';
        const statusCode = message.includes('not configured') ? 503 : 502;
        res.status(statusCode).json({ error: message });
      }
    },
  );

  // Protected Multi-Agent Routes (Require Verified Firebase ID Token)
  app.post(
    '/api/agents/vision',
    aiLimiter,
    authGuard,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z
        .object({
          reportId: z.string().regex(ID_PATTERN),
          imageUrls: z
            .array(
              z.string().min(10).max(1000).refine((val) => validateCloudinaryImageUrl(val).valid, {
                message: 'Image URL must be a valid HTTPS Cloudinary URL.',
              }),
            )
            .min(1)
            .max(MAX_IMAGES_PER_REPORT)
            .optional(),
          imageBase64: z.string().min(20).optional(),
          mimeType: z.enum(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']).optional(),
          itemName: z.string().max(120).optional(),
        })
        .refine(
          (data) => Boolean((data.imageUrls && data.imageUrls.length > 0) || (data.imageBase64 && data.mimeType)),
          { message: 'Provide either Cloudinary imageUrls or imageBase64 with mimeType.' },
        );
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid vision analysis payload.', details: parsed.error.flatten() });
        return;
      }

      try {
        const result = await runVisionAgent({
          ownerUid: req.user!.uid,
          ...parsed.data,
        });
        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Vision Agent execution failed.';
        res.status(502).json({ error: message });
      }
    },
  );

  app.post(
    '/api/agents/orchestrate',
    aiLimiter,
    authGuard,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        report: reportPayloadSchema,
        oppositeReports: z.array(reportPayloadSchema).max(25),
        existingMatchIds: z.array(z.string().regex(ID_PATTERN)).max(100).optional(),
        maxRadiusMeters: z.number().int().min(100).max(50000).optional(),
        imageUrls: z
          .array(
            z.string().min(10).max(1000).refine((val) => validateCloudinaryImageUrl(val).valid, {
              message: 'Image URL must be a valid HTTPS Cloudinary URL.',
            }),
          )
          .max(MAX_IMAGES_PER_REPORT)
          .optional(),
        imageBase64: z.string().optional(),
        mimeType: z.enum(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid orchestration payload.', details: parsed.error.flatten() });
        return;
      }

      const ownerUid = req.user!.uid;
      if (parsed.data.report.reporterUid !== ownerUid) {
        res.status(403).json({
          error: 'Unauthorized: report reporterUid does not match authenticated user.',
        });
        return;
      }
      const logs = [];
      let enrichedReport: ItemReport = parsed.data.report as ItemReport;

      try {
        const cloudinaryUrls =
          parsed.data.imageUrls && parsed.data.imageUrls.length > 0
            ? parsed.data.imageUrls
            : enrichedReport.images && enrichedReport.images.length > 0
            ? enrichedReport.images.map((img) => img.secure_url)
            : enrichedReport.imageUrl && validateCloudinaryImageUrl(enrichedReport.imageUrl).valid
            ? [enrichedReport.imageUrl]
            : [];

        if (cloudinaryUrls.length > 0 || (parsed.data.imageBase64 && parsed.data.mimeType)) {
          try {
            const visionResult = await runVisionAgent({
              ownerUid,
              reportId: enrichedReport.id,
              imageUrls: cloudinaryUrls.length > 0 ? cloudinaryUrls : undefined,
              imageBase64: cloudinaryUrls.length === 0 ? parsed.data.imageBase64 : undefined,
              mimeType: cloudinaryUrls.length === 0 ? parsed.data.mimeType : undefined,
              itemName: enrichedReport.itemName,
            });
            enrichedReport = {
              ...enrichedReport,
              visualFeatures: visionResult.visualFeatures,
            };
            logs.push(visionResult.log);
          } catch {
            // Non-fatal: continue matching using text, location, and timing if Vision fails
          }
        }

        const matchingResult = await runMatchingAgent({
          ownerUid,
          sourceReport: enrichedReport,
          oppositeReports: parsed.data.oppositeReports as ItemReport[],
          existingMatchIds: parsed.data.existingMatchIds,
          maxRadiusMeters: parsed.data.maxRadiusMeters,
        });
        logs.push(matchingResult.log);

        // Deterministic deduplicated match notifications for BOTH Lost Item Owner & Verified Finder (zero PII)
        const notifications = [];
        for (const m of matchingResult.matches) {
          const matchId = m.matchId;
          const briefExplanation = m.explanation.slice(0, 180);
          const notifResult = runNotificationAgent({
            ownerUid,
            senderUid: ownerUid,
            recipientUids: [m.lostOwnerUid, m.foundOwnerUid],
            type: 'match_found',
            title: `Potential Match (${m.breakdown.overallScore}% confidence)`,
            message: `${m.breakdown.confidenceLabel}: ${briefExplanation} Inspect match to initiate private contact.`,
            relatedMatchId: matchId,
            deterministic: true,
          });
          notifications.push(...notifResult.notifications);
          logs.push(notifResult.log);
        }

        res.status(200).json({
          visualFeatures: enrichedReport.visualFeatures ?? null,
          matches: matchingResult.matches,
          prefilterStats: matchingResult.prefilterStats,
          notifications,
          logs,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Agent orchestration failed.';
        res.status(502).json({ error: message });
      }
    },
  );

  // --- Privacy-First Contact Requests, Messaging, Safety, Verification & Handover Routes ---

  const ACCEPTED_MATCH_STATUS_INPUTS = [
    ...MATCH_LIFECYCLE_STATUSES,
    // Legacy compatibility strings cleanly normalized by resolveMatchLifecycleStatus
    'Contact Available',
    'Contact Requested',
    'Conversation Active',
    'Ownership Confirmed',
    'Cancelled',
  ] as unknown as [string, ...string[]];

  const ACCEPTED_CONVERSATION_STATUS_INPUTS = [
    ...CONVERSATION_LIFECYCLE_STATUSES,
    // Legacy compatibility strings cleanly normalized by resolveConversationLifecycleStatus
    'Pending',
    'Accepted',
    'Meeting Proposed',
    'Meeting Confirmed',
    'Closed',
  ] as unknown as [string, ...string[]];

  const handleCreateContactRequest = (req: AuthenticatedRequest, res: Response) => {
    if (!requireVerifiedEmail(req, res)) return;

    const schema = z.object({
      matchId: z.string().regex(ID_PATTERN),
      lostReportId: z.string().regex(ID_PATTERN).optional(),
      foundReportId: z.string().regex(ID_PATTERN).optional(),
      lostOwnerUid: z.string().regex(ID_PATTERN),
      foundOwnerUid: z.string().regex(ID_PATTERN),
      itemTitle: z.string().min(2).max(120),
      currentStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
      currentMatchStatus: z.enum(ACCEPTED_MATCH_STATUS_INPUTS).optional(),
      currentContactRequestStatus: z
        .enum(CONTACT_REQUEST_STATUSES as unknown as [string, ...string[]])
        .optional(),
      hasConversation: z.boolean().optional(),
      initialMessage: z.string().max(MAX_CHAT_MESSAGE_LENGTH).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: 'Invalid contact request payload.', details: parsed.error.flatten() });
      return;
    }

    if (parsed.data.lostOwnerUid === parsed.data.foundOwnerUid) {
      res.status(400).json({
        error: 'Lost Item Owner and Verified Finder must be distinct user accounts.',
      });
      return;
    }

    if (req.user!.uid !== parsed.data.lostOwnerUid) {
      res.status(403).json({
        error: 'Only the Lost Item Owner may initiate contact for a potential match.',
      });
      return;
    }

    try {
      const result = runContactInitiationAgent({
        actorUid: req.user!.uid,
        matchId: parsed.data.matchId,
        lostReportId: parsed.data.lostReportId,
        foundReportId: parsed.data.foundReportId,
        lostOwnerUid: parsed.data.lostOwnerUid,
        foundOwnerUid: parsed.data.foundOwnerUid,
        itemTitle: parsed.data.itemTitle,
        currentStatus: parsed.data.currentStatus as (typeof RECOVERY_STATUSES)[number],
        currentMatchStatus: parsed.data.currentMatchStatus,
        currentContactRequestStatus: parsed.data.currentContactRequestStatus,
        hasConversation: parsed.data.hasConversation,
        initialMessage: parsed.data.initialMessage,
      });
      res.status(200).json(result);
    } catch (err) {
      const status = err instanceof WorkflowError ? err.statusCode : 400;
      const message = err instanceof Error ? err.message : 'Unable to initiate contact.';
      res.status(status).json({ error: message });
    }
  };

  // 1. Owner creates a Contact Request (dedicated rate limiter; conversation is NOT started yet)
  app.post('/api/conversations/contact', contactRequestLimiter, authGuard, handleCreateContactRequest);
  app.post('/api/contact-requests', contactRequestLimiter, authGuard, handleCreateContactRequest);

  const handleRespondContactRequest = (req: AuthenticatedRequest, res: Response) => {
    if (!requireVerifiedEmail(req, res)) return;

    const schema = z.object({
      matchId: z.string().regex(ID_PATTERN),
      lostOwnerUid: z.string().regex(ID_PATTERN),
      foundOwnerUid: z.string().regex(ID_PATTERN),
      itemTitle: z.string().min(2).max(120),
      currentRecoveryStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
      currentMatchStatus: z.enum(ACCEPTED_MATCH_STATUS_INPUTS).optional(),
      currentContactRequestStatus: z
        .enum(CONTACT_REQUEST_STATUSES as unknown as [string, ...string[]])
        .optional(),
      currentConversationStatus: z.enum(ACCEPTED_CONVERSATION_STATUS_INPUTS).optional(),
      action: z.enum(['accept', 'decline', 'cancel']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: 'Invalid contact response payload.', details: parsed.error.flatten() });
      return;
    }

    if (parsed.data.lostOwnerUid === parsed.data.foundOwnerUid) {
      res.status(400).json({
        error: 'Lost Item Owner and Verified Finder must be distinct user accounts.',
      });
      return;
    }

    if (parsed.data.action === 'cancel') {
      if (req.user!.uid !== parsed.data.lostOwnerUid) {
        res.status(403).json({
          error: 'Only the Lost Item Owner may cancel their pending contact request.',
        });
        return;
      }
    } else if (req.user!.uid !== parsed.data.foundOwnerUid) {
      res.status(403).json({
        error: 'Only the Verified Finder may accept or decline an incoming contact request.',
      });
      return;
    }

    try {
      const result = runContactRequestResponseAgent({
        actorUid: req.user!.uid,
        matchId: parsed.data.matchId,
        lostOwnerUid: parsed.data.lostOwnerUid,
        foundOwnerUid: parsed.data.foundOwnerUid,
        itemTitle: parsed.data.itemTitle,
        currentRecoveryStatus: parsed.data.currentRecoveryStatus as (typeof RECOVERY_STATUSES)[number],
        currentMatchStatus: parsed.data.currentMatchStatus,
        currentContactRequestStatus: parsed.data.currentContactRequestStatus,
        currentConversationStatus: parsed.data.currentConversationStatus,
        action: parsed.data.action,
      });
      res.status(200).json(result);
    } catch (err) {
      const status = err instanceof WorkflowError ? err.statusCode : 400;
      const message = err instanceof Error ? err.message : 'Unable to respond to contact request.';
      res.status(status).json({ error: message });
    }
  };

  // 1b. Finder accepts/declines (or Owner cancels) a Pending contact request; Accept creates the Conversation
  app.post('/api/conversations/respond', contactRequestLimiter, authGuard, handleRespondContactRequest);
  app.post('/api/contact-requests/respond', contactRequestLimiter, authGuard, handleRespondContactRequest);

  // 2. Participant sends a validated private chat message (Active conversations only; blocked threads rejected)
  app.post(
    '/api/conversations/message',
    chatLimiter,
    authGuard,
    (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        lostOwnerUid: z.string().regex(ID_PATTERN),
        foundOwnerUid: z.string().regex(ID_PATTERN),
        itemTitle: z.string().min(2).max(120),
        currentStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
        conversationStatus: z.enum(ACCEPTED_CONVERSATION_STATUS_INPUTS).optional(),
        contactRequestStatus: z
          .enum(CONTACT_REQUEST_STATUSES as unknown as [string, ...string[]])
          .optional(),
        blockedByUid: z.string().regex(ID_PATTERN).optional(),
        kind: z.enum(['chat', 'ownership_question', 'ownership_response', 'system']).default('chat'),
        text: z.string().min(1).max(MAX_CHAT_MESSAGE_LENGTH),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid chat message payload.', details: parsed.error.flatten() });
        return;
      }

      if (parsed.data.lostOwnerUid === parsed.data.foundOwnerUid) {
        res.status(400).json({
          error: 'Lost Item Owner and Verified Finder must be distinct user accounts.',
        });
        return;
      }

      if (
        req.user!.uid !== parsed.data.lostOwnerUid &&
        req.user!.uid !== parsed.data.foundOwnerUid
      ) {
        res.status(403).json({
          error: 'Unauthorized: only match participants may access or message this conversation.',
        });
        return;
      }

      try {
        const result = runChatMessageValidationAgent({
          actorUid: req.user!.uid,
          matchId: parsed.data.matchId,
          lostOwnerUid: parsed.data.lostOwnerUid,
          foundOwnerUid: parsed.data.foundOwnerUid,
          itemTitle: parsed.data.itemTitle,
          currentStatus: parsed.data.currentStatus as (typeof RECOVERY_STATUSES)[number],
          conversationStatus: parsed.data.conversationStatus,
          contactRequestStatus: parsed.data.contactRequestStatus,
          blockedByUid: parsed.data.blockedByUid,
          kind: parsed.data.kind,
          text: parsed.data.text,
        });
        res.status(200).json(result);
      } catch (err) {
        const status = err instanceof WorkflowError ? err.statusCode : 400;
        const message = err instanceof Error ? err.message : 'Unable to validate chat message.';
        res.status(status).json({ error: message });
      }
    },
  );

  // 2b. Either participant can block the other and archive the conversation
  app.post(
    '/api/conversations/block',
    chatLimiter,
    authGuard,
    (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        conversationId: z.string().regex(ID_PATTERN),
        matchId: z.string().regex(ID_PATTERN),
        lostOwnerUid: z.string().regex(ID_PATTERN),
        foundOwnerUid: z.string().regex(ID_PATTERN),
        itemTitle: z.string().min(2).max(120),
        currentConversationStatus: z.enum(ACCEPTED_CONVERSATION_STATUS_INPUTS).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid block request payload.', details: parsed.error.flatten() });
        return;
      }

      if (
        req.user!.uid !== parsed.data.lostOwnerUid &&
        req.user!.uid !== parsed.data.foundOwnerUid
      ) {
        res.status(403).json({
          error: 'Unauthorized: only conversation participants may block this thread.',
        });
        return;
      }

      try {
        const result = runConversationBlockAgent({
          actorUid: req.user!.uid,
          conversationId: parsed.data.conversationId,
          matchId: parsed.data.matchId,
          lostOwnerUid: parsed.data.lostOwnerUid,
          foundOwnerUid: parsed.data.foundOwnerUid,
          itemTitle: parsed.data.itemTitle,
          currentConversationStatus: parsed.data.currentConversationStatus,
        });
        res.status(200).json(result);
      } catch (err) {
        const status = err instanceof WorkflowError ? err.statusCode : 400;
        const message = err instanceof Error ? err.message : 'Unable to block conversation.';
        res.status(status).json({ error: message });
      }
    },
  );

  // 2c. Either participant can report inappropriate behavior for moderation review
  app.post(
    '/api/conversations/report',
    contactRequestLimiter,
    authGuard,
    (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        conversationId: z.string().regex(ID_PATTERN),
        matchId: z.string().regex(ID_PATTERN),
        lostOwnerUid: z.string().regex(ID_PATTERN),
        foundOwnerUid: z.string().regex(ID_PATTERN),
        reason: z.enum(SAFETY_REPORT_REASONS as unknown as [string, ...string[]]),
        details: z.string().min(5).max(500),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid safety report payload.', details: parsed.error.flatten() });
        return;
      }

      if (
        req.user!.uid !== parsed.data.lostOwnerUid &&
        req.user!.uid !== parsed.data.foundOwnerUid
      ) {
        res.status(403).json({
          error: 'Unauthorized: only conversation participants may submit a safety report.',
        });
        return;
      }

      try {
        const result = runSafetyReportAgent({
          actorUid: req.user!.uid,
          conversationId: parsed.data.conversationId,
          matchId: parsed.data.matchId,
          lostOwnerUid: parsed.data.lostOwnerUid,
          foundOwnerUid: parsed.data.foundOwnerUid,
          reason: parsed.data.reason,
          details: parsed.data.details,
        });
        res.status(200).json(result);
      } catch (err) {
        const status = err instanceof WorkflowError ? err.statusCode : 400;
        const message = err instanceof Error ? err.message : 'Unable to submit safety report.';
        res.status(status).json({ error: message });
      }
    },
  );

  // 3. Finder issues one of the 4 ownership verification actions in chat
  app.post(
    '/api/conversations/verify-action',
    chatLimiter,
    authGuard,
    (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        lostOwnerUid: z.string().regex(ID_PATTERN),
        foundOwnerUid: z.string().regex(ID_PATTERN),
        itemTitle: z.string().min(2).max(120),
        currentStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
        action: z.enum([
          'ownership_confirmed',
          'request_more_info',
          'ownership_not_verified',
          'escalate_human_review',
        ]),
        note: z.string().max(240).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid finder verification action payload.', details: parsed.error.flatten() });
        return;
      }

      if (parsed.data.lostOwnerUid === parsed.data.foundOwnerUid) {
        res.status(400).json({
          error: 'Lost Item Owner and Verified Finder must be distinct user accounts.',
        });
        return;
      }

      if (req.user!.uid !== parsed.data.foundOwnerUid) {
        res.status(403).json({
          error: 'Only the Verified Finder may confirm, reject, or escalate ownership verification.',
        });
        return;
      }

      try {
        const result = runFinderVerificationActionAgent({
          actorUid: req.user!.uid,
          matchId: parsed.data.matchId,
          lostOwnerUid: parsed.data.lostOwnerUid,
          foundOwnerUid: parsed.data.foundOwnerUid,
          itemTitle: parsed.data.itemTitle,
          currentStatus: parsed.data.currentStatus as (typeof RECOVERY_STATUSES)[number],
          action: parsed.data.action,
          note: parsed.data.note,
        });
        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Finder verification action failed.';
        res.status(400).json({ error: message });
      }
    },
  );

  // 4. Optional Gemini-assisted privacy-preserving chat verification helper
  app.post(
    '/api/agents/verify/chat-assist',
    aiLimiter,
    authGuard,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        foundOwnerUid: z.string().regex(ID_PATTERN),
        itemName: z.string().min(2).max(120),
        sealedRubric: z.string().max(4000).optional(),
        conversationMessages: z
          .array(
            z.object({
              senderRole: z.enum(['owner', 'finder']),
              text: z.string().min(1).max(MAX_CHAT_MESSAGE_LENGTH),
            }),
          )
          .min(1)
          .max(20),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid chat verification assist payload.', details: parsed.error.flatten() });
        return;
      }

      if (req.user!.uid !== parsed.data.foundOwnerUid) {
        res.status(403).json({
          error: 'Only the Verified Finder may request AI chat verification assistance.',
        });
        return;
      }

      try {
        const result = await runChatVerificationAssistAgent({
          ownerUid: req.user!.uid,
          matchId: parsed.data.matchId,
          itemName: parsed.data.itemName,
          sealedRubric: parsed.data.sealedRubric,
          conversationMessages: parsed.data.conversationMessages,
        });
        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Chat verification assistant failed.';
        res.status(502).json({ error: message });
      }
    },
  );

  // 5. Meeting Coordination (Propose / Accept / Decline / Reschedule / Confirm)
  app.post(
    '/api/meetings/action',
    chatLimiter,
    authGuard,
    (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        lostOwnerUid: z.string().regex(ID_PATTERN),
        foundOwnerUid: z.string().regex(ID_PATTERN),
        itemTitle: z.string().min(2).max(120),
        currentRecoveryStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
        action: z.enum(['propose', 'accept', 'decline', 'reschedule', 'confirm']),
        existingProposal: z
          .object({
            id: z.string().regex(ID_PATTERN),
            proposedByUid: z.string().regex(ID_PATTERN),
            status: z.enum(['proposed', 'accepted', 'declined', 'rescheduled', 'confirmed', 'cancelled']),
            ownerAccepted: z.boolean(),
            finderAccepted: z.boolean(),
            location: z.string().max(200),
            scheduledDate: z.string().max(20),
            scheduledTime: z.string().max(10),
            notes: z.string().max(300).default(''),
          })
          .nullable()
          .optional(),
        location: z.string().max(200).optional(),
        scheduledDate: z.string().max(20).optional(),
        scheduledTime: z.string().max(10).optional(),
        notes: z.string().max(300).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid meeting coordination payload.', details: parsed.error.flatten() });
        return;
      }

      if (parsed.data.lostOwnerUid === parsed.data.foundOwnerUid) {
        res.status(400).json({
          error: 'Lost Item Owner and Verified Finder must be distinct user accounts.',
        });
        return;
      }

      if (
        req.user!.uid !== parsed.data.lostOwnerUid &&
        req.user!.uid !== parsed.data.foundOwnerUid
      ) {
        res.status(403).json({
          error: 'Unauthorized: only match participants may coordinate a handover meeting.',
        });
        return;
      }

      try {
        const result = runMeetingCoordinationAgent({
          actorUid: req.user!.uid,
          matchId: parsed.data.matchId,
          lostOwnerUid: parsed.data.lostOwnerUid,
          foundOwnerUid: parsed.data.foundOwnerUid,
          itemTitle: parsed.data.itemTitle,
          currentRecoveryStatus: parsed.data.currentRecoveryStatus as (typeof RECOVERY_STATUSES)[number],
          action: parsed.data.action,
          existingProposal: parsed.data.existingProposal,
          location: parsed.data.location,
          scheduledDate: parsed.data.scheduledDate,
          scheduledTime: parsed.data.scheduledTime,
          notes: parsed.data.notes,
        });
        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Meeting coordination failed.';
        res.status(400).json({ error: message });
      }
    },
  );

  // 6. Dual-Confirmation Physical Handover Endpoint (Finder Handover + Owner Receipt)
  app.post(
    '/api/recovery/confirm-handover',
    authGuard,
    (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        lostOwnerUid: z.string().regex(ID_PATTERN),
        foundOwnerUid: z.string().regex(ID_PATTERN),
        itemTitle: z.string().min(2).max(120),
        confirmationRole: z.enum(['owner', 'finder']),
        currentRecoveryStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
        finderHandoverConfirmed: z.boolean().default(false),
        ownerReceiptConfirmed: z.boolean().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid handover confirmation payload.', details: parsed.error.flatten() });
        return;
      }

      if (parsed.data.lostOwnerUid === parsed.data.foundOwnerUid) {
        res.status(400).json({
          error: 'Lost Item Owner and Verified Finder must be distinct user accounts.',
        });
        return;
      }

      const expectedUid =
        parsed.data.confirmationRole === 'finder'
          ? parsed.data.foundOwnerUid
          : parsed.data.lostOwnerUid;

      if (req.user!.uid !== expectedUid) {
        res.status(403).json({
          error:
            parsed.data.confirmationRole === 'finder'
              ? 'Only the Verified Finder may confirm physical handover.'
              : 'Only the Lost Item Owner may confirm item receipt.',
        });
        return;
      }

      try {
        const result = runDualHandoverConfirmationAgent({
          actorUid: req.user!.uid,
          matchId: parsed.data.matchId,
          lostOwnerUid: parsed.data.lostOwnerUid,
          foundOwnerUid: parsed.data.foundOwnerUid,
          itemTitle: parsed.data.itemTitle,
          confirmationRole: parsed.data.confirmationRole,
          currentRecoveryStatus: parsed.data.currentRecoveryStatus as (typeof RECOVERY_STATUSES)[number],
          finderHandoverConfirmed: parsed.data.finderHandoverConfirmed,
          ownerReceiptConfirmed: parsed.data.ownerReceiptConfirmed,
        });
        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Handover confirmation failed.';
        res.status(400).json({ error: message });
      }
    },
  );

  // Existing Verification & Recovery Routes (Preserved)
  app.post(
    '/api/agents/verify/questions',
    aiLimiter,
    authGuard,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        itemName: z.string().min(2).max(120),
        category: z.string().min(2).max(80),
        privateCharacteristics: z.string().min(5).max(1000),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid verification question request.', details: parsed.error.flatten() });
        return;
      }

      try {
        const result = await runVerificationQuestionsAgent({
          ownerUid: req.user!.uid,
          ...parsed.data,
        });
        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Verification question generation failed.';
        res.status(502).json({ error: message });
      }
    },
  );

  app.post(
    '/api/agents/verify/evaluate',
    aiLimiter,
    authGuard,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        sealedRubric: z.string().min(20).max(4000),
        submittedAnswers: z.array(z.string().min(1).max(500)).min(1).max(5),
        participants: z.tuple([z.string().regex(ID_PATTERN), z.string().regex(ID_PATTERN)]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid verification evaluation request.', details: parsed.error.flatten() });
        return;
      }

      if (!parsed.data.participants.includes(req.user!.uid)) {
        res.status(403).json({ error: 'Only match participants may submit verification evaluations.' });
        return;
      }

      try {
        const evalResult = await runVerificationEvaluationAgent({
          ownerUid: req.user!.uid,
          matchId: parsed.data.matchId,
          sealedRubric: parsed.data.sealedRubric,
          submittedAnswers: parsed.data.submittedAnswers,
        });

        const notifResult = runNotificationAgent({
          ownerUid: req.user!.uid,
          senderUid: req.user!.uid,
          recipientUids: parsed.data.participants,
          type: 'verification_updated',
          title: `Verification ${evalResult.verdict}`,
          message:
            evalResult.verdict === 'verified'
              ? 'Ownership verification passed AI evaluation. Explicit Finder confirmation is required before arranging handover.'
              : `Ownership verification verdict: ${evalResult.verdict}.`,
          relatedMatchId: parsed.data.matchId,
        });

        res.status(200).json({
          verdict: evalResult.verdict,
          rationale: evalResult.rationale,
          requiresHumanConfirmation: true,
          notifications: notifResult.notifications,
          logs: [evalResult.log, notifResult.log],
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Verification evaluation failed.';
        res.status(502).json({ error: message });
      }
    },
  );

  app.post(
    '/api/agents/recovery/transition',
    authGuard,
    (req: AuthenticatedRequest, res: Response) => {
      if (!requireVerifiedEmail(req, res)) return;

      const schema = z.object({
        matchId: z.string().regex(ID_PATTERN),
        participants: z.tuple([z.string().regex(ID_PATTERN), z.string().regex(ID_PATTERN)]),
        currentStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
        nextStatus: z.enum(RECOVERY_STATUSES as unknown as [string, ...string[]]),
        verificationStatus: z.enum(['unverified', 'pending', 'verified', 'rejected']),
        humanConfirmedBy: z.string().max(128).optional(),
        collectionNotes: z.string().max(500).optional(),
        finderHandoverConfirmed: z.boolean().optional(),
        ownerReceiptConfirmed: z.boolean().optional(),
        actorRole: z.enum(['owner', 'finder']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid recovery transition payload.', details: parsed.error.flatten() });
        return;
      }

      if (!parsed.data.participants.includes(req.user!.uid)) {
        res.status(403).json({ error: 'Only match participants may transition recovery status.' });
        return;
      }

      try {
        const result = runRecoveryTransitionAgent({
          ownerUid: req.user!.uid,
          matchId: parsed.data.matchId,
          participants: parsed.data.participants,
          currentStatus: parsed.data.currentStatus as (typeof RECOVERY_STATUSES)[number],
          nextStatus: parsed.data.nextStatus as (typeof RECOVERY_STATUSES)[number],
          verificationStatus: parsed.data.verificationStatus,
          humanConfirmedBy: parsed.data.humanConfirmedBy,
          collectionNotes: parsed.data.collectionNotes,
          finderHandoverConfirmed: parsed.data.finderHandoverConfirmed,
          ownerReceiptConfirmed: parsed.data.ownerReceiptConfirmed,
          actorRole: parsed.data.actorRole,
        });
        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Transition validation failed.';
        res.status(400).json({ error: message });
      }
    },
  );

  // Centralized API Error Handler
  app.use('/api', (err: Error, _req: Request, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number }).status ?? 500;
    res.status(status).json({
      error: status >= 500 ? 'Internal server error.' : err.message,
    });
  });

  return app;
}

async function startServer() {
  const app = createApp();

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Production build not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[FINDR AI] Server listening on 0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`,
    );
  });
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMainModule) {
  void startServer();
}
