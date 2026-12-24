import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe } from '@stripe/stripe-js';
import { z } from 'zod';
import { publicEnv } from '@/config/env';
import paymentModeSource from '@/config/payment-mode.json';

let client: Promise<Stripe | null> | null = null;

/** Stripe TEST mode only unless the public configuration explicitly allows live mode (default false). */
const paymentMode = z.object({ allowLiveStripe: z.boolean() }).strict().parse(paymentModeSource);
const TEST_PUBLISHABLE_KEY_PREFIX = 'pk_test_';
const LIVE_PUBLISHABLE_KEY_PREFIX = 'pk_live_';

export function isPermittedPublishableKey(key: string, allowLive = paymentMode.allowLiveStripe): boolean {
  return key.startsWith(TEST_PUBLISHABLE_KEY_PREFIX) || (allowLive && key.startsWith(LIVE_PUBLISHABLE_KEY_PREFIX));
}

// No third-party script or public-key lookup until a user opens payment UI.
export function getPaymentClient(): Promise<Stripe | null> {
  if (!client) {
    client = Promise.resolve().then(() => {
      const key = publicEnv('VITE_STRIPE_PUBLISHABLE_KEY');
      // A live (or unrecognised) key is never initialised: callers show their payment-unavailable state.
      if (!isPermittedPublishableKey(key)) {
        console.error('Payments are off: the configured publishable key is not permitted by payment-mode.json.');
        throw new Error('PAYMENT_LIVE_MODE_DISABLED');
      }
      return loadStripe(key);
    }).then(value => {
      if (!value) client = null;
      return value;
    }).catch(() => {
      client = null;
      throw new Error('PAYMENT_SERVICE_UNAVAILABLE');
    });
  }
  return client;
}
