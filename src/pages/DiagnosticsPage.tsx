import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import {
  getAppCheckStatus,
  getCachedRemoteAIConfig,
  getFirebaseConfigStatus,
  verifyAppCheckToken,
  type AppCheckTokenVerificationResult
} from '../services/firebase/config';
import {
  runHackathonsDiagnostics,
  type HackathonsDiagnosticsReport
} from '../services/firebase/firestoreService';
import {
  detectDeviceCapability,
  initializeOnDeviceModelWithProgress,
  triggerLocalModelRetry
} from '../services/hybridAI/deviceCapability';
import {
  clearLocalAILogs,
  getAIActivitySummary,
  getAIStorageStatus,
  subscribeAIActivity,
  type AIActivityScope,
  type AIStorageStatus
} from '../services/hybridAI/inferenceLogger';
import type { AIActivitySummary, DeviceCapabilityReport } from '../services/hybridAI/types';
import { HybridAIStatusPanel } from '../components/common/HybridAIStatusPanel';
import { InferenceStatusBadge } from '../components/common/InferenceBadge';

function formatCapabilityFeedback(
  report: DeviceCapabilityReport,
  locale: 'en' | 'ar',
  isManualRetry: boolean
): string {
  const checkedTime = new Date(report.checkedAt).toLocaleTimeString();
  const isAr = locale === 'ar';

  if (report.localAvailability === 'mobile_unsupported') {
    return isAr
      ? `تم إعادة الفحص (${checkedTime}): متصفح هاتف — Prompt API غير متاح (متوقع على الهواتف). لم يتم تنزيل نموذج محلي أو إجراء استدلال سحابي تلقائياً.`
      : `Recheck completed at ${checkedTime}: Mobile browser detected (Prompt API Absent — expected on mobile). No automatic model download or cloud inference was triggered.`;
  }

  if (report.localAvailability === 'unsupported_browser') {
    return isAr
      ? `تم إعادة الفحص (${checkedTime}): واجهة Chrome Prompt API (window.LanguageModel) غير متوفرة في هذا المتصفح.`
      : `Recheck completed at ${checkedTime}: Chrome Prompt API (window.LanguageModel) is not exposed in this browser runtime.`;
  }

  if (report.localAvailability === 'available') {
    return isAr
      ? `تم الفحص (${checkedTime}): النموذج المحلي جاهز للاستخدام (lang=${report.supportedOnDeviceLanguage ?? locale}).`
      : `Recheck completed at ${checkedTime}: On-device model reported ready (lang=${report.supportedOnDeviceLanguage ?? locale}).`;
  }

  if (report.localAvailability === 'downloadable') {
    return isAr
      ? `تم الفحص (${checkedTime}): النموذج المحلي متاح للتنزيل يدوياً عبر زر التهيئة.`
      : `Recheck completed at ${checkedTime}: On-device model is downloadable via the manual Download / Initialize button.`;
  }

  if (report.localAvailability === 'downloading') {
    return isAr
      ? `تم الفحص (${checkedTime}): جارٍ تنزيل النموذج المحلي في المتصفح.`
      : `Recheck completed at ${checkedTime}: On-device model download is currently in progress.`;
  }

  if (isManualRetry) {
    return isAr
      ? `تم إعادة الفحص (${checkedTime}): حالة النموذج المحلي ${report.localAvailability} (${report.localReasonCode ?? 'unavailable'}).`
      : `Recheck completed at ${checkedTime}: Local model availability is ${report.localAvailability} (${report.localReasonCode ?? 'unavailable'}).`;
  }

  return isAr
    ? `تم تحديث الفحص (${checkedTime}): ${report.localAvailability}.`
    : `Capability check updated at ${checkedTime}: ${report.localAvailability}.`;
}

