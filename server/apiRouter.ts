import express, { type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import Stripe from 'stripe';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BASE64_LENGTH = 8 * 1024 * 1024; // ~6MB binary

const SUBSCRIPTION_PLANS: Record<
  string,
  { name: string; description: string; monthlyAmountPaise: number; monthlyAmountInr: number }
> = {
  commuter: {
    name: 'ParkGuard Commuter Pass',
    description: '20 included parking hours/month + 25% off extra hours after 10-min free grace period',
    monthlyAmountPaise: 149900,
    monthlyAmountInr: 1499,
  },
  unlimited: {
    name: 'ParkGuard Unlimited SafePass',
    description: 'Unlimited monthly parking hours with priority bay assignment and automated gate tracking',
    monthlyAmountPaise: 299900,
    monthlyAmountInr: 2999,
  },
};

function getSafeReturnBaseUrl(req: Request): string {
  const candidates = [process.env.APP_URL, req.headers.origin, `${req.protocol}://${req.get('host')}`];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'string') continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // ignore invalid URL candidates
    }
  }
  return 'http://localhost:3000';
}

function normalizePlateNumber(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 15);
}

function getStripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || key === 'MY_STRIPE_SECRET_KEY' || !key.startsWith('sk_')) {
    return null;
  }
  return new Stripe(key);
}

