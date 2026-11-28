# Afilli bağımsız kaynak çalışma alanı

Bu klasör mevcut deponun dosyalarına dokunmadan eklenmiştir.
Kaynak anlık görüntüsü: d4ae79e3fe593c3e1cb169b78e4d0acb04833dbd
Hedef ana dalın başlangıcı: d39f2cfc2e71783529e77f965191f15fdb6ffc0b

## Kullanım sınırları
- Bu, hazır AAB/APK veya mağaza yayını değildir.
- Kök dizin yerine bu afilli/ klasöründe çalışın.
- Bağımlılık kontrolü: pnpm install --frozen-lockfile --ignore-scripts
- pnpm sürümü kök package.json içindeki packageManager değeridir.
- Mobil kaynak: artifacts/afilli; API: artifacts/api-server.
- Ortam dosyaları, kullanıcı verileri ve anahtarlar dahil edilmemiştir.
- Önizlemeye ait Expo proje kimliği aynen korunmuştur; harici mağaza projesine
  bağlama veya Android sürüm hazırlığı bu aktarımın kapsamında değildir.
- Mevcut kök uygulamanın Expo kimliği ve yapılandırması değiştirilmemiştir.
- Android/EAS derlemesi, otomatik birleştirme ve üretim işlemi yapılmamıştır.
- Platform bağımlılık kısıtları kaynakla aynı kalmıştır; bu kontrol Windows,
  Android veya uzak derleme ortamında kurulumun çalıştığı anlamına gelmez.

Paket ve TypeScript yolları aynı göreli düzende korunmuştur.
Yalnız önizleme amaçlı mockup-sandbox bağımlılık girdisi aktarılmamıştır.
