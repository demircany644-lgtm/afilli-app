# 1.2.15 (Android version code 22)

- Android kaynakları 1.2.15 / 22 sürümü için hazırlandı; `com.afilli.app` ve mevcut Expo proje kimliği korundu.
- Bu hazırlık imzalı AAB üretmez ve Google Play'e gönderim yapmaz.

# 1.2.14 (Android version code 21)

- Alt menüdeki okunmamış özel mesaj sayısı yeni mesajlarla birlikte güncel kalır.
- Android sürümü, Expo'daki mevcut proje kimliği ve `com.afilli.app` paket adı korunarak hazırlandı.
- Bu kaynak güncellemesi Google Play'e otomatik gönderim yapmaz.

# 1.2.9 (Android version code 16)

Ücretsiz Premium başvuruları artık yönetici onayı bekler; onay gelmeden
üyelik etkinleşmez. Görünüm seçenekleri ücretsiz kalır ve eski ödeme
başvuruları otomatik üyelik vermez.

# 1.2.5 (Android version code 10) — local release preparation

The Android version was advanced from 1.2.4 (9) to 1.2.5 (10), preserving the
existing package name `com.afilli.app`. This is a local source/configuration
change only: no signed AAB was built and nothing was uploaded or published.

# 1.2.1 — kapalı test için yerel kaynak hazırlığı

Android paket adı `com.afilli.app` korunarak sürüm adı 1.2.1, sürüm kodu 5
olarak hazırlandı. Profilde yalnızca yönetici tarafından ayarlanmış ortak
Instagram bağlantısı gösterilir; yönetim paneli ve kendi giriş sistemi de bu
kaynakta bulunur.

Bu işlem **imzalı AAB üretmez veya Google Play'e göndermez**. Harici GitHub
`main` dalı hâlâ eski kaynak ve sürüm kodunu kullanıyor; önce güncel kaynak
güvenle eşlenmeli. Canlı API'nin de bu sürümün sözleşmesiyle uyumlu olarak
yayımlanması ve mevcut hesapların güvenli geçişinin doğrulanması gerekir.
Eski uygulama verilerini veya telefondaki taslakları silerek güncelleme yapma.

# 1.2.0 — kaynak hazırlığı, henüz mağaza sürümü değil

Clerk ve Google girişi yerine Afilli’nin sunucusunda e-posta, takma ad ve şifre ile
giriş hazırlanmıştır. Oturumlar iptal edilebilir; Android’de cihazın güvenli
deposunda, web’de HttpOnly çerezde tutulur. Şifreler scrypt ile hashlenir.
Eski hesaplar doğrulanmış kimlik eşleştirmesiyle, kimlikleri değiştirilmeden taşınır.
Doğrulanmış e-posta göndereni ve üretim hesap geçişi tamamlanmadan canlıya alınmamalıdır.
Bu kaynak değişikliği yeni AAB veya gerçek Android cihaz testi anlamına gelmez.

# 1.1.1

Eksik giriş yapılandırmasının açılış hatası, kök hata sınırında karşılanır.
Android/iOS derlemesi eksik istemci ayarlarını paketleme öncesinde kontrol eder.
Bu korumalar üretim ayarlarının yerine geçmez; doğru ayarlarla yeni AAB ve cihaz testi gerekir.

# 1.1.0

Profilde sosyal medya bağlantıları artık sadece küçük ikon olarak görünüyor.
