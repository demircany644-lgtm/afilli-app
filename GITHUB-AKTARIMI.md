# Afilli 1.2.17 — inceleme dalı

Bu dal mevcut main (c3291682116cd9f8a904cdf8bd4c532f5af00388) üzerine hazırlandı. Ana dal ve canlı uygulama değiştirilmedi.
Android paket kimliği ve mevcut Expo proje bağlantısı korundu. Sürüm kodu 26.

## Kontroller
- pnpm sürümü: pnpm@10.26.1
- pnpm install --frozen-lockfile
- pnpm run typecheck
- pnpm --filter @workspace/api-server run typecheck
- pnpm --filter @workspace/api-server run test:push-api (135 kontrol)
- node --test tests/native-auth-env.test.mjs
- EXPO_PUBLIC_DOMAIN ile pnpm exec expo export --platform android
- Salt okunur üretim API kontrolü: health 200, oturumsuz session 200,
  admin overview 401 ve social-settings alanı mevcut

Clerk anahtarı artık istenmez. EXPO_PUBLIC_DOMAIN yalnızca güncel ve uyumlu API sunucusunu göstermeli.
Bu dal AAB değildir; mağazaya gönderim veya üretim veritabanı değişikliği yapmaz.
Canlı API ve eski hesapların doğrulanmış geçişi tamamlanmadan bu kaynağı yayımlamayın.
Üretimde gerçek e-posta teslimatı veya Android cihaz güncelleme akışı bu kontrollerle kanıtlanmış sayılmaz.
Eski kurulumun üzerine güncelleyerek taslakları koruyun; uygulama verilerini silmeyin.
Önceki sürüme ait DOGRULAMA.json ve DOSYA_LISTESI_SHA256.json yeni dalı doğrulamaz.

## Bilerek kaldırılan eski kaynaklar
Yeni uygulamada kullanılmayan Clerk proxy ara katmanı, eski kişisel sosyal bağlantı
yardımcısı, ona ait eski test ve artık kullanılmayan mobil RevenueCat SDK
yardımcısı kaldırıldı. Sunucu tarafındaki RevenueCat kayıtları ve doğrulamaları korunur.
Geçmişleri Git geçmişinde korunur.
Diğer mevcut dosyalar korunmuştur.
