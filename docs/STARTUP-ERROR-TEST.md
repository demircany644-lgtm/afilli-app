# Açılış hata ekranının çalışma zamanı testi

## Çalıştırma

```sh
pnpm --filter @workspace/afilli exec node --test tests/startup-error-render.test.mjs tests/native-auth-env.test.mjs
```

Yeni test, mevcut `_layout.tsx`, `ErrorBoundary`, `ErrorFallback`, `useColors` ve tema tablolarını React 19.3 ile gerçekten çizdirir. Yalnızca JSX metnini aramaz; React'in hata yakalama yaşam döngüsünü çalıştırır.

## Kapsam

- Eksik ve hatalı sentetik API ayarıyla sağlayıcı render sırasında hata atar.
- Eski “Clerk keys are missing” durumuna benzer bir sağlayıcı hatası ayrıca enjekte edilir. Clerk uygulamadan kaldırıldığı için Clerk yeniden kurulmaz.
- Türkçe hata başlığı, açıklama ve yeniden deneme düğmesi çizilir.
- Hata ekranı kendi güvenli alan bağlamıyla, görünüm sağlayıcısı olmadan çizilir; gerçek renk hook'u varsayılan temayı kullanır.
- Hata dalında hesap sağlayıcısı veya giriş hook'u çalışmaz.
- Başarılı sentetik ayarda uygulama içeriği ve alt menü görünür, hata ekranı görünmez.
- `__DEV__` açık/kapalı dalları ayrı denenir. Kapalı dalda teknik hata ayrıntıları gösterilmez.
- Yeniden deneme düğmesinin yeniden yükleme işlevini çağırdığı doğrulanır.

## Sınırlar

Sağlayıcı hatası **sentetik bir sağlayıcıyla** enjekte edilir; mevcut `AuthProvider` veya eski Clerk SDK'sının kendi davranışını kanıtlamaz. Mevcut Afilli giriş sistemi Clerk anahtarı gerektirmez. Gerçek yapılandırmanın derleme kontrolü ayrı `native-auth-env` testlerindedir.

Native bileşenler, güvenli alan ve cihaz yeniden yükleme işlevi test karşılıklarıdır. Gerçek anahtar, ortam değeri, hesap, ağ isteği, cihaz deposu veya kullanıcı verisi okunmaz. Test yeni bir uygulama/bundle üretmez.

Bu test **imzalı Android/Play paketi denemesi değildir**. `__DEV__=false` yalnızca üretim arayüzü dalını seçer; React'in üretim derlemesini veya Android işletim sistemini çalıştırmaz. React test renderer'ın kullanım dışı uyarısı ve bilerek oluşturulan yakalanmış hatalar test çıktısında görünür bırakılır. Sağlayıcı sırası ve uygulama çalışma kodu değiştirilmemiştir.
