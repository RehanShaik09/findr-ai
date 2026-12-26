# Quality and Release Checklist

Use this checklist before proposing a change to FINDR AI. It is intentionally focused on the risks that matter in a lost-and-found workflow: privacy, ownership verification, and safe recovery.

## Before changing code

- [ ] Identify the user journey affected: report lost, report found, matching, verification, messaging, or recovery.
- [ ] Check the related API, database, and security documentation in this folder.
- [ ] Keep private identifying details out of public report data and client-visible logs.
- [ ] Keep ownership-verification prompts directed to the finder; do not expose the answer key to the person claiming the item.
- [ ] Preserve human confirmation for physical handover.

## Validate the change

- [ ] Run the project's available type-check, lint, and build scripts.
- [ ] Run the relevant automated tests.
- [ ] For API changes, verify authentication, authorization, input validation, and rate-limit behavior.
- [ ] For image-upload changes, test allowed formats, size limits, and rejection of invalid file content.
- [ ] For matching changes, check both plausible matches and obvious non-matches.
- [ ] For recovery changes, verify that neither party can silently mark a physical handover as complete on behalf of the other.

## Before merging

- [ ] Update the relevant documentation and environment-variable examples.
- [ ] Confirm no credentials, personal data, or real user-uploaded images were committed.
- [ ] Review the diff for unrelated changes.
- [ ] Record any manual staging checks that could not be automated.

## Scope note

A passing automated test suite is evidence about the tested behavior, not proof that every real-world recovery scenario is safe. Keep staging and two-account checks in the release process.
