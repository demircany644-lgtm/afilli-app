import React, { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { LocalizedText as Text } from '@/components/locale/LocalizedText';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { router, useLocalSearchParams } from 'expo-router';
import { requestPasswordCode } from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { Btn } from '@/components/bulletins/common';
import { DeletionCleanupNotice } from '@/components/profile/DeleteAccount';
import { AuthShell, Field, PasswordField, FormError, authMsg, goAfterAuth, useStStyles as useAuthStyles } from '@/components/bulletins/Auth';
import { resolveNativeChatSignInReturnTarget } from '@/lib/native-chat-sign-in-return';

export default function SignIn() {
  const st = useAuthStyles();
  const { magazine: b } = useTheme();
  const auth = useAuth();
  const { returnTo, reauthenticate } = useLocalSearchParams<{ returnTo?: string; reauthenticate?: string }>();
  const chatReturnTarget = resolveNativeChatSignInReturnTarget(returnTo);
  const requiresReauthentication = reauthenticate === '1' && chatReturnTarget !== null;
  const finishAuthentication = () => {
    if (chatReturnTarget) router.replace(chatReturnTarget as never);
    else goAfterAuth();
  };
  const [step, setStep] = useState<'form' | 'forgot' | 'reset' | 'verify'>('form');
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [code, setCode] = useState('');
  const [challengeId, setChallenge] = useState(''), [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null), [info, setInfo] = useState<string | null>(null);
  const lock = useRef(false);
  const run = async () => {
    if (lock.current) return;
    setErr(null); setInfo(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setErr('Geçerli bir e-posta adresi yaz.'); return; }
    if (step === 'verify' && !/^[0-9]{6}$/.test(code)) { setErr('E-postadaki altı haneli kodu yaz.'); return; }
    if (step !== 'forgot' && step !== 'verify' && (!password || (step === 'reset' && password.length < 8))) {
      setErr(step === 'reset' ? 'Yeni şifre en az 8 karakter olmalı.' : 'Şifreni yaz.'); return;
    }
    lock.current = true; setBusy(true);
    try {
      if (step === 'forgot') {
        const result = await requestPasswordCode({ email: email.trim().toLowerCase() }, { credentials: 'include' });
        setChallenge(result.challengeId); setInfo(result.message); setCode(''); setPassword(''); setStep('reset');
      } else if (step === 'reset') {
        if (!/^[0-9]{6}$/.test(code)) { setErr('E-postadaki altı haneli kodu yaz.'); return; }
        await auth.resetPassword(challengeId, code, password); finishAuthentication();
      } else if (step === 'verify') {
        await auth.verifyEmail(challengeId, code); finishAuthentication();
      } else {
        const challenge = await auth.login(email, password);
        if (challenge) {
          setChallenge(challenge.challengeId); setInfo(challenge.message); setCode(''); setPassword(''); setStep('verify');
        } else finishAuthentication();
      }
    } catch (error) { setErr(authMsg(error)); }
    finally { lock.current = false; setBusy(false); }
  };
  const resendVerification = async () => {
    if (lock.current || !challengeId) return;
    lock.current = true; setBusy(true); setErr(null); setInfo('');
    try { const result = await auth.resendEmailVerification(challengeId); setInfo(result.message); }
    catch (error) { setErr(authMsg(error)); }
    finally { lock.current = false; setBusy(false); }
  };
  if (auth.isSignedIn && !requiresReauthentication) return <AuthShell title="Giriş yapıldı" sub="Hesabın açık.">
    <Btn label={chatReturnTarget ? 'Sohbete dön' : 'Ana Sayfaya git'} onPress={finishAuthentication} />
  </AuthShell>;
  return <AuthShell title={step === 'form' ? 'Giriş yap' : step === 'verify' ? 'E-postanı doğrula' : 'Şifre belirle'} sub={step === 'form'
    ? 'E-posta adresin ve şifrenle Afilli’ye devam et.'
    : step === 'verify' ? `Doğrulama kodunu ${email.trim()} adresine gönderdik.`
      : 'Eski hesabını koruyarak şifre belirle veya şifreni yenile.'}>
    <DeletionCleanupNotice />
    {auth.restriction?.type === 'ban' ? <FormError text={auth.restriction.expiresAt
      ? `Hesabın geçici olarak engellendi. Bitiş: ${new Date(auth.restriction.expiresAt).toLocaleString('tr-TR')}. Gerekçe: ${auth.restriction.reason}`
      : `Hesabın süresiz olarak engellendi. Gerekçe: ${auth.restriction.reason}`} /> : null}
    {auth.restriction?.type === 'ban' ? <Btn label="Durumu yeniden kontrol et" ghost onPress={() => void auth.retry()} /> : null}
    {auth.offline ? <Text style={st.sub}>Bağlantı yok veya oturum doğrulanamadı. Uygulama açık kalır; giriş için internet gerekir.</Text> : null}
    <Field label="E-posta" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address"
      autoComplete="email" editable={!busy && step !== 'reset' && step !== 'verify'} maxLength={254} testID="signin-email" />
    {step === 'reset' || step === 'verify' ? <Field label="Altı haneli kod" value={code} onChangeText={setCode} keyboardType="number-pad"
      autoComplete="one-time-code" maxLength={6} editable={!busy} testID={step === 'reset' ? 'reset-code' : 'signin-verification-code'} /> : null}
    {step === 'reset' || step === 'form' ? <PasswordField label={step === 'reset' ? 'Yeni şifre' : 'Şifre'} value={password}
      onChangeText={setPassword} autoComplete={step === 'reset' ? 'new-password' : 'current-password'}
      maxLength={128} editable={!busy} testID={step === 'reset' ? 'reset-password' : 'signin-password'} /> : null}
    <FormError text={err} />
    {info ? <View testID="signin-verification-notice" accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: b.gold, backgroundColor: b.card }}>
      <Feather name="mail" size={18} color={b.gold} style={{ marginTop: 2 }} />
      <Text style={[st.sub, { flex: 1, color: b.text }]}>{info}</Text>
    </View> : null}
    <Btn label={step === 'form' ? 'Giriş yap' : step === 'forgot' ? 'Kod gönder' : step === 'verify' ? 'E-postayı doğrula ve giriş yap' : 'Şifreyi değiştir ve giriş yap'}
      busy={busy} onPress={() => void run()} testID={step === 'form' ? 'signin-submit' : step === 'forgot' ? 'reset-send' : step === 'verify' ? 'signin-verify' : 'reset-submit'} />
    {step === 'form' ? <>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setErr(null); setStep('forgot'); setPassword(''); }}>
        <Text style={st.link}>Şifremi unuttum / Eski hesabıma geçiş</Text>
      </Pressable>
      <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}><Text style={st.sub}>Hesabın yok mu?</Text>
        <Pressable accessibilityRole="link" disabled={busy} onPress={() => router.replace('/sign-up')}><Text style={st.link}>Kayıt ol</Text></Pressable>
      </View>
    </> : step === 'verify' ? <>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => void resendVerification()}>
        <Text style={st.link}>Yeni doğrulama kodu gönder</Text>
      </Pressable>
      <Btn label="Giriş bilgilerine dön" ghost disabled={busy}
        onPress={() => { setStep('form'); setErr(null); setInfo(null); setCode(''); setPassword(''); }} />
    </> : <Btn label={step === 'reset' ? 'Yeni kod iste' : 'Girişe dön'} ghost disabled={busy}
      onPress={() => { setStep(step === 'reset' ? 'forgot' : 'form'); setErr(null); setInfo(null); setPassword(''); }} />}
  </AuthShell>;
}
