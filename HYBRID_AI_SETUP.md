# Hybrid AI Setup & Truthful Source Verification

## Integration overview
HACKMIND AI uses Firebase AI Logic through the canonical integration under `src/services/hybridAI/`. The repository declares Firebase SDK `^13.3.0`.

- `firebaseAI.ts`: initializes the Firebase AI Logic instance and resolves configured cloud model names.
- `inferenceManager.ts`: creates/runs models using the selected inference mode and reports execution outcomes.
- `deviceCapability.ts`: checks browser/device support for the Prompt API and local model availability.
- `localInference.ts` and `cloudInference.ts`: provide the on-device and cloud execution paths.
- `inferenceLogger.ts`: records execution metadata.
- `promptRegistry.ts`: defines task prompts and structured output contracts.

## Supported inference modes
The manager supports the four Firebase AI Logic inference modes:
- `PREFER_ON_DEVICE` (`prefer_on_device`)
- `PREFER_IN_CLOUD` (`prefer_in_cloud`)
- `ONLY_ON_DEVICE` (`only_on_device`)
- `ONLY_IN_CLOUD` (`only_in_cloud`)

The selected mode, device capability, request/task configuration, and user consent determine the execution path. A preferred mode is not a guarantee that a particular provider or model is available.

## Consent and cloud execution
- When `PREFER_ON_DEVICE` is selected and the user's `aiCloudConsent` is absent or false, the manager constrains the request to on-device execution rather than silently falling back to cloud inference.
- Cloud-only or cloud-preferred requests must pass the application's cloud-consent checks.
- App Check token verification is part of the cloud request pre-flight when App Check is initialized. This does not by itself prove that production App Check enforcement is enabled.

## Device and browser requirements
- The current web on-device capability check looks for `globalThis.LanguageModel` and its `availability()` method.
- The implementation documents compatible desktop Chrome 139+ with the Prompt API enabled as the supported on-device web environment.
- Mobile web environments are reported as `mobile_unsupported` by the current capability detector; the application can use cloud inference only when cloud execution is permitted and available.
- Availability states include ready/available, downloadable, downloading, unavailable, insufficient resources, not initialized, unsupported browser, and mobile unsupported.

Browser support and model availability can change. A capability probe is not proof that a later inference call will succeed.

## Model identity and reporting
The Prompt API surface does not independently attest the exact underlying model version. The application therefore uses the label:

`On-device AI — model identity not independently verified.`

Do not claim that a specific Gemini Nano version ran unless it has been independently verified through an appropriate environment-specific method.

The UI reads the inference result and reports statuses such as:
- `ON-DEVICE`
- `CLOUD`
- `FALLBACK TO CLOUD` (with a reason when applicable)
- `LOCAL MODEL UNAVAILABLE`
- `FAILED`

These labels describe the execution result reported by the application; they are not an independent security attestation.

## Model configuration and availability
Cloud model IDs may be supplied through environment configuration and/or Remote Config, with application defaults. The repository documents `gemini-3.5-flash-lite` and `gemini-4-hydrogen` as defaults for different task classes. Verify current model availability, quotas, provider configuration, and billing implications in the Firebase/Google AI console before relying on them. Do not assume that model names or quotas remain unchanged.