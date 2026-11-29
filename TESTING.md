# Testing & Quality Assurance

This guide describes the test suites and verification commands present in the repository. A test file or CI workflow is not proof that the latest commit passed; check the CI run associated with the exact commit.

## Automated test suites

The project uses Vitest and includes:

- `tests/unit/firebaseConfigMigration.test.ts`: Firebase client configuration resolution, target project/database defaults, missing configuration diagnostics, and Auth error formatting.
- `tests/unit/appCheckInit.test.ts`: App Check initialization behavior, provider integration, missing site-key handling, idempotency, and debug-token logging safeguards.
- `tests/unit/validationAndJudging.test.ts`: validation, deadline checks, team join-code handling, rubric validation, weighted score calculation, conflict-of-interest handling, disagreement detection, and team matching.
- `tests/integration/hybridAIManager.test.ts`: device capability reporting, inference-source reporting, strict on-device behavior, explicit cloud-consent checks, model routing/configuration, and bilingual translation parity.
- `tests/integration/unifiedJudgingRemediation.test.tsx`: judging workflow integration and alignment of the organizer's canonical default rubric with V2 criteria.
- `tests/unit/firestoreWorkflowFirstTimeGet.test.ts`: Firestore workflow behavior including normalized evaluation criterion subcollection writes and evaluation state transitions.
- `tests/security/firestoreRulesSpec.test.ts`: static/specification checks for rule coverage and security invariants, including normalized evaluation subcollection rules.
- `tests/security/firestoreRules.emulator.test.ts`: Firestore Emulator security/workflow tests. The suite imports shared/legacy judging helpers for score and migration-related assertions; this does not mean V2 writes use the legacy inline storage format.

## Verification commands

Run from the repository root after installing dependencies:

```bash
npx eslint firestore.rules
npm run lint
npm test
npm run build
npm run test:rules
```

- `npm run lint` runs TypeScript checking and ESLint.
- `npm test` runs the configured unit, integration, and static rules-spec suites.
- `npm run build` runs the Vite production build.
- `npm run test:rules` runs the Firestore Emulator suite and requires Java 21+ (the repository CI workflow provisions Java 21).

A successful command verifies only the checks it actually ran. Record the command, environment, commit, and result when reporting verification.

## Manual Firebase and application checklist

1. **Configuration:** verify the local `.env.local` values correspond to Firebase project `hackmind-ai` and the `(default)` Firestore database.
2. **Authentication:** test Email/Password and Google sign-in where configured, email verification, and authorized domains.
3. **App Check:** verify valid client tokens in diagnostics before considering enforcement. Do not infer enforcement status from the presence of a site key.
4. **Hybrid AI:** test each inference mode on a supported desktop environment and on mobile/unsupported browsers. Confirm cloud consent is required before cloud execution and that status labels reflect the actual result.
5. **Roles and workflows:** test organizer approval, hackathon publication, registration, team creation/join, submissions, judge assignment, conflict-of-interest handling, criterion-level evaluation writes, and results publication.
6. **Evaluation rubric:** test the complete default four-criterion rubric and representative custom rubrics through the Firestore Emulator. Do not claim full multi-criterion production validation until the relevant emulator/CI cases pass.
7. **Bilingual and theme behavior:** check English LTR, Arabic RTL, and light/dark modes across the main application workflows.

## Deployment boundary
Tests and emulator runs do not deploy Firebase rules, indexes, hosting, or application code. Production deployment is a separate operation and must be explicitly approved.