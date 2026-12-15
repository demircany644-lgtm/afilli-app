import React from 'react';
import { Redirect } from 'expo-router';

/**
 * Legacy deep links go to the subscription screen, where paid choices open
 * the in-app WebView checkout backed by the Web IBAN and receipt flow.
 */
export default function AndroidWebPremiumScreen() {
  return <Redirect href="/premium" />;
}
