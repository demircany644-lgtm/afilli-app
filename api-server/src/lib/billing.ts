/**
 * Purchases are retired for this product. Keep historical store entitlements
 * and webhook records intact, but never expose or accept a new payment flow.
 */
export const billingEnabled = () => false;
