import { getGenerativeModel, InferenceMode } from 'firebase/ai';
import { getAppCheckStatus } from '../firebase/config';
import { getFirebaseAIInstance } from './firebaseAI';
import type {
  DeviceCapabilityReport,
  LocalAvailabilityReasonCode,
  LocalAvailabilityState,
  OnDeviceModelParamsSnapshot
} from './types';

export interface OnDeviceModelInitReport extends DeviceCapabilityReport {
  initializationSucceeded?: boolean;
  initializationError?: string;
}

interface ChromeLanguageModelGlobal {
  availability?: (options?: Record<string, unknown>) => Promise<string>;
  create?: (options?: Record<string, unknown>) => Promise<{
    prompt?: (input: string) => Promise<string>;
    destroy?: () => void;
  }>;
  params?: () => Promise<Record<string, unknown>>;
}

function detectDesktopEnvironment(): boolean {
  if (typeof navigator === 'undefined') return false;
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (uaData && typeof uaData.mobile === 'boolean') {
    return !uaData.mobile;
  }
  return !/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
}

function detectBrowserVersionLabel(): string {
  if (typeof navigator === 'undefined') return 'Node / SSR runtime (no browser)';
  const ua = navigator.userAgent || '';
  const headlessMatch = ua.match(/HeadlessChrome\/([\d.]+)/i);
  if (headlessMatch?.[1]) return `HeadlessChrome/${headlessMatch[1]}`;
  const edgMatch = ua.match(/Edg\/([\d.]+)/i);
  if (edgMatch?.[1]) return `Edge/${edgMatch[1]}`;
  const chromeMatch = ua.match(/Chrome\/([\d.]+)/i);
  if (chromeMatch?.[1]) return `Chrome/${chromeMatch[1]}`;
  const safariMatch = ua.match(/Version\/([\d.]+).*Safari/i);
  if (safariMatch?.[1]) return `Safari/${safariMatch[1]}`;
  const firefoxMatch = ua.match(/Firefox\/([\d.]+)/i);
  if (firefoxMatch?.[1]) return `Firefox/${firefoxMatch[1]}`;
  return ua ? ua.slice(0, 64) : 'Unknown browser';
}

function getGlobalLanguageModel(): ChromeLanguageModelGlobal | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    LanguageModel?: ChromeLanguageModelGlobal;
  };
  return g.LanguageModel ?? null;
}

function hasLegacyWindowAiLanguageModel(): boolean {
  if (typeof globalThis === 'undefined') return false;
  const g = globalThis as unknown as {
    ai?: { languageModel?: unknown };
  };
  return Boolean(g.ai && typeof g.ai.languageModel === 'object');
}

const PROBE_TIMEOUT_MS = 8_000;
const INIT_TIMEOUT_MS = 60_000;

const inFlightCapabilityByLocale = new Map<'en' | 'ar', Promise<DeviceCapabilityReport>>();
let inFlightModelInit: Promise<OnDeviceModelInitReport> | null = null;

function withCapabilityTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function readLanguageModelParams(
  languageModel: ChromeLanguageModelGlobal
): Promise<OnDeviceModelParamsSnapshot | null> {
  if (typeof languageModel.params !== 'function') return null;
  try {
    const raw = await withCapabilityTimeout(
      Promise.resolve(languageModel.params()),
      PROBE_TIMEOUT_MS,
      'Prompt API params check'
    );
    if (!raw || typeof raw !== 'object') return null;
    return {
      ...(typeof raw.defaultTemperature === 'number'
        ? { defaultTemperature: raw.defaultTemperature }
        : {}),
      ...(typeof raw.maxTemperature === 'number' ? { maxTemperature: raw.maxTemperature } : {}),
      ...(typeof raw.defaultTopK === 'number' ? { defaultTopK: raw.defaultTopK } : {}),
      ...(typeof raw.maxTopK === 'number' ? { maxTopK: raw.maxTopK } : {})
    };
  } catch {
    return null;
  }
}

