# Firebase Setup Guide — `hackmind-ai`

## Target project and database
The repository targets Firebase project **`hackmind-ai`** and Cloud Firestore database **`(default)`**. The client configuration in `src/services/firebase/config.ts` defaults to these values. It can select a named database only when a non-default database ID is explicitly supplied; the documented project setup uses the default database.

The project has been intended to remain compatible with the Firebase Spark plan. This is not a guarantee that every optional integration, model, quota, App Check/reCAPTCHA configuration, or future usage is free or available on Spark. Check the Firebase and Google Cloud consoles before enabling a service. Do not upgrade the project or enable billing as part of routine setup.

## 1. Local web-app configuration
Copy `.env.example` to `.env.local` and provide the Web App configuration from **Firebase Console → Project settings → General → Your apps**:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN=hackmind-ai.firebaseapp.com`
- `VITE_FIREBASE_PROJECT_ID=hackmind-ai`
- `VITE_FIREBASE_STORAGE_BUCKET=hackmind-ai.firebasestorage.app`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_MEASUREMENT_ID` (optional)
- `VITE_FIREBASE_FIRESTORE_DATABASE_ID=(default)` (optional when using the default)
- `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` (only when configuring the App Check provider)

The API key and Firebase web-app identifiers are client configuration values, not substitutes for security rules. Never commit `.env.local`, service-account credentials, private keys, or server secrets.

## 2. Firestore setup and deployment
1. Confirm the `(default)` database exists in Firebase Console.
2. Review `firestore.rules` and `firestore.indexes.json`.
3. Run the local lint and emulator tests described in `TESTING.md`.
4. Only after explicit approval, deploy the reviewed rules/indexes using the Firebase CLI:
   ```bash
   firebase use hackmind-ai
   firebase deploy --only firestore:rules,firestore:indexes
   ```

The commands above are instructions, not evidence that deployment has occurred. Do not run a deployment without explicit approval.

## 3. Authentication and authorized domains
In **Firebase Console → Authentication → Sign-in method**, configure the providers the application uses (Email/Password and Google). Under **Authentication → Settings → Authorized domains**, confirm that the actual preview and production hostnames are listed. The repository has previously documented these preview hosts; verify that they are still the active hosts before adding or relying on them:

- `ais-dev-z7epuy3wk5ayykjz2broun-291877706997.europe-west1.run.app`
- `ais-pre-z7epuy3wk5ayykjz2broun-291877706997.europe-west1.run.app`
- `hackmind-ai.ai.studio` (when used as the active application host)

Protected Firestore writes depend on the authenticated user's email-verification claim. Test the full registration and verification flow.

## 4. App Check
The client integration uses `ReCaptchaEnterpriseProvider` and reads `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`. To configure it:
1. Register the correct Firebase Web App in App Check.
2. Configure the relevant domains in the reCAPTCHA Enterprise settings.
3. Supply the site key through the local environment.
4. Verify valid App Check tokens in the application's diagnostics before considering enforcement.

Keep enforcement disabled until valid client tokens and required workflows have been verified. A configured key does not prove that App Check enforcement is enabled or functioning.

## 5. Firebase AI Logic and Remote Config
The Hybrid AI integration uses Firebase AI Logic. Configure and verify the provider/model availability in the Firebase project before enabling cloud inference. Optional Remote Config parameters documented by the application include:

- `ai_cloud_model` (documented default: `gemini-3.5-flash-lite`)
- `ai_heavy_cloud_model` (documented default: `gemini-4-hydrogen`)
- `ai_default_inference_mode` (documented default: `prefer_on_device`)
- `ai_limited_use_appcheck` (documented default: `false`)

Model names, availability, quotas, and billing requirements can change. Confirm them in the target console; do not assume a configured model is available or free.

## 6. Initial administrator setup
The current rules deny client create, update, and delete operations in `/admins/{uid}`. To bootstrap an administrator, use a trusted out-of-band process such as Firebase Console:
- Collection: `admins`
- Document ID: the administrator's verified Firebase Auth UID
- Include the UID field if required by the administrative tooling.

The current `isAdmin()` rule checks for the existence of the document and a verified signed-in user; it does not use a hardcoded email fallback. Never grant this record based only on a display name or an unverified email.