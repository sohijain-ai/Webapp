import type { Timestamp } from 'firebase/firestore';
import type {
  DailyChargeGroup,
  LotSettings,
  MonthlyStatementSummary,
  ParkingSession,
  SubscriptionPlanId,
} from '../types/parking';

export interface SubscriptionPlanSpec {
  id: SubscriptionPlanId;
  name: string;
  audience: string;
  monthlyFeeInr: number;
  includedHoursPerMonth: number | null; // null = unlimited, 0 = pay-as-you-go
  overageDiscountPct: number;
  summary: string;
  limits: { label: string; value: string }[];
}

export const SUBSCRIPTION_PLANS: Record<SubscriptionPlanId, SubscriptionPlanSpec> = {
  payg: {
    id: 'payg',
    name: 'Pay-As-You-Go',
    audience: 'For occasional visitors',
    monthlyFeeInr: 0,
    includedHoursPerMonth: 0,
    overageDiscountPct: 0,
    summary: 'Zero monthly commitment. First 10 minutes free, then pro-rated hourly usage billed at month end.',
    limits: [
      { label: 'Free grace window', value: 'First 10 mins / visit' },
      { label: 'Hourly tariff', value: '₹100/hr pro-rated' },
      { label: 'Included hours', value: '0 hrs / month' },
      { label: 'Monthly billing', value: 'End-of-month Stripe bill' },
    ],
  },
  commuter: {
    id: 'commuter',
    name: 'Commuter Pass',
    audience: 'For daily office commuters',
    monthlyFeeInr: 1499,
    includedHoursPerMonth: 20,
    overageDiscountPct: 25,
    summary: 'Covers 20 parking hours every month with 25% off extra hours beyond your monthly allowance.',
    limits: [
      { label: 'Free grace window', value: 'First 10 mins / visit' },
      { label: 'Included hours', value: '20 hrs / month' },
      { label: 'Extra hour rate', value: '₹75/hr (25% off)' },
      { label: 'Billing cycle', value: 'Stripe auto-renew monthly' },
    ],
  },
  unlimited: {
    id: 'unlimited',
    name: 'Unlimited SafePass',
    audience: 'For regular fleet & resident parking',
    monthlyFeeInr: 2999,
    includedHoursPerMonth: null,
    overageDiscountPct: 100,
    summary: 'Unlimited automated entry and exit throughout the month with zero per-hour overage bills.',
    limits: [
      { label: 'Free grace window', value: 'Always covered' },
      { label: 'Included hours', value: 'Unlimited / month' },
      { label: 'Extra hour rate', value: '₹0 (100% covered)' },
      { label: 'Bay priority', value: 'Reserved Zone A priority' },
    ],
  },
};

export function toDate(value: Timestamp | Date | null | undefined): Date {
  if (!value) return new Date();
  if (value instanceof Date) return value;
  if (typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function') {
    return value.toDate();
  }
  return new Date();
}

export function normalizePlate(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 15);
}

export function formatPlateDisplay(plate: string): string {
  const clean = normalizePlate(plate);
  // Format Indian standard plates nicely e.g. MH12AB1234 -> MH 12 AB 1234
  const indianMatch = clean.match(/^([A-Z]{2})(\d{2})([A-Z]{1,3})(\d{3,4})$/);
  if (indianMatch) {
    return `${indianMatch[1]} ${indianMatch[2]} ${indianMatch[3]} ${indianMatch[4]}`;
  }
  return clean;
}

export function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function formatDurationMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

