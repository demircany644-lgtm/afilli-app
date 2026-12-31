import React from 'react';
import { Redirect } from 'expo-router';

/**
 * Legacy subscription links open the Web IBAN and receipt flow in-app.
 */
export default function AndroidWebPremiumScreen() {
  return <Redirect href="/web-purchase?kind=premium" />;
}
