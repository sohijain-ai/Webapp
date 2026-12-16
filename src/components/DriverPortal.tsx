import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Bell,
  BellOff,
  Calendar,
  Car,
  CheckCircle2,
  Clock,
  CreditCard,
  Plus,
  Receipt,
  Trash2,
} from 'lucide-react';
import {
  buildMonthlyStatement,
  calculateSessionCharge,
  formatDateShort,
  formatDurationMinutes,
  formatInr,
  formatLiveClock,
  formatMonthLabel,
  formatPlateDisplay,
  formatTimeShort,
  formatWaitEstimate,
  getBillingMonthKey,
  getRecentMonths,
  normalizePlate,
  SUBSCRIPTION_PLANS,
  toDate,
} from '../lib/billing';
import { registerVehicle, removeVehicle } from '../lib/parkingService';
import type {
  LotSettings,
  LotStatus,
  MonthlyInvoice,
  ParkingSession,
  SubscriptionPlanId,
  UserProfile,
  Vehicle,
  VehicleType,
} from '../types/parking';

export type DriverTab = 'overview' | 'vehicles' | 'statement' | 'subscriptions';

interface DriverPortalProps {
  activeTab: DriverTab;
  onChangeTab: (tab: DriverTab) => void;
  user: UserProfile;
  settings: LotSettings;
  lotStatus: LotStatus;
  slotAlertEnabled: boolean;
  onToggleSlotAlerts: () => Promise<void>;
  vehicles: Vehicle[];
  sessions: ParkingSession[];
  invoices: MonthlyInvoice[];
  stripeMode: 'live' | 'test' | 'sandbox';
  onStartSubscriptionCheckout: (planId: 'commuter' | 'unlimited') => Promise<void>;
  onSwitchToPayg: () => Promise<void>;
  onStartMonthlyBillCheckout: (params: {
    billingMonth: string;
    amountInr: number;
    totalSessions: number;
    totalHoursLabel: string;
    unpaidSessionIds: string[];
    grossAmountInr: number;
    planDiscountInr: number;
    totalMinutes: number;
  }) => Promise<void>;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

export function DriverPortal({
  activeTab,
  onChangeTab,
  user,
  settings,
  lotStatus,
  slotAlertEnabled,
  onToggleSlotAlerts,
  vehicles,
  sessions,
  invoices,
  stripeMode,
  onStartSubscriptionCheckout,
  onSwitchToPayg,
  onStartMonthlyBillCheckout,
  onToast,
}: DriverPortalProps) {
  const [selectedMonth, setSelectedMonth] = useState(() => getBillingMonthKey());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [checkoutBusy, setCheckoutBusy] = useState<string | null>(null);

  const [plateInput, setPlateInput] = useState('');
  const [vehicleType, setVehicleType] = useState<VehicleType>('car');
  const [modelInput, setModelInput] = useState('');
  const [colorInput, setColorInput] = useState('');
  const [addingVehicle, setAddingVehicle] = useState(false);

  const activeSessions = useMemo(
    () =>
      sessions
        .filter((s) => s.status === 'active')
        .sort((a, b) => toDate(b.entryTime).getTime() - toDate(a.entryTime).getTime()),
    [sessions]
  );

  useEffect(() => {
    if (activeSessions.length === 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeSessions.length]);

  const currentMonthKey = getBillingMonthKey();
  const currentMonthStatement = useMemo(
    () => buildMonthlyStatement(sessions, currentMonthKey, user.subscriptionPlan, settings),
    [sessions, currentMonthKey, user.subscriptionPlan, settings]
  );

  const selectedStatement = useMemo(
    () => buildMonthlyStatement(sessions, selectedMonth, user.subscriptionPlan, settings),
    [sessions, selectedMonth, user.subscriptionPlan, settings]
  );

  const selectedMonthInvoice = useMemo(
    () => invoices.find((inv) => inv.billingMonth === selectedMonth) || null,
    [invoices, selectedMonth]
  );

  const monthOptions = useMemo(() => {
    const base = new Set(getRecentMonths(6));
    sessions.forEach((s) => base.add(s.billingMonth));
    return Array.from(base).sort((a, b) => b.localeCompare(a));
  }, [sessions]);

  const dailyChartData = useMemo(() => {
    return [...selectedStatement.dailyGroups]
      .reverse()
      .map((g) => ({
        date: g.date.slice(5),
        label: g.label,
        amount: g.totalAmountInr,
        hours: Number((g.totalMinutes / 60).toFixed(2)),
      }));
  }, [selectedStatement.dailyGroups]);

  const handleRegisterVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPlate = normalizePlate(plateInput);
    if (cleanPlate.length < 4) {
      onToast('Enter a valid plate number.', 'error');
      return;
    }
    if (vehicles.some((v) => v.plateNumber === cleanPlate)) {
      onToast(`${formatPlateDisplay(cleanPlate)} is already added.`, 'error');
      return;
    }

    setAddingVehicle(true);
    try {
      await registerVehicle({
        ownerUid: user.uid,
        ownerEmail: user.email,
        ownerName: user.displayName,
        plateNumber: cleanPlate,
        vehicleType,
        model: modelInput.trim() || 'Car',
        color: colorInput.trim() || 'White',
      });
      setPlateInput('');
      setModelInput('');
      setColorInput('');
      onToast(`Added ${formatPlateDisplay(cleanPlate)}`);
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Unable to add vehicle', 'error');
    } finally {
      setAddingVehicle(false);
    }
  };

  const handleDeleteVehicle = async (vehicle: Vehicle) => {
    try {
      await removeVehicle(vehicle.id);
      onToast(`Removed ${formatPlateDisplay(vehicle.plateNumber)}`);
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Unable to remove vehicle', 'error');
    }
  };

  const handlePayMonth = async () => {
    const unpaidIds = sessions
      .filter(
        (s) =>
          s.billingMonth === selectedMonth &&
          s.status === 'completed' &&
          s.paymentStatus === 'unbilled' &&
          s.billableAmountInr > 0
      )
      .map((s) => s.id);

    if (selectedStatement.unpaidAmountInr <= 0 || unpaidIds.length === 0) {
      onToast('No unpaid balance for this month.');
      return;
    }

    setCheckoutBusy('invoice');
    try {
      await onStartMonthlyBillCheckout({
        billingMonth: selectedMonth,
        amountInr: selectedStatement.unpaidAmountInr,
        totalSessions: selectedStatement.completedSessions,
        totalHoursLabel: formatDurationMinutes(selectedStatement.totalMinutes),
        unpaidSessionIds: unpaidIds,
        grossAmountInr: selectedStatement.grossAmountInr,
        planDiscountInr: selectedStatement.planDiscountInr,
        totalMinutes: selectedStatement.totalMinutes,
      });
    } finally {
      setCheckoutBusy(null);
    }
  };

  const handleSubscribe = async (planId: SubscriptionPlanId) => {
    setCheckoutBusy(planId);
    try {
      if (planId === 'payg') {
        await onSwitchToPayg();
      } else {
        await onStartSubscriptionCheckout(planId);
      }
    } finally {
      setCheckoutBusy(null);
    }
  };

  const currentPlanSpec = SUBSCRIPTION_PLANS[user.subscriptionPlan] || SUBSCRIPTION_PLANS.payg;

  // ===========================================================================
  // TAB 1: DRIVER OVERVIEW
  // ===========================================================================
  if (activeTab === 'overview') {
    const occupancyPct = Math.round((lotStatus.occupiedBays / Math.max(1, lotStatus.totalBays)) * 100);
    const nextOpeningTimeLabel =
      lotStatus.lotState === 'full' && lotStatus.estimatedWaitMinutes > 0
        ? new Date(Date.now() + lotStatus.estimatedWaitMinutes * 60000).toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          })
        : null;

