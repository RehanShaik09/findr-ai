# FINDR AI — Deployment Guide

FINDR AI is packaged for containerized deployment on **Google Cloud Run** alongside **Firebase Authentication**, **Cloud Firestore**, **Cloudinary**, and the **Google Gemini API**.

## 1. Prerequisites

- Node.js 20+ (local verification and builds)
- Google Cloud project with Cloud Run & Artifact Registry enabled
- Firebase project with Authentication (Google provider enabled) and Cloud Firestore provisioned
- Cloudinary account (Cloud Name, API Key, API Secret)
- Google Gemini API key (`GEMINI_API_KEY`)

## 2. Environment Variables & Secrets

Configure the following environment variables (use **Google Secret Manager** mounted into Cloud Run rather than committing `.env` files):

| Variable | Value / Notes |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | `8080` (Cloud Run injects `PORT` automatically) |
| `APP_URL` | Your deployed HTTPS origin (e.g., `https://findr.yourdomain.com`) |
| `GEMINI_API_KEY` | Server-side Google Gemini API key |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary cloud name |
| `CLOUDINARY_API_KEY` | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Cloudinary API secret |
| `VERIFICATION_SECRET` | Cryptographically random 32+ character string for AES-256-GCM rubric sealing |

> **Firebase Auth Authorized Domains**: After deploying to Cloud Run or binding a custom domain, add the deployed hostname under **Firebase Console → Authentication → Settings → Authorized domains** so Google Sign-In popups succeed.

## 3. Pre-Deployment Verification Checklist

Run the full validation suite locally or in CI (`.github/workflows/ci.yml`):

```bash
npm run typecheck
npm run lint:rules
npm test
npm run build
```

Update the placeholder domain `https://your-findr-domain.example` in `public/robots.txt` and `public/sitemap.xml` to your real `APP_URL` before launching publicly.

## 4. Deploying Firestore Security Rules

Ensure `firestore.rules` passes `@firebase/eslint-plugin-security-rules`:

```bash
npm run lint:rules
firebase deploy --only firestore:rules
```

*(In AI Studio environments, rules are deployed via the integrated Firebase rules deployment workflow.)*

## 5. Building & Deploying to Google Cloud Run

The repository includes a multi-stage `Dockerfile` that compiles the Vite frontend (`dist/`) and runs Express (`server.ts`) in production mode:

```bash
# Build container locally (optional smoke test)
docker build -t findr-ai:latest .
docker run -p 8080:8080 --env-file .env findr-ai:latest

# Deploy directly from source to Cloud Run
gcloud run deploy findr-ai \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars "NODE_ENV=production,APP_URL=https://YOUR_SERVICE_URL" \
  --set-secrets "GEMINI_API_KEY=GEMINI_API_KEY:latest,CLOUDINARY_CLOUD_NAME=CLOUDINARY_CLOUD_NAME:latest,CLOUDINARY_API_KEY=CLOUDINARY_API_KEY:latest,CLOUDINARY_API_SECRET=CLOUDINARY_API_SECRET:latest,VERIFICATION_SECRET=VERIFICATION_SECRET:latest"
```

## 6. Post-Deployment Smoke Checks

1. `GET https://YOUR_SERVICE_URL/health` returns `200 OK` with `"status": "ok"` and `"cloudinaryConfigured": true`.
2. `GET https://YOUR_SERVICE_URL/robots.txt`, `/sitemap.xml`, and `/manifest.webmanifest` return `200 OK`.
3. `GET https://YOUR_SERVICE_URL/` renders the compact public homepage with valid Open Graph and Schema.org metadata.
4. Unauthenticated `POST https://YOUR_SERVICE_URL/api/uploads/images` returns `401 Unauthorized`.
5. Sign in with Google, submit a test report with an image, confirm Cloudinary upload + Firestore write + match orchestration.
