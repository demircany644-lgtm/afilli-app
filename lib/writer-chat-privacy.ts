// Official sources checked on 2026-11-28. Do not infer a retention deadline:
// Minnit's policy distinguishes data types and includes legal exceptions.
export const MINNIT_PRIVACY_URL = 'https://minnit.chat/privacy.html';
export const MINNIT_COOKIE_INFO_URL = 'https://docs.minnit.chat/third-party-cookies';
export const WRITER_CHAT_PRIVACY_SUMMARY =
  'Yazar sohbetini Minnit sağlar. Minnit oturumu Afilli hesabından ayrıdır; buradaki mesajlar Minnit hizmetinde işlenir.';
export const WRITER_CHAT_PRIVACY_SECTIONS = [
  {
    title: 'Ayrı hizmet, ayrı oturum',
    text: 'Yazar Sohbeti, Minnit’in ortak sohbet odasıdır; Afilli’nin iki kişi arasındaki özel mesajlarıyla aynı hizmet değildir. Minnit’e ayrıca giriş yapman gerekebilir.',
  },
  {
    title: 'Hangi bilgiler işlenir?',
    text: 'Bu odada gönderdiğin mesajlar ve içerikler Minnit tarafından işlenir. Minnit, kendi politikasına göre IP adresi, cihaz/tarayıcı bilgileri ve erişim bilgileri de işleyebilir. Odaya gönderdiğin içerikler diğer katılımcılarca görülebilir ve paylaşılabilir.',
  },
  {
    title: 'Afilli hesabın otomatik bağlanmaz',
    text: 'Bu entegrasyon Afilli şifreni, e-posta adresini, profilini veya oturum belirtecini Minnit’e otomatik aktarmaz. Afilli’den çıkış yapmak Minnit oturumunu kapattığın anlamına gelmez; Minnit oturumunu kendi menüsünden yönet.',
  },
  {
    title: 'Oturum ve veri tercihleri',
    text: 'Minnit, oturum ve tercihlerini korumak için çerezler veya yerel depolama kullanır. Verilerin saklanması, silinmesi ve bilgi talepleri Minnit’in politikasına tabidir. Afilli hesabını silmek Minnit hesabını otomatik silmez. Ayrıntılar ve güncel koşullar aşağıdaki resmî bağlantılardadır.',
  },
] as const;
