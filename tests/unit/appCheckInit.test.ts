import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let registeredAppCheckProvider: { getToken?: (isLimitedUse?: boolean) => Promise<unknown> } | null = null;
const mockInitializeAppCheck = vi.fn((...args: unknown[]) => {
  const opts = args[1] as { provider?: { getToken?: (isLimitedUse?: boolean) => Promise<unknown> } } | undefined;
  registeredAppCheckProvider = opts?.provider ?? null;
  return { app: { name: '[DEFAULT]' } };
});
const mockGetToken = vi.fn(async (_instance?: unknown, _forceRefresh?: boolean) => {
  if (registeredAppCheckProvider?.getToken) {
    try {
      const tokenResult = (await registeredAppCheckProvider.getToken(false)) as { token?: string };
      return { token: tokenResult?.token ?? 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.valid_jwt_signature_123456' };
    } catch (err) {
      return {
        token: 'dummy.token.value_without_success_1234567890',
        error: err instanceof Error ? err : new Error(String(err))
      };
    }
  }
  return { token: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.valid_jwt_signature_123456' };
});
const mockReCaptchaEnterpriseProvider = vi.fn(function ReCaptchaEnterpriseProviderMock(
  this: { siteKey: string },
  siteKey: string
) {
  this.siteKey = siteKey;
});

const callOrder: string[] = [];

vi.mock('firebase/app', () => ({
  getApps: vi.fn(() => []),
  getApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  initializeApp: vi.fn(() => {
    callOrder.push('initializeApp');
    return { name: '[DEFAULT]' };
  })
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: vi.fn((...args: unknown[]) => {
    callOrder.push('initializeAppCheck');
    return mockInitializeAppCheck(...args);
  }),
  getToken: (...args: unknown[]) => mockGetToken(...args),
  ReCaptchaEnterpriseProvider: vi.fn(function (this: { siteKey: string }, siteKey: string) {
    mockReCaptchaEnterpriseProvider.call(this, siteKey);
    return { siteKey };
  })
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => {
    callOrder.push('getFirestore');
    return {};
  }),
  doc: vi.fn(() => ({})),
  getDocFromServer: vi.fn().mockResolvedValue({})
}));

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => {
    callOrder.push('getAuth');
    return {};
  })
}));

vi.mock('firebase/remote-config', () => ({
  getRemoteConfig: vi.fn(() => ({ settings: {}, defaultConfig: {} })),
  fetchAndActivate: vi.fn().mockResolvedValue(false),
  getString: vi.fn(() => ''),
  getBoolean: vi.fn(() => false)
}));

vi.mock('firebase/ai', () => ({
  getAI: vi.fn(() => {
    callOrder.push('getAI');
    return { app: {} };
  }),
  GoogleAIBackend: vi.fn(function () {
    return {};
  })
}));

