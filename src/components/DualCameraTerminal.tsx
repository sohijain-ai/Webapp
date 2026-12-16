import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Keyboard,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Upload,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  calculateSessionCharge,
  formatDurationMinutes,
  formatInr,
  formatPlateDisplay,
  formatTimeShort,
  generateBayList,
  normalizePlate,
  toDate,
} from '../lib/billing';
import { checkInVehicle, checkOutVehicle, lookupVehicleByPlate } from '../lib/parkingService';
import type {
  LotSettings,
  ParkingSession,
  PlateScanResult,
  SubscriptionPlanId,
  UserProfile,
  Vehicle,
  VehicleType,
} from '../types/parking';

type CaptureMode = 'webcam' | 'upload' | 'manual';
type FrontCameraSlot = 'primary' | 'backup';
type CameraSignalStatus = 'online' | 'signal_lost';

interface FrontCameraConfig {
  status: CameraSignalStatus;
  deviceId: string;
}

interface DualCameraTerminalProps {
  settings: LotSettings;
  activeSessions: ParkingSession[];
  allUsers: UserProfile[];
  preselectedBay?: string | null;
  onClearPreselectedBay?: () => void;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

interface CameraPanelState {
  mode: CaptureMode;
  streamActive: boolean;
  cameraError: string | null;
  uploadedPreview: string | null;
  scanning: boolean;
  scanError: string | null;
  scanResult: PlateScanResult | null;
  plateInput: string;
  vehicleType: VehicleType;
  driverNameInput: string;
  matchedVehicle: Vehicle | null;
  selectedBay: string;
  submitting: boolean;
}

export function DualCameraTerminal({
  settings,
  activeSessions,
  allUsers,
  preselectedBay,
  onClearPreselectedBay,
  onToast,
}: DualCameraTerminalProps) {
  const occupiedBays = useMemo(() => new Set(activeSessions.map((s) => s.bayNumber)), [activeSessions]);
  const allBays = useMemo(() => generateBayList(settings.totalBays), [settings.totalBays]);
  const availableBays = useMemo(() => allBays.filter((b) => !occupiedBays.has(b)), [allBays, occupiedBays]);

  // Dual Front Entry Camera Redundancy (Primary Cam A + Backup Cam B)
  const [activeFrontCam, setActiveFrontCam] = useState<FrontCameraSlot>('primary');
  const [autoFailover, setAutoFailover] = useState(true);
  const [failoverNotice, setFailoverNotice] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [frontCameras, setFrontCameras] = useState<Record<FrontCameraSlot, FrontCameraConfig>>({
    primary: { status: 'online', deviceId: '' },
    backup: { status: 'online', deviceId: '' },
  });

  const [entryState, setEntryState] = useState<CameraPanelState>({
    mode: 'manual',
    streamActive: false,
    cameraError: null,
    uploadedPreview: null,
    scanning: false,
    scanError: null,
    scanResult: null,
    plateInput: '',
    vehicleType: 'car',
    driverNameInput: '',
    matchedVehicle: null,
    selectedBay: preselectedBay || availableBays[0] || 'A-01',
    submitting: false,
  });

  const [exitState, setExitState] = useState<CameraPanelState>({
    mode: 'manual',
    streamActive: false,
    cameraError: null,
    uploadedPreview: null,
    scanning: false,
    scanError: null,
    scanResult: null,
    plateInput: '',
    vehicleType: 'car',
    driverNameInput: '',
    matchedVehicle: null,
    selectedBay: '',
    submitting: false,
  });

  const [lastReceipt, setLastReceipt] = useState<{
    plateNumber: string;
    bayNumber: string;
    durationMinutes: number;
    billableAmountInr: number;
    graceApplied: boolean;
    planDiscountInr: number;
    ownerName: string;
  } | null>(null);

  const [nowTick, setNowTick] = useState(() => Date.now());

  const entryVideoRef = useRef<HTMLVideoElement | null>(null);
  const exitVideoRef = useRef<HTMLVideoElement | null>(null);
  const entryStreamRef = useRef<MediaStream | null>(null);
  const exitStreamRef = useRef<MediaStream | null>(null);

  const frontCamerasRef = useRef(frontCameras);
  frontCamerasRef.current = frontCameras;
  const activeFrontCamRef = useRef(activeFrontCam);
  activeFrontCamRef.current = activeFrontCam;
  const autoFailoverRef = useRef(autoFailover);
  autoFailoverRef.current = autoFailover;

  const frontCamLabels = useMemo(() => {
    const base = settings.frontCameraLabel.trim() || 'CAM-01 · Front Entry';
    const shortBase = base.slice(0, 31);
    return {
      primary: {
        shortTitle: 'Front Cam A',
        roleTag: 'Primary',
        cameraId: `${shortBase} (Cam A)`,
      },
      backup: {
        shortTitle: 'Front Cam B',
        roleTag: 'Backup',
        cameraId: `${shortBase} (Cam B)`,
      },
    };
  }, [settings.frontCameraLabel]);

  const onlineFrontCamCount =
    (frontCameras.primary.status === 'online' ? 1 : 0) + (frontCameras.backup.status === 'online' ? 1 : 0);

  const refreshVideoDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cameras = devices.filter((d) => d.kind === 'videoinput');
      setVideoDevices(cameras);
      if (cameras.length >= 2) {
        setFrontCameras((prev) => ({
          primary: { ...prev.primary, deviceId: prev.primary.deviceId || cameras[0].deviceId },
          backup: { ...prev.backup, deviceId: prev.backup.deviceId || cameras[1].deviceId },
        }));
      }
    } catch {
      // non-blocking
    }
  }, []);

  useEffect(() => {
    void refreshVideoDevices();
  }, [refreshVideoDevices]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (preselectedBay && !occupiedBays.has(preselectedBay)) {
      setEntryState((prev) => ({ ...prev, selectedBay: preselectedBay }));
      return;
    }
    if (!entryState.selectedBay || occupiedBays.has(entryState.selectedBay)) {
      setEntryState((prev) => ({ ...prev, selectedBay: availableBays[0] || '' }));
    }
  }, [preselectedBay, availableBays, occupiedBays, entryState.selectedBay]);

  useEffect(() => {
    return () => {
      entryStreamRef.current?.getTracks().forEach((t) => t.stop());
      exitStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const stopWebcam = useCallback((role: 'entry' | 'exit') => {
    const streamRef = role === 'entry' ? entryStreamRef : exitStreamRef;
    const videoRef = role === 'entry' ? entryVideoRef : exitVideoRef;
    streamRef.current?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    const setter = role === 'entry' ? setEntryState : setExitState;
    setter((prev) => ({ ...prev, streamActive: false, cameraError: null }));
  }, []);

  const startWebcam = useCallback(
    async (role: 'entry' | 'exit', slotOverride?: FrontCameraSlot, isFailoverAttempt = false) => {
      const setter = role === 'entry' ? setEntryState : setExitState;
      const streamRef = role === 'entry' ? entryStreamRef : exitStreamRef;
      const videoRef = role === 'entry' ? entryVideoRef : exitVideoRef;

      let targetSlot: FrontCameraSlot = slotOverride ?? activeFrontCamRef.current;

      if (role === 'entry') {
        const currentStatus = frontCamerasRef.current[targetSlot].status;
        if (currentStatus === 'signal_lost') {
          const fallbackSlot: FrontCameraSlot = targetSlot === 'primary' ? 'backup' : 'primary';
          if (autoFailoverRef.current && frontCamerasRef.current[fallbackSlot].status === 'online') {
            targetSlot = fallbackSlot;
            setActiveFrontCam(fallbackSlot);
          } else {
            setter((prev) => ({
              ...prev,
              streamActive: false,
              cameraError: 'Selected front camera has lost signal. Restore it or switch to the backup camera.',
            }));
            return;
          }
        }
      }

      stopWebcam(role);
      setter((prev) => ({ ...prev, cameraError: null }));

      if (!navigator.mediaDevices?.getUserMedia) {
        setter((prev) => ({
          ...prev,
          cameraError: 'Camera unavailable here. Use Photo or Manual mode.',
        }));
        return;
      }

      const preferredDeviceId = role === 'entry' ? frontCamerasRef.current[targetSlot].deviceId : '';
      const videoConstraints: MediaTrackConstraints = preferredDeviceId
        ? { deviceId: { exact: preferredDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setter((prev) => ({ ...prev, streamActive: true, cameraError: null }));
        void refreshVideoDevices();

        if (role === 'entry') {
          const videoTrack = stream.getVideoTracks()[0];
          if (videoTrack) {
            const boundSlot = targetSlot;
            videoTrack.onended = () => {
              triggerFrontCameraFault(boundSlot, true);
            };
          }
        }
      } catch {
        if (role === 'entry' && !isFailoverAttempt) {
          const fallbackSlot: FrontCameraSlot = targetSlot === 'primary' ? 'backup' : 'primary';
          const canFailover =
            autoFailoverRef.current &&
            frontCamerasRef.current[fallbackSlot].status === 'online' &&
            frontCamerasRef.current[fallbackSlot].deviceId !== preferredDeviceId;

          if (canFailover) {
            setFrontCameras((prev) => ({
              ...prev,
              [targetSlot]: { ...prev[targetSlot], status: 'signal_lost' },
            }));
            setActiveFrontCam(fallbackSlot);
            const fromName = targetSlot === 'primary' ? 'Front Cam A (Primary)' : 'Front Cam B (Backup)';
            const toName = fallbackSlot === 'primary' ? 'Front Cam A (Primary)' : 'Front Cam B (Backup)';
            setFailoverNotice(`${fromName} lost signal. Automatically switched to ${toName}.`);
            onToast(`${fromName} failed — switched to ${toName}`);
            await startWebcam('entry', fallbackSlot, true);
            return;
          }
        }

        setter((prev) => ({
          ...prev,
          streamActive: false,
          cameraError: 'Camera permission blocked or unavailable. Use Photo or Manual mode instead.',
        }));
      }
    },
    [onToast, refreshVideoDevices, stopWebcam]
  );

  const triggerFrontCameraFault = useCallback(
    (slot: FrontCameraSlot, wasStreaming = false) => {
      const otherSlot: FrontCameraSlot = slot === 'primary' ? 'backup' : 'primary';
      const otherHealthy = frontCamerasRef.current[otherSlot].status === 'online';
      const failedName = slot === 'primary' ? 'Front Cam A (Primary)' : 'Front Cam B (Backup)';
      const backupName = otherSlot === 'primary' ? 'Front Cam A (Primary)' : 'Front Cam B (Backup)';

      setFrontCameras((prev) => ({
        ...prev,
        [slot]: { ...prev[slot], status: 'signal_lost' },
      }));

      if (activeFrontCamRef.current === slot) {
        stopWebcam('entry');

        if (autoFailoverRef.current && otherHealthy) {
          setActiveFrontCam(otherSlot);
          setFailoverNotice(`${failedName} lost signal. Automatically switched to ${backupName}.`);
          onToast(`${failedName} lost signal — switched to ${backupName}`);
          if (wasStreaming) {
            void startWebcam('entry', otherSlot, true);
          }
        } else if (!otherHealthy) {
          setEntryState((prev) => ({ ...prev, mode: prev.mode === 'webcam' ? 'manual' : prev.mode }));
          setFailoverNotice('Both front cameras are offline. Switched to Manual / Photo mode so entry stays open.');
          onToast('Both front cameras offline — Manual/Photo ready', 'error');
        } else {
          setFailoverNotice(`${failedName} lost signal. Auto-failover is off — tap ${backupName} to switch.`);
          onToast(`${failedName} lost signal`, 'error');
        }
      } else {
        onToast(`${failedName} marked offline. ${backupName} remains active.`);
      }
    },
    [onToast, startWebcam, stopWebcam]
  );

  const restoreFrontCamera = (slot: FrontCameraSlot) => {
    const camName = slot === 'primary' ? 'Front Cam A (Primary)' : 'Front Cam B (Backup)';
    setFrontCameras((prev) => {
      const next = {
        ...prev,
        [slot]: { ...prev[slot], status: 'online' as CameraSignalStatus },
      };
      if (next.primary.status === 'online' && next.backup.status === 'online') {
        setFailoverNotice(null);
      }
      return next;
    });
    onToast(`${camName} signal restored`);
  };

  const handleSelectFrontCamera = (slot: FrontCameraSlot) => {
    if (frontCameras[slot].status === 'signal_lost') {
      onToast('Restore this camera signal first before selecting it.', 'error');
      return;
    }
    if (slot === activeFrontCam) return;
    const wasStreaming = entryState.streamActive;
    setActiveFrontCam(slot);
    if (wasStreaming) {
      void startWebcam('entry', slot);
    }
  };

  const handleModeChange = (role: 'entry' | 'exit', nextMode: CaptureMode) => {
    const setter = role === 'entry' ? setEntryState : setExitState;
    if (nextMode !== 'webcam') {
      stopWebcam(role);
    }
    setter((prev) => ({ ...prev, mode: nextMode, scanError: null }));
  };

  const runAiPlateScan = async (role: 'entry' | 'exit', imageBase64: string, mimeType: string) => {
    const setter = role === 'entry' ? setEntryState : setExitState;
    setter((prev) => ({ ...prev, scanning: true, scanError: null }));

    try {
      const res = await fetch('/api/scan-plate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64, mimeType, cameraRole: role }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Scan failed');
      }

      const result = data as PlateScanResult;
      let matchedVehicle: Vehicle | null = null;
      if (result.detected && result.plateNumber) {
        matchedVehicle = await lookupVehicleByPlate(result.plateNumber);
      }

      setter((prev) => ({
        ...prev,
        scanning: false,
        scanResult: result,
        scanError: result.detected ? null : 'Plate not clear. Try again or type it below.',
        plateInput: result.detected ? result.plateNumber : prev.plateInput,
        vehicleType: result.detected ? result.vehicleType : prev.vehicleType,
        matchedVehicle,
        driverNameInput: matchedVehicle?.ownerName || prev.driverNameInput,
      }));

      if (result.detected) {
        onToast(`Plate read: ${formatPlateDisplay(result.plateNumber)}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Scan failed';
      setter((prev) => ({ ...prev, scanning: false, scanError: msg }));
    }
  };

  const captureFromWebcam = async (role: 'entry' | 'exit') => {
    const videoRef = role === 'entry' ? entryVideoRef : exitVideoRef;
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) {
      onToast('Start the camera first.', 'error');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.min(video.videoWidth, 1280);
    canvas.height = Math.round((video.videoHeight / video.videoWidth) * canvas.width);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    await runAiPlateScan(role, dataUrl, 'image/jpeg');
  };

  const handlePhotoUpload = (role: 'entry' | 'exit', event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      onToast('Use JPEG, PNG, or WebP photo.', 'error');
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      onToast('Photo must be under 6 MB.', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const setter = role === 'entry' ? setEntryState : setExitState;
      setter((prev) => ({ ...prev, uploadedPreview: dataUrl }));
      await runAiPlateScan(role, dataUrl, file.type);
    };
    reader.readAsDataURL(file);
  };

  const handleEntryPlateLookup = async (rawPlate: string) => {
    const clean = normalizePlate(rawPlate);
    setEntryState((prev) => ({ ...prev, plateInput: clean, matchedVehicle: null }));
    if (clean.length >= 6) {
      try {
        const match = await lookupVehicleByPlate(clean);
        if (match) {
          setEntryState((prev) =>
            prev.plateInput === clean
              ? {
                  ...prev,
                  matchedVehicle: match,
                  vehicleType: match.vehicleType,
                  driverNameInput: match.ownerName,
                }
              : prev
          );
        }
      } catch {
        // non-blocking
      }
    }
  };

  const matchedExitSession = useMemo(() => {
    const clean = normalizePlate(exitState.plateInput);
    if (!clean) return null;
    return activeSessions.find((s) => s.plateNumber === clean) || null;
  }, [exitState.plateInput, activeSessions]);

  const exitDriverPlan: SubscriptionPlanId = useMemo(() => {
    if (!matchedExitSession || matchedExitSession.ownerUid === 'unregistered') return 'payg';
    const u = allUsers.find((usr) => usr.uid === matchedExitSession.ownerUid);
    return u?.subscriptionPlan || 'payg';
  }, [matchedExitSession, allUsers]);

  const exitPreviewBilling = useMemo(() => {
    if (!matchedExitSession) return null;
    return calculateSessionCharge(
      toDate(matchedExitSession.entryTime),
      new Date(nowTick),
      settings,
      exitDriverPlan
    );
  }, [matchedExitSession, nowTick, settings, exitDriverPlan]);

  const handleConfirmEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPlate = normalizePlate(entryState.plateInput);
    if (cleanPlate.length < 4) {
      onToast('Enter a valid plate number.', 'error');
      return;
    }

    const alreadyParked = activeSessions.find((s) => s.plateNumber === cleanPlate);
    if (alreadyParked) {
      onToast(`${formatPlateDisplay(cleanPlate)} is already in Bay ${alreadyParked.bayNumber}.`, 'error');
      return;
    }

    const chosenBay = entryState.selectedBay || availableBays[0];
    if (!chosenBay) {
      onToast('No open bays left.', 'error');
      return;
    }

    setEntryState((prev) => ({ ...prev, submitting: true }));
    try {
      const matched = entryState.matchedVehicle || (await lookupVehicleByPlate(cleanPlate));
      await checkInVehicle({
        plateNumber: cleanPlate,
        vehicleType: entryState.vehicleType,
        bayNumber: chosenBay,
        entryCameraId: frontCamLabels[activeFrontCam].cameraId,
        matchedVehicle: matched,
        fallbackOwnerName: entryState.driverNameInput.trim() || 'Walk-in Driver',
        scanConfidence: entryState.scanResult?.confidence,
        notes: entryState.scanResult?.notes,
      });

      onToast(
        `Parked ${formatPlateDisplay(cleanPlate)} in Bay ${chosenBay} via ${frontCamLabels[activeFrontCam].shortTitle}`
      );
      onClearPreselectedBay?.();
      setEntryState((prev) => ({
        ...prev,
        plateInput: '',
        driverNameInput: '',
        matchedVehicle: null,
        scanResult: null,
        uploadedPreview: null,
        submitting: false,
      }));
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Check-in failed', 'error');
      setEntryState((prev) => ({ ...prev, submitting: false }));
    }
  };

  const handleConfirmExit = async () => {
    if (!matchedExitSession) {
      onToast('No parked vehicle matches this plate.', 'error');
      return;
    }

    setExitState((prev) => ({ ...prev, submitting: true }));
    try {
      const result = await checkOutVehicle({
        session: matchedExitSession,
        exitCameraId: settings.exitCameraLabel,
        settings,
        driverPlan: exitDriverPlan,
      });

      setLastReceipt({
        plateNumber: matchedExitSession.plateNumber,
        bayNumber: matchedExitSession.bayNumber,
        ownerName: matchedExitSession.ownerName,
        ...result,
      });

      onToast(
        result.graceApplied
          ? `${formatPlateDisplay(matchedExitSession.plateNumber)} exited free`
          : `Exited ${formatPlateDisplay(matchedExitSession.plateNumber)} · ${formatInr(result.billableAmountInr)}`
      );

      setExitState((prev) => ({
        ...prev,
        plateInput: '',
        scanResult: null,
        uploadedPreview: null,
        submitting: false,
      }));
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Check-out failed', 'error');
      setExitState((prev) => ({ ...prev, submitting: false }));
    }
  };

  const renderCaptureZone = (
    role: 'entry' | 'exit',
    state: CameraPanelState,
    videoRef: React.RefObject<HTMLVideoElement | null>
  ) => (
    <div className="space-y-4">
      {/* Compact, non-clipping 3-option mode bar */}
      <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
        {(
          [
            { id: 'webcam', label: 'Webcam', icon: Camera },
            { id: 'upload', label: 'Photo', icon: Upload },
            { id: 'manual', label: 'Manual', icon: Keyboard },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = state.mode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleModeChange(role, tab.id)}
              className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {state.mode === 'webcam' && (
        <div className="space-y-3">
          <div className="relative aspect-video bg-slate-900 rounded-xl overflow-hidden border border-slate-200 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${state.streamActive ? 'block' : 'hidden'}`}
            />
            {state.streamActive ? (
              <>
                <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-1.5 bg-slate-950/80 text-white text-[11px] font-medium px-2.5 py-1 rounded-md">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>
                    {role === 'entry'
                      ? `${frontCamLabels[activeFrontCam].shortTitle} (${frontCamLabels[activeFrontCam].roleTag})`
                      : 'Exit Camera Live'}
                  </span>
                </div>
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
                  <div className="w-4/5 h-20 border-2 border-emerald-400 rounded-lg flex items-end justify-center pb-1.5">
                    <span className="text-[11px] font-mono text-white bg-slate-950/75 px-2 py-0.5 rounded">
                      Center plate here
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <div className="text-center p-5">
                <Camera className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                <p className="text-sm font-semibold text-white">
                  {role === 'entry'
                    ? `${frontCamLabels[activeFrontCam].shortTitle} Ready`
                    : 'Live Camera Off'}
                </p>
              </div>
            )}
          </div>

          {state.cameraError && (
            <p className="text-xs text-slate-700 bg-slate-100 border border-slate-200 rounded-lg p-3">
              {state.cameraError}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {!state.streamActive ? (
              <button
                type="button"
                onClick={() => void startWebcam(role)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                {role === 'entry' ? `Start ${frontCamLabels[activeFrontCam].shortTitle}` : 'Start Camera'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => captureFromWebcam(role)}
                  disabled={state.scanning}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {state.scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanLine className="w-3.5 h-3.5" />}
                  {state.scanning ? 'Scanning...' : 'Scan Plate'}
                </button>
                <button
                  type="button"
                  onClick={() => stopWebcam(role)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                >
                  <CameraOff className="w-3.5 h-3.5" />
                  Stop
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {state.mode === 'upload' && (
        <label className="block border-2 border-dashed border-slate-300 hover:border-emerald-500 rounded-xl p-5 text-center cursor-pointer transition-colors bg-slate-50">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => handlePhotoUpload(role, e)}
            className="sr-only"
          />
          {state.uploadedPreview ? (
            <div className="space-y-2">
              <img
                src={state.uploadedPreview}
                alt="Uploaded vehicle photo"
                className="max-h-36 mx-auto rounded-lg object-contain border border-slate-200"
              />
              <span className="block text-xs font-semibold text-emerald-700">
                {state.scanning ? 'Reading plate...' : 'Tap to upload another photo'}
              </span>
            </div>
          ) : (
            <div className="py-2">
              <Upload className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-800">Upload Car Photo</p>
              <p className="text-xs text-slate-500 mt-0.5">AI reads the number plate automatically</p>
            </div>
          )}
        </label>
      )}

      {state.scanError && (
        <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-3">{state.scanError}</div>
      )}

      {state.scanResult?.detected && (
        <div className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <span>
            Detected: <strong className="font-mono">{formatPlateDisplay(state.scanResult.plateNumber)}</strong>
          </span>
          <span className="font-mono tabular-nums font-semibold text-emerald-700">
            {state.scanResult.confidence}% match
          </span>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Quick Compact Status Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-emerald-800">Free Window</span>
          <span className="tabular-nums text-sm font-bold text-emerald-950">
            First {settings.gracePeriodMinutes} mins
          </span>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600">Standard Rate</span>
          <span className="tabular-nums text-sm font-bold text-slate-900">
            {formatInr(settings.hourlyRateInr)} / hr
          </span>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600">Open Bays</span>
          <span className="tabular-nums text-sm font-bold text-emerald-700">
            {availableBays.length} / {settings.totalBays}
          </span>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600">Front Cameras</span>
          <span
            className={`tabular-nums text-sm font-bold ${
              onlineFrontCamCount === 2
                ? 'text-emerald-700'
                : onlineFrontCamCount === 1
                  ? 'text-slate-900'
                  : 'text-slate-500'
            }`}
          >
            {onlineFrontCamCount === 2
              ? '2 / 2 Online'
              : onlineFrontCamCount === 1
                ? '1 / 2 Backup'
                : '0 / 2 Offline'}
          </span>
        </div>
      </div>

      {/* Multi-Camera Split Workstation (2 Redundant Front Entry Cameras + 1 Exit Camera) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        {/* FRONT ENTRY GATE: DUAL FAILOVER CAMERAS (Cam A Primary + Cam B Backup) */}
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-6 py-4 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-bold text-emerald-950">1. Vehicle Entry Gate (2 Cameras)</h2>
              <p className="text-xs text-emerald-800 truncate">
                Active: {frontCamLabels[activeFrontCam].cameraId}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setAutoFailover((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                  autoFailover
                    ? 'bg-white border-emerald-300 text-emerald-800'
                    : 'bg-slate-100 border-slate-300 text-slate-600'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Auto-Switch: {autoFailover ? 'On' : 'Off'}</span>
              </button>
              <div className="w-9 h-9 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <LogIn className="w-4 h-4" />
              </div>
            </div>
          </div>

          <div className="p-6 space-y-5">
            {/* Dual Front Entry Camera Redundancy Switcher */}
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(['primary', 'backup'] as const).map((slot) => {
                  const cam = frontCameras[slot];
                  const meta = frontCamLabels[slot];
                  const isActive = activeFrontCam === slot && cam.status === 'online';
                  const isLost = cam.status === 'signal_lost';

                  return (
                    <div
                      key={slot}
                      onClick={() => handleSelectFrontCamera(slot)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectFrontCamera(slot);
                        }
                      }}
                      className={`rounded-xl border p-3.5 transition-colors cursor-pointer space-y-2.5 ${
                        isActive
                          ? 'border-emerald-500 bg-emerald-50/70'
                          : isLost
                            ? 'border-slate-300 bg-slate-100/80'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 truncate">
                            {meta.shortTitle} · {meta.roleTag}
                          </p>
                          <div className="flex items-center gap-1.5 mt-1">
                            {isLost ? (
                              <WifiOff className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            ) : (
                              <Wifi
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  isActive ? 'text-emerald-600' : 'text-slate-400'
                                }`}
                              />
                            )}
                            <span
                              className={`text-xs font-medium ${
                                isActive
                                  ? 'text-emerald-700'
                                  : isLost
                                    ? 'text-slate-600'
                                    : 'text-slate-500'
                              }`}
                            >
                              {isActive ? 'Active Feed' : isLost ? 'Signal Lost' : 'Standby Ready'}
                            </span>
                          </div>
                        </div>

                        {isLost ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              restoreFrontCamera(slot);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md transition-colors shrink-0 cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Restore
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerFrontCameraFault(slot, entryState.streamActive);
                            }}
                            className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 hover:border-slate-300 rounded-md transition-colors shrink-0 cursor-pointer"
                          >
                            Test Fault
                          </button>
                        )}
                      </div>

                      {videoDevices.length > 1 && (
                        <select
                          aria-label={`${meta.shortTitle} device`}
                          value={cam.deviceId}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setFrontCameras((prev) => ({
                              ...prev,
                              [slot]: { ...prev[slot], deviceId: nextId },
                            }));
                            if (activeFrontCam === slot && entryState.streamActive) {
                              window.setTimeout(() => void startWebcam('entry', slot), 0);
                            }
                          }}
                          className="w-full px-2.5 py-1.5 text-[11px] bg-white border border-slate-200 rounded-lg text-slate-700 truncate"
                        >
                          <option value="">Default Camera</option>
                          {videoDevices.map((dev, idx) => (
                            <option key={dev.deviceId || idx} value={dev.deviceId}>
                              {dev.label || `Camera ${idx + 1}`}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>

              {failoverNotice && (
                <div className="rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs text-slate-800">
                  <div className="flex items-center gap-2 min-w-0">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{failoverNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFailoverNotice(null)}
                    className="text-slate-500 hover:text-slate-900 font-semibold shrink-0 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </div>

            {renderCaptureZone('entry', entryState, entryVideoRef)}

            <form onSubmit={handleConfirmEntry} className="space-y-4 pt-3 border-t border-slate-100">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Plate Number</label>
                  <input
                    type="text"
                    value={entryState.plateInput}
                    onChange={(e) => void handleEntryPlateLookup(e.target.value)}
                    placeholder="MH12AB1234"
                    maxLength={15}
                    className="w-full px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Parking Bay</label>
                  <select
                    value={entryState.selectedBay}
                    onChange={(e) => setEntryState((prev) => ({ ...prev, selectedBay: e.target.value }))}
                    className="w-full px-3 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                  >
                    {availableBays.length === 0 ? (
                      <option value="">Lot Full</option>
                    ) : (
                      availableBays.map((bay) => (
                        <option key={bay} value={bay}>
                          Bay {bay}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Type</label>
                  <select
                    value={entryState.vehicleType}
                    onChange={(e) =>
                      setEntryState((prev) => ({ ...prev, vehicleType: e.target.value as VehicleType }))
                    }
                    className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                  >
                    <option value="car">Car</option>
                    <option value="suv">SUV</option>
                    <option value="bike">Bike</option>
                    <option value="ev">EV</option>
                  </select>
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Driver (Optional)</label>
                  <input
                    type="text"
                    value={entryState.driverNameInput}
                    onChange={(e) => setEntryState((prev) => ({ ...prev, driverNameInput: e.target.value }))}
                    placeholder="Walk-in Driver"
                    maxLength={80}
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                  />
                </div>
              </div>

              {entryState.matchedVehicle && (
                <div className="flex items-center gap-2 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2.5">
                  <UserCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    Matched driver: <strong>{entryState.matchedVehicle.ownerName}</strong>
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={entryState.submitting || !entryState.plateInput || availableBays.length === 0}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-xl transition-colors cursor-pointer"
              >
                {entryState.submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
                {entryState.submitting ? 'Starting...' : 'Park Vehicle & Start Timer'}
              </button>
            </form>
          </div>
        </section>

        {/* CAMERA 2: NEARBY EXIT GATE (Slate Neutral Header) */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900">2. Vehicle Exit Gate</h2>
              <p className="text-xs text-slate-600">{settings.exitCameraLabel}</p>
            </div>
            <div className="w-9 h-9 rounded-lg bg-slate-800 text-white flex items-center justify-center shrink-0">
              <LogOut className="w-4 h-4" />
            </div>
          </div>

          <div className="p-6 space-y-5">
            {renderCaptureZone('exit', exitState, exitVideoRef)}

            <div className="space-y-4 pt-3 border-t border-slate-100">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Exiting Plate Number</label>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    value={exitState.plateInput}
                    onChange={(e) =>
                      setExitState((prev) => ({ ...prev, plateInput: normalizePlate(e.target.value) }))
                    }
                    placeholder="Type or pick parked plate"
                    maxLength={15}
                    className="flex-1 min-w-0 px-3.5 py-2.5 text-sm uppercase tracking-wider bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/25 focus:border-emerald-600"
                  />
                  {activeSessions.length > 0 && (
                    <select
                      aria-label="Pick parked vehicle"
                      value={matchedExitSession?.plateNumber || ''}
                      onChange={(e) => setExitState((prev) => ({ ...prev, plateInput: e.target.value }))}
                      className="sm:w-44 px-3 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-800"
                    >
                      <option value="">Parked ({activeSessions.length})</option>
                      {activeSessions.map((s) => (
                        <option key={s.id} value={s.plateNumber}>
                          {s.plateNumber} ({s.bayNumber})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {matchedExitSession && exitPreviewBilling ? (
                <div className="border border-slate-200 rounded-xl p-4 bg-slate-50 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-base font-semibold text-slate-900">
                        {formatPlateDisplay(matchedExitSession.plateNumber)}
                      </p>
                      <p className="text-xs text-slate-600">
                        Bay {matchedExitSession.bayNumber} · {matchedExitSession.ownerName}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-slate-500">Total Charge</p>
                      <p className="tabular-nums text-2xl font-semibold text-slate-900">
                        {formatInr(exitPreviewBilling.billableAmountInr)}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-3 border-t border-slate-200 text-xs">
                    <div>
                      <p className="text-slate-500">Entry Time</p>
                      <p className="font-semibold text-slate-900 mt-0.5">
                        {formatTimeShort(matchedExitSession.entryTime)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Duration</p>
                      <p className="tabular-nums font-semibold text-slate-900 mt-0.5">
                        {formatDurationMinutes(exitPreviewBilling.durationMinutes)}
                      </p>
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <p className="text-slate-500">Rule Applied</p>
                      <p className="font-semibold text-emerald-700 mt-0.5">
                        {exitPreviewBilling.graceApplied
                          ? `Free (≤${settings.gracePeriodMinutes}m)`
                          : exitDriverPlan === 'unlimited'
                            ? 'Unlimited Pass'
                            : `${formatInr(settings.hourlyRateInr)}/hr`}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleConfirmExit}
                    disabled={exitState.submitting}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                  >
                    {exitState.submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
                    {exitState.submitting
                      ? 'Closing...'
                      : `Complete Exit (${formatInr(exitPreviewBilling.billableAmountInr)})`}
                  </button>
                </div>
              ) : (
                <div className="border border-slate-200 rounded-xl p-4 text-xs text-slate-600 flex items-center gap-2.5 bg-slate-50">
                  <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>
                    {exitState.plateInput
                      ? `No active car found for ${formatPlateDisplay(exitState.plateInput)}.`
                      : 'Scan or select a parked car above to calculate the fee.'}
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Latest Exit Receipt */}
      {lastReceipt && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-emerald-950">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>
              <strong className="font-mono">{formatPlateDisplay(lastReceipt.plateNumber)}</strong> exited Bay{' '}
              <span className="font-mono">{lastReceipt.bayNumber}</span> ({formatDurationMinutes(lastReceipt.durationMinutes)})
            </span>
          </div>
          <span className="font-mono tabular-nums text-sm font-bold text-emerald-800">
            {lastReceipt.graceApplied ? '₹0 (Free Grace)' : `${formatInr(lastReceipt.billableAmountInr)} billed`}
          </span>
        </div>
      )}
    </div>
  );
}
