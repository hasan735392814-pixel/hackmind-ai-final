// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InferenceMode, InferenceSource } from 'firebase/ai';
import { LanguageProvider } from '../../src/contexts/LanguageContext';
import { DiagnosticsPage } from '../../src/pages/DiagnosticsPage';
import { HybridAIStatusPanel } from '../../src/components/common/HybridAIStatusPanel';
import {
  clearLocalAILogs,
  getAIActivitySummary,
  getAIStorageStatus,
  getScopedDiagnosticsStorageKey,
  LEGACY_DIAGNOSTICS_STORAGE_KEY,
  logAIExecution
} from '../../src/services/hybridAI/inferenceLogger';
import {
  detectDeviceCapability,
  initializeOnDeviceModelWithProgress,
  triggerLocalModelRetry
} from '../../src/services/hybridAI/deviceCapability';
import type { DeviceCapabilityReport } from '../../src/services/hybridAI/types';
import type { AppCheckStatus } from '../../src/services/firebase/config';

const mockState = vi.hoisted(() => ({
  auth: {
    user: { uid: 'uid-alice', providerData: [{ providerId: 'google.com' }] } as {
      uid: string;
      providerData?: Array<{ providerId: string }>;
    } | null,
    profile: { approvedRole: 'participant', requestedRole: 'participant' } as {
      approvedRole?: string;
      requestedRole?: string;
    } | null,
    privateInfo: { aiCloudConsent: true } as { aiCloudConsent?: boolean } | null,
    isAdmin: false,
    emailVerified: true,
    updateCloudConsent: vi.fn().mockResolvedValue(undefined)
  },
  fbConfig: {
    projectId: 'hackmind-ai',
    authDomain: 'hackmind-ai.firebaseapp.com',
    firestoreDatabaseId: '(default)',
    appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
    appletConfigAppId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
    appIdMismatch: false,
    configured: true,
    missingKeys: [] as string[],
    initialized: true,
    source: 'env' as const
  },
  appCheck: {
    initialized: true,
    provider: 'recaptcha_enterprise' as AppCheckStatus['provider'],
    siteKeyConfigured: true,
    siteKeySource: 'env' as const,
    autoRefreshEnabled: true,
    debugModeEnabled: false,
    appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
    hostname: 'localhost',
    lastTokenVerifiedAt: null as string | null,
    lastTokenError: null as string | null,
    reason: 'Firebase App Check active (reCAPTCHA Enterprise with auto-refresh)'
  } as AppCheckStatus,
  verifyAppCheckToken: vi.fn(),
  runHackathonsDiagnostics: vi.fn(),
  executeHybridInference: vi.fn(),
  getGenerativeModel: vi.fn(),
  recordAIUsageInFirestore: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('firebase/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/ai')>();
  return {
    ...actual,
    getGenerativeModel: (...args: unknown[]) => mockState.getGenerativeModel(...args)
  };
});

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => mockState.auth
}));

vi.mock('../../src/services/firebase/config', () => ({
  TARGET_FIREBASE_PROJECT_ID: 'hackmind-ai',
  TARGET_FIREBASE_APP_ID: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
  firebaseConfig: {
    projectId: mockState.fbConfig.projectId,
    appId: mockState.fbConfig.appId
  },
  auth: {
    get currentUser() {
      return mockState.auth.user;
    }
  },
  getFirebaseConfigStatus: () => mockState.fbConfig,
  getAppCheckStatus: () => mockState.appCheck,
  getCachedRemoteAIConfig: () => ({
    cloudModelName: 'gemini-3.5-flash-lite',
    heavyCloudModelName: 'gemini-4-hydrogen'
  }),
  verifyAppCheckToken: (...args: unknown[]) => mockState.verifyAppCheckToken(...args)
}));

vi.mock('../../src/services/firebase/firestoreService', () => ({
  runHackathonsDiagnostics: (...args: unknown[]) => mockState.runHackathonsDiagnostics(...args),
  recordAIUsageInFirestore: (...args: unknown[]) => mockState.recordAIUsageInFirestore(...args)
}));

vi.mock('../../src/services/hybridAI/firebaseAI', () => ({
  getFirebaseAIInstance: () => ({}),
  getConfiguredCloudModels: () => ({
    standard: 'gemini-3.5-flash-lite',
    heavy: 'gemini-4-hydrogen'
  })
}));

vi.mock('../../src/services/hybridAI/inferenceManager', () => ({
  executeHybridInference: (...args: unknown[]) => mockState.executeHybridInference(...args)
}));

const mobileUnsupportedReport = (checkedAt = '2026-11-29T10:00:00.000Z'): DeviceCapabilityReport => ({
  isDesktopEnvironment: false,
  isChromePromptApiSupported: false,
  localAvailability: 'mobile_unsupported',
  localReasonCode: 'mobile_unsupported',
  localModelIdentityLabel: 'Not supported on mobile web browsers — Cloud AI active',
  promptApiSurface: 'none',
  browserVersionLabel: 'Chrome/141.0.0.0',
  modelParams: null,
  cloudOnline: true,
  appCheckActive: true,
  checkedAt,
  details:
    'Web on-device inference via Firebase AI Logic requires a compatible desktop Chrome environment.'
});