describe('Firebase App Check Client Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registeredAppCheckProvider = null;
    callOrder.length = 0;
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('hackmind.firebase.appCheckState')];
    vi.stubGlobal('window', {});
    vi.stubGlobal('self', {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('initializes ReCaptchaEnterpriseProvider before Firestore, Auth, and Firebase AI Logic on module load', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '6Lc_ENV_ORDER_SITE_KEY');
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    await import('../../src/services/firebase/config');
    const { getFirebaseAIInstance } = await import('../../src/services/hybridAI/firebaseAI');
    getFirebaseAIInstance();

    expect(callOrder.slice(0, 5)).toEqual([
      'initializeApp',
      'initializeAppCheck',
      'getFirestore',
      'getAuth',
      'getAI'
    ]);
    expect(mockReCaptchaEnterpriseProvider).toHaveBeenCalledTimes(1);
    expect(mockReCaptchaEnterpriseProvider).toHaveBeenCalledWith('6Lc_ENV_ORDER_SITE_KEY');
    expect(infoSpy.mock.calls.flat().join(' ')).not.toContain('6Lc_ENV_ORDER_SITE_KEY');
  });

  it('warns clearly without breaking workflows when both env and config reCAPTCHA site keys are missing', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '');
    vi.doMock('../../firebase-applet-config.json', () => ({
      default: {
        projectId: 'hackmind-ai',
        appId: '1:695233244494:web:54c11e3a797bdc6c7fc21f',
        authDomain: 'hackmind-ai.firebaseapp.com',
        firestoreDatabaseId: '(default)',
        storageBucket: 'hackmind-ai.firebasestorage.app',
        messagingSenderId: '695233244494',
        measurementId: '',
        recaptchaSiteKey: ''
      }
    }));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { getAppCheckStatus } = await import('../../src/services/firebase/config');
    const status = getAppCheckStatus();

    expect(status.initialized).toBe(false);
    expect(status.provider).toBe('unconfigured');
    expect(status.siteKeyConfigured).toBe(false);
    expect(status.siteKeySource).toBe('none');
    expect(status.autoRefreshEnabled).toBe(false);
    expect(mockInitializeAppCheck).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toContain('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY');
    vi.doUnmock('../../firebase-applet-config.json');
  });

  it('falls back to the verified recaptchaSiteKey in firebase-applet-config.json when env key is unset', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '');
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const { getAppCheckStatus } = await import('../../src/services/firebase/config');
    const status = getAppCheckStatus();

    expect(status.initialized).toBe(true);
    expect(status.provider).toBe('recaptcha_enterprise');
    expect(status.siteKeyConfigured).toBe(true);
    expect(status.siteKeySource).toBe('config');
    expect(status.autoRefreshEnabled).toBe(true);
    expect(mockInitializeAppCheck).toHaveBeenCalledTimes(1);
  });

  it('prevents duplicate App Check initialization across repeated calls / hot reload', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const {
      getAppCheckStatus,
      initAppCheckSafely,
      resetAppCheckStateForTests
    } = await import('../../src/services/firebase/config');
    resetAppCheckStateForTests();
    mockReCaptchaEnterpriseProvider.mockClear();
    mockInitializeAppCheck.mockClear();
    infoSpy.mockClear();

    const fakeSiteKey = '6Lc_PUBLIC_SITE_KEY_EXAMPLE_ONLY';
    const first = initAppCheckSafely({
      envSiteKey: fakeSiteKey,
      configSiteKey: '',
      debugToken: '',
      isDev: true
    });
    const second = initAppCheckSafely({
      envSiteKey: fakeSiteKey,
      configSiteKey: '',
      debugToken: '',
      isDev: true
    });

    expect(first.initialized).toBe(true);
    expect(first.provider).toBe('recaptcha_enterprise');
    expect(first.siteKeyConfigured).toBe(true);
    expect(first.siteKeySource).toBe('env');
    expect(first.autoRefreshEnabled).toBe(true);
    expect(second).toEqual(first);
    expect(getAppCheckStatus()).toEqual(first);
    expect(mockReCaptchaEnterpriseProvider).toHaveBeenCalledTimes(1);
    expect(mockInitializeAppCheck).toHaveBeenCalledTimes(1);
    expect(mockInitializeAppCheck).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ isTokenAutoRefreshEnabled: true })
    );
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(infoSpy.mock.calls.flat().join(' ')).not.toContain(fakeSiteKey);
  });

  it('supports dev debug mode without logging debug tokens or site keys', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    const {
      initAppCheckSafely,
      resetAppCheckStateForTests
    } = await import('../../src/services/firebase/config');
    resetAppCheckStateForTests();

    const fakeSiteKey = '6Lc_SITE_KEY_NO_LOG';
    const fakeDebugToken = 'debug-token-never-log-value';

    const status = initAppCheckSafely({
      envSiteKey: fakeSiteKey,
      debugToken: fakeDebugToken,
      isDev: true
    });

    expect(status.initialized).toBe(true);
    expect(status.provider).toBe('debug');
    expect(status.debugModeEnabled).toBe(true);
    expect((self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN).toBe(
      fakeDebugToken
    );

    const logged = infoSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(fakeSiteKey);
    expect(logged).not.toContain(fakeDebugToken);
  });

  it('initializes ReCaptchaEnterpriseProvider normally when VITE_APPCHECK_DEBUG_TOKEN is empty, falsey, or in non-dev mode without inventing a debug token', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '6Lc_NORMAL_MODE_SITE_KEY');
    vi.stubEnv('VITE_APPCHECK_DEBUG_TOKEN', '');
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const { initAppCheckSafely, resetAppCheckStateForTests } = await import(
      '../../src/services/firebase/config'
    );

    // 1. Empty debug token in dev -> normal ReCaptcha Enterprise provider, no debug global
    resetAppCheckStateForTests();
    const devNormal = initAppCheckSafely({
      envSiteKey: '6Lc_NORMAL_MODE_SITE_KEY',
      debugToken: '',
      isDev: true
    });
    expect(devNormal.initialized).toBe(true);
    expect(devNormal.provider).toBe('recaptcha_enterprise');
    expect(devNormal.debugModeEnabled).toBe(false);
    expect((self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN).toBeUndefined();

    // 2. Literal "false" string or non-dev environment -> never enables debug mode
    resetAppCheckStateForTests();
    const prodStatus = initAppCheckSafely({
      envSiteKey: '6Lc_NORMAL_MODE_SITE_KEY',
      debugToken: 'false',
      isDev: false
    });
    expect(prodStatus.initialized).toBe(true);
    expect(prodStatus.provider).toBe('recaptcha_enterprise');
    expect(prodStatus.debugModeEnabled).toBe(false);
    expect((self as unknown as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN).toBeUndefined();
  });

  it('bounds hanging ReCaptchaEnterpriseProvider.getToken calls under Firestore 10s timeout and fast-fails during cooldown', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '6Lc_STALL_TEST_KEY');
    vi.stubGlobal('window', { location: { hostname: 'ais-dev-example.europe-west1.run.app' } });
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const mockProviderGetToken = vi.fn(() => new Promise(() => {}));
    mockReCaptchaEnterpriseProvider.mockImplementationOnce(function (
      this: { siteKey: string; getToken: typeof mockProviderGetToken },
      siteKey: string
    ) {
      this.siteKey = siteKey;
      this.getToken = mockProviderGetToken;
      return this;
    } as unknown as (this: { siteKey: string }, siteKey: string) => void);

    // Override firebase/app-check mock factory for this test to return the constructed instance directly
    const appCheckMod = await import('firebase/app-check');
    vi.mocked(appCheckMod.ReCaptchaEnterpriseProvider).mockImplementationOnce(function (
      this: { siteKey: string; getToken: typeof mockProviderGetToken },
      siteKey: string
    ) {
      this.siteKey = siteKey;
      this.getToken = mockProviderGetToken;
      return this;
    } as unknown as (siteKey: string) => never);

    await import('../../src/services/firebase/config');
    const lastCall = mockInitializeAppCheck.mock.calls.at(-1) as unknown[] | undefined;
    const passedOptions = lastCall?.[1] as
      | { provider?: { getToken?: () => Promise<unknown> } }
      | undefined;
    const wrappedGetToken = passedOptions?.provider?.getToken;
    expect(typeof wrappedGetToken).toBe('function');

    const firstAttempt = wrappedGetToken!();
    const assertion = expect(firstAttempt).rejects.toThrow(/timed out after 4s/i);
    await vi.advanceTimersByTimeAsync(3_600);
    await assertion;

    // Subsequent call during cooldown rejects immediately without waiting another 3.5s
    await expect(wrappedGetToken!()).rejects.toThrow(/temporarily skipped after prior timeout/i);
    expect(mockProviderGetToken).toHaveBeenCalledTimes(1);

    // Even after 30s cooldown expires, if originalGetToken is STILL unsettled, reuses in-flight promise instead of accumulating
    await vi.advanceTimersByTimeAsync(31_000);
    const reusedAttempt = wrappedGetToken!();
    const reusedAssertion = expect(reusedAttempt).rejects.toThrow(/timed out after 4s/i);
    await vi.advanceTimersByTimeAsync(3_600);
    await reusedAssertion;
    expect(mockProviderGetToken).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('handles late App Check resolution and rejection safely without overriding a newer generation cooldown, and supports forceRefresh', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'test_api_key');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:695233244494:web:54c11e3a797bdc6c7fc21f');
    vi.stubEnv('VITE_FIREBASE_MESSAGING_SENDER_ID', '695233244494');
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '6Lc_RACE_TEST_KEY');
    vi.stubGlobal('window', { location: { hostname: 'ais-dev-example.europe-west1.run.app' } });
    vi.spyOn(console, 'info').mockImplementation(() => {});

    let resolveGen1!: (val: { token: string }) => void;
    let rejectGen2!: (err: Error) => void;
    const gen1Promise = new Promise<{ token: string }>((resolve) => {
      resolveGen1 = resolve;
    });
    const gen2Promise = new Promise<{ token: string }>((_resolve, reject) => {
      rejectGen2 = reject;
    });
    const validJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJmcmVzaCJ9.valid_jwt_signature_999999';

    const mockProviderGetToken = vi
      .fn()
      .mockImplementationOnce(() => gen1Promise)
      .mockImplementationOnce(() => gen2Promise)
      .mockImplementationOnce(() => Promise.resolve({ token: validJwt }));

    const appCheckMod = await import('firebase/app-check');
    vi.mocked(appCheckMod.ReCaptchaEnterpriseProvider).mockImplementationOnce(function (
      this: { siteKey: string; getToken: typeof mockProviderGetToken },
      siteKey: string
    ) {
      this.siteKey = siteKey;
      this.getToken = mockProviderGetToken;
      return this;
    } as unknown as (siteKey: string) => never);

    const { verifyAppCheckToken, resetAppCheckStateForTests } = await import(
      '../../src/services/firebase/config'
    );
    const lastCall = mockInitializeAppCheck.mock.calls.at(-1) as unknown[] | undefined;
    const wrappedGetToken = (
      lastCall?.[1] as { provider?: { getToken?: (isLimitedUse?: boolean) => Promise<unknown> } }
    )?.provider?.getToken;
    if (!wrappedGetToken) {
      throw new Error('Expected wrapped App Check provider.getToken');
    }

    // 1. Gen 1 times out at 3.5s and enters cooldown
    const gen1Req = wrappedGetToken(false);
    const gen1Expect = expect(gen1Req).rejects.toThrow(/timed out after 4s/i);
    await vi.advanceTimersByTimeAsync(3_600);
    await gen1Expect;

    // 2. Explicit forceRefresh bypasses cooldown and launches Gen 2, which also times out at 3.5s
    const forceProbe = verifyAppCheckToken({ forceRefresh: true, timeoutMs: 12_000 });
    await vi.advanceTimersByTimeAsync(3_600);
    const forceProbeResult = await forceProbe;
    expect(forceProbeResult.ok).toBe(false);
    expect(forceProbeResult.errorCode).toBe('timeout');
    expect(mockProviderGetToken).toHaveBeenCalledTimes(2);

    // 3. Stale Gen 1 resolves LATE: must NOT clear Gen 2's active cooldown!
    resolveGen1({ token: 'stale-gen1-token' });
    await Promise.resolve();
    await expect(wrappedGetToken(false)).rejects.toThrow(/temporarily skipped after prior timeout/i);

    // 4. Stale Gen 2 rejects LATE: must not trigger unhandled rejection or spawn duplicate calls
    rejectGen2(new Error('late gen2 failure'));
    await Promise.resolve();
    await expect(wrappedGetToken(false)).rejects.toThrow(/temporarily skipped after prior timeout/i);

    // 5. Explicit forceRefresh after Gen 2 settled triggers Gen 3 and succeeds with valid JWT
    const recoveredProbe = await verifyAppCheckToken({ forceRefresh: true, timeoutMs: 12_000 });
    expect(recoveredProbe.ok).toBe(true);
    expect(recoveredProbe.tokenPresent).toBe(true);
    expect(mockProviderGetToken).toHaveBeenCalledTimes(3);

    resetAppCheckStateForTests();
    vi.useRealTimers();
  });

  it('keeps limited-use App Check token requests completely isolated from standard token state and cooldown', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubEnv('VITE_RECAPTCHA_ENTERPRISE_SITE_KEY', '6Lc_LIMITED_ISOLATION_KEY');
    vi.stubGlobal('window', { location: { hostname: 'ais-dev-example.europe-west1.run.app' } });
    vi.spyOn(console, 'info').mockImplementation(() => {});

    const mockProviderGetToken = vi.fn((isLimitedUse?: boolean) => {
      if (isLimitedUse) {
        return Promise.resolve({ token: 'limited-use-jwt-token' });
      }
      return new Promise(() => {});
    });

    const appCheckMod = await import('firebase/app-check');
    vi.mocked(appCheckMod.ReCaptchaEnterpriseProvider).mockImplementationOnce(function (
      this: { siteKey: string; getToken: typeof mockProviderGetToken },
      siteKey: string
    ) {
      this.siteKey = siteKey;
      this.getToken = mockProviderGetToken;
      return this;
    } as unknown as (siteKey: string) => never);

    await import('../../src/services/firebase/config');
    const lastCall = mockInitializeAppCheck.mock.calls.at(-1) as unknown[] | undefined;
    const wrappedGetToken = (
      lastCall?.[1] as { provider?: { getToken?: (isLimitedUse?: boolean) => Promise<unknown> } }
    )?.provider?.getToken;
    if (!wrappedGetToken) {
      throw new Error('Expected wrapped App Check provider.getToken');
    }

    // Trigger standard timeout -> standard cooldown is now active
    const stdReq = wrappedGetToken(false);
    const stdExpect = expect(stdReq).rejects.toThrow(/timed out after 4s/i);
    await vi.advanceTimersByTimeAsync(3_600);
    await stdExpect;
    await expect(wrappedGetToken(false)).rejects.toThrow(/temporarily skipped after prior timeout/i);

    // Limited-use request must NOT be blocked by standard cooldown and must NOT clear standard cooldown
    await expect(wrappedGetToken(true)).resolves.toEqual({ token: 'limited-use-jwt-token' });
    await expect(wrappedGetToken(false)).rejects.toThrow(/temporarily skipped after prior timeout/i);

    // Hung limited-use request is bounded by 3.5s timeout and handles late rejection cleanly
    let rejectHungLimited!: (err: Error) => void;
    mockProviderGetToken.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectHungLimited = reject;
        })
    );
    const hungLimited = wrappedGetToken(true);
    const hungLimitedExpect = expect(hungLimited).rejects.toThrow(/limited-use token acquisition timed out/i);
    await vi.advanceTimersByTimeAsync(3_600);
    await hungLimitedExpect;
    rejectHungLimited(new Error('late limited failure'));
    await Promise.resolve();
    vi.useRealTimers();
  });
});
