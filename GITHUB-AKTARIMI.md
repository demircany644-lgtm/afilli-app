# Afilli 1.2.13 — inceleme dalı

Bu dal mevcut main (3e4038b6ba9e30b4441938b64d054de96b071cfc) üzerine hazırlandı. Ana dal ve canlı uygulama değiştirilmedi.
Android paket kimliği ve mevcut Expo proje bağlantısı korundu. Sürüm kodu 20.

## Kontroller
- pnpm sürümü: pnpm@10.26.1
- pnpm install --frozen-lockfile --ignore-scripts
- pnpm run typecheck
- pnpm --filter @workspace/api-server run test:push-local
- pnpm --filter @workspace/api-server run test:push-api (20 kontrol)
- node --test tests/native-auth-env.test.mjs (6 kontrol)
- Expo yapılandırması: proje kimliği, sürüm ve Android kodu doğrulandı.
- Android JavaScript dışa aktarımı başarılı; bu, native derleme veya gerçek
  cihaz bildirimi kanıtı değildir.

Clerk anahtarı artık istenmez. EXPO_PUBLIC_DOMAIN yalnızca güncel ve uyumlu API sunucusunu göstermeli.
Bu dal AAB değildir; mağazaya gönderim veya üretim veritabanı değişikliği yapmaz.
Canlı API ve eski hesapların doğrulanmış geçişi tamamlanmadan bu kaynağı yayımlamayın.
Eski kurulumun üzerine güncelleyerek taslakları koruyun; uygulama verilerini silmeyin.
Önceki sürüme ait DOGRULAMA.json ve DOSYA_LISTESI_SHA256.json yeni dalı doğrulamaz.

## Test dalı notları
Bu dal yalnızca dahili Android doğrulaması içindir; Google Play'e gönderilmez.
Önizleme dalındaki özel bildirim testi işareti yalnızca KLIPY ön kontrolünü atlar;
üretim derlemeleri için KLIPY anahtarı zorunlu kalır.
Kullanılmayan eski yerel RevenueCat satın alma sarmalayıcısı kaldırıldı; sunucu
tarafındaki eski hak/yönetim kodu bu test için değiştirilmedi.
`afilli-web/public/sw.js` yalnızca Web Push yönlendirme testinin fixture dosyasıdır;
tam web uygulaması bu dala aktarılmamıştır.

## Bilerek kaldırılan eski kaynaklar
Yeni uygulamada kullanılmayan Clerk proxy ara katmanı, eski kişisel sosyal bağlantı
yardımcısı ve ona ait eski test kaldırıldı. Geçmişleri Git geçmişinde korunur.
Diğer mevcut dosyalar korunmuştur; main dalı değiştirilmemiştir.
