# HACKMIND AI

**From Hackathon Ideas to Winning Innovations.**

HACKMIND AI is a bilingual (English LTR / Arabic RTL) platform for managing hackathons, organizing participants and teams, supporting builders with AI-assisted guidance, collecting project submissions, and evaluating projects through transparent, evidence-based judging.

- **Live application:** https://hackmind-ai.ai.studio
- **GitHub repository:** https://github.com/hasan735392814-pixel/hackmind-ai-final
- **Firebase project:** `hackmind-ai` (Firestore `(default)`)

## Core capabilities

- **Hackathon operations:** Create and publish hackathons, manage registrations, assign judges, oversee submissions, and review results.
- **Builder workflows:** Discover hackathons, manage participation and teams, collaborate on submissions, and track project progress.
- **AI mentoring:** Provide AI-assisted guidance through the configured Hybrid AI inference modes.
- **Evidence-based judging:** Evaluate submissions against weighted criteria and retain criterion-level evaluation records.
- **Hybrid AI:** Support on-device and cloud inference modes with explicit inference-source reporting and consent-aware behavior.
- **Platform security:** Apply role separation, Firestore access rules, private user data boundaries, and team invitation/join workflows.

## Judging model and evaluation data

The default rubric is defined in `src/services/judgingV2/criteria.ts`:

| Criterion ID | Criterion | Weight |
|---|---|---:|
| `innovation_originality` | Innovation & Originality | 25% |
| `technical_implementation` | Technical Implementation | 30% |
| `real_world_impact` | Real-World Impact | 25% |
| `ux_completeness` | User Experience & Completeness | 20% |
| **Total** | | **100%** |

A hackathon may provide its own rubric through `hackathonRubric`; therefore, the default criteria should not be assumed to apply unchanged to every event.

In the V2 evaluation model, criterion scores are stored as documents under:

```text
evaluations/{evaluationId}/criteria/{criterionId}
```

For records using the `v2_subcollection` storage model, the parent evaluation's `criteriaScores` field is intentionally not the authoritative score source. The judging engine hydrates criterion documents and recalculates the weighted total. A legacy `v1_inline` migration path exists in the codebase; its presence does not mean a production migration has been run.

**Important trust boundary:** the current application-side judging and hydration logic is not a trusted server-side scoring service. The repository does not establish an authoritative Cloud Functions/Admin SDK scoring backend. Firestore Security Rules can validate permitted data access and writes, but they do not replace trusted server-side computation for official results. Production use of consequential rankings should account for this limitation.

## Hybrid AI inference

The Hybrid AI integration is implemented under `src/services/hybridAI/` and uses Firebase AI Logic. Supported inference modes include:

- `PREFER_ON_DEVICE`
- `PREFER_IN_CLOUD`
- `ONLY_ON_DEVICE`
- `ONLY_IN_CLOUD`

The selected mode, available provider capabilities, and user consent determine whether a request can run locally or in the cloud. In particular, `PREFER_ON_DEVICE` must not silently fall back to cloud inference when the required cloud consent has not been provided. Cloud inference availability also depends on the configured provider, model, project configuration, and applicable quotas.

On-device browser inference depends on browser support for the relevant Prompt API. Support is environment-dependent; the documented desktop Chrome capability does not imply equivalent support on mobile browsers. The application should report local-model unavailability rather than imply that on-device inference succeeded. The integration does not independently attest the identity or integrity of a model running in the browser.

## Demo endpoint

The `POST /api/demo-probe` endpoint in `server.ts` is a reachability/metadata probe. It does not execute arbitrary JavaScript, authenticate into a target application, or prove that the target application's interactive workflows function correctly. Treat its response as a connectivity diagnostic only.

## Technology stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, React Router
- **Server:** Express-based development/server entry point in `server.ts`
- **Authentication and data:** Firebase Authentication and Cloud Firestore
- **AI integration:** Firebase AI Logic
- **Security and configuration:** Firestore Security Rules, Firebase App Check, Firebase Remote Config
- **Testing:** Vitest, Firebase Rules Unit Testing, and Firebase Emulator Suite

## Local development

1. Install dependencies:

   ```bash
   npm ci
   ```

2. Copy the environment template and configure the Firebase web-app values for the `hackmind-ai` project:

   ```bash
   cp .env.example .env.local
   ```

3. Start the development server:

   ```bash
   npm run dev
   ```

   The project development command runs the server/Vite workflow through `server.ts`; use the repository's configured script rather than assuming that running Vite alone provides the same server endpoints.

4. Create a production build:

   ```bash
   npm run build
   ```

Never commit `.env.local`, private credentials, debug tokens, or other secrets. Use the names and descriptions in `.env.example` as the source of truth for environment configuration.

## Verification commands

Run the checks appropriate to the change being made:

```bash
npx eslint firestore.rules
npm run lint
npm test
npm run build
npm run test:rules
```

The Firestore emulator security suite is located at `tests/security/firestoreRules.emulator.test.ts`. Running the emulator locally requires Java (the repository's CI provisions Java 21). Emulator tests and CI configuration are evidence of test coverage and automation; they are not, by themselves, proof that production Firebase rules or services have been deployed or verified.

The repository contains a Firestore Rules CI workflow at `.github/workflows/firestore-rules-ci.yml`. A workflow definition should not be interpreted as a claim that the latest commit has passed CI; check the Actions run associated with the commit for its actual status.

## Firebase configuration and plan considerations

The project is configured around Firebase project `hackmind-ai` and the default Firestore database `(default)`. Consult `FIREBASE_SETUP.md` for the required console configuration, authentication providers, Firestore rules and indexes, and App Check setup.

The project aims to use Firebase Spark-compatible services and avoid requiring Cloud Functions or a paid-plan deployment as part of its documented baseline. This does **not** guarantee that every AI model, Google Cloud integration, App Check/reCAPTCHA configuration, external provider, quota, or future usage pattern is free or available on Spark. Confirm current product requirements and billing implications in the Firebase and Google Cloud consoles before enabling a service. Do not enable billing or upgrade plans as part of local setup.

## Security and implementation notes

- Firestore Security Rules are a critical access-control boundary; review them alongside application code when changing authorization or data models.
- Requested roles and approved roles are distinct concepts. Do not treat a client-side role request as administrator approval.
- Public profile data and private user information have separate access expectations.
- Team invitation and join-code workflows must be assessed together with their rules and lifecycle handling.
- Client-side validation and score calculation improve application behavior but do not establish a trusted server authority.

For detailed implementation and operational guidance, see:

- [Architecture](ARCHITECTURE.md)
- [Firebase setup](FIREBASE_SETUP.md)
- [Hybrid AI setup](HYBRID_AI_SETUP.md)
- [Security overview](SECURITY.md)
- [Security specification](security_spec.md)
- [Testing guide](TESTING.md)

---

**Project status:** This README describes repository architecture and intended workflows. It does not claim that every feature, external integration, production deployment, migration, or live service has been independently verified.
