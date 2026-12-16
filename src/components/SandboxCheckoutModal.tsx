import { CheckCircle2, CreditCard, Lock, X } from 'lucide-react';
import { formatInr } from '../lib/billing';

export interface SandboxCheckoutIntent {
  kind: 'subscription' | 'monthly_invoice';
  title: string;
  subtitle: string;
  amountInr: number;
  sessionId: string;
  planId?: 'commuter' | 'unlimited';
  billingMonth?: string;
}

interface SandboxCheckoutModalProps {
  intent: SandboxCheckoutIntent | null;
  processing: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function SandboxCheckoutModal({
  intent,
  processing,
  onClose,
  onConfirm,
}: SandboxCheckoutModalProps) {
  if (!intent) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sandbox-checkout-title"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2 text-slate-900">
            <CreditCard className="w-4 h-4 text-emerald-600" />
            <h2 id="sandbox-checkout-title" className="font-display text-base font-semibold">
              Stripe Checkout (Sandbox Preview)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={processing}
            aria-label="Close checkout dialog"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs text-slate-700 leading-relaxed">
            <strong>Sandbox Mode:</strong> Add <code className="font-medium text-slate-900">STRIPE_SECRET_KEY</code> in
            Settings &gt; Secrets (or Vercel Environment Variables) for live Stripe Checkout. Confirm below to test the
            complete flow now.
          </div>

          <div className="border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-slate-900">{intent.title}</p>
                <p className="text-xs text-slate-500 mt-0.5">{intent.subtitle}</p>
              </div>
              <p className="font-mono tabular-nums text-lg font-bold text-slate-900 shrink-0">
                {formatInr(intent.amountInr)}
              </p>
            </div>
            <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>Checkout Reference</span>
              <span className="font-mono">{intent.sessionId.slice(0, 24)}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Updates your Firestore billing ledger &amp; subscription status immediately upon confirmation.</span>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={processing}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={processing}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            {processing ? 'Processing...' : `Confirm Test Payment (${formatInr(intent.amountInr)})`}
          </button>
        </div>
      </div>
    </div>
  );
}
