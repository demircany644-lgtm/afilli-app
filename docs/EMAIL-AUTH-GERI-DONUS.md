# E-posta girişi: yayın öncesi kontrol ve geri dönüş planı

Bu bir **yerel hazırlık planıdır**; üretim değişikliği, yayın, AAB veya hesap
aktarımına izin vermez. Üretim geçişi henüz tamamlanmış/doğrulanmış sayılmaz.

## Hazır sayılmak için

- Yerelde `pnpm --filter @workspace/api-server run test:release` ve
  `pnpm --filter @workspace/api-server run typecheck` geçmeli.
  Yeni hazır olma testleri şema metaverisini salt okunur sorgular; gönderen
  doğrulamasını izole taklitlerle sınar, gerçek e-posta göndermez.
- Şema kaynağındaki `afilli_auth_codes.purpose` alanı `text NOT NULL` olmalı.
  Eski kodlar varsayılan `password_reset` anlamını korumalı; doğrulama kodları
  ayrı `email_verification` amacıyla kullanılmalı. Kod/değerler loglanmamalı.
- Üretim şema farkı, ayrıca onaylanan Replit Yayınla akışında incelenmeli.
  Eksik sütunu gidermek için üretimde SQL dosyası, başlangıç DDL'si veya
  derleme kancası çalıştırılmamalı. Bu hazırlık sırasında hiçbir şema uygulanmaz.
- Profil/hesap ve kitap/yazar ilişkileri salt okunur denetlenmeli. Tamamlanmış
  kimlik aktarımı yeniden çalıştırılmamalı; geliştirme hesapları taşınmamalı.
  Eşleşme sayıları tek başına e-posta sahipliği veya teslimat kanıtı değildir.
- Yetkili ve izinli bir kullanıcıyla, ayrıca onay alınarak gerçek doğrulama ve
  şifre kurtarma teslimatı, aynı kullanıcı kimliğine dönüş ve kitaplarına erişim
  doğrulanmalı. Hiçbir hesabı topluca `email_verified=true` yapma.

## API ve Android birlikte değerlendirilir

Yeni istemci normal giriş/kayıt ile doğrulama bekleyen yanıtı ayırır:
doğrulama gerektiğinde `202` ve `challengeId` normal oturum değildir. Başarılı
doğrulamadan sonra kullanıcı ve gerçek oturum alınır. Eski parolasız hesap
yalnızca doğrulanmış e-posta kurtarma koduyla kendi kimliğinde şifre belirler.

Eski Android sürümü bu `202` akışını anlamıyorsa API ile uyumlu sayılmaz.
Yayın öncesinde eski ve yeni istemciyle bu durum ayrıca sınanmalı; hesap veya
kitap silerek ya da doğrulama korumasını kaldırarak uyum sağlanmamalı.
API kaynağının hazırlanması telefondaki imzalı paketi güncellemez.

## Yayından önce durdurma koşulları

Eksik şema, eksik eşleşme, doğrulanamayan gönderen, başarısız gerçek teslimat,
eski istemcide belirsiz giriş davranışı veya beklenmeyen silme/yeniden adlandırma
farkı varsa **yayını başlatma**. Çalışan sürümü olduğu gibi bırak.
Yeni açılış kontrolü yanlış şemayı düzeltmez, eksikliği açık hata ile bildirir.
Bu kontrolü kaldırma, hatayı yutma veya doğrulamayı atlayarak trafik açma.

## Yayın sonrası sorun olursa uygulanacak plan

Bu bölüm de yalnızca plandır; buradaki işlemler için ayrıca kullanıcı onayı gerekir.

1. Yeni Android dağıtımını ve yeni yayına geçişi durdur. Sorunun şema,
   e-posta teslimatı, istemci sözleşmesi veya oturumdan hangisinde olduğunu
   kişisel veri/kod/oturum sırrı toplamadan belirle.
2. Önceden belirlenmiş, **mevcut şemayla ve doğrulama güvenliğiyle uyumlu**
   bir sunucu sürümü yoksa eski kaynağa körlemesine dönme. Daha eski sürüm,
   doğrulanmamış kullanıcıyı giriş yapmış sayabilir veya kod amaçlarını ayırmayabilir.
   Böyle bir sürüm güvenli geri dönüş adayı değildir; kontrollü düzeltme gerekir.
3. Güvenli bir önceki kaynak sürümü yerelde mevcut eklemeli şemayla sınanmışsa,
   yalnız ayrıca onaylanan kod geri dönüşünü değerlendir. Yeni `purpose` sütununu,
   hesapları, oturumları, parolaları veya kitapları silme/geri yazma.
   Geliştirme verisiyle üretimi değiştirme.
4. Kod geri dönüşü veritabanını zamanda geri almaz. Yeni kayıtları, parola
   değişikliklerini ve kitap düzenlemelerini koru; bir kod sorunu için veritabanı
   geri yüklemesi yapma. Gerçek veri kurtarma ihtiyacı ayrı karar ve onay gerektirir.
5. Onaylı işlemden sonra sağlık yanıtı, oturumsuz `user: null`, yetkisiz erişimin
   reddi, izinli mevcut kullanıcının doğrulaması/kurtarması ve aynı kitaplarına
   erişimi doğrulanmadan geçişi başarılı veya geri dönüşü tamamlanmış sayma.

## Şu anda kanıtlanmamış olanlar

Yerel hazırlık, üretimde eksik şemanın uygulandığını, gerçek e-postanın alıcıya
ulaştığını, eski Android paketinin yeni akışla çalıştığını veya canlı geri dönüş
yapıldığını kanıtlamaz. Bunlar ayrı onay ve doğrulama bekler.
