import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import {
  BarChart3,
  Bell,
  BellOff,
  Camera,
  Car,
  CheckCircle2,
  Clock,
  CreditCard,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Menu,
  Receipt,
  Settings,
  X,
} from 'lucide-react';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './lib/firebase';
import {
  ensureUserProfile,
  publishLiveLotStatus,
  recordMonthlyBillPayment,
  syncSubscriptionPlan,
  updateUserSlotAlertPreference,
} from './lib/parkingService';
import { computeLiveLotStatus, formatMonthLabel, formatWaitEstimate, SUBSCRIPTION_PLANS } from './lib/billing';
import {
  DEFAULT_LOT_SETTINGS,
  DEFAULT_LOT_STATUS,
  type LotSettings,
  type LotStatus,
  type MonthlyInvoice,
  type ParkingSession,
  type UserProfile,
  type Vehicle,
} from './types/parking';
import { AuthLanding } from './components/AuthLanding';
import { AdminConsole, type AdminTab } from './components/AdminConsole';
import { DriverPortal, type DriverTab } from './components/DriverPortal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SandboxCheckoutModal, type SandboxCheckoutIntent } from './components/SandboxCheckoutModal';

interface PendingInvoicePayment {
  billingMonth: string;
  amountInr: number;
  totalSessions: number;
  totalMinutes: number;
  grossAmountInr: number;
  planDiscountInr: number;
  unpaidSessionIds: string[];
}

function ParkGuardApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [workspace, setWorkspace] = useState<'admin' | 'driver'>('driver');
  const [adminTab, setAdminTab] = useState<AdminTab>('gate');
  const [driverTab, setDriverTab] = useState<DriverTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [lotSettings, setLotSettings] = useState<LotSettings>(DEFAULT_LOT_SETTINGS);
  const [liveLotStatus, setLiveLotStatus] = useState<LotStatus>(DEFAULT_LOT_STATUS);
  const [lotStatusLoaded, setLotStatusLoaded] = useState(false);
  const [lotAlertBanner, setLotAlertBanner] = useState<{
    title: string;
    detail: string;
    state: LotStatus['lotState'];
  } | null>(null);
  const [driverVehicles, setDriverVehicles] = useState<Vehicle[]>([]);
  const [driverSessions, setDriverSessions] = useState<ParkingSession[]>([]);
  const [driverInvoices, setDriverInvoices] = useState<MonthlyInvoice[]>([]);
  const [adminSessions, setAdminSessions] = useState<ParkingSession[]>([]);
  const [adminUsers, setAdminUsers] = useState<UserProfile[]>([]);

  const [stripeMode, setStripeMode] = useState<'live' | 'test' | 'sandbox'>('sandbox');
  const [sandboxIntent, setSandboxIntent] = useState<SandboxCheckoutIntent | null>(null);
  const [pendingInvoicePayload, setPendingInvoicePayload] = useState<PendingInvoicePayment | null>(null);
  const [sandboxProcessing, setSandboxProcessing] = useState(false);

  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);
  const prevLotStatusRef = useRef<LotStatus | null>(null);
  const hasShownInitialNoticeRef = useRef(false);
  const lastPublishedSigRef = useRef<string>('');

  const showToast = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    fetch('/api/stripe/status')
      .then((r) => r.json())
      .then((data) => {
        if (data?.mode === 'live' || data?.mode === 'test' || data?.mode === 'sandbox') {
          setStripeMode(data.mode);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (!user) {
        setProfile(null);
        setAuthReady(true);
        return;
      }

      try {
        const ensured = await ensureUserProfile(user);
        setProfile(ensured);
        setWorkspace(ensured.role === 'admin' ? 'admin' : 'driver');
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Unable to load profile.');
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);

  const uid = firebaseUser?.uid || null;
  const isAdmin = profile?.role === 'admin';

  useEffect(() => {
    if (!authReady || !uid) return;
    const ref = doc(db, 'users', uid);
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          setProfile(snap.data() as UserProfile);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`)
    );
  }, [authReady, uid]);

  useEffect(() => {
    if (!authReady || !uid) return;
    const ref = doc(db, 'lotSettings', 'default');
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          setLotSettings(snap.data() as LotSettings);
        } else {
          setLotSettings(DEFAULT_LOT_SETTINGS);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'lotSettings/default')
    );
  }, [authReady, uid]);

  useEffect(() => {
    if (!authReady || !uid) {
      setLotStatusLoaded(false);
      prevLotStatusRef.current = null;
      hasShownInitialNoticeRef.current = false;
      return;
    }
    const ref = doc(db, 'lotStatus', 'live');
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          setLiveLotStatus(snap.data() as LotStatus);
        } else {
          setLiveLotStatus({
            ...DEFAULT_LOT_STATUS,
            totalBays: lotSettings.totalBays,
            availableBays: lotSettings.totalBays,
          });
        }
        setLotStatusLoaded(true);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'lotStatus/live')
    );
  }, [authReady, uid, lotSettings.totalBays]);

  useEffect(() => {
    if (!authReady || !uid) return;

    const vehiclesQ = query(collection(db, 'vehicles'), where('ownerUid', '==', uid), limit(50));
    const unsubVehicles = onSnapshot(
      vehiclesQ,
      (snap) => {
        setDriverVehicles(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Vehicle, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicles')
    );

    const sessionsQ = query(collection(db, 'parkingSessions'), where('ownerUid', '==', uid), limit(100));
    const unsubSessions = onSnapshot(
      sessionsQ,
      (snap) => {
        setDriverSessions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ParkingSession, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'parkingSessions')
    );

    const invoicesQ = query(collection(db, 'monthlyInvoices'), where('ownerUid', '==', uid), limit(24));
    const unsubInvoices = onSnapshot(
      invoicesQ,
      (snap) => {
        setDriverInvoices(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MonthlyInvoice, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'monthlyInvoices')
    );

    return () => {
      unsubVehicles();
      unsubSessions();
      unsubInvoices();
    };
  }, [authReady, uid]);

  useEffect(() => {
    if (!authReady || !uid || !isAdmin) return;

    const allSessionsQ = query(collection(db, 'parkingSessions'), limit(150));
    const unsubSessions = onSnapshot(
      allSessionsQ,
      (snap) => {
        setAdminSessions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ParkingSession, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'parkingSessions')
    );

    const allUsersQ = query(collection(db, 'users'), limit(100));
    const unsubUsers = onSnapshot(
      allUsersQ,
      (snap) => {
        setAdminUsers(snap.docs.map((d) => d.data() as UserProfile));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'users')
    );

    return () => {
      unsubSessions();
      unsubUsers();
    };
  }, [authReady, uid, isAdmin]);

  // Keep aggregate lotStatus/live in sync whenever admin session/bay counts change (debounced, skip no-ops)
  const adminComputedLotStatus = useMemo(() => {
    if (!isAdmin) return null;
    return computeLiveLotStatus(lotSettings, adminSessions);
  }, [isAdmin, lotSettings, adminSessions]);

  useEffect(() => {
    if (!isAdmin || !lotStatusLoaded || !adminComputedLotStatus) return;

    const computedSig = `${adminComputedLotStatus.totalBays}|${adminComputedLotStatus.occupiedBays}|${adminComputedLotStatus.availableBays}|${adminComputedLotStatus.lotState}|${adminComputedLotStatus.estimatedWaitMinutes}|${adminComputedLotStatus.avgStayMinutes}`;
    const persistedSig = `${liveLotStatus.totalBays}|${liveLotStatus.occupiedBays}|${liveLotStatus.availableBays}|${liveLotStatus.lotState}|${liveLotStatus.estimatedWaitMinutes}|${liveLotStatus.avgStayMinutes}`;

    if (computedSig === persistedSig || computedSig === lastPublishedSigRef.current) {
      return;
    }

    const timer = window.setTimeout(() => {
      lastPublishedSigRef.current = computedSig;
      void publishLiveLotStatus(adminComputedLotStatus);
    }, 600);

    return () => window.clearTimeout(timer);
  }, [isAdmin, lotStatusLoaded, adminComputedLotStatus, liveLotStatus]);

  const slotAlertEnabled = profile?.slotAlertEnabled !== false;
  const effectiveLotStatus = isAdmin && adminComputedLotStatus ? adminComputedLotStatus : liveLotStatus;

  // Real-time parking availability notifications for every signed-in Google user
  useEffect(() => {
    if (!authReady || !uid || !lotStatusLoaded) return;

    const sendBrowserNotification = (title: string, body: string) => {
      try {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          new Notification(title, { body });
        }
      } catch {
        // ignore if blocked inside iframe
      }
    };

    const current = effectiveLotStatus;
    const prev = prevLotStatusRef.current;

    if (!hasShownInitialNoticeRef.current) {
      hasShownInitialNoticeRef.current = true;
      prevLotStatusRef.current = current;
      if (slotAlertEnabled && current.lotState === 'full') {
        setLotAlertBanner({
          title: `Parking lot is full right now (${formatWaitEstimate(current.estimatedWaitMinutes)})`,
          detail: 'Live alerts are active — you will be notified the moment a bay opens.',
          state: 'full',
        });
      } else if (slotAlertEnabled && current.lotState === 'filling_fast') {
        setLotAlertBanner({
          title: `Filling fast — ${current.availableBays} of ${current.totalBays} slots open`,
          detail: 'Head in soon to secure a bay without waiting.',
          state: 'filling_fast',
        });
      }
      return;
    }

    if (prev && slotAlertEnabled) {
      if (prev.availableBays === 0 && current.availableBays > 0) {
        const title = `Parking slot opened! ${current.availableBays} bay${current.availableBays === 1 ? '' : 's'} free now`;
        const detail = 'No wait right now — you can head in to park.';
        setLotAlertBanner({ title, detail, state: 'available' });
        showToast(title);
        sendBrowserNotification('ParkGuard: Slot Available', `${title}. ${detail}`);
      } else if (prev.availableBays > 0 && current.availableBays === 0) {
        const title = `Parking lot is now full · ${formatWaitEstimate(current.estimatedWaitMinutes)}`;
        const detail = 'We will alert you as soon as the next vehicle exits.';
        setLotAlertBanner({ title, detail, state: 'full' });
        showToast(title, 'error');
        sendBrowserNotification('ParkGuard: Lot Full', `${title}. ${detail}`);
      } else if (prev.lotState === 'available' && current.lotState === 'filling_fast') {
        const title = `Only ${current.availableBays} parking slots left`;
        const detail = `${current.occupiedBays} of ${current.totalBays} bays are currently occupied.`;
        setLotAlertBanner({ title, detail, state: 'filling_fast' });
        showToast(title);
      }
    }

    prevLotStatusRef.current = current;
  }, [authReady, uid, lotStatusLoaded, effectiveLotStatus, slotAlertEnabled, showToast]);

  useEffect(() => {
    if (!authReady || !profile) return;
    const params = new URLSearchParams(window.location.search);
    const checkoutStatus = params.get('checkout');
    const sessionId = params.get('session_id');
    const kind = params.get('kind');
    const plan = params.get('plan');
    const month = params.get('month');

    if (!checkoutStatus) return;
    window.history.replaceState({}, document.title, window.location.pathname);

    if (checkoutStatus === 'cancelled') {
      showToast('Checkout cancelled.', 'error');
      return;
    }

    if (checkoutStatus === 'success' && sessionId) {
      fetch(`/api/stripe/verify-session?session_id=${encodeURIComponent(sessionId)}`)
        .then((r) => r.json())
        .then(async (data) => {
          if (!data?.verified) {
            showToast('Payment not verified yet.', 'error');
            return;
          }
          if (kind === 'subscription' && (plan === 'commuter' || plan === 'unlimited')) {
            await syncSubscriptionPlan({
              uid: profile.uid,
              planId: plan,
              stripeCustomerId: data.customerId || undefined,
            });
            showToast(`Plan active: ${SUBSCRIPTION_PLANS[plan].name}`);
            setWorkspace('driver');
            setDriverTab('subscriptions');
          } else if (kind === 'monthly_invoice' && month) {
            const unpaid = driverSessions.filter(
              (s) =>
                s.billingMonth === month &&
                s.status === 'completed' &&
                s.paymentStatus === 'unbilled' &&
                s.billableAmountInr > 0
            );
            const totalMinutes = unpaid.reduce((sum, s) => sum + s.durationMinutes, 0);
            const totalInr = unpaid.reduce((sum, s) => sum + s.billableAmountInr, 0);
            await recordMonthlyBillPayment({
              user: profile,
              billingMonth: month,
              totalSessions: unpaid.length,
              totalMinutes,
              grossAmountInr: totalInr,
              planDiscountInr: 0,
              amountPaidInr: totalInr,
              stripeSessionId: sessionId,
              unpaidSessionIds: unpaid.map((s) => s.id),
            });
            showToast(`Paid ${formatMonthLabel(month)} bill`);
            setWorkspace('driver');
            setDriverTab('statement');
          }
        })
        .catch(() => showToast('Verification error.', 'error'));
    }
  }, [authReady, profile, driverSessions, showToast]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    showToast('Signed out');
  };

  const handleToggleSlotAlerts = async () => {
    if (!profile) return;
    const nextValue = !slotAlertEnabled;
    try {
      await updateUserSlotAlertPreference(profile.uid, nextValue);
      if (nextValue) {
        try {
          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
            await Notification.requestPermission();
          }
        } catch {
          // non-blocking in sandboxed iframes
        }
        showToast('Live parking availability alerts enabled');
      } else {
        setLotAlertBanner(null);
        showToast('Availability alerts paused');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to update alert setting', 'error');
    }
  };

  const handleStartSubscriptionCheckout = async (planId: 'commuter' | 'unlimited') => {
    if (!profile) return;
    const plan = SUBSCRIPTION_PLANS[planId];
    try {
      const res = await fetch('/api/stripe/create-checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'subscription',
          planId,
          userUid: profile.uid,
          userEmail: profile.email,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Checkout failed');

      if (data.mode === 'stripe' && data.url) {
        window.location.assign(data.url);
        return;
      }

      setSandboxIntent({
        kind: 'subscription',
        title: plan.name,
        subtitle: plan.audience,
        amountInr: plan.monthlyFeeInr,
        sessionId: data.sessionId,
        planId,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Checkout failed', 'error');
    }
  };

  const handleSwitchToPayg = async () => {
    if (!profile) return;
    try {
      await syncSubscriptionPlan({ uid: profile.uid, planId: 'payg' });
      showToast('Switched to Pay-As-You-Go');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Update failed', 'error');
    }
  };

  const handleStartMonthlyBillCheckout = async (params: {
    billingMonth: string;
    amountInr: number;
    totalSessions: number;
    totalHoursLabel: string;
    unpaidSessionIds: string[];
    grossAmountInr: number;
    planDiscountInr: number;
    totalMinutes: number;
  }) => {
    if (!profile) return;
    try {
      const res = await fetch('/api/stripe/create-checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'monthly_invoice',
          billingMonth: params.billingMonth,
          amountInr: params.amountInr,
          totalSessions: params.totalSessions,
          totalHoursLabel: params.totalHoursLabel,
          userUid: profile.uid,
          userEmail: profile.email,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Checkout failed');

      if (data.mode === 'stripe' && data.url) {
        window.location.assign(data.url);
        return;
      }

      setPendingInvoicePayload({
        billingMonth: params.billingMonth,
        amountInr: params.amountInr,
        totalSessions: params.totalSessions,
        totalMinutes: params.totalMinutes,
        grossAmountInr: params.grossAmountInr,
        planDiscountInr: params.planDiscountInr,
        unpaidSessionIds: params.unpaidSessionIds,
      });

      setSandboxIntent({
        kind: 'monthly_invoice',
        title: `Bill — ${formatMonthLabel(params.billingMonth)}`,
        subtitle: `${params.totalSessions} visits · ${params.totalHoursLabel}`,
        amountInr: params.amountInr,
        sessionId: data.sessionId,
        billingMonth: params.billingMonth,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Checkout failed', 'error');
    }
  };

  const handleConfirmSandboxCheckout = async () => {
    if (!sandboxIntent || !profile) return;
    setSandboxProcessing(true);
    try {
      if (sandboxIntent.kind === 'subscription' && sandboxIntent.planId) {
        await syncSubscriptionPlan({
          uid: profile.uid,
          planId: sandboxIntent.planId,
          stripeCustomerId: `cus_sandbox_${profile.uid.slice(0, 8)}`,
        });
        showToast(`Activated ${SUBSCRIPTION_PLANS[sandboxIntent.planId].name}`);
      } else if (sandboxIntent.kind === 'monthly_invoice' && pendingInvoicePayload) {
        await recordMonthlyBillPayment({
          user: profile,
          billingMonth: pendingInvoicePayload.billingMonth,
          totalSessions: pendingInvoicePayload.totalSessions,
          totalMinutes: pendingInvoicePayload.totalMinutes,
          grossAmountInr: pendingInvoicePayload.grossAmountInr,
          planDiscountInr: pendingInvoicePayload.planDiscountInr,
          amountPaidInr: pendingInvoicePayload.amountInr,
          stripeSessionId: sandboxIntent.sessionId,
          unpaidSessionIds: pendingInvoicePayload.unpaidSessionIds,
        });
        showToast(`Paid ${formatMonthLabel(pendingInvoicePayload.billingMonth)} bill`);
      }
      setSandboxIntent(null);
      setPendingInvoicePayload(null);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Payment error', 'error');
    } finally {
      setSandboxProcessing(false);
    }
  };

  const pageTitle = useMemo(() => {
    if (workspace === 'admin') {
      const map: Record<AdminTab, string> = {
        gate: 'Gate Scanner',
        lot: 'Lot & Vehicles',
        revenue: 'Revenue',
        settings: 'Settings',
      };
      return map[adminTab];
    }
    const map: Record<DriverTab, string> = {
      overview: 'Overview',
      vehicles: 'My Vehicles',
      statement: 'Monthly Bill',
      subscriptions: 'Plans',
    };
    return map[driverTab];
  }, [workspace, adminTab, driverTab]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-base font-semibold text-slate-900">Loading ParkGuard...</p>
      </div>
    );
  }

  if (!firebaseUser || !profile) {
    return <AuthLanding onSignIn={handleSignIn} loading={signingIn} error={authError} />;
  }

  const adminNavItems: { id: AdminTab; label: string; icon: typeof Camera }[] = [
    { id: 'gate', label: 'Gate Scanner', icon: Camera },
    { id: 'lot', label: 'Lot & Vehicles', icon: LayoutGrid },
    { id: 'revenue', label: 'Revenue', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const driverNavItems: { id: DriverTab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'vehicles', label: 'My Vehicles', icon: Car },
    { id: 'statement', label: 'Monthly Bill', icon: Receipt },
    { id: 'subscriptions', label: 'Plans', icon: CreditCard },
  ];

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full bg-white text-slate-900 border-r border-slate-200">
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
        <span className="text-lg font-semibold tracking-tight text-slate-900">ParkGuard</span>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close menu"
          className="lg:hidden p-1 text-slate-500 hover:text-slate-900"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {isAdmin && (
        <div className="px-4 pt-4">
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setWorkspace('admin');
                setMobileMenuOpen(false);
              }}
              className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                workspace === 'admin'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Admin
            </button>
            <button
              type="button"
              onClick={() => {
                setWorkspace('driver');
                setMobileMenuOpen(false);
              }}
              className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                workspace === 'driver'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Driver
            </button>
          </div>
        </div>
      )}

      <nav className="flex-1 px-3 py-4 space-y-1">
        {workspace === 'admin' && isAdmin
          ? adminNavItems.map((item) => {
              const Icon = item.icon;
              const active = adminTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setAdminTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm rounded-lg transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-50 text-emerald-700 font-semibold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-600' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })
          : driverNavItems.map((item) => {
              const Icon = item.icon;
              const active = driverTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setDriverTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm rounded-lg transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-50 text-emerald-700 font-semibold'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-600' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
      </nav>

      <div className="p-4 border-t border-slate-200 space-y-3">
        <div className="flex items-center gap-3 min-w-0">
          {profile.photoURL ? (
            <img
              src={profile.photoURL}
              alt={profile.displayName}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div className="w-8 h-8 rounded-full bg-emerald-50 text-emerald-700 text-xs font-semibold flex items-center justify-center shrink-0">
              {profile.displayName.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-slate-900 truncate">{profile.displayName}</p>
            <p className="text-[11px] text-slate-500 truncate">{profile.email}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleSignOut}
          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Deep-Pine Sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-[82vw] h-full z-10">{renderSidebarContent()}</aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 sticky top-0 z-20 px-5 sm:px-8 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-1.5 -ml-1 text-slate-700 hover:text-slate-900 rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-display text-base font-bold text-slate-900">{pageTitle}</h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (workspace === 'admin' && isAdmin) {
                  setAdminTab('lot');
                } else {
                  setDriverTab('overview');
                }
              }}
              className={`hidden sm:inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                effectiveLotStatus.lotState === 'full'
                  ? 'bg-slate-900 border-slate-900 text-white'
                  : effectiveLotStatus.lotState === 'filling_fast'
                    ? 'bg-slate-100 border-slate-300 text-slate-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  effectiveLotStatus.lotState === 'full' ? 'bg-slate-400' : 'bg-emerald-600'
                }`}
              />
              <span className="tabular-nums">
                {effectiveLotStatus.lotState === 'full'
                  ? `Lot Full · ${formatWaitEstimate(effectiveLotStatus.estimatedWaitMinutes)}`
                  : `${effectiveLotStatus.availableBays}/${effectiveLotStatus.totalBays} Slots Free`}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleToggleSlotAlerts()}
              title={slotAlertEnabled ? 'Slot alerts on' : 'Slot alerts off'}
              className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                slotAlertEnabled
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                  : 'bg-white border-slate-200 text-slate-500 hover:text-slate-900'
              }`}
              aria-label={slotAlertEnabled ? 'Pause slot alerts' : 'Enable slot alerts'}
            >
              {slotAlertEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
            </button>

            {workspace === 'admin' && isAdmin ? (
              <button
                type="button"
                onClick={() => setAdminTab('gate')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                Gate Scanner
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setDriverTab('statement')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Receipt className="w-3.5 h-3.5" />
                Monthly Bill
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-7 max-w-[1400px] w-full mx-auto space-y-5">
          {lotAlertBanner && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm ${
                lotAlertBanner.state === 'available'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-white border-slate-300 text-slate-900'
              }`}
            >
              <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                {lotAlertBanner.state === 'full' ? (
                  <Clock className="w-4 h-4 text-slate-700 shrink-0 mt-0.5 sm:mt-0" />
                ) : (
                  <Bell className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5 sm:mt-0" />
                )}
                <div className="min-w-0">
                  <p className="font-semibold text-sm">{lotAlertBanner.title}</p>
                  <p className="text-xs text-slate-600">{lotAlertBanner.detail}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLotAlertBanner(null)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {workspace === 'admin' && isAdmin ? (
            <AdminConsole
              activeTab={adminTab}
              onChangeTab={setAdminTab}
              adminUser={profile}
              settings={lotSettings}
              lotStatus={effectiveLotStatus}
              allSessions={adminSessions}
              allUsers={adminUsers}
              onToast={showToast}
            />
          ) : (
            <DriverPortal
              activeTab={driverTab}
              onChangeTab={setDriverTab}
              user={profile}
              settings={lotSettings}
              lotStatus={effectiveLotStatus}
              slotAlertEnabled={slotAlertEnabled}
              onToggleSlotAlerts={handleToggleSlotAlerts}
              vehicles={driverVehicles}
              sessions={driverSessions}
              invoices={driverInvoices}
              stripeMode={stripeMode}
              onStartSubscriptionCheckout={handleStartSubscriptionCheckout}
              onSwitchToPayg={handleSwitchToPayg}
              onStartMonthlyBillCheckout={handleStartMonthlyBillCheckout}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      <SandboxCheckoutModal
        intent={sandboxIntent}
        processing={sandboxProcessing}
        onClose={() => {
          if (!sandboxProcessing) {
            setSandboxIntent(null);
            setPendingInvoicePayload(null);
          }
        }}
        onConfirm={handleConfirmSandboxCheckout}
      />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-lg border shadow-lg text-sm font-medium flex items-center gap-2.5 ${
            toast.tone === 'error'
              ? 'bg-white border-slate-300 text-slate-900'
              : 'bg-slate-900 border-slate-800 text-white'
          }`}
        >
          {toast.tone === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ParkGuardApp />
    </ErrorBoundary>
  );
}