export function formatLiveClock(elapsedSeconds: number): string {
  const safe = Math.max(0, Math.floor(elapsedSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export function getBillingMonthKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getBillingDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatMonthLabel(billingMonth: string): string {
  const [y, m] = billingMonth.split('-').map(Number);
  if (!y || !m) return billingMonth;
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });
}

export function formatDateShort(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export function formatTimeShort(value: Timestamp | Date | null | undefined): string {
  if (!value) return '—';
  return toDate(value).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Core ParkGuard Tariff Calculation:
 * - If elapsedMinutes <= gracePeriodMinutes (default 10): ₹0 (graceApplied = true)
 * - If elapsedMinutes > gracePeriodMinutes: Pro-rated at hourlyRateInr (default ₹100/hr)
 *   e.g. 120 mins = ₹200; 90 mins = ₹150; 30 mins = ₹50.
 */
export function calculateSessionCharge(
  entryTime: Date,
  exitTime: Date,
  settings: Pick<LotSettings, 'gracePeriodMinutes' | 'hourlyRateInr'>,
  planId: SubscriptionPlanId = 'payg'
): {
  durationMinutes: number;
  grossAmountInr: number;
  planDiscountInr: number;
  billableAmountInr: number;
  graceApplied: boolean;
} {
  const diffMs = Math.max(0, exitTime.getTime() - entryTime.getTime());
  const durationMinutes = Math.round(diffMs / 60000);

  if (durationMinutes <= settings.gracePeriodMinutes) {
    return {
      durationMinutes,
      grossAmountInr: 0,
      planDiscountInr: 0,
      billableAmountInr: 0,
      graceApplied: true,
    };
  }

  const grossAmountInr = Math.max(1, Math.round((durationMinutes / 60) * settings.hourlyRateInr));

  if (planId === 'unlimited') {
    return {
      durationMinutes,
      grossAmountInr,
      planDiscountInr: grossAmountInr,
      billableAmountInr: 0,
      graceApplied: false,
    };
  }

  return {
    durationMinutes,
    grossAmountInr,
    planDiscountInr: 0,
    billableAmountInr: grossAmountInr,
    graceApplied: false,
  };
}

/**
 * Consolidates a user's monthly parking sessions into day-by-day groups and
 * applies monthly Commuter Pass / Unlimited SafePass benefits cleanly.
 */
export function buildMonthlyStatement(
  sessions: ParkingSession[],
  billingMonth: string,
  planId: SubscriptionPlanId,
  settings: Pick<LotSettings, 'hourlyRateInr'>
): MonthlyStatementSummary {
  const monthSessions = sessions
    .filter((s) => s.billingMonth === billingMonth)
    .sort((a, b) => toDate(b.entryTime).getTime() - toDate(a.entryTime).getTime());

  const completed = monthSessions.filter((s) => s.status === 'completed');
  const active = monthSessions.filter((s) => s.status === 'active');

  let totalMinutes = 0;
  let billableMinutesAfterGrace = 0;
  let grossAmountInr = 0;
  let paidAmountInr = 0;

  const groupMap = new Map<string, ParkingSession[]>();

  for (const sess of monthSessions) {
    const list = groupMap.get(sess.billingDate) || [];
    list.push(sess);
    groupMap.set(sess.billingDate, list);

    if (sess.status === 'completed') {
      totalMinutes += sess.durationMinutes;
      if (!sess.graceApplied) {
        billableMinutesAfterGrace += sess.durationMinutes;
      }
      const sessionGross = sess.billableAmountInr + (sess.planDiscountInr || 0);
      grossAmountInr += sessionGross;
      if (sess.paymentStatus === 'paid') {
        paidAmountInr += sess.billableAmountInr;
      }
    }
  }

  let planDiscountInr = 0;
  if (planId === 'unlimited') {
    planDiscountInr = grossAmountInr;
  } else if (planId === 'commuter') {
    const includedMinutes = 20 * 60;
    const coveredMinutes = Math.min(billableMinutesAfterGrace, includedMinutes);
    const overageMinutes = Math.max(0, billableMinutesAfterGrace - includedMinutes);
    const coveredDiscount = Math.round((coveredMinutes / 60) * settings.hourlyRateInr);
    const overageDiscount = Math.round((overageMinutes / 60) * settings.hourlyRateInr * 0.25);
    planDiscountInr = Math.min(grossAmountInr, coveredDiscount + overageDiscount);
  }

  const netPayableInr = Math.max(0, grossAmountInr - planDiscountInr);
  const unpaidCompletedGross = completed
    .filter((s) => s.paymentStatus === 'unbilled')
    .reduce((acc, s) => acc + s.billableAmountInr, 0);

  const unpaidAmountInr =
    planId === 'unlimited'
      ? 0
      : Math.max(0, Math.min(unpaidCompletedGross, netPayableInr - paidAmountInr));

  const dailyGroups: DailyChargeGroup[] = Array.from(groupMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, daySessions]) => ({
      date,
      label: formatDateShort(date),
      sessions: daySessions,
      totalMinutes: daySessions.reduce((sum, s) => sum + (s.status === 'completed' ? s.durationMinutes : 0), 0),
      totalAmountInr: daySessions.reduce((sum, s) => sum + (s.status === 'completed' ? s.billableAmountInr : 0), 0),
      graceCount: daySessions.filter((s) => s.status === 'completed' && s.graceApplied).length,
    }));

  return {
    billingMonth,
    totalSessions: monthSessions.length,
    completedSessions: completed.length,
    activeSessions: active.length,
    totalMinutes,
    grossAmountInr,
    planDiscountInr,
    netPayableInr,
    unpaidAmountInr,
    paidAmountInr,
    dailyGroups,
  };
}

export function generateBayList(totalBays: number): string[] {
  const safeCount = Math.max(1, Math.min(500, Math.round(totalBays)));
  const bays: string[] = [];
  for (let i = 1; i <= safeCount; i++) {
    const zone = i <= Math.ceil(safeCount / 2) ? 'A' : 'B';
    const num = String(i).padStart(2, '0');
    bays.push(`${zone}-${num}`);
  }
  return bays;
}

export function getRecentMonths(count = 6): string[] {
  const months: string[] = [];
  const now = new Date();
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(getBillingMonthKey(d));
  }
  return months;
}