describe('Hybrid AI Diagnostics Audit, Participant Isolation & Button Reliability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }

    mockState.auth = {
      user: { uid: 'uid-alice', providerData: [{ providerId: 'google.com' }] },
      profile: { approvedRole: 'participant', requestedRole: 'participant' },
      privateInfo: { aiCloudConsent: true },
      isAdmin: false,
      emailVerified: true,
      updateCloudConsent: vi.fn().mockResolvedValue(undefined)
    };
    mockState.fbConfig = {
      projectId: 'hackmind-ai',
      authDomain: 'hackmind-ai.firebaseapp.com',
      firestoreDatabaseId: '(default)',
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
      appletConfigAppId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
      appIdMismatch: false,
      configured: true,
      missingKeys: [],
      initialized: true,
      source: 'env'
    };
    mockState.appCheck = {
      initialized: true,
      provider: 'recaptcha_enterprise',
      siteKeyConfigured: true,
      siteKeySource: 'env',
      autoRefreshEnabled: true,
      debugModeEnabled: false,
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
      hostname: 'localhost',
      lastTokenVerifiedAt: null,
      lastTokenError: null,
      reason: 'Firebase App Check active (reCAPTCHA Enterprise with auto-refresh)'
    };

    mockState.runHackathonsDiagnostics.mockResolvedValue({
      collectionPath: 'hackathons',
      retrievedCount: 2,
      statusDistribution: { published: 1, judging: 1, completed: 0 },
      queryErrors: []
    });
    mockState.verifyAppCheckToken.mockResolvedValue({
      ok: true,
      initialized: true,
      tokenPresent: true,
      errorCode: null,
      message: 'Verified in test',
      hostname: 'localhost',
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
      projectId: 'hackmind-ai',
      verifiedAt: '2026-11-29T10:00:00.000Z'
    });

    // Reset browser Prompt API globals & UA for each test
    Object.defineProperty(globalThis.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36'
    });
    Object.defineProperty(globalThis.navigator, 'userAgentData', {
      configurable: true,
      value: { mobile: false }
    });
    Object.defineProperty(globalThis.navigator, 'onLine', {
      configurable: true,
      value: true
    });
    delete (globalThis as Record<string, unknown>).LanguageModel;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete (globalThis as Record<string, unknown>).LanguageModel;
  });

  it('scopes local logs by projectId, appId, and uid, computes accurate counters, and preserves legacy v1 records untouched', async () => {
    const legacySnapshot = JSON.stringify([
      {
        id: 'legacy_1',
        taskKey: 'preliminary_summary',
        statusIndicator: 'CLOUD',
        requestedMode: InferenceMode.ONLY_IN_CLOUD,
        modelIdentifier: 'gemini-3.5-flash-lite',
        durationMs: 99,
        fallbackOccurred: false,
        executedAt: '2026-11-20T00:00:00.000Z'
      }
    ]);
    localStorage.setItem(LEGACY_DIAGNOSTICS_STORAGE_KEY, legacySnapshot);

    // Signed-out scope must always return empty without reading any user logs or legacy logs
    expect(getScopedDiagnosticsStorageKey({ userId: null })).toBeNull();
    const emptySignedOut = getAIActivitySummary({ userId: null });
    expect(emptySignedOut).toMatchObject({
      totalLocalExecutions: 0,
      totalCloudExecutions: 0,
      totalFallbacks: 0,
      failedRequests: 0,
      averageResponseMs: 0,
      lastInferenceStatus: 'NONE',
      recentLogs: []
    });

    await logAIExecution({
      userId: 'uid-alice',
      emailVerified: false,
      taskKey: 'local_text_probe',
      statusIndicator: 'ON-DEVICE',
      sdkInferenceSource: InferenceSource.ON_DEVICE,
      requestedMode: InferenceMode.ONLY_ON_DEVICE,
      modelIdentifier: 'On-device AI',
      durationMs: 40,
      fallbackOccurred: false
    });
    await logAIExecution({
      userId: 'uid-alice',
      emailVerified: false,
      taskKey: 'preliminary_summary',
      statusIndicator: 'FALLBACK TO CLOUD',
      sdkInferenceSource: InferenceSource.IN_CLOUD,
      requestedMode: InferenceMode.PREFER_ON_DEVICE,
      modelIdentifier: 'gemini-3.5-flash-lite',
      durationMs: 200,
      fallbackOccurred: true,
      fallbackReason: 'Local absent'
    });
    await logAIExecution({
      userId: 'uid-alice',
      emailVerified: false,
      taskKey: 'evidence_excerpt_summary',
      statusIndicator: 'LOCAL MODEL UNAVAILABLE',
      sdkInferenceSource: null,
      requestedMode: InferenceMode.ONLY_ON_DEVICE,
      modelIdentifier: 'On-device AI',
      durationMs: 10,
      fallbackOccurred: false,
      errorMessage: 'Unavailable'
    });

    await logAIExecution({
      userId: 'uid-bob',
      emailVerified: false,
      taskKey: 'preliminary_summary',
      statusIndicator: 'CLOUD',
      sdkInferenceSource: InferenceSource.IN_CLOUD,
      requestedMode: InferenceMode.ONLY_IN_CLOUD,
      modelIdentifier: 'gemini-3.5-flash-lite',
      durationMs: 500,
      fallbackOccurred: false
    });

    const aliceSummary = getAIActivitySummary({
      userId: 'uid-alice',
      projectId: 'hackmind-ai',
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f'
    });
    expect(aliceSummary.totalLocalExecutions).toBe(1);
    expect(aliceSummary.totalCloudExecutions).toBe(1); // FALLBACK TO CLOUD counted once as cloud + fallback
    expect(aliceSummary.totalFallbacks).toBe(1);
    expect(aliceSummary.failedRequests).toBe(1);
    expect(aliceSummary.averageResponseMs).toBe(Math.round((40 + 200 + 10) / 3));
    expect(aliceSummary.recentLogs).toHaveLength(3);

    const bobSummary = getAIActivitySummary({
      userId: 'uid-bob',
      projectId: 'hackmind-ai',
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f'
    });
    expect(bobSummary.totalCloudExecutions).toBe(1);
    expect(bobSummary.totalLocalExecutions).toBe(0);
    expect(bobSummary.recentLogs).toHaveLength(1);

    // Different projectId / appId also stay isolated
    const otherAppAlice = getAIActivitySummary({
      userId: 'uid-alice',
      projectId: 'hackmind-ai',
      appId: '1:695233244494:web:other-app-id'
    });
    expect(otherAppAlice.recentLogs).toHaveLength(0);

    // Clearing Alice only removes Alice's current project+app logs, preserving Bob and legacy v1
    clearLocalAILogs({
      userId: 'uid-alice',
      projectId: 'hackmind-ai',
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f'
    });
    expect(getAIActivitySummary({ userId: 'uid-alice' }).recentLogs).toHaveLength(0);
    expect(getAIActivitySummary({ userId: 'uid-bob' }).recentLogs).toHaveLength(1);
    expect(localStorage.getItem(LEGACY_DIAGNOSTICS_STORAGE_KEY)).toBe(legacySnapshot);
  });

  it('prevents cross-user leakage when switching User A -> User B -> User A and signing out, with two-step clear confirmation', async () => {
    await logAIExecution({
      userId: 'uid-alice',
      emailVerified: false,
      taskKey: 'local_text_probe',
      statusIndicator: 'ON-DEVICE',
      sdkInferenceSource: InferenceSource.ON_DEVICE,
      requestedMode: InferenceMode.ONLY_ON_DEVICE,
      modelIdentifier: 'On-device AI',
      durationMs: 35,
      fallbackOccurred: false
    });
    await logAIExecution({
      userId: 'uid-bob',
      emailVerified: false,
      taskKey: 'preliminary_summary',
      statusIndicator: 'CLOUD',
      sdkInferenceSource: InferenceSource.IN_CLOUD,
      requestedMode: InferenceMode.ONLY_IN_CLOUD,
      modelIdentifier: 'gemini-3.5-flash-lite',
      durationMs: 120,
      fallbackOccurred: false
    });

    const { rerender } = render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() =>
      expect(screen.getAllByText(/uid=uid-alice/).length).toBeGreaterThanOrEqual(1)
    );
    expect(screen.getByText('Verified Inference Execution Log (1)')).toBeTruthy();
    expect(screen.getByText('local_text_probe')).toBeTruthy();
    expect(screen.queryByText('preliminary_summary')).toBeNull();

    // Switch Alice -> Bob
    mockState.auth = {
      ...mockState.auth,
      user: { uid: 'uid-bob', providerData: [{ providerId: 'password' }] },
      privateInfo: { aiCloudConsent: false }
    };
    rerender(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() =>
      expect(screen.getAllByText(/uid=uid-bob/).length).toBeGreaterThanOrEqual(1)
    );
    expect(screen.queryByText('local_text_probe')).toBeNull();
    expect(screen.getByText('preliminary_summary')).toBeTruthy();

    // Switch Bob -> Signed Out
    mockState.auth = {
      ...mockState.auth,
      user: null,
      profile: null,
      privateInfo: null,
      emailVerified: false
    };
    rerender(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() => expect(screen.getByText('Verified Inference Execution Log (0)')).toBeTruthy());
    expect(screen.queryByText('local_text_probe')).toBeNull();
    expect(screen.queryByText('preliminary_summary')).toBeNull();
    expect(screen.queryByRole('button', { name: /Clear My Local History/i })).toBeNull();

    // Switch Signed Out -> Alice (Alice's stored records return untouched)
    mockState.auth = {
      ...mockState.auth,
      user: { uid: 'uid-alice', providerData: [{ providerId: 'google.com' }] },
      profile: { approvedRole: 'participant', requestedRole: 'participant' },
      privateInfo: { aiCloudConsent: true },
      emailVerified: true
    };
    rerender(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() => expect(screen.getByText('Verified Inference Execution Log (1)')).toBeTruthy());
    expect(screen.getByText('local_text_probe')).toBeTruthy();

    // Two-step inline clear confirmation: Cancel preserves logs, Confirm clears only Alice
    fireEvent.click(screen.getByRole('button', { name: /Clear My Local History/i }));
    const confirmRegion = screen.getByRole('region', { name: /Confirm clearing local history/i });
    fireEvent.click(within(confirmRegion).getByRole('button', { name: /Cancel/i }));
    expect(screen.getByText('Verified Inference Execution Log (1)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Clear My Local History/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Clear/i }));
    await waitFor(() => expect(screen.getByText('Verified Inference Execution Log (0)')).toBeTruthy());
    expect(getAIActivitySummary({ userId: 'uid-bob' }).recentLogs).toHaveLength(1);
  });

  it('prevents late async responses after account switch in both HybridAIStatusPanel and DiagnosticsPage', async () => {
    let resolveInference!: (value: unknown) => void;
    mockState.executeHybridInference.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInference = resolve;
        })
    );

    const { rerender } = render(
      <LanguageProvider>
        <HybridAIStatusPanel
          capability={mobileUnsupportedReport()}
          summary={getAIActivitySummary({ userId: null })}
          appCheck={mockState.appCheck}
          fbConfig={mockState.fbConfig}
          cloudConsent={true}
          canUpdateConsent={true}
          onUpdateConsent={vi.fn().mockResolvedValue(undefined)}
          userId="uid-alice"
          emailVerified={true}
        />
      </LanguageProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Run Single Hybrid Test/i }));
    expect(mockState.executeHybridInference).toHaveBeenCalledTimes(1);

    // Switch user while inference promise is still in flight
    rerender(
      <LanguageProvider>
        <HybridAIStatusPanel
          capability={mobileUnsupportedReport()}
          summary={getAIActivitySummary({ userId: null })}
          appCheck={mockState.appCheck}
          fbConfig={mockState.fbConfig}
          cloudConsent={false}
          canUpdateConsent={true}
          onUpdateConsent={vi.fn().mockResolvedValue(undefined)}
          userId="uid-bob"
          emailVerified={true}
        />
      </LanguageProvider>
    );

    await act(async () => {
      resolveInference({
        ok: true,
        data: { headline: 'ALICE SECRET OUTPUT' },
        rawText: 'ALICE SECRET OUTPUT',
        statusIndicator: 'CLOUD',
        sdkInferenceSource: InferenceSource.IN_CLOUD,
        requestedMode: InferenceMode.ONLY_IN_CLOUD,
        modelIdentifier: 'gemini-3.5-flash-lite',
        executedAt: '2026-11-29T10:05:00.000Z',
        durationMs: 100,
        fallbackOccurred: false
      });
    });

    expect(screen.queryByText(/ALICE SECRET OUTPUT/)).toBeNull();
  });

  it('handles Recheck / Retry Local Model cleanly on mobile_unsupported without downloads, inference, or cloud fallback', async () => {
    Object.defineProperty(globalThis.navigator, 'userAgentData', {
      configurable: true,
      value: { mobile: true }
    });
    Object.defineProperty(globalThis.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/141.0.0.0 Mobile Safari/537.36'
    });

    render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() =>
      expect(screen.getAllByText('mobile_unsupported').length).toBeGreaterThanOrEqual(1)
    );
    expect(screen.getByText(/Mobile · Prompt API Absent/)).toBeTruthy();

    const retryButtons = screen.getAllByRole('button', { name: /Recheck \/ Retry Local Model/i });
    fireEvent.click(retryButtons[0]);

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(/Mobile browser detected \(Prompt API Absent/i)
    );
    expect(mockState.executeHybridInference).not.toHaveBeenCalled();
    expect(mockState.getGenerativeModel).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Download \/ Initialize On-Device Model/i })).toBeNull();
  });

  it('deduplicates concurrent local capability checks, surfaces thrown Prompt API errors, and keeps download gated to explicit click', async () => {
    const availabilityMock = vi.fn().mockRejectedValueOnce(new Error('Prompt API hardware probe failed'));
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: availabilityMock
    };

    const firstCap = await triggerLocalModelRetry('en');
    expect(firstCap.localAvailability).toBe('unavailable');
    expect(firstCap.details).toContain('Prompt API hardware probe failed');

    // Now test concurrent deduplication when Prompt API is downloadable
    let resolveAvail!: (val: string) => void;
    const delayedAvail = vi.fn().mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveAvail = resolve;
        })
    );
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: delayedAvail
    };

    const p1 = detectDeviceCapability('en');
    const p2 = triggerLocalModelRetry('en');
    expect(delayedAvail).toHaveBeenCalledTimes(1);
    resolveAvail('downloadable');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.localAvailability).toBe('downloadable');
    expect(r2.localAvailability).toBe('downloadable');
    expect(mockState.getGenerativeModel).not.toHaveBeenCalled();

    // Refuses to invoke model init on mobile browsers even if called directly
    Object.defineProperty(globalThis.navigator, 'userAgentData', {
      configurable: true,
      value: { mobile: true }
    });
    const mobileInitResult = await initializeOnDeviceModelWithProgress('en');
    expect(mobileInitResult.localAvailability).toBe('mobile_unsupported');
    expect(mockState.getGenerativeModel).not.toHaveBeenCalled();
  });

  it('displays missing env vars, appIdMismatch warning, truthful App Check verification labels, and Arabic RTL layout cleanly', async () => {
    mockState.fbConfig = {
      ...mockState.fbConfig,
      configured: false,
      missingKeys: ['VITE_FIREBASE_API_KEY'],
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
      appletConfigAppId: '1:695233244494:web:84d52ce65db1fba47fc21f',
      appIdMismatch: true
    };
    mockState.appCheck = {
      ...mockState.appCheck,
      initialized: true,
      lastTokenVerifiedAt: null,
      lastTokenError: null
    };

    localStorage.setItem('hackmind_locale', 'en');
    const { rerender } = render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() => expect(screen.getByText('PENDING CONSOLE ENV')).toBeTruthy());
    expect(screen.getByText(/Missing env vars in \.env\.local: VITE_FIREBASE_API_KEY/i)).toBeTruthy();
    expect(screen.getByText(/differs from appletConfig/i)).toBeTruthy();
    expect(screen.getAllByText(/Provider initialized · Token verification not tested/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('region', { name: /System-Wide Runtime Diagnostics/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: /User-Specific Diagnostics & Historical Records/i })).toBeTruthy();

    // Uninitialized App Check must never report active/verified
    mockState.appCheck = {
      ...mockState.appCheck,
      initialized: false,
      provider: 'unconfigured',
      reason: 'Missing reCAPTCHA Enterprise site key'
    };
    localStorage.setItem('hackmind_locale', 'ar');
    cleanup();
    render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() =>
      expect(screen.getByRole('region', { name: /تشخيصات النظام ووقت التشغيل/i })).toBeTruthy()
    );
    expect(
      screen.getAllByText(/إعدادات وقت التشغيل غير متوفرة · حالة App Check غير متحقق منها/i).length
    ).toBeGreaterThanOrEqual(1);
    const rootDirContainer = document.querySelector('[dir="rtl"]');
    expect(rootDirContainer).not.toBeNull();
    void rerender;
  });

  it('fails closed with incomplete_config namespace when projectId or appId is missing without colliding with target namespace', async () => {
    const missingBoth = getScopedDiagnosticsStorageKey({
      userId: 'uid-alice',
      projectId: undefined,
      appId: undefined
    });
    const emptyBoth = getScopedDiagnosticsStorageKey({
      userId: 'uid-alice',
      projectId: '',
      appId: ''
    });
    const missingAppOnly = getScopedDiagnosticsStorageKey({
      userId: 'uid-alice',
      projectId: 'hackmind-ai',
      appId: ''
    });
    const completeTarget = getScopedDiagnosticsStorageKey({
      userId: 'uid-alice',
      projectId: 'hackmind-ai',
      appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f'
    });
    const missingConfigBob = getScopedDiagnosticsStorageKey({
      userId: 'uid-bob',
      projectId: '',
      appId: ''
    });
    const missingConfigSignedOut = getScopedDiagnosticsStorageKey({
      userId: null,
      projectId: '',
      appId: ''
    });

    expect(missingBoth).toContain('incomplete_config:missing_project:missing_app:uid:uid-alice');
    expect(emptyBoth).toBe(missingBoth);
    expect(missingAppOnly).toContain('incomplete_config:hackmind-ai:missing_app:uid:uid-alice');
    expect(missingBoth).not.toBe(completeTarget);
    expect(missingAppOnly).not.toBe(completeTarget);
    expect(missingConfigBob).toContain('incomplete_config:missing_project:missing_app:uid:uid-bob');
    expect(missingConfigBob).not.toBe(missingBoth);
    expect(missingConfigSignedOut).toBeNull();

    // When runtime fbConfig has empty projectId/appId, implicit scope also uses incomplete_config
    mockState.fbConfig = {
      ...mockState.fbConfig,
      projectId: '',
      appId: '',
      configured: false,
      source: 'incomplete' as unknown as 'env'
    };
    const implicitAlice = getScopedDiagnosticsStorageKey({ userId: 'uid-alice' });
    const implicitBob = getScopedDiagnosticsStorageKey({ userId: 'uid-bob' });
    expect(implicitAlice).toContain('incomplete_config:missing_project:missing_app:uid:uid-alice');
    expect(implicitBob).toContain('incomplete_config:missing_project:missing_app:uid:uid-bob');
    expect(implicitAlice).not.toBe(completeTarget);

    // Records saved under complete namespace remain isolated from incomplete_config reads
    await logAIExecution({
      userId: 'uid-alice',
      emailVerified: false,
      taskKey: 'local_text_probe',
      statusIndicator: 'ON-DEVICE',
      sdkInferenceSource: InferenceSource.ON_DEVICE,
      requestedMode: InferenceMode.ONLY_ON_DEVICE,
      modelIdentifier: 'On-device AI',
      durationMs: 25,
      fallbackOccurred: false
    });
    expect(
      getAIActivitySummary({
        userId: 'uid-alice',
        projectId: 'hackmind-ai',
        appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f'
      }).recentLogs
    ).toHaveLength(0);
    expect(getAIActivitySummary({ userId: 'uid-alice' }).recentLogs).toHaveLength(1);
  });

  it('handles corrupt localStorage JSON safely without crashing, preserves raw corrupt value & unrelated keys, and shows warning', async () => {
    const aliceKey = getScopedDiagnosticsStorageKey({
      userId: 'uid-alice',
      projectId: mockState.fbConfig.projectId,
      appId: mockState.fbConfig.appId
    })!;
    const corruptRaw = '{corrupt-json-payload:::';
    localStorage.setItem(aliceKey, corruptRaw);
    localStorage.setItem(LEGACY_DIAGNOSTICS_STORAGE_KEY, '[{"id":"legacy-keep"}]');
    localStorage.setItem('unrelated_app_key', 'keep-me');

    render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() => expect(screen.getByText('Verified Inference Execution Log (0)')).toBeTruthy());
    const alerts = screen.getAllByRole('alert');
    expect(alerts.some((el) => /corrupted|preserved untouched/i.test(el.textContent || ''))).toBe(true);
    expect(localStorage.getItem(aliceKey)).toBe(corruptRaw);

    // Attempting to append a new log must not overwrite/destroy the corrupt raw record
    await act(async () => {
      await logAIExecution({
        userId: 'uid-alice',
        emailVerified: false,
        taskKey: 'local_text_probe',
        statusIndicator: 'ON-DEVICE',
        sdkInferenceSource: InferenceSource.ON_DEVICE,
        requestedMode: InferenceMode.ONLY_ON_DEVICE,
        modelIdentifier: 'On-device AI',
        durationMs: 12,
        fallbackOccurred: false
      });
    });
    expect(localStorage.getItem(aliceKey)).toBe(corruptRaw);
    expect(localStorage.getItem(LEGACY_DIAGNOSTICS_STORAGE_KEY)).toBe('[{"id":"legacy-keep"}]');
    expect(localStorage.getItem('unrelated_app_key')).toBe('keep-me');
  });

  it('handles localStorage SecurityError on read and QuotaExceededError / SecurityError on write & clear truthfully', async () => {
    // 1. SecurityError on getItem for diagnostics storage
    const origGetItem = Storage.prototype.getItem;
    const getItemSpy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(function (this: Storage, key: string) {
        if (key.includes('hackmind_ai_diagnostics_logs')) {
          throw new DOMException('Blocked by privacy settings', 'SecurityError');
        }
        return origGetItem.call(this, key);
      });

    const { unmount } = render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((el) => /security\/privacy settings/i.test(el.textContent || ''))).toBe(true);
    });
    unmount();
    getItemSpy.mockRestore();

    // 2. Seed valid Alice log + unrelated key, then test QuotaExceededError on setItem and SecurityError on removeItem
    await logAIExecution({
      userId: 'uid-alice',
      emailVerified: false,
      taskKey: 'local_text_probe',
      statusIndicator: 'ON-DEVICE',
      sdkInferenceSource: InferenceSource.ON_DEVICE,
      requestedMode: InferenceMode.ONLY_ON_DEVICE,
      modelIdentifier: 'On-device AI',
      durationMs: 20,
      fallbackOccurred: false
    });
    localStorage.setItem('unrelated_key', 'safe');

    const origSetItem = Storage.prototype.setItem;
    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key.includes('hackmind_ai_diagnostics_logs')) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return origSetItem.call(this, key, value);
      });
    const origRemoveItem = Storage.prototype.removeItem;
    const removeItemSpy = vi
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(function (this: Storage, key: string) {
        if (key.includes('hackmind_ai_diagnostics_logs')) {
          throw new DOMException('Blocked removeItem', 'SecurityError');
        }
        return origRemoveItem.call(this, key);
      });

    render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await act(async () => {
      await logAIExecution({
        userId: 'uid-alice',
        emailVerified: false,
        taskKey: 'preliminary_summary',
        statusIndicator: 'CLOUD',
        sdkInferenceSource: InferenceSource.IN_CLOUD,
        requestedMode: InferenceMode.ONLY_IN_CLOUD,
        modelIdentifier: 'gemini-3.5-flash-lite',
        durationMs: 45,
        fallbackOccurred: false
      });
    });

    await waitFor(() => {
      const status = getAIStorageStatus({
        userId: 'uid-alice',
        projectId: mockState.fbConfig.projectId,
        appId: mockState.fbConfig.appId
      });
      expect(status.lastErrorCode).toBe('quota');
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((el) => /quota exceeded/i.test(el.textContent || ''))).toBe(true);
    });

    setItemSpy.mockRestore();

    // Clear history fails with SecurityError -> must NOT falsely claim logs were cleared
    fireEvent.click(screen.getByRole('button', { name: /Clear My Local History/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Clear/i }));

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((el) => /security\/privacy settings/i.test(el.textContent || ''))).toBe(true);
    });
    expect(screen.queryByText(/Cleared local browser history/i)).toBeNull();
    expect(localStorage.getItem('unrelated_key')).toBe('safe');
    removeItemSpy.mockRestore();

    // 3. typeof localStorage === 'undefined' must not crash and reports unavailable cleanly
    vi.stubGlobal('localStorage', undefined);
    expect(() => getAIActivitySummary({ userId: 'uid-alice' })).not.toThrow();
    expect(getAIStorageStatus({ userId: 'uid-alice' }).lastErrorCode).toBe('unavailable');
    expect(clearLocalAILogs({ userId: 'uid-alice' }).cleared).toBe(false);
    vi.unstubAllGlobals();
  });

  it('resets App Check probing state and discards late verification results when UID switches mid-probe', async () => {
    let resolveAppCheck!: (val: unknown) => void;
    mockState.verifyAppCheckToken.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAppCheck = resolve;
        })
    );

    const { rerender } = render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    const verifyBtn = screen.getByRole('button', { name: /Verify Token/i });
    fireEvent.click(verifyBtn);
    expect(screen.getByRole('button', { name: /Verifying\.\.\./i })).toHaveProperty('disabled', true);

    // Switch UID Alice -> Bob while App Check verification is pending
    mockState.auth = {
      ...mockState.auth,
      user: { uid: 'uid-bob', providerData: [{ providerId: 'password' }] }
    };
    rerender(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    // Busy indicator must reset immediately (not stuck disabled/Verifying...)
    await waitFor(() => {
      const resetBtn = screen.getByRole('button', { name: /Verify Token/i });
      expect(resetBtn).toHaveProperty('disabled', false);
    });

    // Late resolution for Alice must be discarded cleanly
    await act(async () => {
      resolveAppCheck({
        ok: true,
        initialized: true,
        tokenPresent: true,
        errorCode: null,
        message: 'ALICE_STALE_TOKEN',
        hostname: 'localhost',
        appId: mockState.fbConfig.appId,
        projectId: mockState.fbConfig.projectId,
        verifiedAt: '2026-11-29T10:00:00.000Z'
      });
    });

    expect(screen.queryByText(/Valid App Check token verified/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Verify Token/i })).toHaveProperty('disabled', false);
  });

  it('resets Firestore diagLoading and discards stale runHackathonsDiagnostics resolution on UID switch', async () => {
    let resolveFirestoreDiag!: (val: unknown) => void;
    mockState.runHackathonsDiagnostics.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirestoreDiag = resolve;
        })
    );

    const { rerender } = render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    expect(screen.getByText(/Probing\.\.\./i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Run Live Probe/i })).toHaveProperty('disabled', true);

    mockState.auth = {
      ...mockState.auth,
      user: { uid: 'uid-bob', providerData: [{ providerId: 'password' }] }
    };
    rerender(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() => {
      expect(screen.queryByText(/Probing\.\.\./i)).toBeNull();
      expect(screen.getByRole('button', { name: /Run Live Probe/i })).toHaveProperty('disabled', false);
    });

    await act(async () => {
      resolveFirestoreDiag({
        collectionPath: 'hackathons',
        retrievedCount: 77,
        statusDistribution: { published: 70, judging: 5, completed: 2 },
        queryErrors: []
      });
    });

    expect(screen.queryByText(/total=77/)).toBeNull();
  });

  it('handles UID switch cleanly while local capability probe is running without cross-user leakage or stuck buttons', async () => {
    const availMock = vi.fn().mockResolvedValueOnce('downloadable');
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: availMock
    };

    const { rerender } = render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() =>
      expect(screen.getAllByText('downloadable').length).toBeGreaterThanOrEqual(1)
    );

    let resolveAvail!: (val: string) => void;
    availMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveAvail = resolve;
        })
    );

    // Trigger manual Recheck / Retry Local Model for Alice while probe stays pending
    const retryButtons = screen.getAllByRole('button', { name: /Recheck \/ Retry Local Model/i });
    fireEvent.click(retryButtons[0]);
    expect(screen.getAllByRole('button', { name: /Checking Local Model\.\.\./i })[0]).toHaveProperty(
      'disabled',
      true
    );

    // Switch UID Alice -> Bob while manual capability recheck is in flight
    mockState.auth = {
      ...mockState.auth,
      user: { uid: 'uid-bob', providerData: [{ providerId: 'password' }] }
    };
    rerender(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() => {
      const enabledRetry = screen.getAllByRole('button', { name: /Recheck \/ Retry Local Model/i });
      expect(enabledRetry[0]).toHaveProperty('disabled', false);
    });

    await act(async () => {
      resolveAvail('available');
    });

    // Stale manual retry feedback from Alice's session must NOT leak into Bob's UI
    expect(screen.queryByRole('status')).toBeNull();
    expect(
      screen.getAllByRole('button', { name: /Recheck \/ Retry Local Model/i })[0]
    ).toHaveProperty('disabled', false);
  });

  it('unmounts cleanly while async diagnostics and panel operations are still pending without throwing or warnings', async () => {
    let resolveAppCheck!: (val: unknown) => void;
    let resolveFirestore!: (val: unknown) => void;
    let resolveInference!: (val: unknown) => void;
    mockState.verifyAppCheckToken.mockImplementationOnce(
      () => new Promise((resolve) => { resolveAppCheck = resolve; })
    );
    mockState.runHackathonsDiagnostics.mockImplementationOnce(
      () => new Promise((resolve) => { resolveFirestore = resolve; })
    );
    mockState.executeHybridInference.mockImplementationOnce(
      () => new Promise((resolve) => { resolveInference = resolve; })
    );

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const diagRender = render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Verify Token/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Single Hybrid Test/i }));
    diagRender.unmount();

    await act(async () => {
      resolveAppCheck({
        ok: true,
        initialized: true,
        tokenPresent: true,
        errorCode: null,
        message: 'late',
        hostname: 'localhost',
        appId: mockState.fbConfig.appId,
        projectId: mockState.fbConfig.projectId,
        verifiedAt: '2026-11-29T10:00:00.000Z'
      });
      resolveFirestore({
        collectionPath: 'hackathons',
        retrievedCount: 1,
        statusDistribution: { published: 1, judging: 0, completed: 0 },
        queryErrors: []
      });
      resolveInference({
        ok: true,
        data: { ok: true },
        statusIndicator: 'CLOUD',
        sdkInferenceSource: InferenceSource.IN_CLOUD,
        requestedMode: InferenceMode.ONLY_IN_CLOUD,
        modelIdentifier: 'gemini-3.5-flash-lite',
        executedAt: '2026-11-29T10:00:00.000Z',
        durationMs: 10,
        fallbackOccurred: false
      });
    });

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('surfaces desktop model initialization timeout with role="alert", no false success message, and keeps retry working', async () => {
    const destroyMock = vi.fn();
    let resolveLateSession!: (session: { destroy: () => void }) => void;
    const createMock = vi.fn().mockImplementation(
      () =>
        new Promise<{ destroy: () => void }>((resolve) => {
          resolveLateSession = resolve;
        })
    );
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue('downloadable'),
      create: createMock
    };
    mockState.getGenerativeModel.mockReturnValue({});

    render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Download \/ Initialize On-Device Model/i })).toBeTruthy()
    );

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: /Download \/ Initialize On-Device Model/i }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_500);
      await Promise.resolve();
    });
    vi.useRealTimers();

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toMatch(/initialization failed.*timed out/i);
    });
    expect(screen.queryByRole('status')).toBeNull();

    // Late session creation must be cleaned up automatically
    await act(async () => {
      resolveLateSession({ destroy: destroyMock });
    });
    expect(destroyMock).toHaveBeenCalledTimes(1);

    // Retry recheck must remain usable and not trigger another download/create
    const callsBeforeRetry = createMock.mock.calls.length;
    fireEvent.click(screen.getAllByRole('button', { name: /Recheck \/ Retry Local Model/i })[0]);
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(/downloadable/i)
    );
    expect(createMock).toHaveBeenCalledTimes(callsBeforeRetry);
  });

  it('surfaces desktop model initialization rejection even when availability stays downloadable and never shows success status', async () => {
    const initMock = vi.fn().mockRejectedValueOnce(new Error('Insufficient disk space for Gemini Nano'));
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue('downloadable')
    };
    mockState.getGenerativeModel.mockReturnValue({
      initializeDeviceModel: initMock
    });

    render(
      <LanguageProvider>
        <DiagnosticsPage />
      </LanguageProvider>
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Download \/ Initialize On-Device Model/i })).toBeTruthy()
    );

    fireEvent.click(screen.getByRole('button', { name: /Download \/ Initialize On-Device Model/i }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toMatch(/Insufficient disk space for Gemini Nano/i);
    });
    expect(screen.queryByRole('status')).toBeNull();

    // Download button remains available for user retry and ordinary recheck does not invoke initializeDeviceModel
    expect(
      screen.getByRole('button', { name: /Download \/ Initialize On-Device Model/i })
    ).toHaveProperty('disabled', false);

    fireEvent.click(screen.getAllByRole('button', { name: /Recheck \/ Retry Local Model/i })[0]);
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(/downloadable/i)
    );
    expect(initMock).toHaveBeenCalledTimes(1);
  });

  it('resets runningTest and consentBusy immediately in standalone HybridAIStatusPanel when userId switches', async () => {
    let resolveConsent!: () => void;
    let resolveTest!: (val: unknown) => void;
    const onUpdateConsent = vi.fn().mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveConsent = resolve; })
    );
    mockState.executeHybridInference.mockImplementationOnce(
      () => new Promise((resolve) => { resolveTest = resolve; })
    );

    const { rerender } = render(
      <LanguageProvider>
        <HybridAIStatusPanel
          capability={mobileUnsupportedReport()}
          summary={getAIActivitySummary({ userId: null })}
          appCheck={mockState.appCheck}
          fbConfig={mockState.fbConfig}
          cloudConsent={false}
          canUpdateConsent={true}
          onUpdateConsent={onUpdateConsent}
          userId="uid-alice"
          emailVerified={true}
        />
      </LanguageProvider>
    );

    fireEvent.click(screen.getAllByRole('button', { name: /Allow Cloud AI Processing/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Run Single Hybrid Test/i }));
    expect(screen.getByRole('button', { name: /Running Inference\.\.\./i })).toHaveProperty('disabled', true);
    expect(screen.getAllByRole('button', { name: /Allow Cloud AI Processing/i })[0]).toHaveProperty('disabled', true);

    // Switch userId Alice -> Bob while both consent update & inference test are in flight
    rerender(
      <LanguageProvider>
        <HybridAIStatusPanel
          capability={mobileUnsupportedReport()}
          summary={getAIActivitySummary({ userId: null })}
          appCheck={mockState.appCheck}
          fbConfig={mockState.fbConfig}
          cloudConsent={false}
          canUpdateConsent={true}
          onUpdateConsent={onUpdateConsent}
          userId="uid-bob"
          emailVerified={true}
        />
      </LanguageProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Run Single Hybrid Test/i })).toHaveProperty('disabled', false);
      expect(screen.getAllByRole('button', { name: /Allow Cloud AI Processing/i })[0]).toHaveProperty('disabled', false);
    });

    // Late rejections/resolutions from Alice must not affect Bob
    await act(async () => {
      resolveConsent();
      resolveTest({
        ok: true,
        data: { secret: 'ALICE_ONLY' },
        statusIndicator: 'CLOUD',
        sdkInferenceSource: InferenceSource.IN_CLOUD,
        requestedMode: InferenceMode.ONLY_IN_CLOUD,
        modelIdentifier: 'gemini-3.5-flash-lite',
        executedAt: '2026-11-29T10:00:00.000Z',
        durationMs: 10,
        fallbackOccurred: false
      });
    });

    expect(screen.queryByText(/ALICE_ONLY/)).toBeNull();
    expect(screen.getByRole('button', { name: /Run Single Hybrid Test/i })).toHaveProperty('disabled', false);
  });
});
