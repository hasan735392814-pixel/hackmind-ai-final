# HACKMIND AI — Architecture

## Frontend
- **Framework:** React 19, TypeScript, Vite 8, Tailwind CSS v4, and React Router v7.
- **Internationalization:** `src/i18n/translations.ts` and the language context support English (LTR) and Arabic (RTL).
- **Theming:** Theme context supports light and dark modes.

## Firebase and data services
- `src/services/firebase/config.ts` initializes the Firebase app and configures Authentication, Cloud Firestore, App Check, and Remote Config.
- The target Firebase project is `hackmind-ai`; the target Firestore database is `(default)`. The client configuration resolver can select a named database only when a non-default database ID is explicitly configured. The repository's target configuration is the default database.
- `src/services/firebase/firestoreService.ts` contains typed Firestore operations, subscriptions, registration/team workflows, and evaluation persistence.
- Firebase web configuration is resolved from `VITE_FIREBASE_*` environment values with documented project defaults. Missing required web-app values are reported by the configuration status helper.

## Hybrid AI services
The canonical Hybrid AI integration is under `src/services/hybridAI/`:
- `firebaseAI.ts`: Firebase AI Logic initialization and configured cloud model selection.
- `deviceCapability.ts`: browser/device capability detection for the Prompt API and on-device inference.
- `inferenceManager.ts`: routes requests among `PREFER_ON_DEVICE`, `PREFER_IN_CLOUD`, `ONLY_ON_DEVICE`, and `ONLY_IN_CLOUD`, applies cloud-consent checks, and reports inference source/failure status.
- `cloudInference.ts` and `localInference.ts`: cloud and on-device execution helpers.
- `inferenceLogger.ts`: records non-prompt execution metadata.
- `promptRegistry.ts`: task-specific prompts and structured output contracts.

On-device web inference depends on browser and device support. The application reports unavailable local inference rather than claiming it succeeded. The browser API does not independently attest the exact local model identity.

## Judging and evaluation
- `src/services/judgingV2/` contains the V2 criterion definitions, evidence workflow, and human evaluation storage.
- `src/services/judging/fairJudgingEngine.ts` remains a shared/legacy service used by V2 for rubric validation and by existing ranking, hydration, and test/migration paths. Its presence is not evidence that all judging writes use the legacy inline storage format.
- The V2 normalized criterion records are stored under `evaluations/{evaluationId}/criteria/{criterionId}`. The parent evaluation document uses an empty `criteriaScores` array for this storage mode; readers hydrate criterion documents and recompute the weighted total.
- `src/services/judging/evaluationMigration.ts` provides a legacy `v1_inline` migration path. The existence of migration code does not establish that a production migration has been run.

The default official rubric is defined in `src/services/judgingV2/criteria.ts` and totals 100%:
- Innovation & Originality — 25%
- Technical Implementation — 30%
- Real-World Impact — 25%
- User Experience & Completeness — 20%

A hackathon can supply a custom rubric; the default rubric must not be assumed to apply to every event.

## Other service areas
- `src/services/github/repoInspector.ts`: public repository metadata and README inspection.
- `src/services/matching/teamMatching.ts`: team compatibility matching.

## Security and trust boundaries
Firestore Security Rules enforce document access and data-shape constraints. They do not turn client-side calculations into trusted server calculations. Evaluation totals and published rankings must be treated as client-originated unless independently verified by a trusted server-side service. The repository documentation does not establish an authoritative Cloud Functions/Admin SDK scoring backend.

## Verification
Use the scripts in `package.json` and the Firestore Emulator tests described in `TESTING.md`. A script or CI workflow in the repository is not proof that the latest revision has passed; check the CI run associated with the commit.