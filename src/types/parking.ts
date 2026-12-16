import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'driver' | 'admin';
export type SubscriptionPlanId = 'payg' | 'commuter' | 'unlimited';
export type SubscriptionStatus = 'active' | 'past_due' | 'canceled';
export type VehicleType = 'car' | 'bike' | 'suv' | 'ev';
export type SessionStatus = 'active' | 'completed';
export type PaymentStatus = 'unbilled' | 'included_in_plan' | 'paid';

// Validation constants synchronized verbatim with firebase-blueprint.json
export const BLUEPRINT_LIMITS = {
  PLATE_REGEX: /^[A-Z0-9]{4,15}$/,
  BAY_REGEX: /^[A-Z0-9-]{1,16}$/,
  MONTH_REGEX: /^\d{4}-\d{2}$/,
  DATE_REGEX: /^\d{4}-\d{2}-\d{2}$/,
  MAX_DISPLAY_NAME: 80,
  MAX_MODEL: 60,
  MAX_COLOR: 30,
  MAX_NOTES: 240,
  MAX_FACILITY_NAME: 80,
  MAX_CAMERA_LABEL: 60,
} as const;

export const BOOTSTRAPPED_ADMIN_EMAIL = 'sohijain1505@gmail.com';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: UserRole;
  subscriptionPlan: SubscriptionPlanId;
  subscriptionStatus: SubscriptionStatus;
  stripeCustomerId?: string;
  subscriptionRenewAt?: Timestamp | Date | null;
  slotAlertEnabled?: boolean;
  createdAt?: Timestamp | Date | null;
  updatedAt?: Timestamp | Date | null;
}

export interface Vehicle {
  id: string;
  ownerUid: string;
  ownerEmail: string;
  ownerName: string;
  plateNumber: string;
  vehicleType: VehicleType;
  model: string;
  color: string;
  createdAt?: Timestamp | Date | null;
  updatedAt?: Timestamp | Date | null;
}

export interface ParkingSession {
  id: string;
  plateNumber: string;
  vehicleType: VehicleType;
  ownerUid: string;
  ownerEmail: string;
  ownerName: string;
  bayNumber: string;
  entryCameraId: string;
  exitCameraId?: string;
  entryTime: Timestamp | Date;
  exitTime?: Timestamp | Date | null;
  status: SessionStatus;
  billingMonth: string; // YYYY-MM
  billingDate: string; // YYYY-MM-DD
  durationMinutes: number;
  billableAmountInr: number;
  graceApplied: boolean;
  planDiscountInr: number;
  paymentStatus: PaymentStatus;
  scanConfidence?: number;
  notes?: string;
  createdAt?: Timestamp | Date | null;
  updatedAt?: Timestamp | Date | null;
}

export interface MonthlyInvoice {
  id: string;
  ownerUid: string;
  ownerEmail: string;
  ownerName: string;
  billingMonth: string;
  totalSessions: number;
  totalMinutes: number;
  grossAmountInr: number;
  planDiscountInr: number;
  amountDueInr: number;
  status: 'open' | 'paid';
  planApplied?: string;
  stripeSessionId?: string;
  paidAt?: Timestamp | Date | null;
  createdAt?: Timestamp | Date | null;
  updatedAt?: Timestamp | Date | null;
}

export interface LotSettings {
  facilityName: string;
  totalBays: number;
  gracePeriodMinutes: number;
  hourlyRateInr: number;
  currency: 'INR';
  frontCameraLabel: string;
  exitCameraLabel: string;
  updatedAt?: Timestamp | Date | null;
}

export const DEFAULT_LOT_SETTINGS: LotSettings = {
  facilityName: 'ParkGuard Smart Lot',
  totalBays: 32,
  gracePeriodMinutes: 10,
  hourlyRateInr: 100,
  currency: 'INR',
  frontCameraLabel: 'CAM-01 · Front Entry Gate',
  exitCameraLabel: 'CAM-02 · Nearby Exit Gate',
};

export type LotAvailabilityState = 'available' | 'filling_fast' | 'full';

export interface LotStatus {
  totalBays: number;
  occupiedBays: number;
  availableBays: number;
  lotState: LotAvailabilityState;
  estimatedWaitMinutes: number;
  avgStayMinutes: number;
  updatedAt?: Timestamp | Date | null;
}

export const DEFAULT_LOT_STATUS: LotStatus = {
  totalBays: DEFAULT_LOT_SETTINGS.totalBays,
  occupiedBays: 0,
  availableBays: DEFAULT_LOT_SETTINGS.totalBays,
  lotState: 'available',
  estimatedWaitMinutes: 0,
  avgStayMinutes: 60,
};

export interface PlateScanResult {
  detected: boolean;
  plateNumber: string;
  vehicleType: VehicleType;
  vehicleColor: string;
  vehicleModel: string;
  confidence: number;
  notes: string;
  cameraRole: 'entry' | 'exit';
}

export interface DailyChargeGroup {
  date: string; // YYYY-MM-DD
  label: string;
  sessions: ParkingSession[];
  totalMinutes: number;
  totalAmountInr: number;
  graceCount: number;
}

export interface MonthlyStatementSummary {
  billingMonth: string;
  totalSessions: number;
  completedSessions: number;
  activeSessions: number;
  totalMinutes: number;
  grossAmountInr: number;
  planDiscountInr: number;
  netPayableInr: number;
  unpaidAmountInr: number;
  paidAmountInr: number;
  dailyGroups: DailyChargeGroup[];
}
