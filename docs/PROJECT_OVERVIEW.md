# FINDR AI — Project Overview

## 1. Problem Statement

People lose personal items daily across transit hubs, campuses, cafés, airports, and city neighborhoods. Existing recovery channels fail on three dimensions:

1. **Fragmented discovery**: Lost and found reports live in disconnected venues or unstructured text lists where small wording differences ("navy leather wallet" vs. "dark blue cardholder") break keyword search.
2. **Privacy & safety exposure**: Publicly posting phone numbers, email addresses, or exact home coordinates exposes both owners and finders to harassment and phishing.
3. **False claims**: Revealing distinguishing marks or serial numbers publicly allows bad actors to impersonate the rightful owner.

## 2. Solution Summary

**FINDR AI** is a privacy-first Lost & Found platform that pairs automated multimodal matching with human-controlled ownership verification:

- Users report a **Lost** or **Found** item in three guided steps, optionally attaching up to 4 photographs, approximate geographic coordinates, and private distinguishing characteristics.
- A **two-stage matching pipeline** prefilters open opposite-type reports by geography, category, timeline, and lexical overlap before invoking **Google Gemini** (`@google/genai`) to compare visual traits and generate transparent, weighted match explanations.
- Both parties receive deduplicated in-app notifications without exposing real names, emails, or phone numbers.
- The **Lost Item Owner** initiates a private contact request (`Pending`). The **Verified Finder** accepts or declines it, asks ownership questions inside an anonymous chat thread, and explicitly confirms ownership before meeting coordination unlocks.
- Physical recovery completes only when **both** the Verified Finder and the Lost Item Owner confirm handover.

## 3. Core Architectural Principles

| Principle | Implementation in FINDR AI |
| --- | --- |
| **Privacy by default** | Private proof isolated in `reports/{id}/private/secret`; public coordinates coarsened (~300m); chat uses anonymous roles (`Lost Item Owner` / `Verified Finder`). |
| **Human-in-the-loop authority** | AI ranks matches and provides advisory chat checks (`aiCannotApproveHandover: true`), but only the Verified Finder confirms ownership and both humans confirm handover. |
| **Independent lifecycles** | Match, Conversation, and Recovery lifecycles maintain separate status fields and transition rules, eliminating deadlocks such as blocking contact initiation behind prior verification. |
| **Cost-aware AI invocation** | Deterministic Stage 1 prefiltering skips Gemini entirely when zero opposite-type candidates qualify, and degrades gracefully to transparent heuristics if AI APIs fail. |
| **Defense in depth** | Firebase ID token verification, Zod request schemas, Express rate limits, magic-byte image checks, AES-256-GCM sealed rubrics, and ESLint-validated Cloud Firestore Security Rules. |

## 4. Implementation Scope Status

- **Implemented & Verified**: Web SPA (`Landing`, `Dashboard`, `Report Lost`, `Report Found`, `Matches`, `Messages`, `Recoveries`), Express API server, Firebase Auth & Firestore schema/rules, Cloudinary server-side upload pipeline, two-stage Gemini/heuristic matching, separated lifecycle state machines, anonymous messaging, meeting coordination, dual-confirmed handover, and automated test suite.
- **Implemented (Requires Live Credentials for External Integration)**: Live Google Sign-In, live Cloud Firestore sync, live Cloudinary storage writes, live Gemini Vision/Matching calls.
- **Planned Enhancements**: Live Google Maps Places Autocomplete / tile renderer via the existing `LocationProvider` interface, and server-side Cloud Function fan-out for Firebase Cloud Messaging (FCM) push notifications.
