// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdTokenResult, User } from 'firebase/auth';

const mockGetUserProfile = vi.fn();
const mockGetUserPrivateInfo = vi.fn();
const mockCheckIsAdminUser = vi.fn();
const mockUpsertUserProfile = vi.fn();
const mockUpsertUserPrivateInfo = vi.fn();
const mockSignOut = vi.fn();

const { mockAuthInstance } = vi.hoisted(() => ({
  mockAuthInstance: { currentUser: null as User | null }
}));

type AuthStateCallback = (user: User | null) => void | Promise<void>;
let authStateCallback: AuthStateCallback | null = null;

vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: vi.fn(),
  GoogleAuthProvider: vi.fn(),
  onAuthStateChanged: vi.fn((_auth: unknown, cb: AuthStateCallback) => {
    authStateCallback = cb;
    return () => {
      authStateCallback = null;
    };
  }),
  sendEmailVerification: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: (...args: unknown[]) => mockSignOut(...args),
  updateProfile: vi.fn()
}));

vi.mock('../../src/services/firebase/config', () => ({
  auth: mockAuthInstance
}));

vi.mock('../../src/services/firebase/firestoreService', () => ({
  getUserProfile: (...args: unknown[]) => mockGetUserProfile(...args),
  getUserPrivateInfo: (...args: unknown[]) => mockGetUserPrivateInfo(...args),
  checkIsAdminUser: (...args: unknown[]) => mockCheckIsAdminUser(...args),
  upsertUserProfile: (...args: unknown[]) => mockUpsertUserProfile(...args),
  upsertUserPrivateInfo: (...args: unknown[]) => mockUpsertUserPrivateInfo(...args)
}));

import { AuthProvider, useAuth } from '../../src/contexts/AuthContext';

function verifiedTokenResult(): IdTokenResult {
  return {
    token: 'mock-jwt',
    authTime: '',
    issuedAtTime: '',
    expirationTime: '',
    signInProvider: 'password',
    signInSecondFactor: null,
    claims: { email_verified: true }
  };
}

function makeMockUser(uid: string, email: string): User {
  return {
    uid,
    email,
    displayName: uid,
    photoURL: null,
    emailVerified: true,
    reload: vi.fn().mockResolvedValue(undefined),
    getIdTokenResult: vi.fn(async () => verifiedTokenResult()),
    getIdToken: vi.fn(async () => 'mock-jwt')
  } as unknown as User;
}

function AuthProbe() {
  const { user, profile, privateInfo, isAdmin, loading, reloadUserAndProfile } = useAuth();
  return (
    <div>
      <span data-testid="uid">{user?.uid ?? 'none'}</span>
      <span data-testid="profile-uid">{profile?.uid ?? 'none'}</span>
      <span data-testid="profile-name">{profile?.displayName ?? 'none'}</span>
      <span data-testid="private-email">{privateInfo?.email ?? 'none'}</span>
      <span data-testid="is-admin">{String(isAdmin)}</span>
      <span data-testid="loading">{String(loading)}</span>
      <button type="button" onClick={() => void reloadUserAndProfile()}>
        ReloadProfile
      </button>
    </div>
  );
}

