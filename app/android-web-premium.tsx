import React from 'react';
import { Redirect } from 'expo-router';

/**
 * Afilli Android is completely free to download and use without credit cards,
 * payments, or paid subscription prompts. Always route to the native free screen.
 */
export default function AndroidWebPremiumScreen() {
  return <Redirect href="/premium" />;
}