    return (
      <div className="space-y-6">
        {/* Live Parking Availability & Next-Slot Wait Forecast */}
        <section
          className={`rounded-2xl border p-6 shadow-sm space-y-5 ${
            lotStatus.lotState === 'full'
              ? 'bg-slate-900 border-slate-800 text-white'
              : 'bg-white border-slate-200 text-slate-900'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    lotStatus.lotState === 'full' ? 'bg-slate-400' : 'bg-emerald-600'
                  }`}
                />
                <span
                  className={`text-xs font-semibold ${
                    lotStatus.lotState === 'full' ? 'text-slate-300' : 'text-emerald-700'
                  }`}
                >
                  Live Lot Status · {settings.facilityName}
                </span>
              </div>
              <h2 className="text-xl font-bold">
                {lotStatus.lotState === 'full'
                  ? 'Parking Full Right Now'
                  : lotStatus.lotState === 'filling_fast'
                    ? `Filling Fast — ${lotStatus.availableBays} Slot${lotStatus.availableBays === 1 ? '' : 's'} Left`
                    : `${lotStatus.availableBays} Parking Slot${lotStatus.availableBays === 1 ? '' : 's'} Available`}
              </h2>
              <p
                className={`text-xs ${
                  lotStatus.lotState === 'full' ? 'text-slate-300' : 'text-slate-500'
                }`}
              >
                {lotStatus.lotState === 'full'
                  ? nextOpeningTimeLabel
                    ? `Next slot expected around ${nextOpeningTimeLabel} based on current stays.`
                    : 'All bays are occupied right now. Turn on alerts to get notified when a bay opens.'
                  : 'Real-time bay availability updated automatically from the gate cameras.'}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void onToggleSlotAlerts()}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer shrink-0 ${
                lotStatus.lotState === 'full'
                  ? slotAlertEnabled
                    ? 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700'
                    : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                  : slotAlertEnabled
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                    : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {slotAlertEnabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
              <span>{slotAlertEnabled ? 'Availability Alerts: On' : 'Notify Me When Open'}</span>
            </button>
          </div>

          {/* Occupancy Progress Bar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className={lotStatus.lotState === 'full' ? 'text-slate-300' : 'text-slate-600'}>
                {lotStatus.occupiedBays} occupied · {lotStatus.availableBays} open of {lotStatus.totalBays} total bays
              </span>
              <span
                className={`tabular-nums font-semibold ${
                  lotStatus.lotState === 'full' ? 'text-white' : 'text-slate-900'
                }`}
              >
                {occupancyPct}% full
              </span>
            </div>
            <div
              className={`h-2.5 w-full rounded-full overflow-hidden ${
                lotStatus.lotState === 'full' ? 'bg-slate-800' : 'bg-slate-100'
              }`}
            >
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  lotStatus.lotState === 'full' ? 'bg-white' : 'bg-emerald-600'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, occupancyPct))}%` }}
              />
            </div>
          </div>

          {/* 3 Clear Availability & Wait-Time Details */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div
              className={`rounded-xl p-3.5 border ${
                lotStatus.lotState === 'full'
                  ? 'bg-slate-800/80 border-slate-700'
                  : 'bg-emerald-50/70 border-emerald-200'
              }`}
            >
              <p
                className={`text-xs font-medium ${
                  lotStatus.lotState === 'full' ? 'text-slate-300' : 'text-emerald-800'
                }`}
              >
                Open Slots Now
              </p>
              <p
                className={`tabular-nums text-lg font-bold mt-0.5 ${
                  lotStatus.lotState === 'full' ? 'text-white' : 'text-emerald-950'
                }`}
              >
                {lotStatus.availableBays} / {lotStatus.totalBays}
              </p>
            </div>

            <div
              className={`rounded-xl p-3.5 border ${
                lotStatus.lotState === 'full'
                  ? 'bg-slate-800/80 border-slate-700'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <p
                className={`text-xs font-medium flex items-center gap-1.5 ${
                  lotStatus.lotState === 'full' ? 'text-slate-300' : 'text-slate-600'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                Time to Park Next
              </p>
              <p
                className={`tabular-nums text-lg font-bold mt-0.5 ${
                  lotStatus.lotState === 'full' ? 'text-emerald-400' : 'text-slate-900'
                }`}
              >
                {formatWaitEstimate(lotStatus.estimatedWaitMinutes)}
              </p>
            </div>

            <div
              className={`rounded-xl p-3.5 border ${
                lotStatus.lotState === 'full'
                  ? 'bg-slate-800/80 border-slate-700'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <p
                className={`text-xs font-medium ${
                  lotStatus.lotState === 'full' ? 'text-slate-300' : 'text-slate-600'
                }`}
              >
                Typical Stay Duration
              </p>
              <p
                className={`tabular-nums text-lg font-bold mt-0.5 ${
                  lotStatus.lotState === 'full' ? 'text-white' : 'text-slate-900'
                }`}
              >
                ~{formatDurationMinutes(lotStatus.avgStayMinutes)}
              </p>
            </div>
          </div>
        </section>

        {/* Clean 4-Card 2-Color Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Hours This Month</p>
            <p className="tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {formatDurationMinutes(currentMonthStatement.totalMinutes)}
            </p>
            <p className="text-xs text-slate-500 mt-1">{currentMonthStatement.completedSessions} visits</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Monthly Bill Due</p>
            <p className="tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {formatInr(currentMonthStatement.unpaidAmountInr)}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {formatInr(settings.hourlyRateInr)}/hr after {settings.gracePeriodMinutes}m free
            </p>
          </div>

          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5">
            <p className="text-xs font-medium text-emerald-800">Active Plan</p>
            <p className="text-xl font-semibold text-emerald-950 mt-1.5">{currentPlanSpec.name}</p>
            <p className="text-xs text-emerald-800 mt-1">
              {currentPlanSpec.monthlyFeeInr === 0 ? '₹0 / month' : `${formatInr(currentPlanSpec.monthlyFeeInr)} / month`}
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">My Vehicles</p>
            <p className="tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">{vehicles.length}</p>
            <button
              type="button"
              onClick={() => onChangeTab('vehicles')}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800 mt-1 cursor-pointer"
            >
              Manage plates →
            </button>
          </div>
        </div>

        {/* Live Parked Status */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200">
            <h2 className="font-display text-base font-bold text-slate-900">Currently Parked</h2>
            <span className="text-xs font-mono font-semibold text-emerald-700">{activeSessions.length} active</span>
          </div>

          {activeSessions.length === 0 ? (
            <div className="py-8 text-center">
              <Car className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-800">No vehicle parked right now</p>
              {vehicles.length === 0 && (
                <button
                  type="button"
                  onClick={() => onChangeTab('vehicles')}
                  className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Your Vehicle
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {activeSessions.map((sess) => {
                const entryDate = toDate(sess.entryTime);
                const elapsedSecs = Math.max(0, Math.floor((nowMs - entryDate.getTime()) / 1000));
                const graceSecs = settings.gracePeriodMinutes * 60;
                const inGrace = elapsedSecs <= graceSecs;
                const liveCalc = calculateSessionCharge(entryDate, new Date(nowMs), settings, user.subscriptionPlan);

                return (
                  <div key={sess.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <p className="font-mono text-lg font-bold text-slate-900">
                        {formatPlateDisplay(sess.plateNumber)}
                      </p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Bay {sess.bayNumber} · Entered {formatTimeShort(sess.entryTime)}
                      </p>
                    </div>

                    <div className="flex items-center gap-6">
                      <div>
                        <p className="text-xs text-slate-500">Time</p>
                        <p className="font-mono tabular-nums text-lg font-bold text-slate-900">
                          {formatLiveClock(elapsedSecs)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-slate-500">Charge</p>
                        <p className="font-mono tabular-nums text-lg font-bold text-emerald-700">
                          {inGrace ? '₹0 Free' : formatInr(liveCalc.billableAmountInr)}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Recent Visits */}
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="font-display text-base font-bold text-slate-900">Recent Visits</h2>
            <button
              type="button"
              onClick={() => onChangeTab('statement')}
              className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
            >
              Full Statement →
            </button>
          </div>

          {sessions.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No parking visits yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                    <th className="py-3 px-6">Date &amp; Time</th>
                    <th className="py-3 px-4">Plate</th>
                    <th className="py-3 px-4 text-right">Duration</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {sessions.slice(0, 6).map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="py-3 px-6 whitespace-nowrap">
                        <p className="font-medium text-slate-900">{formatDateShort(s.billingDate)}</p>
                        <p className="font-mono text-xs text-slate-500 tabular-nums">
                          {formatTimeShort(s.entryTime)} – {s.status === 'active' ? 'Now' : formatTimeShort(s.exitTime)}
                        </p>
                      </td>
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {formatPlateDisplay(s.plateNumber)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {s.status === 'active' ? 'Live' : formatDurationMinutes(s.durationMinutes)}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        {s.status === 'active' ? (
                          <span className="font-semibold text-emerald-700">Parked</span>
                        ) : s.graceApplied ? (
                          <span className="font-semibold text-emerald-700">Free</span>
                        ) : s.paymentStatus === 'paid' ? (
                          <span className="font-semibold text-emerald-700">Paid</span>
                        ) : (
                          <span className="font-medium text-slate-600">Unpaid</span>
                        )}
                      </td>
                      <td className="py-3 px-6 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                        {s.status === 'active' ? '—' : formatInr(s.billableAmountInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  // ===========================================================================
  // TAB 2: MY VEHICLES
  // ===========================================================================
  if (activeTab === 'vehicles') {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
          <h2 className="font-display text-base font-bold text-slate-900 mb-4">Add Vehicle</h2>

          <form onSubmit={handleRegisterVehicle} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Plate Number</label>
              <input
                type="text"
                required
                value={plateInput}
                onChange={(e) => setPlateInput(normalizePlate(e.target.value))}
                placeholder="MH12AB1234"
                maxLength={15}
                className="w-full px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Type</label>
              <select
                value={vehicleType}
                onChange={(e) => setVehicleType(e.target.value as VehicleType)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
              >
                <option value="car">Car</option>
                <option value="suv">SUV</option>
                <option value="bike">Bike</option>
                <option value="ev">EV</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Model</label>
                <input
                  type="text"
                  required
                  value={modelInput}
                  onChange={(e) => setModelInput(e.target.value)}
                  placeholder="Honda City"
                  maxLength={60}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Color</label>
                <input
                  type="text"
                  required
                  value={colorInput}
                  onChange={(e) => setColorInput(e.target.value)}
                  placeholder="White"
                  maxLength={30}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={addingVehicle || plateInput.length < 4}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-xl transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {addingVehicle ? 'Adding...' : 'Save Vehicle'}
            </button>
          </form>
        </section>

        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-slate-900">Saved Vehicles</h2>
            <span className="text-xs font-mono font-semibold text-slate-500">{vehicles.length} total</span>
          </div>

          {vehicles.length === 0 ? (
            <div className="p-10 text-center">
              <Car className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-800">No vehicles added yet</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {vehicles.map((v) => {
                const isCurrentlyParked = activeSessions.some((s) => s.plateNumber === v.plateNumber);
                return (
                  <div key={v.id} className="px-6 py-4 flex items-center justify-between gap-4 hover:bg-slate-50">
                    <div>
                      <p className="font-mono text-base font-bold text-slate-900">
                        {formatPlateDisplay(v.plateNumber)}
                      </p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {v.color} {v.model} · <span className="uppercase">{v.vehicleType}</span>
                        {isCurrentlyParked && <span className="text-emerald-700 font-semibold"> · Parked now</span>}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteVehicle(v)}
                      aria-label={`Remove ${v.plateNumber}`}
                      className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  // ===========================================================================
  // TAB 3: MONTHLY BILL & DAILY CHARGES
  // ===========================================================================
  if (activeTab === 'statement') {
    return (
      <div className="space-y-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-200">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                {formatMonthLabel(selectedMonth)}
              </h2>
              <p className="text-xs text-slate-500">Daily charges and total bill</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-slate-400" />
                <select
                  aria-label="Select month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="px-3 py-2 text-sm font-medium bg-white border border-slate-300 rounded-lg"
                >
                  {monthOptions.map((m) => (
                    <option key={m} value={m}>
                      {formatMonthLabel(m)}
                    </option>
                  ))}
                </select>
              </div>
              {selectedStatement.unpaidAmountInr > 0 ? (
                <button
                  type="button"
                  onClick={handlePayMonth}
                  disabled={checkoutBusy === 'invoice'}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  <CreditCard className="w-4 h-4" />
                  {checkoutBusy === 'invoice' ? 'Opening...' : `Pay ${formatInr(selectedStatement.unpaidAmountInr)}`}
                </button>
              ) : selectedMonthInvoice?.status === 'paid' ? (
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  Paid
                </span>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-semibold text-slate-500">Total Hours</p>
              <p className="font-mono tabular-nums text-xl font-bold text-slate-900 mt-1">
                {formatDurationMinutes(selectedStatement.totalMinutes)}
              </p>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-semibold text-slate-500">Visits</p>
              <p className="font-mono tabular-nums text-xl font-bold text-slate-900 mt-1">
                {selectedStatement.completedSessions}
              </p>
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4">
              <p className="text-xs font-semibold text-emerald-800">Plan Savings</p>
              <p className="font-mono tabular-nums text-xl font-bold text-emerald-900 mt-1">
                -{formatInr(selectedStatement.planDiscountInr)}
              </p>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500">Amount Due</p>
              <p className="tabular-nums text-xl font-semibold text-slate-900 mt-1">
                {formatInr(selectedStatement.unpaidAmountInr)}
              </p>
            </div>
          </div>
        </div>

        {dailyChartData.length > 0 && (
          <section className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
            <h3 className="font-display text-sm font-bold text-slate-900 mb-4">Daily Charges (₹)</h3>
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailyChartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis
                    tick={{ fontSize: 12, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `₹${v}`}
                  />
                  <Tooltip
                    formatter={(val) => [formatInr(Number(val ?? 0)), 'Daily Charge']}
                    contentStyle={{ borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '12px' }}
                  />
                  <Bar dataKey="amount" fill="#059669" radius={[6, 6, 0, 0]} maxBarSize={42} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        )}

        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-slate-200">
            <h3 className="font-display text-base font-bold text-slate-900">Daily Breakdown</h3>
          </div>

          {selectedStatement.dailyGroups.length === 0 ? (
            <div className="p-10 text-center">
              <Receipt className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-800">No visits in {formatMonthLabel(selectedMonth)}</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {selectedStatement.dailyGroups.map((group) => (
                <div key={group.date}>
                  <div className="px-6 py-3 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-900">{group.label}</span>
                    <div className="flex items-center gap-4 font-mono tabular-nums text-slate-700">
                      <span>{formatDurationMinutes(group.totalMinutes)}</span>
                      <span className="font-bold text-emerald-800">{formatInr(group.totalAmountInr)}</span>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {group.sessions.map((s) => (
                          <tr key={s.id} className="hover:bg-slate-50">
                            <td className="py-3 px-6 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {formatPlateDisplay(s.plateNumber)}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                              {formatTimeShort(s.entryTime)} – {s.status === 'active' ? 'Now' : formatTimeShort(s.exitTime)}
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-500 whitespace-nowrap">Bay {s.bayNumber}</td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {s.status === 'active' ? 'Live' : formatDurationMinutes(s.durationMinutes)}
                            </td>
                            <td className="py-3 px-6 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                              {s.status === 'active' ? '—' : s.graceApplied ? '₹0 Free' : formatInr(s.billableAmountInr)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  // ===========================================================================
  // TAB 4: MONTHLY SUBSCRIPTION PLANS
  // ===========================================================================
  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">Monthly Plans</h2>
          <p className="text-xs text-slate-500">Current: {currentPlanSpec.name}</p>
        </div>
        <span className="text-xs font-mono font-semibold uppercase text-emerald-700">
          Stripe · {stripeMode}
        </span>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-stretch">
        {(['payg', 'commuter', 'unlimited'] as SubscriptionPlanId[]).map((planId) => {
          const plan = SUBSCRIPTION_PLANS[planId];
          const isCurrent = user.subscriptionPlan === planId;
          const isFeatured = planId === 'commuter';

          return (
            <div
              key={planId}
              className={`bg-white rounded-2xl p-6 flex flex-col justify-between border shadow-sm ${
                isFeatured ? 'border-emerald-500 ring-2 ring-emerald-500/15' : 'border-slate-200'
              }`}
            >
              <div>
                <p className="text-xs font-semibold text-emerald-700">{plan.audience}</p>
                <h3 className="font-display text-xl font-bold text-slate-900 mt-1">{plan.name}</h3>
                <div className="mt-3 flex items-baseline gap-1">
                  <span className="font-mono tabular-nums text-3xl font-bold text-slate-900">
                    {formatInr(plan.monthlyFeeInr)}
                  </span>
                  <span className="text-xs text-slate-500">/ month</span>
                </div>

                <dl className="mt-5 pt-5 border-t border-slate-100 space-y-3 text-xs">
                  {plan.limits.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-3">
                      <dt className="text-slate-500">{row.label}</dt>
                      <dd className="font-mono font-semibold text-slate-900 text-right">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="mt-6 pt-4 border-t border-slate-100">
                {isCurrent ? (
                  <div className="w-full py-2.5 text-center text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl">
                    Current Plan
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={checkoutBusy !== null}
                    onClick={() => void handleSubscribe(planId)}
                    className={`w-full px-4 py-2.5 text-sm font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50 ${
                      isFeatured
                        ? 'text-white bg-emerald-600 hover:bg-emerald-700'
                        : 'text-slate-900 bg-slate-100 hover:bg-slate-200'
                    }`}
                  >
                    {checkoutBusy === planId
                      ? 'Opening...'
                      : planId === 'payg'
                        ? 'Use Pay-As-You-Go'
                        : `Subscribe · ${formatInr(plan.monthlyFeeInr)}/mo`}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
