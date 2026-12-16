import React, { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Camera,
  Database,
  Download,
  Loader2,
  LogOut,
  Save,
  Search,
  Settings2,
} from 'lucide-react';
import {
  calculateSessionCharge,
  formatDateShort,
  formatDurationMinutes,
  formatInr,
  formatMonthLabel,
  formatPlateDisplay,
  formatTimeShort,
  formatWaitEstimate,
  generateBayList,
  getBillingMonthKey,
  getRecentMonths,
  SUBSCRIPTION_PLANS,
  toDate,
} from '../lib/billing';
import { checkOutVehicle, saveLotSettings, seedDemoLotSessions } from '../lib/parkingService';
import type { LotSettings, LotStatus, ParkingSession, UserProfile } from '../types/parking';
import { DualCameraTerminal } from './DualCameraTerminal';

export type AdminTab = 'gate' | 'lot' | 'revenue' | 'settings';

const AERIAL_LOT_IMAGE = '/src/assets/images/lot_aerial_bays_daylight_1797345887699.jpg';

interface AdminConsoleProps {
  activeTab: AdminTab;
  onChangeTab: (tab: AdminTab) => void;
  adminUser: UserProfile;
  settings: LotSettings;
  lotStatus: LotStatus;
  allSessions: ParkingSession[];
  allUsers: UserProfile[];
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

export function AdminConsole({
  activeTab,
  onChangeTab,
  adminUser,
  settings,
  lotStatus,
  allSessions,
  allUsers,
  onToast,
}: AdminConsoleProps) {
  const [preselectedBay, setPreselectedBay] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'completed'>('all');
  const [selectedMonth, setSelectedMonth] = useState(() => getBillingMonthKey());
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [aerialImgFailed, setAerialImgFailed] = useState(false);

  const [draftSettings, setDraftSettings] = useState<Omit<LotSettings, 'updatedAt'>>({
    facilityName: settings.facilityName,
    totalBays: settings.totalBays,
    gracePeriodMinutes: settings.gracePeriodMinutes,
    hourlyRateInr: settings.hourlyRateInr,
    currency: 'INR',
    frontCameraLabel: settings.frontCameraLabel,
    exitCameraLabel: settings.exitCameraLabel,
  });
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setDraftSettings({
      facilityName: settings.facilityName,
      totalBays: settings.totalBays,
      gracePeriodMinutes: settings.gracePeriodMinutes,
      hourlyRateInr: settings.hourlyRateInr,
      currency: 'INR',
      frontCameraLabel: settings.frontCameraLabel,
      exitCameraLabel: settings.exitCameraLabel,
    });
  }, [
    settings.facilityName,
    settings.totalBays,
    settings.gracePeriodMinutes,
    settings.hourlyRateInr,
    settings.frontCameraLabel,
    settings.exitCameraLabel,
  ]);

  const activeSessions = useMemo(
    () =>
      allSessions
        .filter((s) => s.status === 'active')
        .sort((a, b) => toDate(b.entryTime).getTime() - toDate(a.entryTime).getTime()),
    [allSessions]
  );

  const occupiedByBay = useMemo(() => {
    const map = new Map<string, ParkingSession>();
    for (const s of activeSessions) {
      map.set(s.bayNumber, s);
    }
    return map;
  }, [activeSessions]);

  const bayList = useMemo(() => generateBayList(settings.totalBays), [settings.totalBays]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allSessions
      .filter((s) => (statusFilter === 'all' ? true : s.status === statusFilter))
      .filter((s) => {
        if (!q) return true;
        return (
          s.plateNumber.toLowerCase().includes(q) ||
          s.ownerName.toLowerCase().includes(q) ||
          s.bayNumber.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => toDate(b.entryTime).getTime() - toDate(a.entryTime).getTime());
  }, [allSessions, statusFilter, searchQuery]);

  const monthOptions = useMemo(() => {
    const set = new Set(getRecentMonths(6));
    allSessions.forEach((s) => set.add(s.billingMonth));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [allSessions]);

  const analytics = useMemo(() => {
    const monthSessions = allSessions.filter((s) => s.billingMonth === selectedMonth);
    const completed = monthSessions.filter((s) => s.status === 'completed');

    const usageCollected = completed
      .filter((s) => s.paymentStatus === 'paid')
      .reduce((sum, s) => sum + s.billableAmountInr, 0);

    const usagePending = completed
      .filter((s) => s.paymentStatus === 'unbilled')
      .reduce((sum, s) => sum + s.billableAmountInr, 0);

    const totalMinutes = completed.reduce((sum, s) => sum + s.durationMinutes, 0);
    const graceFreeExits = completed.filter((s) => s.graceApplied).length;

    const subscriptionMrr = allUsers.reduce((sum, u) => {
      if (u.subscriptionStatus !== 'active') return sum;
      return sum + (SUBSCRIPTION_PLANS[u.subscriptionPlan]?.monthlyFeeInr || 0);
    }, 0);

    const paidSubscribersCount = allUsers.filter(
      (u) => u.subscriptionStatus === 'active' && u.subscriptionPlan !== 'payg'
    ).length;

    const byDate = new Map<string, { date: string; label: string; revenue: number; sessions: number }>();
    for (const s of completed) {
      const existing = byDate.get(s.billingDate) || {
        date: s.billingDate,
        label: formatDateShort(s.billingDate),
        revenue: 0,
        sessions: 0,
      };
      existing.revenue += s.billableAmountInr;
      existing.sessions += 1;
      byDate.set(s.billingDate, existing);
    }

    const dailySeries = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));

    return {
      completedCount: completed.length,
      usageCollected,
      usagePending,
      totalUsageBilled: usageCollected + usagePending,
      subscriptionMrr,
      totalProjectedRevenue: usageCollected + usagePending + subscriptionMrr,
      paidSubscribersCount,
      totalMinutes,
      graceFreeExits,
      dailySeries,
    };
  }, [allSessions, allUsers, selectedMonth]);

  const handleQuickCheckOut = async (session: ParkingSession) => {
    setBusySessionId(session.id);
    try {
      const owner = allUsers.find((u) => u.uid === session.ownerUid);
      const res = await checkOutVehicle({
        session,
        exitCameraId: settings.exitCameraLabel,
        settings,
        driverPlan: owner?.subscriptionPlan || 'payg',
      });
      onToast(
        res.graceApplied
          ? `${formatPlateDisplay(session.plateNumber)} exited free`
          : `Exited ${formatPlateDisplay(session.plateNumber)} · ${formatInr(res.billableAmountInr)}`
      );
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Check-out failed', 'error');
    } finally {
      setBusySessionId(null);
    }
  };

  const handleSeedSampleData = async () => {
    setSeeding(true);
    try {
      await seedDemoLotSessions(adminUser, settings);
      onToast('Sample parking sessions added');
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Unable to load sample data', 'error');
    } finally {
      setSeeding(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      'Plate',
      'Type',
      'Driver',
      'Bay',
      'Date',
      'Entry',
      'Exit',
      'Minutes',
      'Charge INR',
      'Status',
    ];
    const rows = filteredSessions.map((s) => [
      s.plateNumber,
      s.vehicleType,
      s.ownerName.replace(/,/g, ' '),
      s.bayNumber,
      s.billingDate,
      toDate(s.entryTime).toISOString(),
      s.exitTime ? toDate(s.exitTime).toISOString() : '',
      String(s.durationMinutes),
      String(s.billableAmountInr),
      s.status,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `parkguard-${getBillingMonthKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await saveLotSettings(draftSettings);
      onToast('Settings saved');
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Failed to save', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  // ===========================================================================
  // TAB 1: GATE SCANNER
  // ===========================================================================
  if (activeTab === 'gate') {
    return (
      <div className="space-y-6">
        <DualCameraTerminal
          settings={settings}
          activeSessions={activeSessions}
          allUsers={allUsers}
          preselectedBay={preselectedBay}
          onClearPreselectedBay={() => setPreselectedBay(null)}
          onToast={onToast}
        />

        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Currently Parked ({activeSessions.length})
            </h3>
            <button
              type="button"
              onClick={() => onChangeTab('lot')}
              className="text-xs font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
            >
              View Bay Map →
            </button>
          </div>
          {activeSessions.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No vehicles inside the lot right now.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                    <th className="py-3 px-6">Plate</th>
                    <th className="py-3 px-4">Bay</th>
                    <th className="py-3 px-4">Entry Camera</th>
                    <th className="py-3 px-4">Driver</th>
                    <th className="py-3 px-4">Time</th>
                    <th className="py-3 px-4 text-right">Est. Fee</th>
                    <th className="py-3 px-6 text-right">Exit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {activeSessions.map((s) => {
                    const owner = allUsers.find((u) => u.uid === s.ownerUid);
                    const est = calculateSessionCharge(
                      toDate(s.entryTime),
                      new Date(),
                      settings,
                      owner?.subscriptionPlan || 'payg'
                    );
                    const isBackupCam = s.entryCameraId.includes('Cam B');
                    return (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="py-3 px-6 font-bold text-slate-900 whitespace-nowrap">
                          {formatPlateDisplay(s.plateNumber)}
                        </td>
                        <td className="py-3 px-4 text-xs font-medium text-slate-700 whitespace-nowrap">{s.bayNumber}</td>
                        <td className="py-3 px-4 text-xs whitespace-nowrap">
                          <span
                            className={`font-medium ${
                              isBackupCam ? 'text-emerald-700' : 'text-slate-600'
                            }`}
                          >
                            {isBackupCam ? 'Front Cam B (Backup)' : 'Front Cam A (Primary)'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{s.ownerName}</td>
                        <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                          {formatDurationMinutes(est.durationMinutes)}
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums font-bold text-slate-900 whitespace-nowrap">
                          {est.graceApplied ? '₹0 Free' : formatInr(est.billableAmountInr)}
                        </td>
                        <td className="py-3 px-6 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={busySessionId === s.id}
                            onClick={() => void handleQuickCheckOut(s)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                          >
                            {busySessionId === s.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <LogOut className="w-3.5 h-3.5" />
                            )}
                            Check Out
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  // ===========================================================================
  // TAB 2: LOT & VEHICLES
  // ===========================================================================
  if (activeTab === 'lot') {
    const occupiedCount = activeSessions.length;
    const occupancyPct = Math.round((occupiedCount / Math.max(1, settings.totalBays)) * 100);

    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 flex flex-col justify-between shadow-sm">
            <div>
              <p className="text-xs font-semibold text-emerald-700">Live Occupancy</p>
              <h2 className="font-display text-2xl font-bold text-slate-900 mt-1">{settings.facilityName}</h2>
              <p className="text-xs text-slate-600 mt-2">
                Driver broadcast:{' '}
                <strong className="text-slate-900">
                  {lotStatus.availableBays} open · {formatWaitEstimate(lotStatus.estimatedWaitMinutes)}
                </strong>
              </p>
            </div>
            <div className="grid grid-cols-3 gap-3 pt-5 mt-5 border-t border-slate-200">
              <div className="bg-emerald-50 rounded-lg p-3">
                <p className="text-xs font-medium text-emerald-800">Parked</p>
                <p className="tabular-nums text-xl font-semibold text-emerald-950 mt-0.5">{occupiedCount}</p>
              </div>
              <div className="bg-slate-50 rounded-lg p-3">
                <p className="text-xs font-medium text-slate-600">Open</p>
                <p className="tabular-nums text-xl font-semibold text-slate-900 mt-0.5">
                  {Math.max(0, settings.totalBays - occupiedCount)}
                </p>
              </div>
              <div className="bg-slate-50 rounded-lg p-3">
                <p className="text-xs font-medium text-slate-600">Full</p>
                <p className="tabular-nums text-xl font-semibold text-slate-900 mt-0.5">{occupancyPct}%</p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 rounded-xl overflow-hidden border border-slate-200 bg-slate-900 relative min-h-[210px]">
            {!aerialImgFailed ? (
              <img
                src={AERIAL_LOT_IMAGE}
                alt="ParkGuard parking lot bays"
                referrerPolicy="no-referrer"
                onError={() => setAerialImgFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center p-6 text-slate-200 text-sm">
                {settings.facilityName}
              </div>
            )}
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-transparent p-5 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-medium text-white">Tap any bay below to Park or Exit</span>
              <button
                type="button"
                onClick={() => onChangeTab('gate')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                Open Scanner
              </button>
            </div>
          </div>
        </div>

        {/* Spacious, Non-Clipping Bay Grid (max 6 cols so full plate fits!) */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h3 className="font-display text-base font-bold text-slate-900">Bay Map</h3>
            <div className="flex items-center gap-4 text-xs font-medium text-slate-600">
              <span>White = Open</span>
              <span className="text-emerald-700 font-semibold">Green = Parked (Click to Exit)</span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
            {bayList.map((bay) => {
              const occ = occupiedByBay.get(bay);
              if (occ) {
                return (
                  <button
                    key={bay}
                    type="button"
                    onClick={() => void handleQuickCheckOut(occ)}
                    disabled={busySessionId === occ.id}
                    className="p-3.5 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-left transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs font-mono font-bold text-emerald-800">
                      <span>{bay}</span>
                      <span>Parked</span>
                    </div>
                    <p className="font-mono text-xs font-bold text-slate-900 mt-1.5 break-all">
                      {occ.plateNumber}
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5 truncate">{occ.ownerName}</p>
                  </button>
                );
              }
              return (
                <button
                  key={bay}
                  type="button"
                  onClick={() => {
                    setPreselectedBay(bay);
                    onChangeTab('gate');
                  }}
                  className="p-3.5 rounded-xl border border-slate-200 bg-white hover:border-emerald-500 hover:bg-emerald-50/40 text-left transition-colors cursor-pointer"
                >
                  <div className="text-xs font-mono font-semibold text-slate-600">{bay}</div>
                  <p className="text-xs text-slate-400 mt-1.5">Open</p>
                </button>
              );
            })}
          </div>
        </section>

        {/* All Vehicle Logs */}
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
              <div className="relative flex-1 sm:flex-initial">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search plate or driver..."
                  className="w-full sm:w-60 pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                />
              </div>

              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(['all', 'active', 'completed'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setStatusFilter(tab)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors capitalize cursor-pointer ${
                      statusFilter === tab ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {allSessions.length === 0 && (
                <button
                  type="button"
                  onClick={() => void handleSeedSampleData()}
                  disabled={seeding}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-900 bg-emerald-100 hover:bg-emerald-200 rounded-lg transition-colors cursor-pointer"
                >
                  {seeding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
                  {seeding ? 'Loading...' : 'Load Sample Data'}
                </button>
              )}
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredSessions.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            </div>
          </div>

          {filteredSessions.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No vehicle records found. Scan a car or click Load Sample Data.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                    <th className="py-3 px-6">Plate</th>
                    <th className="py-3 px-4">Driver</th>
                    <th className="py-3 px-4">Bay</th>
                    <th className="py-3 px-4">Date &amp; Time</th>
                    <th className="py-3 px-4 text-right">Duration</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Charge</th>
                    <th className="py-3 px-6 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredSessions.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="py-3 px-6 font-mono font-bold text-slate-900 whitespace-nowrap">
                        {formatPlateDisplay(s.plateNumber)}
                      </td>
                      <td className="py-3 px-4 text-slate-800 whitespace-nowrap">{s.ownerName}</td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">{s.bayNumber}</td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {formatDateShort(s.billingDate)} · {formatTimeShort(s.entryTime)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {s.status === 'active' ? 'Live' : formatDurationMinutes(s.durationMinutes)}
                      </td>
                      <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                        {s.status === 'active' ? (
                          <span className="text-emerald-700">Parked</span>
                        ) : s.graceApplied ? (
                          <span className="text-emerald-700">Free</span>
                        ) : s.paymentStatus === 'paid' ? (
                          <span className="text-emerald-700">Paid</span>
                        ) : (
                          <span className="text-slate-600">Unbilled</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {s.status === 'active' ? '—' : formatInr(s.billableAmountInr)}
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap">
                        {s.status === 'active' ? (
                          <button
                            type="button"
                            disabled={busySessionId === s.id}
                            onClick={() => void handleQuickCheckOut(s)}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                          >
                            {busySessionId === s.id ? '...' : 'Check Out'}
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">Done</span>
                        )}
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
  // TAB 3: REVENUE & ANALYTICS
  // ===========================================================================
  if (activeTab === 'revenue') {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-display text-lg font-bold text-slate-900">
            Revenue — {formatMonthLabel(selectedMonth)}
          </h2>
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

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5">
            <p className="text-xs font-medium text-emerald-800">Total Revenue</p>
            <p className="tabular-nums text-2xl font-semibold text-emerald-950 mt-1.5">
              {formatInr(analytics.totalProjectedRevenue)}
            </p>
            <p className="text-xs text-emerald-800 mt-1">Usage + Monthly passes</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Unbilled Usage</p>
            <p className="tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {formatInr(analytics.usagePending)}
            </p>
            <p className="text-xs text-slate-500 mt-1">{formatInr(analytics.usageCollected)} collected</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Monthly Passes</p>
            <p className="tabular-nums text-2xl font-semibold text-emerald-700 mt-1.5">
              {formatInr(analytics.subscriptionMrr)}
            </p>
            <p className="text-xs text-slate-500 mt-1">{analytics.paidSubscribersCount} subscribers</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Total Hours</p>
            <p className="tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
              {formatDurationMinutes(analytics.totalMinutes)}
            </p>
            <p className="text-xs text-slate-500 mt-1">{analytics.completedCount} completed exits</p>
          </div>
        </div>

        <section className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
          <h3 className="font-display text-sm font-bold text-slate-900 mb-4">Daily Revenue (₹)</h3>
          {analytics.dailySeries.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">No revenue data for this month yet.</div>
          ) : (
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={analytics.dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="revEmerald" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#059669" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#059669" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis
                    tick={{ fontSize: 12, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `₹${v}`}
                  />
                  <Tooltip
                    formatter={(val) => [formatInr(Number(val ?? 0)), 'Daily Revenue']}
                    contentStyle={{ borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '12px' }}
                  />
                  <Area type="monotone" dataKey="revenue" stroke="#059669" strokeWidth={2.5} fill="url(#revEmerald)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-4 border-b border-slate-200">
            <h3 className="font-display text-base font-bold text-slate-900">Members ({allUsers.length})</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-3 px-6">User</th>
                  <th className="py-3 px-4">Plan</th>
                  <th className="py-3 px-4 text-right">Visits</th>
                  <th className="py-3 px-6 text-right">Usage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {allUsers.map((u) => {
                  const userMonthSessions = allSessions.filter(
                    (s) => s.ownerUid === u.uid && s.billingMonth === selectedMonth && s.status === 'completed'
                  );
                  const userMonthTotal = userMonthSessions.reduce((sum, s) => sum + s.billableAmountInr, 0);
                  const plan = SUBSCRIPTION_PLANS[u.subscriptionPlan] || SUBSCRIPTION_PLANS.payg;
                  return (
                    <tr key={u.uid} className="hover:bg-slate-50">
                      <td className="py-3 px-6">
                        <p className="font-semibold text-slate-900">{u.displayName}</p>
                        <p className="text-xs text-slate-500">{u.email}</p>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <p className="font-medium text-slate-900">{plan.name}</p>
                        <p className="text-xs text-slate-500 font-mono">{formatInr(plan.monthlyFeeInr)}/mo</p>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {userMonthSessions.length}
                      </td>
                      <td className="py-3 px-6 text-right font-mono tabular-nums font-bold text-slate-900">
                        {formatInr(userMonthTotal)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  // ===========================================================================
  // TAB 4: SETTINGS
  // ===========================================================================
  return (
    <div className="max-w-2xl bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm">
      <div className="flex items-center gap-3 pb-5 border-b border-slate-200 mb-6">
        <div className="w-9 h-9 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
          <Settings2 className="w-5 h-5" />
        </div>
        <h2 className="font-display text-lg font-bold text-slate-900">Parking Rate &amp; Camera Settings</h2>
      </div>

      <form onSubmit={handleSaveSettings} className="space-y-5">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1.5">Parking Lot Name</label>
          <input
            type="text"
            required
            maxLength={80}
            value={draftSettings.facilityName}
            onChange={(e) => setDraftSettings((prev) => ({ ...prev, facilityName: e.target.value }))}
            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Free Grace (mins)</label>
            <input
              type="number"
              min={0}
              max={120}
              required
              value={draftSettings.gracePeriodMinutes}
              onChange={(e) =>
                setDraftSettings((prev) => ({ ...prev, gracePeriodMinutes: Number(e.target.value) }))
              }
              className="w-full px-3.5 py-2.5 font-mono tabular-nums text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Hourly Rate (₹)</label>
            <input
              type="number"
              min={1}
              max={10000}
              required
              value={draftSettings.hourlyRateInr}
              onChange={(e) => setDraftSettings((prev) => ({ ...prev, hourlyRateInr: Number(e.target.value) }))}
              className="w-full px-3.5 py-2.5 font-mono tabular-nums text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Total Bays</label>
            <input
              type="number"
              min={1}
              max={500}
              required
              value={draftSettings.totalBays}
              onChange={(e) => setDraftSettings((prev) => ({ ...prev, totalBays: Number(e.target.value) }))}
              className="w-full px-3.5 py-2.5 font-mono tabular-nums text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Entry Camera Name</label>
            <input
              type="text"
              required
              maxLength={60}
              value={draftSettings.frontCameraLabel}
              onChange={(e) => setDraftSettings((prev) => ({ ...prev, frontCameraLabel: e.target.value }))}
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Exit Camera Name</label>
            <input
              type="text"
              required
              maxLength={60}
              value={draftSettings.exitCameraLabel}
              onChange={(e) => setDraftSettings((prev) => ({ ...prev, exitCameraLabel: e.target.value }))}
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={savingSettings}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
        >
          {savingSettings ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {savingSettings ? 'Saving...' : 'Save Settings'}
        </button>
      </form>
    </div>
  );
}
