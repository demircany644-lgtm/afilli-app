# Afilli 1.2.5 (Android sürüm kodu 10) — inceleme dalı

Bu dal mevcut main (005f71c813b33f879ee5fcc04747008cf10ef921) üzerine hazırlandı. Ana dal ve canlı uygulama değiştirilmedi.
Android paket adı `com.afilli.app`, GitHub'daki Expo proje kimliği ve uygulama
kimliği korundu. Kaynakta sürüm `1.2.5`, Android sürüm kodu `10`.

## Kontroller
- pnpm sürümü: pnpm@10.26.1
- pnpm install --frozen-lockfile --ignore-scripts
- pnpm run typecheck
- pnpm --filter @workspace/api-server run typecheck
- pnpm --filter @workspace/api-server run test:release (19 test geçti; gerçek e-posta gönderilmedi)
- pnpm --filter @workspace/api-server run test:writer-local
- node --test tests/native-auth-env.test.mjs tests/writer-native-storage.test.mjs tests/startup-error-render.test.mjs (19 test geçti)
- node --test api-server/tests/writer-ui-contract.mjs (4 test geçti)

Clerk anahtarı artık istenmez. EXPO_PUBLIC_DOMAIN yalnızca güncel ve uyumlu API sunucusunu göstermeli.
Bu inceleme dalı imzalı AAB değildir; mağazaya gönderim veya üretim veritabanı
değişikliği yapmaz. Üretim API'si ve eski hesap geçişi için güvenli yayın kapısı
doğrulanmadan bu kaynaktan canlı sürüm çıkarmayın.
Eski kurulumun üzerine güncelleyerek taslakları koruyun; uygulama verilerini silmeyin.
Önceki sürüme ait DOGRULAMA.json ve DOSYA_LISTESI_SHA256.json yeni dalı doğrulamaz.

## Bilerek kaldırılan eski kaynaklar
Yeni uygulamada kullanılmayan Clerk proxy ara katmanı, eski kişisel sosyal bağlantı
yardımcısı ve ona ait eski test kaldırıldı. Geçmişleri Git geçmişinde korunur.
Diğer mevcut dosyalar korunmuştur.
