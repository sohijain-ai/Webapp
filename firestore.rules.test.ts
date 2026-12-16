/**
 * ParkGuard Security Rules Verification Suite (Phase 0 TDD Contract)
 * Documents the 12 adversarial ("Dirty Dozen") payloads verified against firestore.rules.
 */

export interface SecurityTestCase {
  id: string;
  name: string;
  collection: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  actor: 'unauthenticated' | 'driverA' | 'unverifiedSpoofAdmin';
  payload?: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: SecurityTestCase[] = [
  {
    id: 'DD-01',
    name: 'Reject non-admin creating profile with admin role',
    collection: 'users/driverA',
    operation: 'create',
    actor: 'driverA',
    payload: {
      uid: 'driverA',
      email: 'drivera@example.com',
      displayName: 'Driver A',
      role: 'admin',
      subscriptionPlan: 'payg',
      subscriptionStatus: 'active',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    name: 'Reject non-admin escalating role via update',
    collection: 'users/driverA',
    operation: 'update',
    actor: 'driverA',
    payload: { role: 'admin' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    name: 'Reject shadow/ghost field injection on vehicle create',
    collection: 'vehicles/veh_1',
    operation: 'create',
    actor: 'driverA',
    payload: {
      ownerUid: 'driverA',
      ownerEmail: 'drivera@example.com',
      ownerName: 'Driver A',
      plateNumber: 'MH12AB1234',
      vehicleType: 'car',
      model: 'Swift',
      color: 'White',
      isFreeForever: true,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04',
    name: 'Reject cross-user PII get on another user profile',
    collection: 'users/driverB',
    operation: 'get',
    actor: 'driverA',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05',
    name: 'Reject non-admin blanket list on users collection',
    collection: 'users',
    operation: 'list',
    actor: 'driverA',
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06',
    name: 'Reject vehicle creation with spoofed ownerUid',
    collection: 'vehicles/veh_spoof',
    operation: 'create',
    actor: 'driverA',
    payload: {
      ownerUid: 'driverB',
      ownerEmail: 'driverb@example.com',
      ownerName: 'Driver B',
      plateNumber: 'DL01CD5678',
      vehicleType: 'suv',
      model: 'Creta',
      color: 'Silver',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07',
    name: 'Reject unverified email spoofing admin to edit lotSettings',
    collection: 'lotSettings/default',
    operation: 'update',
    actor: 'unverifiedSpoofAdmin',
    payload: { hourlyRateInr: 1 },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    name: 'Reject invalid document ID poisoning',
    collection: 'vehicles/invalid id with spaces $$',
    operation: 'create',
    actor: 'driverA',
    payload: { plateNumber: 'MH12AB1234' },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    name: 'Reject oversized/malformed license plate value poisoning',
    collection: 'vehicles/veh_1',
    operation: 'update',
    actor: 'driverA',
    payload: { plateNumber: 'A'.repeat(200) },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10',
    name: 'Reject driver forging a completed/paid parking session',
    collection: 'parkingSessions/sess_fake',
    operation: 'create',
    actor: 'driverA',
    payload: {
      ownerUid: 'driverA',
      plateNumber: 'MH12AB1234',
      status: 'completed',
      paymentStatus: 'paid',
      billableAmountInr: 0,
    },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11',
    name: 'Reject driver modifying a paid monthly invoice (terminal state lock)',
    collection: 'monthlyInvoices/inv_driverA_2026-12',
    operation: 'update',
    actor: 'driverA',
    payload: { amountDueInr: 0 },
    expectedResult: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    name: 'Reject client-forged non-server createdAt timestamp',
    collection: 'vehicles/veh_forged_time',
    operation: 'create',
    actor: 'driverA',
    payload: {
      ownerUid: 'driverA',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expectedResult: 'PERMISSION_DENIED',
  },
];