export function isInsufficientResourcesMessage(rawMessage: string): boolean {
  const lower = rawMessage.toLowerCase();
  return (
    lower.includes('insufficient') ||
    lower.includes('not enough') ||
    lower.includes('memory') ||
    lower.includes('vram') ||
    lower.includes('storage') ||
    lower.includes('disk space') ||
    lower.includes('quotaexceedederror') ||
    lower.includes('hardware') ||
    lower.includes('gpu') ||
    lower.includes('device capabilities')
  );
}

export function isLocalModelNotInitializedMessage(rawMessage: string): boolean {
  const lower = rawMessage.toLowerCase();
  return (
    lower.includes('not initialized') ||
    lower.includes('uninitialized') ||
    lower.includes('not yet initialized') ||
    lower.includes('not ready') ||
    lower.includes('after-download') ||
    lower.includes('download required')
  );
}

async function runDetectDeviceCapability(locale: 'en' | 'ar'): Promise<DeviceCapabilityReport> {
  const isDesktop = detectDesktopEnvironment();
  const browserVersionLabel = detectBrowserVersionLabel();
  const cloudOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const appCheckActive = getAppCheckStatus().initialized;
  const checkedAt = new Date().toISOString();

  if (!isDesktop) {
    return {
      isDesktopEnvironment: false,
      isChromePromptApiSupported: false,
      localAvailability: 'mobile_unsupported',
      localReasonCode: 'mobile_unsupported',
      localModelIdentityLabel: 'Not supported on mobile web browsers — Cloud AI active',
      promptApiSurface: 'none',
      browserVersionLabel,
      modelIdentityVerificationNote:
        'Mobile browsers do not expose Chrome built-in LanguageModel for Firebase AI Logic.',
      modelParams: null,
      cloudOnline,
      appCheckActive,
      checkedAt,
      details:
        'Web on-device inference via Firebase AI Logic requires a compatible desktop Chrome environment. Android Chrome and other mobile web browsers use Firebase AI Logic cloud inference.'
    };
  }

  const languageModel = getGlobalLanguageModel();
  if (!languageModel || typeof languageModel.availability !== 'function') {
    const legacyOnly = hasLegacyWindowAiLanguageModel();
    return {
      isDesktopEnvironment: true,
      isChromePromptApiSupported: false,
      localAvailability: 'unsupported_browser',
      localReasonCode: 'unsupported_browser',
      localModelIdentityLabel: 'Chrome Prompt API unavailable in this browser',
      promptApiSurface: legacyOnly ? 'legacy_window_ai_only' : 'none',
      browserVersionLabel,
      modelIdentityVerificationNote: legacyOnly
        ? 'Legacy window.ai.languageModel detected, but @firebase/ai requires globalThis.LanguageModel (Chrome 139+).'
        : 'window.LanguageModel is not exposed in this browser runtime.',
      modelParams: null,
      cloudOnline,
      appCheckActive,
      checkedAt,
      details: legacyOnly
        ? 'Legacy window.ai.languageModel was detected, but Firebase AI Logic SDK requires window.LanguageModel (Chrome 139+ with Prompt API enabled).'
        : 'window.LanguageModel is not exposed. Requires desktop Chrome 139+ with Prompt API & built-in on-device model enabled.'
    };
  }

  try {
    let supportedOnDeviceLanguage: 'ar' | 'en' = locale === 'ar' ? 'ar' : 'en';
    const createOptions = {
      expectedInputs: [{ type: 'text', languages: [supportedOnDeviceLanguage] }],
      expectedOutputs: [{ type: 'text', languages: [supportedOnDeviceLanguage] }]
    };

    let rawAvailability = await withCapabilityTimeout(
      Promise.resolve(languageModel.availability(createOptions)),
      PROBE_TIMEOUT_MS,
      'Prompt API availability check'
    );
    if (rawAvailability === 'unavailable' && locale === 'ar') {
      rawAvailability = await withCapabilityTimeout(
        Promise.resolve(
          languageModel.availability({
            expectedInputs: [{ type: 'text', languages: ['en'] }],
            expectedOutputs: [{ type: 'text', languages: ['en'] }]
          })
        ),
        PROBE_TIMEOUT_MS,
        'Prompt API availability check (en fallback)'
      );
      if (rawAvailability !== 'unavailable') {
        supportedOnDeviceLanguage = 'en';
      }
    }

    let localAvailability: LocalAvailabilityState = 'unavailable';
    let localReasonCode: LocalAvailabilityReasonCode = 'unavailable';

    if (rawAvailability === 'available' || rawAvailability === 'readily') {
      localAvailability = 'available';
      localReasonCode = 'ready';
    } else if (rawAvailability === 'downloadable' || rawAvailability === 'after-download') {
      localAvailability = 'downloadable';
      localReasonCode = 'downloadable';
    } else if (rawAvailability === 'downloading') {
      localAvailability = 'downloading';
      localReasonCode = 'downloading';
    } else if (
      typeof rawAvailability === 'string' &&
      isInsufficientResourcesMessage(rawAvailability)
    ) {
      localAvailability = 'unavailable';
      localReasonCode = 'insufficient_resources';
    } else if (
      typeof rawAvailability === 'string' &&
      isLocalModelNotInitializedMessage(rawAvailability)
    ) {
      localAvailability = 'unavailable';
      localReasonCode = 'not_initialized';
    }

    const modelParams = await readLanguageModelParams(languageModel);

    const identityLabel =
      localAvailability === 'available' ||
      localAvailability === 'downloadable' ||
      localAvailability === 'downloading'
        ? 'On-device AI — model identity not independently verified.'
        : 'Local model unavailable on this device';

    const modelIdentityVerificationNote =
      'window.LanguageModel confirms Prompt API presence only and does NOT expose a verifiable Gemini Nano version string (such as Gemini Nano 4) in JavaScript. Verify exact on-device model version in chrome://on-device-internals.';

    return {
      isDesktopEnvironment: true,
      isChromePromptApiSupported: true,
      localAvailability,
      localReasonCode,
      localModelIdentityLabel: identityLabel,
      promptApiSurface: 'window.LanguageModel',
      browserVersionLabel,
      supportedOnDeviceLanguage,
      modelIdentityVerificationNote,
      modelParams,
      cloudOnline,
      appCheckActive,
      checkedAt,
      details:
        localAvailability === 'available'
          ? `Browser Prompt API reports local model ready (language=${supportedOnDeviceLanguage}) for single-turn on-device tasks.`
          : localAvailability === 'downloading'
            ? 'Compatible desktop browser detected; on-device model download is currently in progress.'
            : localAvailability === 'downloadable'
              ? 'Compatible desktop browser detected; on-device model is not initialized/downloaded yet and can be downloaded via user gesture.'
              : localReasonCode === 'insufficient_resources'
                ? 'On-device model reported unavailable due to insufficient device RAM/VRAM or disk resources.'
                : 'Compatible Prompt API detected, but local model is reported unavailable or not yet initialized on this hardware/profile.'
    };
  } catch (err) {
    const rawErr = err instanceof Error ? err.message : String(err || '');
    const insufficient = isInsufficientResourcesMessage(rawErr);
    const notInitialized = isLocalModelNotInitializedMessage(rawErr);

    return {
      isDesktopEnvironment: true,
      isChromePromptApiSupported: true,
      localAvailability: 'unavailable',
      localReasonCode: insufficient
        ? 'insufficient_resources'
        : notInitialized
          ? 'not_initialized'
          : 'unavailable',
      localModelIdentityLabel: insufficient
        ? 'Insufficient device resources for local model'
        : 'Local model check failed',
      promptApiSurface: 'window.LanguageModel',
      browserVersionLabel,
      modelIdentityVerificationNote:
        'Prompt API availability probe threw an error; model identity could not be checked.',
      modelParams: null,
      cloudOnline,
      appCheckActive,
      checkedAt,
      details: rawErr || 'Failed to inspect local model availability.'
    };
  }
}

