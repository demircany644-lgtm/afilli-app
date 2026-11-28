/**
 * Billing stays off unless explicitly re-enabled by the project owner.
 * This leaves store products and RevenueCat records untouched and makes the
 * app-side pause reversible without changing user data.
 */
export const billingEnabled = () => process.env.AFILLI_BILLING_ENABLED === 'true';