export function DiagnosticsPage() {
  const { user, profile, privateInfo, isAdmin, emailVerified, updateCloudConsent } = useAuth();
  const { locale, t } = useLanguage();
  const isAr = locale === 'ar';

  const fbConfig = getFirebaseConfigStatus();
  const appCheck = getAppCheckStatus();
  const remoteCfg = getCachedRemoteAIConfig();
  const currentUid = user?.uid ?? null;

  const activityScope: AIActivityScope = useMemo(
    () => ({
      userId: currentUid,
      projectId: fbConfig.projectId,
      appId: fbConfig.appId
    }),
    [currentUid, fbConfig.appId, fbConfig.projectId]
  );

  const [prevUid, setPrevUid] = useState<string | null>(currentUid);
  const [capability, setCapability] = useState<DeviceCapabilityReport | null>(null);
  const [summary, setSummary] = useState<AIActivitySummary>(() =>
    getAIActivitySummary({
      userId: currentUid,
      projectId: fbConfig.projectId,
      appId: fbConfig.appId
    })
  );
  const [storageStatus, setStorageStatus] = useState<AIStorageStatus>(() =>
    getAIStorageStatus({
      userId: currentUid,
      projectId: fbConfig.projectId,
      appId: fbConfig.appId
    })
  );
  const [checking, setChecking] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [capabilityFeedback, setCapabilityFeedback] = useState<string | null>(null);
  const [capabilityError, setCapabilityError] = useState<string | null>(null);
  const [firestoreDiag, setFirestoreDiag] = useState<
    (HackathonsDiagnosticsReport & { checkedAt?: string }) | null
  >(null);
  const [diagLoading, setDiagLoading] = useState(true);
  const [appCheckProbe, setAppCheckProbe] = useState<
    (AppCheckTokenVerificationResult & { checkedAt: string }) | null
  >(null);
  const [appCheckProbing, setAppCheckProbing] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearFeedback, setClearFeedback] = useState<string | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);

  if (prevUid !== currentUid) {
    setPrevUid(currentUid);
    setSummary(
      getAIActivitySummary({
        userId: currentUid,
        projectId: fbConfig.projectId,
        appId: fbConfig.appId
      })
    );
    setStorageStatus(
      getAIStorageStatus({
        userId: currentUid,
        projectId: fbConfig.projectId,
        appId: fbConfig.appId
      })
    );
    setAppCheckProbe(null);
    setAppCheckProbing(false);
    setDiagLoading(false);
    setChecking(false);
    setDownloadProgress(null);
    setCapabilityFeedback(null);
    setCapabilityError(null);
    setClearConfirmOpen(false);
    setClearFeedback(null);
    setClearError(null);
  }

  const mountedRef = useRef(true);
  const activeSessionRef = useRef<{ uid: string | null; epoch: number }>({
    uid: currentUid,
    epoch: 0
  });
  const capabilityBusyRef = useRef(false);
  const appCheckOpIdRef = useRef(0);
  const firestoreOpIdRef = useRef(0);
  const capabilityOpIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const uidChanged = activeSessionRef.current.uid !== currentUid;
    activeSessionRef.current = {
      uid: currentUid,
      epoch: activeSessionRef.current.epoch + 1
    };
    appCheckOpIdRef.current += 1;
    firestoreOpIdRef.current += 1;
    if (uidChanged) {
      capabilityBusyRef.current = false;
    }
  }, [currentUid]);

  const runLiveAppCheckProbe = async () => {
    if (appCheckProbing) return;
    const startSession = activeSessionRef.current;
    const opId = ++appCheckOpIdRef.current;
    setAppCheckProbing(true);
    try {
      const result = await verifyAppCheckToken({ forceRefresh: true, timeoutMs: 12_000 });
      if (
        mountedRef.current &&
        activeSessionRef.current.uid === startSession.uid &&
        activeSessionRef.current.epoch === startSession.epoch &&
        appCheckOpIdRef.current === opId
      ) {
        setAppCheckProbe({ ...result, checkedAt: new Date().toISOString() });
      }
    } catch (err) {
      if (
        mountedRef.current &&
        activeSessionRef.current.uid === startSession.uid &&
        activeSessionRef.current.epoch === startSession.epoch &&
        appCheckOpIdRef.current === opId
      ) {
        setAppCheckProbe({
          ok: false,
          initialized: appCheck.initialized,
          tokenPresent: false,
          errorCode: 'unknown',
          message: err instanceof Error ? err.message : 'App Check probe failed.',
          hostname: appCheck.hostname,
          appId: fbConfig.appId,
          projectId: fbConfig.projectId,
          verifiedAt: new Date().toISOString(),
          checkedAt: new Date().toISOString()
        });
      }
    } finally {
      if (
        mountedRef.current &&
        activeSessionRef.current.epoch === startSession.epoch &&
        appCheckOpIdRef.current === opId
      ) {
        setAppCheckProbing(false);
      }
    }
  };

  const refreshCapability = useCallback(
    async (isManualRetry = false) => {
      if (capabilityBusyRef.current) return;
      const startSession = activeSessionRef.current;
      const opId = ++capabilityOpIdRef.current;
      capabilityBusyRef.current = true;
      setChecking(true);
      setCapabilityError(null);
      if (isManualRetry) {
        setCapabilityFeedback(null);
      }
      try {
        const cap = isManualRetry
          ? await triggerLocalModelRetry(locale)
          : await detectDeviceCapability(locale);
        if (
          !mountedRef.current ||
          capabilityOpIdRef.current !== opId ||
          (isManualRetry && activeSessionRef.current.epoch !== startSession.epoch)
        ) {
          return;
        }
        setCapability(cap);
        if (isManualRetry) {
          setCapabilityFeedback(formatCapabilityFeedback(cap, locale, true));
        }
      } catch (err) {
        if (
          !mountedRef.current ||
          capabilityOpIdRef.current !== opId ||
          activeSessionRef.current.epoch !== startSession.epoch
        ) {
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : isAr
              ? 'فشل فحص قدرات النموذج المحلي.'
              : 'Failed to check local model capability.';
        setCapabilityFeedback(null);
        setCapabilityError(msg);
      } finally {
        if (capabilityOpIdRef.current === opId) {
          capabilityBusyRef.current = false;
          if (mountedRef.current) {
            setChecking(false);
          }
        }
      }
    },
    [isAr, locale]
  );

  const initializeLocalModel = useCallback(async () => {
    if (capabilityBusyRef.current) return;
    if (
      capability &&
      (!capability.isDesktopEnvironment || !capability.isChromePromptApiSupported)
    ) {
      setCapabilityFeedback(null);
      setCapabilityError(
        isAr
          ? 'التهيئة المحلية غير متاحة في هذا المتصفح (يتطلب Chrome Prompt API على سطح المكتب).'
          : 'Local model initialization is unavailable in this browser (requires Desktop Chrome Prompt API).'
      );
      return;
    }

    const startSession = activeSessionRef.current;
    const opId = ++capabilityOpIdRef.current;
    capabilityBusyRef.current = true;
    setChecking(true);
    setDownloadProgress(0);
    setCapabilityError(null);
    setCapabilityFeedback(null);
    try {
      const cap = await initializeOnDeviceModelWithProgress(locale, (progress) => {
        if (
          mountedRef.current &&
          capabilityOpIdRef.current === opId &&
          activeSessionRef.current.epoch === startSession.epoch
        ) {
          setDownloadProgress(progress);
        }
      });
      if (
        !mountedRef.current ||
        capabilityOpIdRef.current !== opId ||
        activeSessionRef.current.epoch !== startSession.epoch
      ) {
        return;
      }
      setCapability(cap);

      if (cap.initializationError || cap.initializationSucceeded === false) {
        const detail = cap.initializationError || cap.details;
        setCapabilityFeedback(null);
        setCapabilityError(
          isAr
            ? `فشلت تهيئة النموذج المحلي: ${detail}`
            : `On-device model initialization failed: ${detail}`
        );
      } else {
        setCapabilityError(null);
        setCapabilityFeedback(formatCapabilityFeedback(cap, locale, true));
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        capabilityOpIdRef.current !== opId ||
        activeSessionRef.current.epoch !== startSession.epoch
      ) {
        return;
      }
      setCapabilityFeedback(null);
      setCapabilityError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذرت تهيئة النموذج المحلي.'
            : 'Failed to initialize on-device model.'
      );
    } finally {
      if (capabilityOpIdRef.current === opId) {
        capabilityBusyRef.current = false;
        if (mountedRef.current) {
          setChecking(false);
          setDownloadProgress(null);
        }
      }
    }
  }, [capability, isAr, locale]);

  const refreshFirestoreDiagnostics = useCallback(async () => {
    const startSession = activeSessionRef.current;
    const opId = ++firestoreOpIdRef.current;
    setDiagLoading(true);
    try {
      const report = await runHackathonsDiagnostics();
      if (
        mountedRef.current &&
        activeSessionRef.current.uid === startSession.uid &&
        activeSessionRef.current.epoch === startSession.epoch &&
        firestoreOpIdRef.current === opId
      ) {
        setFirestoreDiag({ ...report, checkedAt: new Date().toISOString() });
      }
    } catch (err) {
      if (
        mountedRef.current &&
        activeSessionRef.current.uid === startSession.uid &&
        activeSessionRef.current.epoch === startSession.epoch &&
        firestoreOpIdRef.current === opId
      ) {
        setFirestoreDiag({
          collectionPath: 'hackathons',
          retrievedCount: 0,
          statusDistribution: { published: 0, judging: 0, completed: 0 },
          queryErrors: [
            err instanceof Error ? err.message : 'Failed to execute Firestore diagnostic query.'
          ],
          checkedAt: new Date().toISOString()
        });
      }
    } finally {
      if (
        mountedRef.current &&
        activeSessionRef.current.epoch === startSession.epoch &&
        firestoreOpIdRef.current === opId
      ) {
        setDiagLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshCapability(false);
    void refreshFirestoreDiagnostics();
  }, [refreshCapability, refreshFirestoreDiagnostics]);

  useEffect(() => {
    const unsub = subscribeAIActivity(() => {
      if (mountedRef.current) {
        setSummary(getAIActivitySummary(activityScope));
        setStorageStatus(getAIStorageStatus(activityScope));
      }
    });
    return () => unsub();
  }, [activityScope]);

  const handleConfirmClearHistory = () => {
    if (!currentUid) return;
    const result = clearLocalAILogs(activityScope);
    setSummary(getAIActivitySummary(activityScope));
    setStorageStatus(getAIStorageStatus(activityScope));
    setClearConfirmOpen(false);
    if (result.cleared) {
      setClearError(null);
      setClearFeedback(
        isAr
          ? `تم مسح سجل المتصفح المحلي للحساب الحالي (${currentUid}) فقط.`
          : `Cleared local browser history for current account (${currentUid}) only.`
      );
    } else {
      setClearFeedback(null);
      setClearError(
        result.warningMessage ||
          (isAr
            ? 'تعذر مسح سجل المتصفح المحلي من localStorage.'
            : 'Could not clear local browser history from localStorage.')
      );
    }
  };

  const effectiveRole = isAdmin ? 'admin' : profile?.approvedRole || 'participant';
  const authProviderIds = user?.providerData?.map((p) => p.providerId).filter(Boolean) || [];
  const authStateLabel = !user
    ? isAr
      ? 'غير مسجل الدخول'
      : 'Signed Out'
    : emailVerified
      ? isAr
        ? 'مسجل الدخول (البريد موثق)'
        : 'Signed In (Email Verified)'
      : isAr
        ? 'مسجل الدخول (البريد غير موثق)'
        : 'Signed In (Email Unverified)';

  const appCheckEffectiveStatus = useMemo(() => {
    if (appCheckProbe) {
      return {
        ...appCheck,
        lastTokenVerifiedAt: appCheckProbe.ok ? appCheckProbe.checkedAt : appCheck.lastTokenVerifiedAt,
        lastTokenError: appCheckProbe.ok
          ? null
          : `${appCheckProbe.errorCode}: ${appCheckProbe.message}`
      };
    }
    return appCheck;
  }, [appCheck, appCheckProbe]);

  const appCheckTruthLabel = !appCheckEffectiveStatus.initialized
    ? isAr
      ? 'إعدادات وقت التشغيل غير متوفرة · حالة App Check غير متحقق منها'
      : 'Runtime configuration unavailable · App Check status unverified'
    : appCheckEffectiveStatus.lastTokenError
      ? isAr
        ? 'المزوّد مهيأ · فشل التحقق من التوكن'
        : 'Provider initialized · Token verification failed'
      : appCheckEffectiveStatus.lastTokenVerifiedAt
        ? isAr
          ? 'المزوّد مهيأ · تم التحقق من التوكن'
          : 'Provider initialized · Token verified'
        : isAr
          ? 'المزوّد مهيأ · لم يتم اختبار التحقق من التوكن'
          : 'Provider initialized · Token verification not tested';

  const userScopeBanner = currentUid
    ? isAr
      ? `نطاق السجل الشخصي: uid=${currentUid} · project=${fbConfig.projectId || 'missing'} · appId=${fbConfig.appId || 'missing'}`
      : `User Telemetry Scope: uid=${currentUid} · project=${fbConfig.projectId || 'missing'} · appId=${fbConfig.appId || 'missing'}`
    : isAr
      ? 'نطاق السجل الشخصي: غير مسجل الدخول (لا يتم عرض أو حفظ سجلات مستخدم آخر)'
      : 'User Telemetry Scope: Signed Out (other users’ logs are isolated and hidden)';

  return (
    <div className="space-y-6" dir={isAr ? 'rtl' : 'ltr'}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            {t.ai.diagnosticsTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">{t.ai.desktopNote}</p>
          <p className="text-xs font-mono text-slate-500 break-all">{userScopeBanner}</p>
        </div>

        <button
          type="button"
          disabled={checking}
          aria-busy={checking}
          onClick={() => void refreshCapability(true)}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
          <span>
            {checking
              ? isAr
                ? 'جارٍ إعادة الفحص...'
                : 'Checking Local Model...'
              : t.ai.retryLocalCheck}
          </span>
        </button>
      </div>

      {/* Unified Hybrid AI Status Panel & Manual Single-Request Test */}
      <HybridAIStatusPanel
        key={currentUid ?? 'signed-out'}
        capability={capability}
        summary={summary}
        appCheck={appCheckEffectiveStatus}
        fbConfig={fbConfig}
        cloudConsent={Boolean(user && privateInfo?.aiCloudConsent)}
        canUpdateConsent={Boolean(user && emailVerified)}
        onUpdateConsent={updateCloudConsent}
        onRecheckCapability={() => refreshCapability(true)}
        onInitializeLocalModel={initializeLocalModel}
        downloadProgress={downloadProgress}
        checkingCapability={checking}
        capabilityFeedback={capabilityFeedback}
        capabilityError={capabilityError}
        scopeNotice={userScopeBanner}
        userId={user?.uid}
        emailVerified={emailVerified}
      />

      {/* SECTION 1: SYSTEM-WIDE RUNTIME DIAGNOSTICS */}
      <section
        aria-label={isAr ? 'تشخيصات النظام ووقت التشغيل' : 'System-Wide Runtime Diagnostics'}
        className="space-y-4"
      >
        <div className="border-b border-slate-200 dark:border-slate-800 pb-2">
          <h2 className="font-display text-sm font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
            {isAr ? 'أولاً: تشخيصات النظام ووقت التشغيل (عامة للبيئة)' : 'System-Wide Runtime Diagnostics'}
          </h2>
          <p className="text-xs text-slate-500">
            {isAr
              ? 'تعكس هذه المؤشرات إعدادات Firebase الحالية، وحالة App Check، وتوافق هذا المتصفح، ولا تعتمد على حساب مستخدم محدد.'
              : 'Reflects active Firebase config, App Check initialization, browser capability, and public Firestore status regardless of active account.'}
          </p>
        </div>

        {/* Firebase Migration & Environment Readiness */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="space-y-1">
            <div className="text-slate-500">
              {isAr ? 'هدف مشروع Firebase وقاعدة البيانات' : 'Firebase Target Project & Firestore'}
            </div>
            <div className="font-mono font-semibold text-slate-900 dark:text-white break-all">
              projectId={fbConfig.projectId} · database={fbConfig.firestoreDatabaseId} · appId=
              {fbConfig.appId || 'unset'}
            </div>
            {!fbConfig.configured && (
              <p className="text-amber-600 dark:text-amber-300">
                {isAr
                  ? `متغيرات البيئة المطلوبة في .env.local غير مضبوطة: ${fbConfig.missingKeys.join(', ')}`
                  : `Missing env vars in .env.local: ${fbConfig.missingKeys.join(', ')}`}
              </p>
            )}
            {fbConfig.appIdMismatch && (
              <p className="text-amber-600 dark:text-amber-300">
                {isAr
                  ? `تنبيه: App ID الفعلي (${fbConfig.appId}) يختلف عن appletConfig (${fbConfig.appletConfigAppId}).`
                  : `Note: Active VITE_FIREBASE_APP_ID (${fbConfig.appId}) differs from appletConfig (${fbConfig.appletConfigAppId}).`}
              </p>
            )}
          </div>
          <span
            className={`font-mono font-semibold px-2.5 py-1 rounded whitespace-nowrap ${
              fbConfig.configured
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-300'
            }`}
          >
            {fbConfig.configured
              ? isAr
                ? 'بيئة Firebase مكتملة'
                : 'FIREBASE ENV READY'
              : isAr
                ? 'بانتظار مفاتيح Console'
                : 'PENDING CONSOLE ENV'}
          </span>
        </div>

        {/* Capability & Runtime Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4 space-y-1">
            <div className="text-xs text-slate-500">{t.ai.localAvailability}</div>
            <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
              {capability ? capability.localAvailability : isAr ? 'جارٍ الفحص...' : 'Checking...'}
            </div>
            <p className="text-[11px] text-slate-500">
              {capability?.localModelIdentityLabel || t.ai.desktopNote}
            </p>
            {capability?.checkedAt && (
              <p className="font-mono text-[10px] text-slate-400">
                {isAr ? 'آخر فحص:' : 'Last checked:'} {new Date(capability.checkedAt).toLocaleTimeString()}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4 space-y-1">
            <div className="text-xs text-slate-500">{t.ai.browserCompat}</div>
            <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
              {capability
                ? `${capability.isDesktopEnvironment ? 'Desktop' : 'Mobile'} · ${
                    capability.isChromePromptApiSupported ? 'Prompt API Present' : 'Prompt API Absent'
                  }`
                : isAr
                  ? 'جارٍ الفحص...'
                  : 'Checking...'}
            </div>
            <p className="text-[11px] text-slate-500">
              {capability?.details || t.ai.desktopNote}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4 space-y-1">
            <div className="text-xs text-slate-500">{t.ai.cloudConnectivity}</div>
            <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
              {capability
                ? capability.cloudOnline
                  ? isAr
                    ? 'متصل'
                    : 'Online'
                  : isAr
                    ? 'غير متصل'
                    : 'Offline'
                : isAr
                  ? 'جارٍ الفحص...'
                  : 'Checking...'}
            </div>
            <p className="text-[11px] text-slate-500">
              Models: {remoteCfg.cloudModelName} / {remoteCfg.heavyCloudModelName}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs text-slate-500">Firebase App Check</div>
              <button
                type="button"
                disabled={appCheckProbing}
                aria-busy={appCheckProbing}
                onClick={() => void runLiveAppCheckProbe()}
                className="rounded border border-slate-300 dark:border-slate-700 px-2 py-0.5 text-[10px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                {appCheckProbing
                  ? isAr
                    ? 'جارٍ التحقق...'
                    : 'Verifying...'
                  : isAr
                    ? 'فحص التوكن'
                    : 'Verify Token'}
              </button>
            </div>
            <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
              {appCheckEffectiveStatus.initialized ? appCheckEffectiveStatus.provider : 'unconfigured'}
            </div>
            <p className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
              {appCheckTruthLabel}
            </p>
            <p className="text-[11px] text-slate-500">{appCheckEffectiveStatus.reason}</p>
            <p className="font-mono text-[10px] text-slate-400 break-all">
              Source: {appCheckEffectiveStatus.siteKeySource} · Host:{' '}
              {appCheckEffectiveStatus.hostname || 'unknown'} · AppId:{' '}
              {fbConfig.appId || 'unset'}
            </p>
            {appCheckProbe && (
              <p
                className={`text-[10px] font-mono ${
                  appCheckProbe.ok
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {appCheckProbe.ok
                  ? isAr
                    ? `توكن App Check صالح (${new Date(appCheckProbe.checkedAt).toLocaleTimeString()})`
                    : `Valid App Check token verified (${new Date(appCheckProbe.checkedAt).toLocaleTimeString()})`
                  : `${appCheckProbe.errorCode}: ${appCheckProbe.message}`}
              </p>
            )}
          </div>
        </div>

        {/* Live Desktop Chrome Gemini Nano Verification Protocol */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              {isAr
                ? 'بروتوكول التحقق الحقيقي من Gemini Nano على Desktop Chrome'
                : 'Live Desktop Chrome Gemini Nano Verification Protocol'}
            </h3>
            <span className="font-mono text-[10px] text-slate-500">
              {capability?.modelIdentityVerificationNote ||
                (isAr
                  ? 'واجهة window.LanguageModel لا تكشف رقم إصدار Nano تلقائياً'
                  : 'JS Prompt API does not self-certify exact Gemini Nano version')}
            </span>
          </div>
          <ol className="list-decimal ps-5 space-y-1.5 text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>
              {isAr
                ? 'افتح متصفح Desktop Chrome 139+ وفعّل flags: #optimization-guide-on-device-model (Enabled BypassPerfRequirement) و#prompt-api-for-gemini-nano (Enabled)، ثم أعد تشغيل المتصفح.'
                : 'On Desktop Chrome 139+, enable chrome://flags/#optimization-guide-on-device-model (BypassPerfRequirement) and chrome://flags/#prompt-api-for-gemini-nano, then relaunch Chrome.'}
            </li>
            <li>
              {isAr
                ? 'تحقق من chrome://on-device-internals لمعرفة إصدار النموذج الفعلي وحالة التنزيل. إذا ظهرت الحالة downloadable أعلاه، اضغط زر "تنزيل / تهيئة النموذج المحلي" لإطلاق initializeDeviceModel().'
                : 'Inspect chrome://on-device-internals to confirm exact model version and download state. If availability shows downloadable above, click "Download / Initialize On-Device Model" to trigger initializeDeviceModel().'}
            </li>
            <li>
              {isAr
                ? 'عندما تصبح الحالة available، اختر "اختبار نصي مباشر" وجرّب الأوضاع الأربعة: ONLY_ON_DEVICE (يجب أن يظهر sdkInferenceSource=on_device)، PREFER_ON_DEVICE (محلي مع تحويل سحابي فقط عند الموافقة)، PREFER_IN_CLOUD، وONLY_IN_CLOUD (يتطلب Cloud Consent).'
                : 'Once available, select "Direct Text Prompt Probe" and test all 4 modes: ONLY_ON_DEVICE (verifies sdkInferenceSource=on_device without cloud), PREFER_ON_DEVICE, PREFER_IN_CLOUD, and ONLY_IN_CLOUD (consent-gated).'}
            </li>
          </ol>
        </div>

        {/* Firestore Discovery Probe */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                {isAr
                  ? 'فحص استعلامات Firestore العامة'
                  : 'Firestore Public Query Diagnostics'}
              </h3>
              <p className="text-xs text-slate-500">
                {isAr
                  ? 'يعرض حالة استعلام الهاكاثونات العام دون كشف أي رموز سرية أو بيانات شخصية.'
                  : 'Live non-sensitive runtime diagnostics for public hackathon collection queries.'}
              </p>
            </div>
            <button
              type="button"
              disabled={diagLoading}
              aria-busy={diagLoading}
              onClick={() => void refreshFirestoreDiagnostics()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${diagLoading ? 'animate-spin' : ''}`} />
              <span>{isAr ? 'تحديث الفحص' : 'Run Live Probe'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-1">
              <div className="text-slate-500">
                {isAr ? 'المشروع والمسار' : 'Project & Collection Path'}
              </div>
              <div className="font-mono font-semibold text-slate-900 dark:text-white">
                {fbConfig.projectId} ({fbConfig.firestoreDatabaseId}) /{' '}
                {firestoreDiag?.collectionPath || 'hackathons'}
              </div>
              {firestoreDiag?.checkedAt && (
                <div className="font-mono text-[10px] text-slate-400">
                  {isAr ? 'آخر فحص:' : 'Last checked:'}{' '}
                  {new Date(firestoreDiag.checkedAt).toLocaleTimeString()}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-1">
              <div className="text-slate-500">
                {isAr ? 'عدد المستندات وتوزيع الحالات' : 'Retrieved Docs & Status Distribution'}
              </div>
              <div className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                {diagLoading
                  ? '...'
                  : `total=${firestoreDiag?.retrievedCount ?? 0} (published=${firestoreDiag?.statusDistribution.published ?? 0}, judging=${firestoreDiag?.statusDistribution.judging ?? 0}, completed=${firestoreDiag?.statusDistribution.completed ?? 0})`}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1">
            <div className="text-slate-500 font-semibold">
              {isAr ? 'أخطاء تنفيذ الاستعلامات' : 'Query Execution Errors'}
            </div>
            {diagLoading ? (
              <span className="font-mono text-slate-500">
                {isAr ? 'جارٍ الفحص...' : 'Probing...'}
              </span>
            ) : !firestoreDiag || firestoreDiag.queryErrors.length === 0 ? (
              <span className="font-mono text-emerald-600 dark:text-emerald-400">
                {isAr ? 'لا توجد أخطاء (نجح الاستعلام)' : 'None (all status queries succeeded)'}
              </span>
            ) : (
              <ul className="list-disc ps-5 font-mono text-[11px] text-red-600 dark:text-red-400 space-y-0.5">
                {firestoreDiag.queryErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      {/* SECTION 2: USER-SPECIFIC DIAGNOSTICS & HISTORICAL RECORDS */}
      <section
        aria-label={
          isAr ? 'ثانياً: تشخيصات الحساب الحالي وسجلاته التاريخية' : 'User-Specific Diagnostics & Historical Records'
        }
        className="space-y-4"
      >
        <div className="border-b border-slate-200 dark:border-slate-800 pb-2">
          <h2 className="font-display text-sm font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
            {isAr
              ? 'ثانياً: تشخيصات الحساب الحالي وسجلاته التاريخية'
              : 'User-Specific Diagnostics & Historical Records'}
          </h2>
          <p className="text-xs text-slate-500">
            {isAr
              ? 'مقيدة بمعرّف المستخدم الحالي والمشروع في تخزين هذا المتصفح (localStorage) فقط، ولا تتم مزامنتها بين الأجهزة المختلفة.'
              : 'Scoped to the active authenticated UID + project + app in this browser’s localStorage only (does not sync across devices).'}
          </p>
        </div>

        {/* Active Account & Consent Snapshot */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-1">
            <div className="text-slate-500">
              {isAr ? 'المصادقة والدور الحالي' : 'Authentication State & User Role'}
            </div>
            <div className="font-mono font-semibold text-slate-900 dark:text-white">
              {authStateLabel} · role={user ? effectiveRole : 'guest'}
            </div>
            <div className="font-mono text-[11px] text-slate-500 break-all">
              {user
                ? `uid=${user.uid} · approved=${profile?.approvedRole || 'participant'} · requested=${profile?.requestedRole || 'participant'}${authProviderIds.length > 0 ? ` · provider=${authProviderIds.join(',')}` : ''}`
                : isAr
                  ? 'لا توجد جلسة مصادقة نشطة حالياً.'
                  : 'No authenticated user session active.'}
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-slate-500">{t.ai.consentStateLabel}</div>
            <div className="font-mono font-semibold text-slate-900 dark:text-white">
              {user && privateInfo?.aiCloudConsent ? t.ai.consentGranted : t.ai.consentNotGranted}
            </div>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? 'تُقرأ الموافقة السحابية حصرياً من ملف المستخدم الخاص المصادق عليه.'
                : 'Cloud consent is strictly bound to the authenticated user’s private profile.'}
            </p>
          </div>
        </div>

        {/* Telemetry Counters */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4">
            <div className="text-xs text-slate-500">{t.ai.localCount}</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
              {summary.totalLocalExecutions}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4">
            <div className="text-xs text-slate-500">{t.ai.cloudCount}</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
              {summary.totalCloudExecutions}
            </div>
            {summary.totalFallbacks > 0 && (
              <div className="mt-0.5 text-[10px] font-mono text-slate-500">
                {isAr
                  ? `منها تحويل سحابي: ${summary.totalFallbacks}`
                  : `incl. fallbacks: ${summary.totalFallbacks}`}
              </div>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4">
            <div className="text-xs text-slate-500">{t.ai.failedCount}</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
              {summary.failedRequests}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4">
            <div className="text-xs text-slate-500">{t.ai.avgLatency}</div>
            <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
              {summary.averageResponseMs} ms
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-4">
            <div className="text-xs text-slate-500">{t.ai.lastSource}</div>
            <div className="mt-2 font-mono text-xs font-semibold truncate">
              {summary.lastInferenceStatus}
            </div>
            {summary.lastExecutedAt && (
              <div className="mt-0.5 text-[10px] font-mono text-slate-400">
                {new Date(summary.lastExecutedAt).toLocaleTimeString()}
              </div>
            )}
          </div>
        </div>

        {/* Execution Audit Log */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B1120] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold">
                {isAr
                  ? `سجل تنفيذ الاستدلال الموثق (${summary.recentLogs.length})`
                  : `Verified Inference Execution Log (${summary.recentLogs.length})`}
              </h3>
              <p className="text-[11px] text-slate-500">
                {isAr
                  ? 'تُحفظ السجلات التاريخية المحلية حسب المستخدم ولا تؤثر على الحسابات الأخرى أو الأجهزة الأخرى.'
                  : 'Local execution history is isolated per user in this browser and does not sync across devices.'}
              </p>
            </div>
            {currentUid && summary.recentLogs.length > 0 && !clearConfirmOpen && (
              <button
                type="button"
                onClick={() => {
                  setClearFeedback(null);
                  setClearConfirmOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:border-red-300 hover:text-red-600 dark:hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{isAr ? 'مسح سجلي المحلي' : 'Clear My Local History'}</span>
              </button>
            )}
          </div>

          {clearConfirmOpen && currentUid && (
            <div
              role="region"
              aria-label={isAr ? 'تأكيد مسح السجل المحلي' : 'Confirm clearing local history'}
              className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <span className="text-amber-900 dark:text-amber-200">
                {isAr
                  ? `هل تريد مسح سجل المتصفح المحلي للحساب (${currentUid}) فقط؟ لن تتأثر الحسابات الأخرى.`
                  : `Clear local browser history for account (${currentUid}) only? Other accounts are unaffected.`}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleConfirmClearHistory}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                >
                  {isAr ? 'تأكيد المسح' : 'Confirm Clear'}
                </button>
                <button
                  type="button"
                  onClick={() => setClearConfirmOpen(false)}
                  className="rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
              </div>
            </div>
          )}

          {storageStatus.warningMessage && (
            <div
              role="alert"
              className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
            >
              {storageStatus.warningMessage}
            </div>
          )}

          {clearError && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300"
            >
              {clearError}
            </div>
          )}

          {clearFeedback && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
            >
              {clearFeedback}
            </div>
          )}

          {summary.recentLogs.length === 0 ? (
            <p className="text-xs text-slate-500">
              {!currentUid
                ? isAr
                  ? 'سجّل الدخول لعرض سجل تنفيذ الذكاء الاصطناعي الخاص بحسابك في هذا المتصفح.'
                  : 'Sign in to view verified AI execution logs scoped to your account in this browser.'
                : isAr
                  ? 'لم يتم تنفيذ عمليات ذكاء اصطناعي لهذا الحساب في هذا المتصفح بعد.'
                  : 'No AI operations executed for this account in this browser yet. Run AI Mentor, AI Hackathon Builder, or AI Judge Assistant to observe verified inference source logs.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">{isAr ? 'الوقت' : 'Time'}</th>
                    <th className="py-2 text-start">{isAr ? 'المهمة' : 'Task'}</th>
                    <th className="py-2 text-start">{isAr ? 'الوضع المطلوب' : 'Requested Mode'}</th>
                    <th className="py-2 text-start">{isAr ? 'الحالة الموثقة' : 'Verified Status'}</th>
                    <th className="py-2 text-start">{isAr ? 'النموذج' : 'Model'}</th>
                    <th className="py-2 text-end">{isAr ? 'المدة' : 'Duration'}</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.recentLogs.map((log) => (
                    <tr key={log.id} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-2 font-mono tabular-nums text-slate-500">
                        {new Date(log.executedAt).toLocaleTimeString()}
                      </td>
                      <td className="py-2 font-medium">{log.taskKey}</td>
                      <td className="py-2 font-mono">{log.requestedMode}</td>
                      <td className="py-2">
                        <InferenceStatusBadge status={log.statusIndicator} compact />
                        {(log.failurePhase || log.failureCategory) && (
                          <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                            {[
                              log.failurePhase ? `phase=${log.failurePhase}` : null,
                              log.failureCategory ? `category=${log.failureCategory}` : null
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="py-2 font-mono text-slate-500 max-w-[200px] truncate">
                        {log.modelIdentifier}
                      </td>
                      <td className="py-2 text-end font-mono tabular-nums">{log.durationMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