/**
 * Computes real-time parking slot availability and estimated wait time when full.
 * Uses average completed stay duration and the longest-parked active vehicle
 * to estimate how soon the next bay is expected to open.
 */
export function computeLiveLotStatus(
  settings: Pick<LotSettings, 'totalBays'>,
  allSessions: ParkingSession[],
  now: Date = new Date()
): {
  totalBays: number;
  occupiedBays: number;
  availableBays: number;
  lotState: 'available' | 'filling_fast' | 'full';
  estimatedWaitMinutes: number;
  avgStayMinutes: number;
} {
  const totalBays = Math.max(1, Math.min(500, Math.round(settings.totalBays || 32)));
  const active = allSessions.filter((s) => s.status === 'active');
  const completed = allSessions.filter((s) => s.status === 'completed' && s.durationMinutes >= 10);

  const occupiedBays = Math.min(totalBays, active.length);
  const availableBays = Math.max(0, totalBays - occupiedBays);

  const rawAvgStay =
    completed.length > 0
      ? Math.round(completed.reduce((sum, s) => sum + s.durationMinutes, 0) / completed.length)
      : 60;
  const avgStayMinutes = Math.max(15, Math.min(360, rawAvgStay));

  let estimatedWaitMinutes = 0;
  if (availableBays === 0 && active.length > 0) {
    // Estimate wait based on the vehicle that has been parked the longest
    const elapsedList = active
      .map((s) => Math.max(0, Math.round((now.getTime() - toDate(s.entryTime).getTime()) / 60000)))
      .sort((a, b) => b - a);

    const longestElapsed = elapsedList[0] ?? 0;
    const expectedRemaining = avgStayMinutes - longestElapsed;
    estimatedWaitMinutes = Math.max(5, Math.min(180, Math.round(expectedRemaining > 5 ? expectedRemaining : 8)));
  }

  const lowThreshold = Math.max(3, Math.ceil(totalBays * 0.15));
  const lotState =
    availableBays === 0 ? 'full' : availableBays <= lowThreshold ? 'filling_fast' : 'available';

  return {
    totalBays,
    occupiedBays,
    availableBays,
    lotState,
    estimatedWaitMinutes,
    avgStayMinutes,
  };
}

export function formatWaitEstimate(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe === 0) return 'No wait · Park now';
  if (safe < 60) return `~${safe} mins wait`;
  return `~${formatDurationMinutes(safe)} wait`;
}

