import { Redirect } from 'expo-router';

/** Compatibility only: old links must never open the retired feature. */
export default function RetiredWalletRoute() {
  return <Redirect href="/profile" />;
}