export function createApiRouter() {
  const router = express.Router();

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'parkguard-api' });
  });

  // Stripe status check (never exposes keys)
  router.get('/stripe/status', (_req: Request, res: Response) => {
    const key = process.env.STRIPE_SECRET_KEY?.trim() || '';
    const configured = Boolean(key && key.startsWith('sk_'));
    const mode = !configured ? 'sandbox' : key.startsWith('sk_live_') ? 'live' : 'test';
    res.json({ configured, mode });
  });

  // Dual-Camera AI License Plate Recognition (Gemini Vision via Interactions API)
  router.post('/scan-plate', async (req: Request, res: Response) => {
    try {
      const { imageBase64, mimeType, cameraRole } = req.body ?? {};

      if (typeof imageBase64 !== 'string' || imageBase64.length < 32 || imageBase64.length > MAX_IMAGE_BASE64_LENGTH) {
        res.status(400).json({ error: 'Invalid or oversized camera image payload.' });
        return;
      }

      const safeMimeType = typeof mimeType === 'string' && ALLOWED_MIME_TYPES.has(mimeType) ? mimeType : 'image/jpeg';
      const safeRole = cameraRole === 'exit' ? 'exit' : 'entry';

      const apiKey = process.env.GEMINI_API_KEY?.trim();
      if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
        res.status(503).json({
          error: 'Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }

      const cleanedBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
      if (!cleanedBase64 || cleanedBase64.length < 32) {
        res.status(400).json({ error: 'Camera image data could not be decoded.' });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        system_instruction:
          'You are an automated license plate recognition (ANPR) engine for a parking gate camera. ' +
          'Inspect the provided vehicle camera frame and extract the vehicle registration number plate accurately. ' +
          'Return alphanumeric uppercase characters without spaces or dashes (e.g., MH12AB1234, DL01CD5678, KA05MG9012). ' +
          'If no readable license plate is visible, set detected to false and plateNumber to an empty string.',
        input: [
          {
            type: 'image',
            mime_type: safeMimeType,
            data: cleanedBase64,
          },
          {
            type: 'text',
            text: `Analyze this ${safeRole === 'entry' ? 'front entry gate' : 'nearby exit gate'} camera image. Extract the vehicle number plate, vehicle type, color, approximate model, and confidence percentage (0-100).`,
          },
        ],
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              detected: { type: 'boolean', description: 'True if a vehicle license plate was clearly read.' },
              plateNumber: { type: 'string', description: 'Uppercase alphanumeric license plate without spaces.' },
              vehicleType: {
                type: 'string',
                enum: ['car', 'bike', 'suv', 'ev'],
                description: 'Detected vehicle category.',
              },
              vehicleColor: { type: 'string', description: 'Primary exterior color of the vehicle.' },
              vehicleModel: { type: 'string', description: 'Best estimate of vehicle make/model or generic label.' },
              confidence: { type: 'number', description: 'Confidence score between 0 and 100.' },
              notes: { type: 'string', description: 'Short observation about lighting, angle, or visibility.' },
            },
            required: ['detected', 'plateNumber', 'vehicleType', 'vehicleColor', 'vehicleModel', 'confidence', 'notes'],
          },
        },
        store: false,
      });

      const rawOutput = interaction.output_text?.trim();
      if (!rawOutput) {
        res.status(502).json({ error: 'Vision model returned an empty response. Please retry or use manual entry.' });
        return;
      }

      const parsed = JSON.parse(rawOutput);
      const normalizedPlate = normalizePlateNumber(String(parsed.plateNumber || ''));
      const validTypes = new Set(['car', 'bike', 'suv', 'ev']);

      res.json({
        detected: Boolean(parsed.detected && normalizedPlate.length >= 4),
        plateNumber: normalizedPlate,
        vehicleType: validTypes.has(parsed.vehicleType) ? parsed.vehicleType : 'car',
        vehicleColor: String(parsed.vehicleColor || 'Unknown').slice(0, 30),
        vehicleModel: String(parsed.vehicleModel || 'Standard Vehicle').slice(0, 60),
        confidence: Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0))),
        notes: String(parsed.notes || '').slice(0, 180),
        cameraRole: safeRole,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Plate recognition failed';
      console.error('Plate scan error:', message);
      res.status(500).json({ error: `Camera scan failed: ${message}` });
    }
  });

  // Stripe Checkout Session Creation (Monthly Subscription Plans & End-of-Month Bill Settlement)
  router.post('/stripe/create-checkout-session', async (req: Request, res: Response) => {
    try {
      const { kind, planId, billingMonth, amountInr, totalSessions, totalHoursLabel, userUid, userEmail } =
        req.body ?? {};

      if (typeof userUid !== 'string' || !/^[a-zA-Z0-9_-]{4,128}$/.test(userUid)) {
        res.status(400).json({ error: 'Valid authenticated user ID is required.' });
        return;
      }

      if (typeof userEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail) || userEmail.length > 254) {
        res.status(400).json({ error: 'Valid user email is required for Stripe Checkout.' });
        return;
      }

      if (kind !== 'subscription' && kind !== 'monthly_invoice') {
        res.status(400).json({ error: 'Invalid checkout kind.' });
        return;
      }

      const stripe = getStripeClient();
      const baseUrl = getSafeReturnBaseUrl(req);

      if (kind === 'subscription') {
        const plan = typeof planId === 'string' ? SUBSCRIPTION_PLANS[planId] : undefined;
        if (!plan) {
          res.status(400).json({ error: 'Invalid subscription plan selected.' });
          return;
        }

        if (!stripe) {
          res.json({
            mode: 'sandbox',
            sessionId: `cs_sandbox_sub_${planId}_${Date.now()}`,
            planId,
            amountInr: plan.monthlyAmountInr,
            message: 'Stripe secret key is not set yet; using verified sandbox checkout preview.',
          });
          return;
        }

        const session = await stripe.checkout.sessions.create({
          mode: 'subscription',
          customer_email: userEmail,
          line_items: [
            {
              price_data: {
                currency: 'inr',
                unit_amount: plan.monthlyAmountPaise,
                recurring: { interval: 'month' },
                product_data: {
                  name: plan.name,
                  description: plan.description,
                },
              },
              quantity: 1,
            },
          ],
          metadata: {
            kind: 'subscription',
            planId,
            userUid,
          },
          success_url: `${baseUrl}/?checkout=success&kind=subscription&plan=${encodeURIComponent(planId)}&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${baseUrl}/?checkout=cancelled`,
        });

        res.json({
          mode: 'stripe',
          sessionId: session.id,
          url: session.url,
        });
        return;
      }

      // kind === 'monthly_invoice'
      if (typeof billingMonth !== 'string' || !/^\d{4}-\d{2}$/.test(billingMonth)) {
        res.status(400).json({ error: 'Valid billing month (YYYY-MM) is required.' });
        return;
      }

      const parsedAmountInr = Math.round(Number(amountInr));
      if (!Number.isFinite(parsedAmountInr) || parsedAmountInr < 1 || parsedAmountInr > 500000) {
        res.status(400).json({ error: 'Invoice amount must be between ₹1 and ₹500,000.' });
        return;
      }

      const safeSessionsCount = Math.max(1, Math.min(5000, Math.round(Number(totalSessions) || 1)));
      const safeHoursLabel = typeof totalHoursLabel === 'string' ? totalHoursLabel.slice(0, 40) : 'Monthly parking';

      if (!stripe) {
        res.json({
          mode: 'sandbox',
          sessionId: `cs_sandbox_inv_${billingMonth}_${Date.now()}`,
          billingMonth,
          amountInr: parsedAmountInr,
          message: 'Stripe secret key is not set yet; using verified sandbox checkout preview.',
        });
        return;
      }

      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer_email: userEmail,
        line_items: [
          {
            price_data: {
              currency: 'inr',
              unit_amount: parsedAmountInr * 100,
              product_data: {
                name: `ParkGuard Monthly Parking Statement (${billingMonth})`,
                description: `${safeSessionsCount} parking session(s) · ${safeHoursLabel}`,
              },
            },
            quantity: 1,
          },
        ],
        metadata: {
          kind: 'monthly_invoice',
          billingMonth,
          userUid,
        },
        success_url: `${baseUrl}/?checkout=success&kind=monthly_invoice&month=${encodeURIComponent(billingMonth)}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/?checkout=cancelled`,
      });

      res.json({
        mode: 'stripe',
        sessionId: session.id,
        url: session.url,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Stripe checkout creation failed';
      console.error('Stripe checkout error:', message);
      res.status(500).json({ error: `Unable to initiate Stripe checkout: ${message}` });
    }
  });

  // Verify completed Stripe Checkout session after redirect
  router.get('/stripe/verify-session', async (req: Request, res: Response) => {
    try {
      const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id.trim() : '';
      if (!sessionId || sessionId.length > 160 || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
        res.status(400).json({ error: 'Invalid Stripe session_id.' });
        return;
      }

      if (sessionId.startsWith('cs_sandbox_')) {
        res.json({
          verified: true,
          mode: 'sandbox',
          sessionId,
          paymentStatus: 'paid',
          customerId: 'cus_sandbox_demo',
        });
        return;
      }

      const stripe = getStripeClient();
      if (!stripe) {
        res.status(503).json({ error: 'Stripe secret key is not configured on the server.' });
        return;
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId);
      const isPaid = session.payment_status === 'paid' || session.status === 'complete';

      res.json({
        verified: isPaid,
        mode: 'stripe',
        sessionId: session.id,
        paymentStatus: session.payment_status,
        customerId: typeof session.customer === 'string' ? session.customer : session.customer?.id || '',
        metadata: session.metadata || {},
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Session verification failed';
      console.error('Stripe verify error:', message);
      res.status(500).json({ error: message });
    }
  });

  return router;
}