export async function detectDeviceCapability(
  locale: 'en' | 'ar' = 'en'
): Promise<DeviceCapabilityReport> {
  const existing = inFlightCapabilityByLocale.get(locale);
  if (existing) return existing;

  const task = runDetectDeviceCapability(locale).finally(() => {
    if (inFlightCapabilityByLocale.get(locale) === task) {
      inFlightCapabilityByLocale.delete(locale);
    }
  });
  inFlightCapabilityByLocale.set(locale, task);
  return task;
}

export async function initializeOnDeviceModelWithProgress(
  locale: 'en' | 'ar' = 'en',
  onDownloadProgress?: (progress: number) => void
): Promise<OnDeviceModelInitReport> {
  if (inFlightModelInit) {
    return inFlightModelInit;
  }

  const runInit = async (): Promise<OnDeviceModelInitReport> => {
    const initialReport = await detectDeviceCapability(locale);
    if (!initialReport.isDesktopEnvironment || !initialReport.isChromePromptApiSupported) {
      return {
        ...initialReport,
        initializationSucceeded: false,
        initializationError: initialReport.details
      };
    }

    const lang = initialReport.supportedOnDeviceLanguage ?? (locale === 'ar' ? 'ar' : 'en');
    let createErrorMessage = '';

    try {
      const ai = getFirebaseAIInstance();
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams: {
          createOptions: {
            expectedInputs: [{ type: 'text', languages: [lang] }],
            expectedOutputs: [{ type: 'text', languages: [lang] }]
          }
        }
      });

      if (typeof model.initializeDeviceModel === 'function') {
        await withCapabilityTimeout(
          Promise.resolve(
            model.initializeDeviceModel((progressValue) => {
              onDownloadProgress?.(progressValue);
            })
          ),
          INIT_TIMEOUT_MS,
          'On-device model initialization'
        );
      } else {
        const languageModel = getGlobalLanguageModel();
        if (!languageModel || typeof languageModel.create !== 'function') {
          throw new Error('Prompt API session creation is unavailable in this browser runtime.');
        }

        let timedOut = false;
        const createPromise = Promise.resolve(
          languageModel.create({
            expectedInputs: [{ type: 'text', languages: [lang] }],
            expectedOutputs: [{ type: 'text', languages: [lang] }],
            ...(onDownloadProgress
              ? {
                  monitor: (m: {
                    addEventListener: (ev: string, cb: (e: { loaded: number }) => void) => void;
                  }) => {
                    m.addEventListener('downloadprogress', (e) => onDownloadProgress(e.loaded));
                  }
                }
              : {})
          })
        ).then((createdSession) => {
          if (timedOut) {
            createdSession?.destroy?.();
          }
          return createdSession;
        });

        const session = await withCapabilityTimeout(
          createPromise,
          INIT_TIMEOUT_MS,
          'Prompt API model session creation'
        ).catch((timeoutOrCreateErr) => {
          timedOut = true;
          throw timeoutOrCreateErr;
        });
        session?.destroy?.();
      }
    } catch (err) {
      createErrorMessage =
        err instanceof Error ? err.message : String(err || 'On-device model initialization failed.');
    }

    const report = await detectDeviceCapability(locale);
    if (createErrorMessage && report.localAvailability !== 'available') {
      const insufficient = isInsufficientResourcesMessage(createErrorMessage);
      return {
        ...report,
        localReasonCode: insufficient
          ? 'insufficient_resources'
          : report.localReasonCode ?? 'not_initialized',
        details: `${report.details} (${createErrorMessage})`,
        initializationSucceeded: false,
        initializationError: createErrorMessage
      };
    }

    if (
      !createErrorMessage &&
      report.localAvailability !== 'available' &&
      report.localAvailability !== 'downloading'
    ) {
      const incompleteMessage =
        'On-device model initialization completed without making the local model available.';
      return {
        ...report,
        details: `${report.details} (${incompleteMessage})`,
        initializationSucceeded: false,
        initializationError: incompleteMessage
      };
    }

    return {
      ...report,
      initializationSucceeded: true
    };
  };

  const task = runInit().finally(() => {
    if (inFlightModelInit === task) {
      inFlightModelInit = null;
    }
  });
  inFlightModelInit = task;
  return task;
}

/**
 * Performs a safe, non-destructive browser capability recheck without starting
 * an automatic on-device model download/initialization or calling cloud inference.
 */
export async function triggerLocalModelRetry(locale: 'en' | 'ar' = 'en'): Promise<DeviceCapabilityReport> {
  return detectDeviceCapability(locale);
}
