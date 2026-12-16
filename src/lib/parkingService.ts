import type { User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  calculateSessionCharge,
  getBillingDateKey,
  getBillingMonthKey,
  normalizePlate,
  toDate,
} from './billing';
import {
  BLUEPRINT_LIMITS,
  BOOTSTRAPPED_ADMIN_EMAIL,
  DEFAULT_LOT_SETTINGS,
  type LotSettings,
  type LotStatus,
  type ParkingSession,
  type SubscriptionPlanId,
  type UserProfile,
  type Vehicle,
  type VehicleType,
} from '../types/parking';

export async function ensureUserProfile(firebaseUser: User): Promise<UserProfile> {
  const userRef = doc(db, 'users', firebaseUser.uid);
  try {
    const snap = await getDoc(userRef);
    const isBootstrappedAdmin =
      Boolean(firebaseUser.emailVerified) &&
      firebaseUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

    if (snap.exists()) {
      const existing = snap.data() as UserProfile;
      // Ensure bootstrapped lot owner retains admin role if upgraded
      if (isBootstrappedAdmin && existing.role !== 'admin') {
        await updateDoc(userRef, {
          role: 'admin',
          updatedAt: serverTimestamp(),
        });
        return { ...existing, role: 'admin' };
      }
      return existing;
    }

    const displayName = (firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'ParkGuard Driver').slice(
      0,
      BLUEPRINT_LIMITS.MAX_DISPLAY_NAME
    );

    const newProfilePayload: Record<string, unknown> = {
      uid: firebaseUser.uid,
      email: (firebaseUser.email || '').slice(0, 254),
      displayName,
      role: isBootstrappedAdmin ? 'admin' : 'driver',
      subscriptionPlan: 'payg',
      subscriptionStatus: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (firebaseUser.photoURL) {
      newProfilePayload.photoURL = firebaseUser.photoURL.slice(0, 500);
    }

    await setDoc(userRef, newProfilePayload);

    return {
      uid: firebaseUser.uid,
      email: firebaseUser.email || '',
      displayName,
      photoURL: firebaseUser.photoURL || undefined,
      role: isBootstrappedAdmin ? 'admin' : 'driver',
      subscriptionPlan: 'payg',
      subscriptionStatus: 'active',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${firebaseUser.uid}`);
  }
}

export async function fetchLotSettings(): Promise<LotSettings> {
  const ref = doc(db, 'lotSettings', 'default');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      return DEFAULT_LOT_SETTINGS;
    }
    return snap.data() as LotSettings;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'lotSettings/default');
  }
}

export async function saveLotSettings(settings: Omit<LotSettings, 'updatedAt'>): Promise<void> {
  const ref = doc(db, 'lotSettings', 'default');
  try {
    await setDoc(ref, {
      facilityName: settings.facilityName.trim().slice(0, BLUEPRINT_LIMITS.MAX_FACILITY_NAME) || 'ParkGuard Smart Lot',
      totalBays: Math.max(1, Math.min(500, Math.round(Number(settings.totalBays) || 32))),
      gracePeriodMinutes: Math.max(0, Math.min(120, Math.round(Number(settings.gracePeriodMinutes) || 10))),
      hourlyRateInr: Math.max(1, Math.min(10000, Math.round(Number(settings.hourlyRateInr) || 100))),
      currency: 'INR',
      frontCameraLabel:
        settings.frontCameraLabel.trim().slice(0, BLUEPRINT_LIMITS.MAX_CAMERA_LABEL) || 'CAM-01 · Front Entry Gate',
      exitCameraLabel:
        settings.exitCameraLabel.trim().slice(0, BLUEPRINT_LIMITS.MAX_CAMERA_LABEL) || 'CAM-02 · Nearby Exit Gate',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'lotSettings/default');
  }
}

export async function publishLiveLotStatus(status: Omit<LotStatus, 'updatedAt'>): Promise<void> {
  const ref = doc(db, 'lotStatus', 'live');
  const totalBays = Math.max(1, Math.min(500, Math.round(Number(status.totalBays) || 32)));
  const occupiedBays = Math.max(0, Math.min(totalBays, Math.round(Number(status.occupiedBays) || 0)));
  const availableBays = Math.max(0, Math.min(totalBays, Math.round(Number(status.availableBays) || 0)));
  const estimatedWaitMinutes = Math.max(0, Math.min(360, Math.round(Number(status.estimatedWaitMinutes) || 0)));
  const avgStayMinutes = Math.max(5, Math.min(720, Math.round(Number(status.avgStayMinutes) || 60)));

  try {
    await setDoc(ref, {
      totalBays,
      occupiedBays,
      availableBays,
      lotState: status.lotState,
      estimatedWaitMinutes,
      avgStayMinutes,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'lotStatus/live');
  }
}

export async function updateUserSlotAlertPreference(uid: string, enabled: boolean): Promise<void> {
  const userRef = doc(db, 'users', uid);
  try {
    await updateDoc(userRef, {
      slotAlertEnabled: Boolean(enabled),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function registerVehicle(input: {
  ownerUid: string;
  ownerEmail: string;
  ownerName: string;
  plateNumber: string;
  vehicleType: VehicleType;
  model: string;
  color: string;
}): Promise<string> {
  const plateNumber = normalizePlate(input.plateNumber);
  if (!BLUEPRINT_LIMITS.PLATE_REGEX.test(plateNumber)) {
    throw new Error('Enter a valid license plate (4 to 15 letters and numbers, e.g. MH12AB1234).');
  }

  try {
    const ref = await addDoc(collection(db, 'vehicles'), {
      ownerUid: input.ownerUid,
      ownerEmail: input.ownerEmail.slice(0, 254),
      ownerName: input.ownerName.trim().slice(0, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME) || 'Driver',
      plateNumber,
      vehicleType: input.vehicleType,
      model: input.model.trim().slice(0, BLUEPRINT_LIMITS.MAX_MODEL) || 'Standard Vehicle',
      color: input.color.trim().slice(0, BLUEPRINT_LIMITS.MAX_COLOR) || 'Silver',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'vehicles');
  }
}

export async function removeVehicle(vehicleId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'vehicles', vehicleId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `vehicles/${vehicleId}`);
  }
}

export async function checkInVehicle(input: {
  plateNumber: string;
  vehicleType: VehicleType;
  bayNumber: string;
  entryCameraId: string;
  matchedVehicle?: Vehicle | null;
  fallbackOwnerUid?: string;
  fallbackOwnerEmail?: string;
  fallbackOwnerName?: string;
  scanConfidence?: number;
  notes?: string;
}): Promise<string> {
  const plateNumber = normalizePlate(input.plateNumber);
  if (!BLUEPRINT_LIMITS.PLATE_REGEX.test(plateNumber)) {
    throw new Error('License plate must be 4–15 uppercase letters and numbers.');
  }

  const bayNumber = input.bayNumber.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
  if (!BLUEPRINT_LIMITS.BAY_REGEX.test(bayNumber)) {
    throw new Error('Invalid bay number.');
  }

  const now = new Date();
  const payload: Record<string, unknown> = {
    plateNumber,
    vehicleType: input.vehicleType,
    ownerUid: input.matchedVehicle?.ownerUid || input.fallbackOwnerUid || 'unregistered',
    ownerEmail: (input.matchedVehicle?.ownerEmail || input.fallbackOwnerEmail || '').slice(0, 254),
    ownerName: (input.matchedVehicle?.ownerName || input.fallbackOwnerName || 'Walk-in Driver').slice(
      0,
      BLUEPRINT_LIMITS.MAX_DISPLAY_NAME
    ),
    bayNumber,
    entryCameraId: input.entryCameraId.slice(0, 40),
    entryTime: Timestamp.fromDate(now),
    status: 'active',
    billingMonth: getBillingMonthKey(now),
    billingDate: getBillingDateKey(now),
    durationMinutes: 0,
    billableAmountInr: 0,
    graceApplied: false,
    planDiscountInr: 0,
    paymentStatus: 'unbilled',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (typeof input.scanConfidence === 'number' && Number.isFinite(input.scanConfidence)) {
    payload.scanConfidence = Math.max(0, Math.min(100, Math.round(input.scanConfidence)));
  }

  if (input.notes && input.notes.trim()) {
    payload.notes = input.notes.trim().slice(0, BLUEPRINT_LIMITS.MAX_NOTES);
  }

  try {
    const ref = await addDoc(collection(db, 'parkingSessions'), payload);
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, 'parkingSessions');
  }
}

export async function checkOutVehicle(input: {
  session: ParkingSession;
  exitCameraId: string;
  settings: LotSettings;
  driverPlan?: SubscriptionPlanId;
}): Promise<{
  durationMinutes: number;
  billableAmountInr: number;
  graceApplied: boolean;
  planDiscountInr: number;
}> {
  const exitDate = new Date();
  const entryDate = toDate(input.session.entryTime);
  const calc = calculateSessionCharge(entryDate, exitDate, input.settings, input.driverPlan || 'payg');

  const paymentStatus =
    calc.graceApplied || (input.driverPlan === 'unlimited' && calc.billableAmountInr === 0)
      ? 'included_in_plan'
      : 'unbilled';

  const sessionRef = doc(db, 'parkingSessions', input.session.id);
  try {
    await updateDoc(sessionRef, {
      exitCameraId: input.exitCameraId.slice(0, 40),
      exitTime: Timestamp.fromDate(exitDate),
      status: 'completed',
      durationMinutes: calc.durationMinutes,
      billableAmountInr: calc.billableAmountInr,
      graceApplied: calc.graceApplied,
      planDiscountInr: calc.planDiscountInr,
      paymentStatus,
      updatedAt: serverTimestamp(),
    });
    return {
      durationMinutes: calc.durationMinutes,
      billableAmountInr: calc.billableAmountInr,
      graceApplied: calc.graceApplied,
      planDiscountInr: calc.planDiscountInr,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `parkingSessions/${input.session.id}`);
  }
}

export async function syncSubscriptionPlan(input: {
  uid: string;
  planId: SubscriptionPlanId;
  stripeCustomerId?: string;
}): Promise<void> {
  const userRef = doc(db, 'users', input.uid);
  const renewDate = new Date();
  renewDate.setMonth(renewDate.getMonth() + 1);

  try {
    const updatePayload: Record<string, unknown> = {
      subscriptionPlan: input.planId,
      subscriptionStatus: 'active',
      subscriptionRenewAt: Timestamp.fromDate(renewDate),
      updatedAt: serverTimestamp(),
    };
    if (input.stripeCustomerId) {
      updatePayload.stripeCustomerId = input.stripeCustomerId.slice(0, 128);
    }
    await updateDoc(userRef, updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${input.uid}`);
  }
}

export async function recordMonthlyBillPayment(input: {
  user: UserProfile;
  billingMonth: string;
  totalSessions: number;
  totalMinutes: number;
  grossAmountInr: number;
  planDiscountInr: number;
  amountPaidInr: number;
  stripeSessionId: string;
  unpaidSessionIds: string[];
}): Promise<void> {
  const invoiceId = `inv_${input.user.uid}_${input.billingMonth}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const invoiceRef = doc(db, 'monthlyInvoices', invoiceId);

  try {
    const batch = writeBatch(db);
    const existingSnap = await getDoc(invoiceRef);

    if (existingSnap.exists()) {
      batch.update(invoiceRef, {
        totalSessions: input.totalSessions,
        totalMinutes: input.totalMinutes,
        grossAmountInr: input.grossAmountInr,
        planDiscountInr: input.planDiscountInr,
        amountDueInr: input.amountPaidInr,
        status: 'paid',
        planApplied: input.user.subscriptionPlan,
        stripeSessionId: input.stripeSessionId.slice(0, 160),
        paidAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(invoiceRef, {
        ownerUid: input.user.uid,
        ownerEmail: input.user.email.slice(0, 254),
        ownerName: input.user.displayName.slice(0, 80),
        billingMonth: input.billingMonth,
        totalSessions: input.totalSessions,
        totalMinutes: input.totalMinutes,
        grossAmountInr: input.grossAmountInr,
        planDiscountInr: input.planDiscountInr,
        amountDueInr: input.amountPaidInr,
        status: 'paid',
        planApplied: input.user.subscriptionPlan,
        stripeSessionId: input.stripeSessionId.slice(0, 160),
        paidAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    for (const sessionId of input.unpaidSessionIds.slice(0, 100)) {
      batch.update(doc(db, 'parkingSessions', sessionId), {
        paymentStatus: 'paid',
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `monthlyInvoices/${invoiceId}`);
  }
}

export async function lookupVehicleByPlate(plate: string): Promise<Vehicle | null> {
  const clean = normalizePlate(plate);
  if (!clean) return null;
  try {
    const q = query(collection(db, 'vehicles'), where('plateNumber', '==', clean), limit(1));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const d = snap.docs[0];
    return { id: d.id, ...(d.data() as Omit<Vehicle, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'vehicles');
  }
}

/**
 * Explicitly triggered by an Admin via "Load Sample Sessions" button (never runs on mount).
 * Seeds realistic current-month sessions including a 2-hour ₹200 stay, an 8-min free grace stay,
 * and 2 active vehicles in the lot so billing & analytics can be tested right away.
 */
export async function seedDemoLotSessions(adminProfile: UserProfile, settings: LotSettings): Promise<void> {
  const now = new Date();
  const makePastDate = (daysAgo: number, hour: number, minute: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), Math.max(1, now.getDate() - daysAgo), hour, minute, 0);
    return d;
  };

  try {
    const batch = writeBatch(db);

    // 1. Register admin's sample personal car so their Driver Portal immediately shows real data
    const sampleVehRef = doc(collection(db, 'vehicles'));
    batch.set(sampleVehRef, {
      ownerUid: adminProfile.uid,
      ownerEmail: adminProfile.email.slice(0, 254),
      ownerName: adminProfile.displayName.slice(0, 80),
      plateNumber: 'MH12PG2026',
      vehicleType: 'car',
      model: 'Hyundai Creta SX',
      color: 'White',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 2. Completed 2-hour stay (₹200) for admin's car (2 days ago)
    const entry1 = makePastDate(2, 10, 0);
    const exit1 = new Date(entry1.getTime() + 120 * 60000);
    batch.set(doc(collection(db, 'parkingSessions')), {
      plateNumber: 'MH12PG2026',
      vehicleType: 'car',
      ownerUid: adminProfile.uid,
      ownerEmail: adminProfile.email.slice(0, 254),
      ownerName: adminProfile.displayName.slice(0, 80),
      bayNumber: 'A-01',
      entryCameraId: settings.frontCameraLabel.slice(0, 40),
      exitCameraId: settings.exitCameraLabel.slice(0, 40),
      entryTime: Timestamp.fromDate(entry1),
      exitTime: Timestamp.fromDate(exit1),
      status: 'completed',
      billingMonth: getBillingMonthKey(entry1),
      billingDate: getBillingDateKey(entry1),
      durationMinutes: 120,
      billableAmountInr: Math.round(2 * settings.hourlyRateInr),
      graceApplied: false,
      planDiscountInr: 0,
      paymentStatus: 'unbilled',
      scanConfidence: 98,
      notes: 'Front camera auto-matched registered plate',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 3. Completed 8-minute quick drop-off (₹0 — within 10-min free grace window!)
    const entry2 = makePastDate(1, 14, 15);
    const exit2 = new Date(entry2.getTime() + 8 * 60000);
    batch.set(doc(collection(db, 'parkingSessions')), {
      plateNumber: 'MH12PG2026',
      vehicleType: 'car',
      ownerUid: adminProfile.uid,
      ownerEmail: adminProfile.email.slice(0, 254),
      ownerName: adminProfile.displayName.slice(0, 80),
      bayNumber: 'A-02',
      entryCameraId: settings.frontCameraLabel.slice(0, 40),
      exitCameraId: settings.exitCameraLabel.slice(0, 40),
      entryTime: Timestamp.fromDate(entry2),
      exitTime: Timestamp.fromDate(exit2),
      status: 'completed',
      billingMonth: getBillingMonthKey(entry2),
      billingDate: getBillingDateKey(entry2),
      durationMinutes: 8,
      billableAmountInr: 0,
      graceApplied: true,
      planDiscountInr: 0,
      paymentStatus: 'included_in_plan',
      scanConfidence: 96,
      notes: 'Exited inside 10-minute free grace period',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 4. Completed 3h 30m stay (₹350) for another vehicle yesterday
    const entry3 = makePastDate(1, 9, 30);
    const exit3 = new Date(entry3.getTime() + 210 * 60000);
    batch.set(doc(collection(db, 'parkingSessions')), {
      plateNumber: 'DL01CA8841',
      vehicleType: 'suv',
      ownerUid: 'unregistered',
      ownerEmail: '',
      ownerName: 'Rohan Sharma (Walk-in)',
      bayNumber: 'A-04',
      entryCameraId: settings.frontCameraLabel.slice(0, 40),
      exitCameraId: settings.exitCameraLabel.slice(0, 40),
      entryTime: Timestamp.fromDate(entry3),
      exitTime: Timestamp.fromDate(exit3),
      status: 'completed',
      billingMonth: getBillingMonthKey(entry3),
      billingDate: getBillingDateKey(entry3),
      durationMinutes: 210,
      billableAmountInr: Math.round(3.5 * settings.hourlyRateInr),
      graceApplied: false,
      planDiscountInr: 0,
      paymentStatus: 'paid',
      scanConfidence: 97,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 5. Completed 1h 30m stay (₹150) for admin's car earlier today
    const entry4 = new Date(now.getTime() - 4 * 3600000);
    const exit4 = new Date(now.getTime() - 2.5 * 3600000);
    batch.set(doc(collection(db, 'parkingSessions')), {
      plateNumber: 'MH12PG2026',
      vehicleType: 'car',
      ownerUid: adminProfile.uid,
      ownerEmail: adminProfile.email.slice(0, 254),
      ownerName: adminProfile.displayName.slice(0, 80),
      bayNumber: 'A-03',
      entryCameraId: settings.frontCameraLabel.slice(0, 40),
      exitCameraId: settings.exitCameraLabel.slice(0, 40),
      entryTime: Timestamp.fromDate(entry4),
      exitTime: Timestamp.fromDate(exit4),
      status: 'completed',
      billingMonth: getBillingMonthKey(entry4),
      billingDate: getBillingDateKey(entry4),
      durationMinutes: 90,
      billableAmountInr: Math.round(1.5 * settings.hourlyRateInr),
      graceApplied: false,
      planDiscountInr: 0,
      paymentStatus: 'unbilled',
      scanConfidence: 99,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 6. Active vehicle currently inside lot (45 mins ago -> accruing ₹75)
    const activeEntry1 = new Date(now.getTime() - 45 * 60000);
    batch.set(doc(collection(db, 'parkingSessions')), {
      plateNumber: 'KA05EV4490',
      vehicleType: 'ev',
      ownerUid: 'unregistered',
      ownerEmail: '',
      ownerName: 'Priya Nair',
      bayNumber: 'A-05',
      entryCameraId: settings.frontCameraLabel.slice(0, 40),
      entryTime: Timestamp.fromDate(activeEntry1),
      status: 'active',
      billingMonth: getBillingMonthKey(activeEntry1),
      billingDate: getBillingDateKey(activeEntry1),
      durationMinutes: 0,
      billableAmountInr: 0,
      graceApplied: false,
      planDiscountInr: 0,
      paymentStatus: 'unbilled',
      scanConfidence: 95,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // 7. Active vehicle still inside 10-min free grace period (3 mins ago)
    const activeEntry2 = new Date(now.getTime() - 3 * 60000);
    batch.set(doc(collection(db, 'parkingSessions')), {
      plateNumber: 'GJ01KL7721',
      vehicleType: 'bike',
      ownerUid: 'unregistered',
      ownerEmail: '',
      ownerName: 'Arjun Patel',
      bayNumber: 'B-17',
      entryCameraId: settings.frontCameraLabel.slice(0, 40),
      entryTime: Timestamp.fromDate(activeEntry2),
      status: 'active',
      billingMonth: getBillingMonthKey(activeEntry2),
      billingDate: getBillingDateKey(activeEntry2),
      durationMinutes: 0,
      billableAmountInr: 0,
      graceApplied: false,
      planDiscountInr: 0,
      paymentStatus: 'unbilled',
      scanConfidence: 94,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'parkingSessions');
  }
}