describe('AuthProvider Bounded Recovery & Stale Auth Race Protection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authStateCallback = null;
    mockAuthInstance.currentUser = null;
    mockGetUserProfile.mockResolvedValue(null);
    mockGetUserPrivateInfo.mockResolvedValue(null);
    mockCheckIsAdminUser.mockResolvedValue(false);
    mockUpsertUserProfile.mockResolvedValue(undefined);
    mockUpsertUserPrivateInfo.mockResolvedValue(undefined);
    mockSignOut.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('deduplicates and bounds repeated browser "online" recovery attempts to 3, while still allowing explicit refresh recovery', async () => {
    vi.useFakeTimers();
    const user1 = makeMockUser('user_online_1', 'user1@example.test');
    mockAuthInstance.currentUser = user1;

    // Simulate persistent offline read errors for auto-recovery attempts
    mockGetUserProfile.mockRejectedValue(new Error('Failed to get document because the client is offline.'));
    mockGetUserPrivateInfo.mockRejectedValue(new Error('Failed to get document because the client is offline.'));

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>
    );

    expect(authStateCallback).toBeTruthy();

    await act(async () => {
      await authStateCallback!(user1);
    });

    // 1 initial attempt ran
    expect(mockGetUserProfile).toHaveBeenCalledTimes(1);

    // Burst 5 synchronous "online" events -> deduplicated while in-flight / single recovery step
    let rejectInFlight!: (err: Error) => void;
    mockGetUserProfile.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectInFlight = reject;
        })
    );
    mockGetUserPrivateInfo.mockRejectedValueOnce(new Error('offline'));

    await act(async () => {
      for (let i = 0; i < 5; i += 1) {
        window.dispatchEvent(new Event('online'));
      }
    });
    expect(mockGetUserProfile).toHaveBeenCalledTimes(2); // initial + attempt 1 only

    await act(async () => {
      rejectInFlight(new Error('offline'));
      await Promise.resolve();
    });

    // Two more online transitions reach the 3-attempt auto-recovery cap (total = 1 initial + 3 retries = 4)
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(mockGetUserProfile).toHaveBeenCalledTimes(4);

    // Further "online" events and timers do NOT loop indefinitely after cap is reached
    await act(async () => {
      for (let i = 0; i < 5; i += 1) {
        window.dispatchEvent(new Event('online'));
      }
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mockGetUserProfile).toHaveBeenCalledTimes(4);

    // Explicit refresh via reloadUserAndProfile() is NOT permanently blocked and recovers when backend returns
    mockGetUserProfile.mockResolvedValueOnce({
      uid: user1.uid,
      displayName: 'Recovered User',
      approvedRole: 'participant',
      requestedRole: 'participant'
    });
    mockGetUserPrivateInfo.mockResolvedValueOnce({
      uid: user1.uid,
      email: 'user1@example.test',
      notificationsEnabled: true,
      aiCloudConsent: true,
      preferredLocale: 'en'
    });

    await act(async () => {
      screen.getByText('ReloadProfile').click();
      await Promise.resolve();
    });

    expect(mockGetUserProfile).toHaveBeenCalledTimes(5);
    expect(screen.getByTestId('profile-name').textContent).toBe('Recovered User');
    expect(screen.getByTestId('private-email').textContent).toBe('user1@example.test');
  });

  it('ignores stale profile/privateInfo/admin results from an earlier user when switching accounts mid-flight', async () => {
    const userA = makeMockUser('user_A', 'a@example.test');
    const userB = makeMockUser('user_B', 'b@example.test');

    let resolveProfileA!: (val: Record<string, unknown>) => void;
    let resolvePrivA!: (val: Record<string, unknown>) => void;
    let resolveAdminA!: (val: boolean) => void;

    mockGetUserProfile.mockImplementation((uid: string) => {
      if (uid === 'user_A') {
        return new Promise((resolve) => {
          resolveProfileA = resolve;
        });
      }
      return Promise.resolve({
        uid: 'user_B',
        displayName: 'Account B',
        approvedRole: 'organizer',
        requestedRole: 'organizer'
      });
    });

    mockGetUserPrivateInfo.mockImplementation((uid: string) => {
      if (uid === 'user_A') {
        return new Promise((resolve) => {
          resolvePrivA = resolve;
        });
      }
      return Promise.resolve({
        uid: 'user_B',
        email: 'b@example.test',
        notificationsEnabled: true,
        aiCloudConsent: true,
        preferredLocale: 'en'
      });
    });

    mockCheckIsAdminUser.mockImplementation((uid: string) => {
      if (uid === 'user_A') {
        return new Promise((resolve) => {
          resolveAdminA = resolve;
        });
      }
      return Promise.resolve(true);
    });

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>
    );

    // Start hydrating user A (leave pending)
    mockAuthInstance.currentUser = userA;
    let pendingAuthA!: Promise<void>;
    await act(async () => {
      pendingAuthA = Promise.resolve(authStateCallback!(userA));
      await Promise.resolve();
    });

    // Switch account to user B before user A resolves
    mockAuthInstance.currentUser = userB;
    await act(async () => {
      await authStateCallback!(userB);
    });

    expect(screen.getByTestId('uid').textContent).toBe('user_B');
    expect(screen.getByTestId('profile-name').textContent).toBe('Account B');
    expect(screen.getByTestId('private-email').textContent).toBe('b@example.test');
    expect(screen.getByTestId('is-admin').textContent).toBe('true');

    // Now resolve stale user A requests
    await act(async () => {
      resolveProfileA({
        uid: 'user_A',
        displayName: 'Stale Account A',
        approvedRole: 'participant',
        requestedRole: 'participant'
      });
      resolvePrivA({
        uid: 'user_A',
        email: 'a@example.test',
        notificationsEnabled: false,
        aiCloudConsent: false,
        preferredLocale: 'ar'
      });
      resolveAdminA(false);
      await pendingAuthA;
    });

    // State must remain strictly user B's data
    expect(screen.getByTestId('uid').textContent).toBe('user_B');
    expect(screen.getByTestId('profile-uid').textContent).toBe('user_B');
    expect(screen.getByTestId('profile-name').textContent).toBe('Account B');
    expect(screen.getByTestId('private-email').textContent).toBe('b@example.test');
    expect(screen.getByTestId('is-admin').textContent).toBe('true');
  });

  it('ignores stale profile/privateInfo/admin results when the user signs out during a pending request', async () => {
    const userA = makeMockUser('user_signout', 'signout@example.test');

    let resolveProfileA!: (val: Record<string, unknown>) => void;
    let resolvePrivA!: (val: Record<string, unknown>) => void;
    let resolveAdminA!: (val: boolean) => void;

    mockGetUserProfile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveProfileA = resolve;
        })
    );
    mockGetUserPrivateInfo.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePrivA = resolve;
        })
    );
    mockCheckIsAdminUser.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAdminA = resolve;
        })
    );

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>
    );

    mockAuthInstance.currentUser = userA;
    let pendingAuthA!: Promise<void>;
    await act(async () => {
      pendingAuthA = Promise.resolve(authStateCallback!(userA));
      await Promise.resolve();
    });

    // Sign out before userA's Firestore reads finish
    mockAuthInstance.currentUser = null;
    await act(async () => {
      await authStateCallback!(null);
    });

    expect(screen.getByTestId('uid').textContent).toBe('none');
    expect(screen.getByTestId('profile-uid').textContent).toBe('none');

    // Late resolution of signed-out userA must NOT populate React state
    await act(async () => {
      resolveProfileA({
        uid: 'user_signout',
        displayName: 'Ghost User',
        approvedRole: 'participant',
        requestedRole: 'participant'
      });
      resolvePrivA({
        uid: 'user_signout',
        email: 'signout@example.test',
        notificationsEnabled: true,
        aiCloudConsent: true,
        preferredLocale: 'en'
      });
      resolveAdminA(true);
      await pendingAuthA;
    });

    expect(screen.getByTestId('uid').textContent).toBe('none');
    expect(screen.getByTestId('profile-uid').textContent).toBe('none');
    expect(screen.getByTestId('profile-name').textContent).toBe('none');
    expect(screen.getByTestId('private-email').textContent).toBe('none');
    expect(screen.getByTestId('is-admin').textContent).toBe('false');
  });
});
