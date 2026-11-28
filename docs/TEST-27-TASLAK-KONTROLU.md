# Test 27 — kitap oluşturma ve taslak koruma

Bu çalışma bir Android build'i veya yayın değildir. İzin reddi testi kapsam dışıdır.
Mevcut kitapları düzenleme/silme; cihaz verisini temizleme ve uygulamayı kaldırma.
Fiziksel cihaz kontrolleri aşağıdaki adımlar gerçekten uygulanmadan geçmiş sayılmaz.

## Otomatik doğrulama

Çalışma alanındaki komutlar:

```sh
pnpm --filter @workspace/api-server exec tsx tests/writer-client-routing.mjs
pnpm --filter @workspace/api-server exec node --test tests/writer-ui-contract.mjs
pnpm --filter @workspace/afilli exec node --test tests/writer-native-storage.test.mjs
pnpm --filter @workspace/api-server run test:writer-local
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/afilli run typecheck
```

- Üretilmiş API istemcisi gerçek geliştirme PostgreSQL'i üzerinde yeni, sentetik
  bir yazar ve taslakla sınanır. PUT/PATCH, tekrar kaydetme, kitap listesinde görünme
  ve yeniden okunduğunda kapak kimliği, ad, türler, açıklama, bölüm adı/metni ve
  taslak durumu doğrulanır. Temizlik yalnızca testin ürettiği kimliklerle sınırlıdır.
- Kapak burada bir hazır kapak referansıdır; galeriden seçilmiş bir fotoğrafın
  gerçekten telefonda açılması bu testin kanıtladığı bir sonuç değildir.
- Dört kaynak düzeyi kontrol, alan bağlantıları, yeni kitap çift tıklama koruması,
  editör üstündeki kaydet eylemi ve kitap rafı yönlendirmesini korur.
  Bu kontroller gerçek dokunma veya klavye geometrisi testi değildir.
- Yedi yerel depolama testi, asenkron dosya yazımı/taşıma sırası ve hata halinde
  son kaydın korunmasını sınar. Native dosya modülü izole olarak modellenir;
  gerçek Android dosya sistemi ve uygulama kapatma testi yerine geçmez.

API istemcisi testini doğrudan `node` ile çalıştırma: uzantısız TypeScript
ithalatları için bu projede `tsx` gerekir. Modül çözümleme hatası kayıt
başarısızlığıyla karıştırılmamalıdır.

## Expo Go ile bağlanma

1. Android telefonda Expo Go'yu aç; telefon ve bilgisayarı aynı Wi-Fi'a bağla.
2. Replit projesindeki **Preview / Önizleme** alanında Afilli'yi seç.
3. **Open in Expo Go / Expo Go'da aç** seçeneğindeki QR kodunu Expo Go'dan tara.
   Yayınla, mağazaya gönder veya yeni build seçeneğini kullanma.
4. Önizlemede kullandığın hesabına normal biçimde giriş yap. Şifre veya oturum
   bilgisini sohbet üzerinden paylaşma.
5. Önizleme açılmazsa ekrandaki hatayı paylaş; uygulamayı kaldırıp veri silme.

Expo Go önizlemesi mağazadaki Afilli paketi değildir. Bu test, aynı paket/imzayla
mağaza uygulamasını güncelleme testi olarak raporlanamaz.

Resmî rehber: https://docs.replit.com/build/mobile-preview-testing

## Tek bir yeni test kitabıyla cihaz adımları

1. **Kitap Yaz → Yeni Kitap Yaz** yolunu aç. Sadece giriş ekranını açmak yeni
   kitap üretmemeli; yeni kitap düğmesine bir kez dokun.
2. Adı **Test 27 – Taslak Kontrolü** yap. Aynı isim varsa benzersiz bir ek kullan.
3. Kapağı **Galeriden seç** ile yalnızca test için uygun bir görselle belirle.
   Önizlemenin göründüğünü kontrol et. İzin reddetme senaryosunu uygulama.
4. Kategoriye **Roman**, açıklamaya **Test 27 kitap bilgileri korunacak.** yaz.
   Bölüm başlığına **Birinci test bölümü**, metne
   **Bu bölüm yeniden açılışta korunmalı. KORUNACAK-27** yaz.
5. **Yeni bölüm oluştur** ile aynı kitaba ikinci bölüm ekle; başlığını ve metnini
   farklı yaz. İlk bölümün içeriğini değiştirmeden durduğunu kontrol et.
6. Klavye açıkken bölüm başlığından veya açıklamadan kaydırarak
   **Bölümü Kaydet / Taslak Kaydet** eylemine ulaşmayı dene.
   Bölüm editöründeyken üstteki **Kaydet** eylemini de kontrol et.
   Alt menü görünürken düğmeler örtülmemeli, ekran dışına taşmamalı ve
   dokunulabilir olmalı. Bu adımın kısa ekran kaydı en yararlı kanıttır.
7. Taslağı kaydet. Başarı durumunu bekle; hata/çevrimdışı uyarısını başarı
   sayma. Kitabı yayınlama.
8. **Kitaplarım** rafına dön. Yeni kitabın kapağı, adı, iki bölümü ve **Taslak**
   durumuyla göründüğünü kontrol et; buradan yeniden aç.
9. Expo Go'yu son uygulamalar ekranından tamamen kapat, sonra aynı önizlemeyi
   aynı hesapla yeniden aç. Kitaplarım'dan yalnızca test kitabına gir.
10. Kapak, ad, Roman kategorisi, açıklama, iki bölüm başlığı ve metinlerin
    birebir durduğunu kontrol et. Özellikle **KORUNACAK-27** sonunu karşılaştır.

## Sonuç kaydı

- **Tamamlananlar:** gerçekten görülen davranışlar ve varsa ekran kaydı.
- **Başarısız olanlar:** hangi adım, tam hata metni, beklenen/gerçek davranış.
- **Bekleyenler:** uygulanmayan her cihaz adımı; tahmin ederek başarılı yazma.

Test kitabını sonuçlar incelenene kadar sakla. Diğer kitapları veya hesapları
silme/değiştirme; sorun varsa uygulama verisini temizleyerek gizleme.
