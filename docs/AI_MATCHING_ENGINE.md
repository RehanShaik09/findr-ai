# FINDR AI — AI Matching Engine

FINDR AI uses a **two-stage, privacy-preserving matching pipeline** implemented across `src/shared/geo.ts`, `src/shared/engine.ts`, and `server/agents/orchestrator.ts`.

## 1. Stage 1: Deterministic Prefilter (`prefilterCandidateReports`)

Before any Gemini token is spent, `prefilterCandidateReports` filters open candidate reports locally in milliseconds:

1. **Opposite Report Type & Self-Exclusion**: Only `lost` ↔ `found` pairs from distinct users (`reporterUid !== source.reporterUid`) with `status === 'open'` (or `'matched'`) are considered.
2. **Duplicate Prevention**: Pairs whose deterministic ID `match_{lostReportId}_{foundReportId}` already exists in `existingMatchIds` are skipped.
3. **Category Compatibility (`evaluateCategoryCompatibility`)**: Same category passes (`1.0`); `'Other'` passes with compatibility weight (`0.65`); incompatible categories (e.g., `Electronics` vs. `Documents & Keys`) are rejected unless text overlap clearly indicates miscategorization.
4. **Geographic Radius Expansion (`src/shared/geo.ts`)**:
   - When both reports include coordinates, Haversine distance (`calculateDistanceMeters`) is computed against progressive radii:
     - **Venue / Immediate**: `500m`
     - **Nearby Area**: `2,000m`
     - **City-Wide**: `10,000m` (default max radius; configurable via `maxRadiusMeters`)
   - Candidates beyond the configured maximum radius are excluded.
   - When coordinates are absent on either report, fallback text location matching is evaluated cleanly.
5. **Timeline Sanity**: Items found more than 48 hours *before* an item was reported lost are rejected (`foundTime < lostTime - 48h`).
6. **Shortlist Cap & Zero-Token Skip**: Top candidates (up to 6) are shortlisted by heuristic prefilter score. If `shortlisted.length === 0`, **Stage 2 Gemini invocation is skipped completely** (`prefilterStats.skippedGemini: true`).

---

## 2. Stage 2: Weighted Scoring & Multimodal Comparison

Every shortlisted pair is scored using four explicit, transparent dimensions (`calculateWeightedMatchScore` in `src/shared/engine.ts`):

| Dimension | Weight | Source Signals |
| --- | --- | --- |
| **Visual Similarity** | **35%** | Gemini Vision `visualFeatures` (primary/secondary colors, shape, brand, visible traits, clarity) and multimodal comparison |
| **Description & Attributes** | **30%** | Item title, public description, category alignment, token overlap, semantic comparison |
| **Location Proximity** | **20%** | Haversine distance tiers (`<= 500m`, `<= 2km`, `<= 10km`) or text location token overlap |
| **Temporal Alignment** | **15%** | Chronological validity (`foundAt >= lostAt`) and recency window |

### Formula

```text
overallScore = round(
  0.35 * visualScore +
  0.30 * descriptionScore +
  0.20 * locationScore +
  0.15 * temporalScore
)
```

### Confidence Bands

| Overall Score | Confidence Label |
| --- | --- |
| `>= 75` | `High Match Confidence` |
| `55 – 74` | `Moderate Match Confidence` |
| `< 55` | `Low Match Confidence` |

### Publication Threshold

Only pairs scoring `>= 45` overall are persisted as potential matches and trigger user notifications.

---

## 3. Conservative Safeguards & Graceful Degradation

- **Missing-Photo Visual Cap**: When either report lacks both an uploaded photograph (`imageUrl` / `images`) and extracted `visualFeatures`, `visualScore` is strictly capped at **`<= 45`**—even if Gemini returns a higher visual score—so text-only reports never falsely claim high visual similarity.
- **Vision Agent Isolation**: In `POST /api/agents/orchestrate`, Vision extraction runs inside a dedicated `try/catch`; if image download or Gemini Vision fails, matching still proceeds using text, location, and temporal signals.
- **Gemini Failure Fallback**: If `GEMINI_API_KEY` is missing, rate-limited, or Gemini throws an error or returns malformed JSON, `runMatchingAgent` automatically falls back to `computeHeuristicMatch` so report submission never fails or drops potential matches.
- **Privacy Guarantee**: Private distinguishing proof (`reports/{id}/private/secret`) is **never** passed into the Matching Agent prompt or returned in match explanations.
- **Advisory-Only Verification**: The Gemini Verification Assistant (`runChatVerificationAssistAgent` and `runVerificationEvaluationAgent`) always returns `aiCannotApproveHandover: true` / `requiresHumanConfirmation: true`. AI never confirms ownership or closes a recovery.
