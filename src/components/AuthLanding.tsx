import { useState } from 'react';
import { ArrowRight, Camera, Clock, CreditCard, ShieldCheck } from 'lucide-react';

interface AuthLandingProps {
  onSignIn: () => Promise<void>;
  loading: boolean;
  error: string | null;
}

const HERO_IMAGE = '/src/assets/images/hero_smart_parking_gate_1797345885942.jpg';

export function AuthLanding({ onSignIn, loading, error }: AuthLandingProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Strict 2-Color Top Bar: Slate + Emerald */}
      <header className="bg-white text-slate-900 border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-5 sm:px-6 py-3.5 flex items-center justify-between gap-6">
          <a href="#top" className="text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            ParkGuard
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#pricing" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Rates
            </a>
            <a href="#steps" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#security" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Security
            </a>
          </nav>

          <button
            type="button"
            onClick={onSignIn}
            disabled={loading}
            className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? 'Signing in...' : 'Sign in'}
          </button>
        </div>
      </header>

      <main id="top" className="flex-1 max-w-7xl w-full mx-auto px-5 sm:px-6 py-8 sm:py-12 space-y-8">
        {/* Clean 2-Column Hero */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-7 sm:p-10 flex flex-col justify-between">
            <div>
              <p className="text-sm font-medium text-emerald-700 mb-3">Smart Dual-Camera Parking</p>
              <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 leading-tight [text-wrap:balance] mb-4">
                Safe parking with automatic plate tracking.
              </h1>
              <p className="text-base text-slate-600 leading-relaxed mb-7">
                First 10 minutes free. ₹100/hr after that, tracked by entry and exit cameras with one monthly Stripe bill.
              </p>
            </div>

            <div className="space-y-4">
              {error && (
                <div className="p-3 text-sm text-slate-800 bg-slate-100 border border-slate-300 rounded-lg">
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={onSignIn}
                disabled={loading}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-6 py-3 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.48-1.71 4.35-5.27 4.35-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.01.77 3.7 1.43l2.52-2.44C16.77 4.17 14.68 3.25 12.17 3.25 7.21 3.25 3.2 7.26 3.2 12.22s4.01 8.97 8.97 8.97c5.18 0 8.62-3.64 8.62-8.77 0-.59-.06-1.04-.14-1.32z"
                  />
                </svg>
                {loading ? 'Connecting...' : 'Sign in with Google'}
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="h-full min-h-[300px] sm:min-h-[360px] rounded-xl overflow-hidden border border-slate-200 bg-slate-900 relative">
              {!heroImgFailed ? (
                <img
                  src={HERO_IMAGE}
                  alt="ParkGuard automated parking gate with overhead cameras"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center text-white">
                  <Camera className="w-10 h-10 text-emerald-400 mb-3" />
                  <p className="text-lg font-semibold">Automated Dual-Camera Gate</p>
                </div>
              )}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 via-slate-950/50 to-transparent p-5 sm:p-6">
                <p className="text-xs font-medium text-emerald-300">Front Entry · Nearby Exit</p>
                <p className="text-sm text-white font-medium mt-0.5">
                  Instant number plate scan on entry and exit.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Simple 4-Tile Rate Strip (Strictly 2 Colors) */}
        <section id="pricing" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5">
            <p className="text-xs font-medium text-emerald-800">First 10 Mins</p>
            <p className="tabular-nums text-2xl font-semibold text-emerald-950 mt-1">Free (₹0)</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Hourly Rate</p>
            <p className="tabular-nums text-2xl font-semibold text-slate-900 mt-1">₹100 / hr</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">2 Hours Example</p>
            <p className="tabular-nums text-2xl font-semibold text-slate-900 mt-1">₹200</p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Billing Cycle</p>
            <p className="text-2xl font-semibold text-slate-900 mt-1">Monthly</p>
          </div>
        </section>

        {/* Simple 3-Step Visual Guide */}
        <section id="steps" className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center mb-4">
              <Camera className="w-5 h-5" />
            </div>
            <h2 className="text-base font-semibold text-slate-900">1. Drive In</h2>
            <p className="text-sm text-slate-600 mt-1.5">Front camera reads your plate and starts the timer.</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center mb-4">
              <Clock className="w-5 h-5" />
            </div>
            <h2 className="text-base font-semibold text-slate-900">2. Drive Out</h2>
            <p className="text-sm text-slate-600 mt-1.5">Under 10 mins is free. Longer stays add to your daily log.</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center mb-4">
              <CreditCard className="w-5 h-5" />
            </div>
            <h2 className="text-base font-semibold text-slate-900">3. Pay Monthly</h2>
            <p className="text-sm text-slate-600 mt-1.5">See daily charges and pay your monthly total via Stripe.</p>
          </div>
        </section>

        {/* Compact Security Banner */}
        <section
          id="security"
          className="bg-slate-900 text-white rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-lg bg-emerald-600/20 text-emerald-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold">Google Login · Real-Time Cloud Sync</h3>
              <p className="text-xs text-slate-300 mt-0.5">Private driver records and full admin revenue tracking.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSignIn}
            disabled={loading}
            className="px-5 py-2.5 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Open App
          </button>
        </section>
      </main>
    </div>
  );
}
