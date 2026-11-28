// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getApps, deleteApp, initializeApp, getApp } from 'firebase/app';
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  InferenceSource
} from 'firebase/ai';

// NOTE: This suite loads the UNMOCKED browser bundle of @firebase/ai (dist/esm/index.esm.js,
// firebase@13.3.0) so ChromeAdapterImpl & chromeAdapterFactory are active in jsdom/Vitest
// (otherwise Vitest's Node resolver loads dist/index.node.mjs where chromeAdapterFactory is omitted).
// Tested against a synthetic window.LanguageModel test double to verify SDK wire/adapter compliance.
// It is NOT proof of live Chrome Gemini Nano 4 hardware.
vi.mock('@firebase/ai', () =>
  // @ts-expect-error Browser ESM bundle has no standalone .d.ts; types match @firebase/ai
  import('../../node_modules/@firebase/ai/dist/esm/index.esm.js')
);
vi.mock('firebase/ai', () =>
  // @ts-expect-error Browser ESM bundle has no standalone .d.ts; types match firebase/ai
  import('../../node_modules/@firebase/ai/dist/esm/index.esm.js')
);

describe('Unmocked @firebase/ai ChromeAdapterImpl Compatibility (Synthetic LanguageModel Test Double)', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hackmind-ai');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:695233244494:web:54c11e3a797bdc6c7fc21f');
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'test_only_synthetic_key');
    vi.stubEnv('VITE_FIREBASE_MESSAGING_SENDER_ID', '695233244494');
    vi.stubEnv('VITE_FIREBASE_FIRESTORE_DATABASE_ID', '(default)');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).LanguageModel;
    if (typeof window !== 'undefined') {
      delete (window as unknown as Record<string, unknown>).LanguageModel;
    }
    for (const app of getApps()) {
      await deleteApp(app);
    }
  });

  it('verifies real @firebase/ai initializeDeviceModel download progress and ONLY_ON_DEVICE / PREFER_ON_DEVICE routing', async () => {
    Object.defineProperty(window.navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0.0.0 Safari/537.36',
      configurable: true
    });
    Object.defineProperty(window.navigator, 'onLine', {
      value: true,
      configurable: true
    });

    let modelState: 'downloadable' | 'available' = 'downloadable';
    const promptCalls: Array<{ input: unknown }> = [];
    const destroyMock = vi.fn();

    const languageModelTestDouble = {
      availability: vi.fn(async () => modelState),
      params: vi.fn(async () => ({
        defaultTemperature: 1,
        maxTemperature: 2,
        defaultTopK: 3,
        maxTopK: 128
      })),
      create: vi.fn(async (opts?: { monitor?: (m: unknown) => void }) => {
        if (opts?.monitor && typeof opts.monitor === 'function') {
          const listeners: Array<(e: { loaded: number }) => void> = [];
          const monitor = {
            addEventListener: (_type: string, cb: (e: { loaded: number }) => void) => {
              listeners.push(cb);
            }
          };
          opts.monitor(monitor);
          listeners.forEach((cb) => cb({ loaded: 0.5 }));
          listeners.forEach((cb) => cb({ loaded: 1 }));
        }
        modelState = 'available';
        return {
          prompt: vi.fn(async (input: unknown) => {
            promptCalls.push({ input });
            return 'Synthetic LanguageModel adapter response OK.';
          }),
          promptStreaming: vi.fn(),
          destroy: destroyMock
        };
      })
    };

    (globalThis as Record<string, unknown>).LanguageModel = languageModelTestDouble;
    (window as unknown as Record<string, unknown>).LanguageModel = languageModelTestDouble;

    const { initializeOnDeviceModelWithProgress } = await import(
      '../../src/services/hybridAI/deviceCapability'
    );
    const { executeHybridInference } = await import(
      '../../src/services/hybridAI/inferenceManager'
    );

    const progressValues: number[] = [];
    const capAfterInit = await initializeOnDeviceModelWithProgress('en', (p) => {
      progressValues.push(p);
    });
    expect(capAfterInit.localAvailability).toBe('available');
    expect(capAfterInit.promptApiSurface).toBe('window.LanguageModel');
    expect(capAfterInit.modelParams).toEqual({
      defaultTemperature: 1,
      maxTemperature: 2,
      defaultTopK: 3,
      maxTopK: 128
    });

    // Direct SDK call through real ChromeAdapterImpl in ONLY_ON_DEVICE mode
    const app =
      getApps().length > 0
        ? getApp()
        : initializeApp({
            projectId: 'hackmind-ai',
            appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
            apiKey: 'test_only_synthetic_key',
            messagingSenderId: '695233244494'
          });
    const ai = getAI(app, { backend: new GoogleAIBackend() });

    const directModel = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: {
          expectedInputs: [{ type: 'text', languages: ['en'] }],
          expectedOutputs: [{ type: 'text', languages: ['en'] }]
        }
      }
    });

    // Check if Vitest loaded browser bundle (with ChromeAdapterImpl) or node bundle
    const directRes1 = await directModel.generateContent('Hello adapter 1');
    expect(directRes1.response.inferenceSource).toBe(InferenceSource.ON_DEVICE);
    expect(directRes1.response.text()).toBe('Synthetic LanguageModel adapter response OK.');

    const directRes2 = await directModel.generateContent('Hello adapter 2');
    expect(directRes2.response.inferenceSource).toBe(InferenceSource.ON_DEVICE);
    expect(destroyMock).toHaveBeenCalledTimes(1);

    // End-to-end through executeHybridInference in ONLY_ON_DEVICE without Cloud Consent
    const mgrOnlyLocal = await executeHybridInference<string>({
      taskKey: 'local_text_probe',
      prompt: 'Check real ChromeAdapterImpl execution',
      preferredMode: InferenceMode.ONLY_ON_DEVICE,
      cloudConsentGranted: false
    });
    expect(mgrOnlyLocal.ok).toBe(true);
    expect(mgrOnlyLocal.statusIndicator).toBe('ON-DEVICE');
    expect(mgrOnlyLocal.sdkInferenceSource).toBe(InferenceSource.ON_DEVICE);
    expect(mgrOnlyLocal.fallbackOccurred).toBe(false);
    expect(progressValues).toEqual([0.5, 1]);

    // End-to-end through executeHybridInference in PREFER_ON_DEVICE without Cloud Consent
    const mgrPreferLocal = await executeHybridInference<string>({
      taskKey: 'local_text_probe',
      prompt: 'Check PREFER_ON_DEVICE without consent',
      preferredMode: InferenceMode.PREFER_ON_DEVICE,
      cloudConsentGranted: false
    });
    expect(mgrPreferLocal.ok).toBe(true);
    expect(mgrPreferLocal.statusIndicator).toBe('ON-DEVICE');
    expect(mgrPreferLocal.effectiveSdkMode).toBe(InferenceMode.ONLY_ON_DEVICE);
    expect(mgrPreferLocal.sdkInferenceSource).toBe(InferenceSource.ON_DEVICE);
    expect(promptCalls.length).toBeGreaterThanOrEqual(4);

    // Cloud modes MUST block when cloudConsentGranted=false
    const mgrPreferCloudBlocked = await executeHybridInference<string>({
      taskKey: 'local_text_probe',
      prompt: 'Check PREFER_IN_CLOUD consent guard',
      preferredMode: InferenceMode.PREFER_IN_CLOUD,
      cloudConsentGranted: false
    });
    expect(mgrPreferCloudBlocked.ok).toBe(false);
    expect(mgrPreferCloudBlocked.failureCategory).toBe('consent');

    const mgrOnlyCloudBlocked = await executeHybridInference<string>({
      taskKey: 'local_text_probe',
      prompt: 'Check ONLY_IN_CLOUD consent guard',
      preferredMode: InferenceMode.ONLY_IN_CLOUD,
      cloudConsentGranted: false
    });
    expect(mgrOnlyCloudBlocked.ok).toBe(false);
    expect(mgrOnlyCloudBlocked.failureCategory).toBe('consent');
  });

  it('verifies ONLY_ON_DEVICE strict refusal, PREFER_ON_DEVICE consent check, and fail-closed App Check when local model is unavailable', async () => {
    Object.defineProperty(window.navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141.0.0.0 Safari/537.36',
      configurable: true
    });
    Object.defineProperty(window.navigator, 'onLine', {
      value: true,
      configurable: true
    });

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const unavailableLanguageModel = {
      availability: vi.fn(async () => 'unavailable'),
      create: vi.fn(),
      params: vi.fn(async () => null)
    };
    (globalThis as Record<string, unknown>).LanguageModel = unavailableLanguageModel;
    (window as unknown as Record<string, unknown>).LanguageModel = unavailableLanguageModel;

    const { executeHybridInference } = await import(
      '../../src/services/hybridAI/inferenceManager'
    );

    // 1. ONLY_ON_DEVICE must refuse cloud fallback completely
    const onlyLocalUnavailable = await executeHybridInference<string>({
      taskKey: 'local_text_probe',
      prompt: 'Probe unavailable local model',
      preferredMode: InferenceMode.ONLY_ON_DEVICE,
      cloudConsentGranted: true
    });
    expect(onlyLocalUnavailable.ok).toBe(false);
    expect(onlyLocalUnavailable.statusIndicator).toBe('LOCAL MODEL UNAVAILABLE');
    expect(onlyLocalUnavailable.fallbackOccurred).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. PREFER_ON_DEVICE without Cloud Consent must block instead of silently calling Cloud
    const preferLocalNoConsent = await executeHybridInference<string>({
      taskKey: 'local_text_probe',
      prompt: 'Probe fallback without consent',
      preferredMode: InferenceMode.PREFER_ON_DEVICE,
      cloudConsentGranted: false
    });
    expect(preferLocalNoConsent.ok).toBe(false);
    expect(preferLocalNoConsent.failureCategory).toBe('consent');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. PREFER_ON_DEVICE with Cloud Consent in headless jsdom (where reCAPTCHA Enterprise cannot execute)
    // must fail closed at verifying_app_check rather than bypassing App Check.
    const preferLocalAppCheckBlocked = await executeHybridInference<string>({
      taskKey: 'local_text_probe',
      prompt: 'Probe App Check fail-closed before Cloud AI',
      preferredMode: InferenceMode.PREFER_ON_DEVICE,
      cloudConsentGranted: true
    });
    expect(preferLocalAppCheckBlocked.ok).toBe(false);
    expect(preferLocalAppCheckBlocked.failureCategory).toBe('app_check');
    expect(preferLocalAppCheckBlocked.failurePhase).toBe('verifying_app_check');
    expect(preferLocalAppCheckBlocked.modelIdentifier).toBe('app_check_blocked');
  }, 20_000);
});
