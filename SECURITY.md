# Security & Privacy Architecture

This document summarizes the controls represented in the current repository. The executable policy is `firestore.rules`; review and test that file whenever authorization or data models change. See `security_spec.md` for the adversarial test scenarios.

## Identity and role boundaries
- **No client-granted administrator access:** `isAdmin()` requires a verified signed-in user and an existing `/admins/{uid}` document. The `/admins` collection denies client create, update, and delete operations. Initial administrator records therefore require a trusted out-of-band action, such as the Firebase Console.
- **Approved roles are distinct from requested roles:** a user's requested role does not itself grant organizer or judge privileges. Organizer authorization checks the approved role or administrator status.
- **Email verification:** the rules use the Firebase Auth `email_verified` claim in protected operations. Exact permissions remain collection- and operation-specific; do not interpret this as a claim that every read requires a verified email.

## Personal information and consent
- Public user profiles are stored separately from private user information.
- Email and private consent/preferences are handled under `/users/{uid}/private/{docId}`; access is restricted to the owner and verified administrators by the applicable rules.
- Cloud AI execution must respect the user's `aiCloudConsent`. The Hybrid AI manager constrains on-device-preferred requests to on-device execution when cloud consent is absent.
- AI usage records are designed to store execution metadata rather than raw prompt text. Review the actual rules and logger before changing the fields recorded.

## Evaluation integrity and limitations
- **Normalized V2 storage:** V2 criterion scores are stored as individual documents at `/evaluations/{evaluationId}/criteria/{criterionId}`. The parent evaluation document requires `criteriaScores` to be an empty list in this storage model. The rules validate the criterion-document schema and its relationship to the parent evaluation/rubric.
- **Legacy compatibility:** the repository retains a `v1_inline` migration/read path. Do not describe the legacy inline array as the authoritative write format for V2 evaluations.
- **Client-side computation boundary:** the browser application hydrates criterion documents and calculates weighted totals. The parent `weightedTotal` is a client-written/cache value, and published rankings are also client-originated under the current architecture. Firestore Rules can constrain allowed writes and validate data relationships, but they do not provide a trusted server-side scoring authority.
- **Expression-limit note:** an older version of this document described a 1,000-expression failure for multi-criterion validation over an inline `criteriaScores` array. That description does not accurately describe the current normalized V2 parent-document write shape, which requires the inline array to be empty. It should not be used to claim that V2 has passed every four-criterion production workflow. Run the current emulator suite against the exact finalization workflow before making that claim.

## Operational safeguards
- Keep Firestore rules default-deny and review collection-specific `get`, `list`, create, update, and delete permissions.
- Test authorization with the Firebase Emulator Suite, including role escalation, cross-user private data access, self-judging, team membership, and evaluation finalization.
- Keep App Check enforcement disabled until valid client attestation has been confirmed in the target environment. A configured provider or site key alone does not prove enforcement is active.
- Never commit `.env.local`, service-account credentials, private keys, access tokens, or debug secrets.

## Verification commands
```bash
npx eslint firestore.rules
npm run test:rules
```

The emulator suite requires the supported local Java runtime described in `TESTING.md`. A passing local or CI test is evidence for the tested cases only; it is not proof that production Firebase rules have been deployed.