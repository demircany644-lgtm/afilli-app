import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { digest } from '../src/lib/auth-crypto.ts';
import { transaction } from '../src/lib/community.ts';
import { deleteOwnAccount } from '../src/lib/admin-account-delete.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Writer browser tests only run in development.');

const configuredDevHost = (process.env.REPLIT_DEV_DOMAIN ?? '').replace(/^https?:\/\//, '').split('/')[0];
const appUrl = new URL(process.env.AFILLI_WEB_TEST_URL
  ?? (configuredDevHost ? `https://${configuredDevHost}` : 'http://127.0.0.1:80'));
const isLocalPreview = appUrl.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(appUrl.hostname);
const isConfiguredDevPreview = appUrl.protocol === 'https:' && !!configuredDevHost
  && appUrl.hostname === new URL(`https://${configuredDevHost}`).hostname;
if (!isLocalPreview && !isConfiguredDevPreview) {
  throw new Error('AFILLI_WEB_TEST_URL must be localhost or this Replit development preview; production and other remote URLs are refused.');
}
const appOrigin = appUrl.origin;
const email = `test-auto-${randomUUID()}@example.com`;
const nickname = `TEST-AUTO-${randomUUID().replaceAll('-', '').slice(0, 5).toUpperCase()}`;
const password = `Afilli-Test-${randomUUID()}-Aa9!`;
const authLimitKeys = new Set();
const pageErrors = [];

let browser;
let verifiedToken;
let userId;
let deletionReceiptId;
let accountCleaned = false;

function rememberAuthLimit(action, subject) {
  authLimitKeys.add(digest(`${action}:email:${subject}`));
}

async function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function requestWriterBook(id, method = 'GET', body) {
  return fetch(new URL(`/api/writer-books/${id}`, appOrigin), {
    method,
    headers: {
      Authorization: `Bearer ${verifiedToken}`,
      'X-Afilli-Actor': userId,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function registerThroughWebUi(page, context) {
  rememberAuthLimit('register', email);
  await page.goto(new URL('/kayit', appOrigin).href, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('input-register-email').fill(email);
  await page.getByTestId('input-nickname').fill(nickname);
  await page.getByTestId('input-register-password').fill(password);
  await page.getByTestId('checkbox-rules').check({ force: true });
  const registrationResponse = page.waitForResponse((response) =>
    response.url() === new URL('/api/auth/register', appOrigin).href && response.request().method() === 'POST');
  await page.getByTestId('button-register').click();
  const response = await registrationResponse;
  assert.equal(response.status(), 201, 'the Web form should create a session without a verification step');
  const registration = await response.json();
  userId = registration.user?.id;
  assert.ok(userId?.startsWith('af_'));
  assert.equal(registration.token, undefined, 'Web registration must not expose a bearer token to JavaScript');
  const sessionCookie = (await context.cookies(appOrigin.href)).find(cookie => cookie.name === 'afilli_session');
  assert.ok(sessionCookie?.httpOnly, 'Web registration should store the session in an HttpOnly cookie');
  verifiedToken = sessionCookie.value;
  assert.match(verifiedToken, /^[A-Za-z0-9_-]{43}$/);
  await page.waitForFunction(() => window.location.pathname === '/', null, { timeout: 30_000 });
  await page.getByTestId('nav-bottom-bar').waitFor({ state: 'visible', timeout: 30_000 });
  const session = await page.evaluate(async () => (await fetch('/api/auth/session')).json());
  assert.equal(session.user?.id, userId, 'the browser must be signed in through the normal Web login');
  assert.equal(await page.getByTestId('text-error').count(), 0, 'the registration form should not show a verification error or challenge');
}

async function waitForCloudSave(page) {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="writer-save-status"]')?.textContent?.includes('Buluta kaydedildi'),
    null,
    { timeout: 30_000 },
  );
}

async function readWriterRecovery(page, owner, id) {
  return page.evaluate(({ owner, id }) => new Promise((resolve) => {
    const open = indexedDB.open('afilli-web-writer-recovery', 1);
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('drafts')) { db.close(); resolve(null); return; }
      const request = db.transaction('drafts', 'readonly').objectStore('drafts')
        .get(`afilli-writer-recovery:${owner}:${id}`);
      request.onsuccess = () => { db.close(); resolve(request.result ?? null); };
      request.onerror = () => { db.close(); resolve(null); };
    };
  }), { owner, id });
}

async function waitForWriterRecovery(page, owner, id, expectedText, present = true) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const raw = await readWriterRecovery(page, owner, id);
    if (present && typeof raw === 'string') {
      try {
        const recovery = JSON.parse(raw);
        if (recovery.document?.chapters?.some(chapter => chapter.html.includes(expectedText))) return recovery;
      } catch { /* keep waiting for a complete committed snapshot */ }
    } else if (!present && raw == null) return null;
    await page.waitForTimeout(100);
  }
  throw new Error(present
    ? `Web writer recovery did not retain: ${expectedText}`
    : 'Web writer recovery was not cleared after the server acknowledged the draft.');
}

async function waitForInitialWriterRecovery(page, owner, id) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const raw = await readWriterRecovery(page, owner, id);
    if (typeof raw === 'string') {
      try {
        const snapshot = JSON.parse(raw);
        if (snapshot?.baseRevision === 0 && snapshot.localId && Array.isArray(snapshot.document?.chapters)) return snapshot;
      } catch { /* wait for a complete initial snapshot */ }
    }
    await page.waitForTimeout(100);
  }
  throw new Error('New web drafts should be stored on-device before the first server save.');
}

async function waitForDirtyThenCloudSave(page) {
  await page.locator('[data-testid="writer-save-status"].dirty').waitFor({ state: 'visible', timeout: 10_000 });
  await waitForCloudSave(page);
}

async function waitForPath(page, pathPattern) {
  await page.waitForURL(pathPattern, { timeout: 30_000 });
}

async function exerciseBottomNavigation(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const destinations = [
    { button: 'link-tab-home', active: 'link-tab-home', path: '/', pattern: /\/$/ },
    { button: 'link-tab-books', active: 'link-tab-books', path: '/kesfet', pattern: /\/kesfet$/ },
    { button: 'link-tab-write', active: 'writer-tab-write', path: '/yazar', pattern: /\/yazar$/ },
    { button: 'writer-tab-messages', active: 'link-tab-messages', path: '/mesajlar', pattern: /\/mesajlar$/ },
    { button: 'link-tab-profile', active: 'link-tab-profile', path: '/profil', pattern: /\/profil$/ },
  ];

  for (const destination of destinations) {
    await page.getByTestId(destination.button).click();
    await waitForPath(page, destination.pattern);
    assert.equal(await page.getByTestId(destination.active).getAttribute('aria-current'), 'page', `${destination.path} should highlight its navigation item`);
    assert.equal(await page.locator('[data-testid="nav-bottom-bar"] a').count(), 5, 'all five navigation destinations should remain visible');
  }

  await page.getByTestId('link-tab-home').click();
  await waitForPath(page, /\/$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '/tmp/afilli-web-nav-phone.png', fullPage: false });
  const phoneBox = await page.getByTestId('nav-bottom-bar').boundingBox();
  assert.ok(phoneBox && phoneBox.width >= 340 && phoneBox.y + phoneBox.height <= 844, 'phone navigation should fit above the system safe area');

  await page.setViewportSize({ width: 1024, height: 768 });
  const tabletNav = page.getByTestId('nav-bottom-bar');
  const tabletBox = await tabletNav.boundingBox();
  assert.ok(tabletBox && tabletBox.width >= 940 && tabletBox.width <= 980, 'tablet navigation should grow with the viewport');
  assert.ok(tabletBox.y + tabletBox.height <= 768, 'tablet navigation should stay inside the viewport');
  await page.screenshot({ path: '/tmp/afilli-web-nav-tablet.png', fullPage: false });
  console.log('PASS web bottom navigation: all five routes, active states, phone/tablet sizing.');
}

async function assertDeleteControlIsVisible(page, viewportHeight) {
  const control = page.getByTestId('writer-manage-delete');
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  assert.ok(box, 'book deletion control must have a visible layout box');
  assert.ok(box.y >= 0 && box.y + box.height <= viewportHeight, 'book deletion control must fit inside the phone or tablet viewport');
  return box;
}

async function exerciseDeleteDialogKeyboard(page, {
  opener, openerTestId, dialog, cancel, confirm, bookId,
}) {
  let deleteRequestCount = 0;
  const countDeleteRequest = (request) => {
    if (request.method() === 'DELETE'
      && new URL(request.url()).pathname.endsWith(`/api/writer-books/${bookId}`)) deleteRequestCount += 1;
  };
  page.on('request', countDeleteRequest);
  try {
    await opener.click();
    await dialog.waitFor({ state: 'visible' });
    assert.ok(await dialog.evaluate((element) => element.contains(document.activeElement)),
      'opening the confirmation should move focus inside the dialog');
    assert.ok(await cancel.evaluate((element) => element === document.activeElement),
      'the safe cancel action should receive initial focus');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await confirm.evaluate((element) => element === document.activeElement),
      'Shift+Tab from the first dialog action should wrap to the last action');
    await page.keyboard.press('Tab');
    assert.ok(await cancel.evaluate((element) => element === document.activeElement),
      'Tab from the last dialog action should wrap to the first action');

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction((testId) => document.activeElement?.getAttribute('data-testid') === testId,
      openerTestId, { timeout: 5_000 });
    assert.equal(deleteRequestCount, 0, 'Escape before confirmation must not start a deletion request');
  } finally {
    page.off('request', countDeleteRequest);
  }
}

async function exerciseWriterFlows(page) {
  await page.evaluate(() => document.getElementById('replit-dev-banner')?.remove());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('link-tab-write').click();
  await waitForPath(page, /\/yazar$/);
  await page.getByTestId('writer-home-start').waitFor({ state: 'visible' });
  await page.getByTestId('writer-home-library').waitFor({ state: 'visible' });

  await page.getByTestId('writer-home-start').click();
  await waitForPath(page, /\/yazar\/kitap\/[0-9a-f-]+$/i);
  const originalId = new URL(page.url()).pathname.split('/').at(-1);
  const beforeFirstEdit = await requestWriterBook(originalId);
  assert.equal(beforeFirstEdit.status, 404, 'opening a blank editor must not create a server-side book');
  const initialRecovery = await waitForInitialWriterRecovery(page, userId, originalId);
  assert.equal(initialRecovery.document.title, '', 'the new draft should remain an empty, local-only record');
  const title = 'Gölgelerin Mirası';
  await page.getByTestId('writer-title-input').fill(title);
  await page.getByTestId('writer-more-toggle').click();
  await page.getByTestId('writer-age').selectOption('16');
  await waitForDirtyThenCloudSave(page);
  const firstCloudSave = await requestWriterBook(originalId);
  assert.equal(firstCloudSave.status, 200, 'the first meaningful edit should create the server draft');
  const savedFirstEdit = await firstCloudSave.json();
  assert.equal(savedFirstEdit.id, originalId, 'the first cloud save must preserve the local draft ID');
  assert.equal(savedFirstEdit.document.title, title);

  await page.getByTestId('writer-editor-bookshelf').click();
  await waitForPath(page, /\/yazar\/kitaplar$/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const originalRow = page.getByTestId(`writer-book-${originalId}`);
  await originalRow.waitFor({ state: 'visible' });
  await page.waitForFunction(
    ({ id, expectedTitle }) => document.querySelector(`[data-testid="writer-book-${id}"]`)?.textContent?.includes(expectedTitle),
    { id: originalId, expectedTitle: title },
    { timeout: 30_000 },
  );
  const shelfText = (await originalRow.textContent()) ?? '';
  assert.ok(shelfText.includes(title), `autosaved title should appear in the bookshelf; row text was "${shelfText}"`);
  const shelfSearch = page.getByTestId('writer-shelf-search');
  await shelfSearch.fill('does not match');
  await page.getByText('Eşleşen kitap yok').waitFor({ state: 'visible' });
  assert.equal(await originalRow.isVisible(), false, 'search should hide non-matching books');
  await shelfSearch.fill(title);
  await originalRow.waitFor({ state: 'visible' });
  await page.getByTestId('writer-shelf-filter-draft').click();
  assert.equal(await originalRow.isVisible(), true, 'draft filter should keep the saved draft visible');
  await page.getByTestId('writer-shelf-filter-published').click();
  assert.equal(await originalRow.isVisible(), false, 'published filter should hide a draft');
  await page.getByTestId('writer-shelf-filter-all').click();
  await shelfSearch.fill('');
  await page.getByTestId('writer-shelf-sort').selectOption('title');
  assert.ok(await page.locator('.writer-library-stats').textContent(), 'bookshelf should show library summary counts');
  await exerciseDeleteDialogKeyboard(page, {
    opener: page.getByTestId(`writer-book-delete-open-${originalId}`),
    openerTestId: `writer-book-delete-open-${originalId}`,
    dialog: page.getByTestId(`writer-book-delete-dialog-${originalId}`),
    cancel: page.getByTestId(`writer-book-delete-cancel-${originalId}`),
    confirm: page.getByTestId(`writer-book-delete-confirm-${originalId}`),
    bookId: originalId,
  });
  await originalRow.waitFor({ state: 'visible' });
  await originalRow.click();
  await waitForPath(page, new RegExp(`/yazar/kitap/${originalId}$`));
  await page.getByTestId('writer-title-input').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('writer-title-input').inputValue(), title, 'reopened book should load the saved title');

  await page.getByTestId('writer-cover-empty-upload').locator('input[type="file"]').setInputFiles({
    name: 'browser-crop.png',
    mimeType: 'image/png',
    buffer: await sharp({ create: { width: 800, height: 1200, channels: 3, background: '#804050' } }).png().toBuffer(),
  });
  await page.getByTestId('writer-cover-crop').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Sağa döndür' }).click();
  await page.getByRole('button', { name: 'Yakınlaştır' }).click();
  await page.getByTestId('writer-cover-crop-apply').click();
  await page.getByTestId('writer-cover-crop').waitFor({ state: 'hidden' });
  await waitForCloudSave(page);

  await page.getByRole('button', { name: 'Hazır kapaklar' }).click();
  const preset = page.locator('.preset-dialog .preset-item').first();
  await preset.waitFor({ state: 'visible', timeout: 30_000 });
  const presetTitle = (await preset.locator('span').textContent())?.trim();
  assert.ok(presetTitle, 'at least one built-in cover should be available');
  await preset.click();
  await page.waitForFunction(() => document.querySelector('.cover-editor .writer-cover')?.getAttribute('style')?.includes('writer-covers/'));

  await page.getByRole('button', { name: 'Kategori seç' }).click();
  await page.getByRole('checkbox', { name: 'Aşk' }).click();
  await page.locator('#writer-desc').fill('Otomatik tarayıcı testinde oluşturulmuş geçici kitap.');
  const chapterBody = page.frameLocator('iframe.rich-editor-frame').locator('#writing');
  await chapterBody.fill('Bu bölüm yalnızca zzxxqwe geliştirme ortamındaki tarayıcı testinde oluşturuldu.');
  await page.getByTestId('writer-draft-save').click();
  await waitForCloudSave(page);
  assert.equal(await page.getByTestId('writer-first-publication-share').count(), 0,
    'saving a draft must not show the first-publication share dialog');
  await page.getByTestId('writer-format-more').click();
  await page.getByTestId('writer-spellcheck').click();
  await page.getByTestId('writer-spell-results').waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByTestId('writer-spell-results').getByText('zzxxqwe', { exact: false }).waitFor({ state: 'visible' });
  await page.getByTestId('writer-format-more').click();
  await page.getByTestId('writer-voice-open').click();
  await page.getByTestId('writer-voice-dialog').waitFor({ state: 'visible' });
  if (await page.getByTestId('writer-voice-consent').count()) {
    assert.equal(await page.getByTestId('writer-voice-start').isDisabled(), true,
      'web voice recording must not start before explicit consent');
    await page.getByTestId('writer-voice-consent').check();
    assert.equal(await page.getByTestId('writer-voice-start').isDisabled(), false);
  }
  await page.getByTestId('writer-voice-dialog').getByRole('button', { name: 'Kapat' }).click();
  await page.getByTestId('writer-voice-dialog').waitFor({ state: 'hidden' });

  await page.screenshot({ path: '/tmp/afilli-writer-phone-editor.png', fullPage: false });
  const currentBookResponse = await requestWriterBook(originalId);
  assert.equal(currentBookResponse.status, 200);
  const draftBook = await currentBookResponse.json();
  let firstPublicationResponse = true;
  await page.route(new URL(`/api/writer-books/${originalId}/publication`, appOrigin).href, async (route) => {
    const input = route.request().postDataJSON();
    const publication = ['publish', 'publishChapter'].includes(input.action) ? 'published' : 'draft';
    const document = {
      ...draftBook.document,
      chapters: draftBook.document.chapters.map((chapter) => ({
        ...chapter,
        status: input.action === 'publishChapter'
          ? chapter.id === input.chapterId ? 'published' : 'draft'
          : publication === 'published' ? 'published' : 'draft',
      })),
    };
    const firstPublication = ['publish', 'publishChapter'].includes(input.action) && firstPublicationResponse;
    if (firstPublication) firstPublicationResponse = false;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...draftBook,
        document,
        publication,
        publishedAt: publication === 'published' ? new Date().toISOString() : null,
        firstPublication,
      }),
    });
  });
  await page.route('https://afilli.site/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes('/api/writer-covers/')) {
      return route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="180"><rect width="120" height="180" fill="#42151b"/><path d="M22 150 98 30 65 145 53 122Z" fill="#d2b56e"/></svg>',
      });
    }
    return route.abort();
  });
  await page.locator('.publish-button').click();
  const shareDialog = page.getByTestId('writer-first-publication-share');
  await shareDialog.waitFor({ state: 'visible', timeout: 30_000 });
  assert.ok((await shareDialog.textContent()).includes(
    'Tebrikler! Kitabın başarıyla yayınlandı. Şimdi kitabını sosyal medyada paylaşarak daha fazla okuyucuya ulaşabilirsin.',
  ));
  assert.equal(await page.getByTestId('writer-share-link').inputValue(),
    `https://afilli.site/api/share/books/${encodeURIComponent(originalId)}`);
  assert.match(await page.getByTestId('writer-share-message').inputValue(), /Yazar: @.+Afilli’de oku:/s,
    'share text should include the author username and public book link');
  await page.screenshot({ path: '/tmp/afilli-first-publication-share-phone.png', fullPage: false });
  await page.getByTestId('writer-share-instagram').click();
  await page.waitForFunction(() => window.__writerSharePayloads?.length === 1);
  await page.getByTestId('writer-share-tiktok').click();
  await page.waitForFunction(() => window.__writerSharePayloads?.length === 2);
  await page.getByTestId('writer-share-telegram').click();
  await page.waitForFunction(() => window.__writerOpenedShares?.length === 1);
  const sharePayloads = await page.evaluate(() => window.__writerSharePayloads);
  assert.equal(sharePayloads[0].title, title);
  assert.match(sharePayloads[0].text, /Yazar: @/);
  assert.equal(sharePayloads[0].url, `https://afilli.site/api/share/books/${encodeURIComponent(originalId)}`);
  const openedShares = await page.evaluate(() => window.__writerOpenedShares);
  assert.match(openedShares[0], /^https:\/\/t\.me\/share\/url\?/);
  await page.getByTestId('writer-share-close').evaluate((button) => button.click());
  await shareDialog.waitFor({ state: 'hidden' });
  await page.getByTestId('writer-open-recommendation').waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByTestId('writer-save-status').waitFor({ state: 'visible' });

  await page.getByTestId('writer-open-recommendation').click();
  const promotionDialog = page.getByTestId('dialog-book-promotion-payment');
  await promotionDialog.waitFor({ state: 'visible', timeout: 30_000 });
  assert.ok((await promotionDialog.textContent()).includes('Ücretli kitap tanıtımı'));
  await promotionDialog.getByRole('button', { name: 'Pencereyi kapat' }).click();
  await promotionDialog.waitFor({ state: 'hidden' });

  await page.getByTestId('writer-publish').click();
  await page.locator('.confirm-card .writer-button.danger').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="writer-save-status"]')?.textContent?.includes('Kitap yayından kaldırıldı'));
  assert.equal(await page.getByTestId('writer-first-publication-share').count(), 0,
    'unpublishing must not show the first-publication dialog');
  await page.getByTestId('writer-publish').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="writer-save-status"]')?.textContent?.includes('Kitabın yayınlandı!'));
  assert.equal(await page.getByTestId('writer-first-publication-share').count(), 0,
    're-publishing an already released book must not show the first-publication dialog again');
  await page.getByTestId('writer-editor-bookshelf').click();
  await waitForPath(page, /\/yazar\/kitaplar$/);
  assert.equal(await page.locator('[data-testid="nav-bottom-bar"] a').count(), 5, 'writer bottom navigation should expose five destinations');
  const copyButton = page.getByRole('button', { name: `${title} kitabını kopyala` });
  await copyButton.waitFor({ state: 'visible' });
  await copyButton.click();
  await waitForPath(page, /\/yazar\/kitap\/[0-9a-f-]+$/i);
  const copyId = new URL(page.url()).pathname.split('/').at(-1);
  assert.notEqual(copyId, originalId, 'copy should have its own book id');

  await page.setViewportSize({ width: 360, height: 640 });
  await page.waitForTimeout(150);
  const deleteButtonBox = await assertDeleteControlIsVisible(page, 640);
  const bottomNavBox = await page.getByTestId('nav-bottom-bar').boundingBox();
  assert.ok(bottomNavBox, 'bottom navigation should be visible on a compact phone');
  assert.ok(deleteButtonBox.y + deleteButtonBox.height <= bottomNavBox.y, 'book deletion control must stay above the fixed bottom navigation');

  await page.screenshot({ path: '/tmp/afilli-writer-phone-delete.png', fullPage: false });
  const deleteDialog = page.getByTestId('writer-delete-book-dialog');
  await exerciseDeleteDialogKeyboard(page, {
    opener: page.getByTestId('writer-manage-delete'),
    openerTestId: 'writer-manage-delete',
    dialog: deleteDialog,
    cancel: page.getByTestId('writer-delete-book-cancel'),
    confirm: page.getByTestId('writer-delete-book-confirm'),
    bookId: copyId,
  });
  assert.match(page.url(), new RegExp(`/yazar/kitap/${copyId}$`), 'Escape should keep the editor book open');

  await page.getByTestId('writer-manage-delete').click();
  await deleteDialog.waitFor({ state: 'visible' });
  await page.screenshot({ path: '/tmp/afilli-writer-phone-delete-dialog.png', fullPage: false });
  await waitForCloudSave(page);
  const staleTitle = await page.getByTestId('writer-title-input').inputValue();
  const staleChapterText = await page.frameLocator('iframe.rich-editor-frame').locator('#writing').innerText();
  await page.evaluate((bookId) => {
    const originalFetch = window.fetch.bind(window);
    const testWindow = window;
    testWindow.__writerDeleteStarted = false;
    testWindow.__releaseWriterDelete = null;
    window.fetch = (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request?.url ?? String(input), window.location.href);
      const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
      if (method === 'DELETE' && url.pathname.endsWith(`/api/writer-books/${bookId}`)) {
        testWindow.__writerDeleteStarted = true;
        return new Promise((resolve, reject) => {
          testWindow.__releaseWriterDelete = () => {
            window.fetch = originalFetch;
            originalFetch(input, init).then(resolve, reject);
          };
        });
      }
      return originalFetch(input, init);
    };
  }, copyId);
  await page.getByTestId('writer-delete-book-confirm').click();
  await page.waitForFunction(() => window.__writerDeleteStarted === true);
  await page.keyboard.press('Escape');
  await deleteDialog.waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('writer-delete-book-cancel').isDisabled(), true,
    'the dialog should remain locked while deletion is in progress');

  const currentResponse = await requestWriterBook(copyId);
  assert.equal(currentResponse.status, 200, 'the server should return the current book before simulating another device');
  const currentBook = await currentResponse.json();
  const latestTitle = `${currentBook.document.title} — güncel sürüm`;
  const latestChapterText = 'Diğer cihazda güncellenen bölüm metni.';
  const latestDocument = {
    ...currentBook.document,
    title: latestTitle,
    chapters: currentBook.document.chapters.map((chapter, index) => index === 0
      ? { ...chapter, html: `<p>${latestChapterText}</p>` }
      : chapter),
  };
  const updateResponse = await requestWriterBook(copyId, 'PUT', {
    document: latestDocument,
    expectedRevision: currentBook.revision,
    saveId: randomUUID(),
    localId: currentBook.localId,
  });
  const latestBook = await updateResponse.json();
  assert.equal(updateResponse.status, 200, `the second-device update should succeed: ${JSON.stringify(latestBook)}`);
  let staleDeleteStatus = null;
  const onResponse = response => {
    const request = response.request();
    if (request.method() === 'DELETE' && new URL(response.url()).pathname.endsWith(`/api/writer-books/${copyId}`)) {
      staleDeleteStatus = response.status();
    }
  };
  page.on('response', onResponse);
  await page.evaluate(async () => { await window.__releaseWriterDelete?.(); });
  const deleteError = deleteDialog.locator('.error-copy[role="alert"]');
  await deleteError.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(() => window.location.pathname.startsWith('/yazar/kitap/'));
  page.off('response', onResponse);
  assert.equal(staleDeleteStatus, 409, 'the stale delete request should return a conflict');
  assert.match(await deleteError.textContent(), /başka bir cihazda değişti/i);
  assert.equal(await page.getByTestId('writer-delete-book-cancel').isDisabled(), false,
    'the confirmation should become usable after the conflict response');
  assert.equal(await page.getByTestId('writer-title-input').inputValue(), staleTitle,
    'the open editor content should remain visible after a stale-delete conflict');
  assert.equal(await page.frameLocator('iframe.rich-editor-frame').locator('#writing').innerText(), staleChapterText,
    'the current chapter text should remain visible after a stale-delete conflict');
  const persisted = await pool.query(
    'SELECT writer_revision,writer_data FROM authored_books WHERE id=$1 AND author_id=$2',
    [copyId, userId],
  );
  assert.equal(persisted.rowCount, 1, 'a rejected stale delete must preserve the book row');
  assert.equal(persisted.rows[0].writer_revision, latestBook.revision);
  assert.deepEqual(persisted.rows[0].writer_data, latestDocument,
    'the newer database contents must survive the rejected stale delete');
  const noTombstone = await pool.query('SELECT 1 FROM writer_book_deletions WHERE book_id=$1', [copyId]);
  assert.equal(noTombstone.rowCount, 0, 'a rejected stale delete must not leave a deletion tombstone');

  const latestButton = page.getByTestId('writer-delete-book-load-latest');
  await latestButton.waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('writer-delete-book-confirm').isDisabled(), true,
    'a stale revision must not be deleted again before the latest version is loaded');
  await latestButton.click();
  await page.getByTestId('writer-delete-book-latest-loaded').waitFor({ state: 'visible' });
  await page.frameLocator('iframe.rich-editor-frame').locator('#writing')
    .getByText(latestChapterText, { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('writer-title-input').inputValue(), latestTitle,
    'the explicit recovery action should load the latest server title');
  assert.equal(await page.frameLocator('iframe.rich-editor-frame').locator('#writing').innerText(), latestChapterText,
    'the explicit recovery action should load the latest server chapter');
  const localRecovery = await waitForWriterRecovery(
    page, userId, copyId, staleChapterText.trim().slice(0, 12),
  );
  assert.equal(localRecovery.document.title, staleTitle,
    'the displaced local title must be backed up before the latest version replaces it');
  assert.equal(localRecovery.baseRevision, currentBook.revision,
    'the preserved local copy must retain its original revision as a conflict, not replay as a save');
  assert.notEqual(localRecovery.document.chapters[0].html, latestDocument.chapters[0].html,
    'the recovery copy must keep the local chapter rather than silently adopting remote text');

  let retryDeleteRevision = null;
  const onRetryDelete = request => {
    if (request.method() !== 'DELETE' || !new URL(request.url()).pathname.endsWith(`/api/writer-books/${copyId}`)) return;
    try { retryDeleteRevision = request.postDataJSON()?.expectedRevision ?? null; } catch { /* no request body */ }
  };
  page.on('request', onRetryDelete);
  await page.getByTestId('writer-delete-book-confirm').click();
  await waitForPath(page, /\/yazar\/kitaplar$/);
  page.off('request', onRetryDelete);
  assert.equal(retryDeleteRevision, latestBook.revision,
    'the second confirmation must use the latest server revision');
  await page.getByTestId(`writer-book-${originalId}`).waitFor({ state: 'visible' });
  await page.getByTestId(`writer-book-${copyId}`).waitFor({ state: 'detached' });
  assert.equal(await readWriterRecovery(page, userId, copyId), null,
    'the explicit final deletion should also remove the device recovery copy');
  await page.getByTestId('writer-deleted-toggle').click();
  await page.getByTestId(`writer-deleted-book-${copyId}`).waitFor({ state: 'visible' });
  await page.getByTestId(`writer-restore-book-${copyId}`).click();
  await page.getByTestId(`writer-book-${copyId}`).waitFor({ state: 'visible' });
  await page.getByTestId('writer-deleted-toggle').click();
  await page.getByTestId(`writer-deleted-book-${copyId}`).waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 834, height: 1112 });
  await page.getByTestId('writer-tab-write').click();
  await waitForPath(page, /\/yazar$/);
  await page.getByTestId('writer-home-library').click();
  await waitForPath(page, /\/yazar\/kitaplar$/);
  await page.getByTestId(`writer-book-${originalId}`).waitFor({ state: 'visible' });
  await page.getByTestId(`writer-book-${originalId}`).click();
  await waitForPath(page, new RegExp(`/yazar/kitap/${originalId}$`));
  const tabletDeleteBox = await assertDeleteControlIsVisible(page, 1112);
  assert.ok(tabletDeleteBox.width > 0 && tabletDeleteBox.height > 0);
  assert.equal(await page.getByTestId('nav-bottom-bar').locator('a').count(), 5);

  await page.screenshot({ path: '/tmp/afilli-writer-tablet-editor.png', fullPage: false });

  // Keep the app reachable while the writer API is disconnected. This lets the
  // test reload the real Web route and verify its IndexedDB recovery snapshot.
  const blockWriterApi = url => new URL(url).pathname === `/api/writer-books/${originalId}`;
  await page.context().route(blockWriterApi, route => route.abort('failed'));
  const offlineText = 'Ağ kesilince de saklanacak Web taslağı.';
  await chapterBody.fill(offlineText);
  await waitForWriterRecovery(page, userId, originalId, offlineText);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('writer-title-input').waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(
    () => document.querySelector('[data-testid="writer-save-status"]')?.textContent?.includes('Çevrimdışı — kurtarılan kopya'),
    null,
    { timeout: 30_000 },
  );
  assert.ok((await chapterBody.innerText()).includes(offlineText),
    'reloading while the writer API is unavailable must restore the local chapter text');
  const serverBeforeReconnectResponse = await requestWriterBook(originalId);
  assert.equal(serverBeforeReconnectResponse.status, 200);
  const serverBeforeReconnect = await serverBeforeReconnectResponse.json();
  assert.ok(!serverBeforeReconnect.document.chapters[0].html.includes(offlineText),
    'the test should keep the offline draft local until reconnection');

  await page.context().unroute(blockWriterApi);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitForCloudSave(page);
  const serverAfterReconnectResponse = await requestWriterBook(originalId);
  assert.equal(serverAfterReconnectResponse.status, 200);
  const serverAfterReconnect = await serverAfterReconnectResponse.json();
  assert.equal(serverAfterReconnect.document.title, title, 'offline recovery must preserve book metadata');
  assert.ok(serverAfterReconnect.document.genres.length > 0, 'offline recovery must preserve book genres');
  assert.ok(serverAfterReconnect.document.cover, 'offline recovery must preserve the selected cover');
  assert.ok(serverAfterReconnect.document.chapters[0].html.includes(offlineText),
    'reconnection should safely sync the recovered chapter to the signed-in account');
  await waitForWriterRecovery(page, userId, originalId, offlineText, false);

  const publishedPreviewDocument = {
    ...serverAfterReconnect.document,
    chapters: serverAfterReconnect.document.chapters.map((chapter) => ({ ...chapter, status: 'published' })),
  };
  await pool.query(
    `UPDATE authored_books
       SET publication='published',published_data=$1::jsonb,published_at=now(),publication_first_at=now()
       WHERE id=$2 AND author_id=$3`,
    [JSON.stringify(publishedPreviewDocument), originalId, userId],
  );
  const previewResponse = await fetch(new URL(`/api/share/books/${originalId}`, appOrigin));
  assert.equal(previewResponse.status, 200, 'a synthetic public book should return its social preview');
  assert.match(previewResponse.headers.get('content-type') ?? '', /text\/html/);
  const previewHtml = await previewResponse.text();
  const authorRow = await pool.query('SELECT handle FROM community_users WHERE id=$1', [userId]);
  assert.ok(previewHtml.includes(`og:title" content="${title} · Afilli"`));
  assert.ok(previewHtml.includes(`Yazar: @${authorRow.rows[0].handle}`));
  assert.match(previewHtml, /og:image" content="https:\/\/afilli\.site\/api\/writer-covers\//);
  assert.ok(previewHtml.includes(`og:url" content="https://afilli.site/kitap/${originalId}"`));
  assert.ok(previewHtml.includes(`window.location.replace("https://afilli.site/kitap/${originalId}")`));
  const publishedBookResponse = await fetch(new URL(`/api/authored-books/${originalId}`, appOrigin), {
    headers: { Authorization: `Bearer ${verifiedToken}`, 'X-Afilli-Actor': userId },
  });
  assert.equal(publishedBookResponse.status, 200);
  const publishedBook = await publishedBookResponse.json();
  const firstPublishedChapter = publishedBook.chapters.find(chapter => chapter.status === 'published');
  assert.ok(firstPublishedChapter?.id, 'published book should expose at least one readable chapter');
  await page.goto(new URL(`/kitap/${originalId}`, appOrigin).href, { waitUntil: 'domcontentloaded' });
  const mappedBookCover = page.getByAltText('Gölgelerin Mirası kapağı');
  await mappedBookCover.waitFor({ state: 'visible' });
  const mappedCoverDetails = await mappedBookCover.evaluate((image) => ({
    src: image.currentSrc,
    width: image.naturalWidth,
    height: image.naturalHeight,
    fit: getComputedStyle(image).objectFit,
  }));
  assert.match(mappedCoverDetails.src, /maslak/);
  assert.deepEqual([mappedCoverDetails.width, mappedCoverDetails.height], [1024, 1535]);
  assert.equal(mappedCoverDetails.fit, 'contain', 'the original cover must not be cropped');
  await page.getByTestId('button-share-book').click();
  await page.waitForFunction(() => window.__writerSharePayloads?.length === 1);
  assert.equal((await page.evaluate(() => window.__writerSharePayloads[0])).url,
    `https://afilli.site/api/share/books/${encodeURIComponent(originalId)}`);
  await page.goto(new URL(`/oku/${originalId}/${firstPublishedChapter.id}`, appOrigin).href, { waitUntil: 'domcontentloaded' });
  const mappedChapterArtwork = page.getByTestId('reader-chapter-photo');
  await mappedChapterArtwork.waitFor({ state: 'visible' });
  const mappedChapterDetails = await mappedChapterArtwork.evaluate((image) => ({
    src: image.currentSrc,
    width: image.naturalWidth,
    height: image.naturalHeight,
    fit: getComputedStyle(image).objectFit,
  }));
  assert.match(mappedChapterDetails.src, /maslak/);
  assert.deepEqual([mappedChapterDetails.width, mappedChapterDetails.height], [1024, 1535]);
  assert.equal(mappedChapterDetails.fit, 'contain', 'the MASLAK portrait chapter image must not be cropped');
  await page.getByTestId('button-reader-settings').click();
  await page.getByTestId('reader-typeface-serif').click();
  await page.getByTestId('reader-spacing-1.5').click();
  assert.match(await page.getByTestId('text-chapter-body').getAttribute('style'), /font-family: var\(--app-font-serif\)/);
  await page.getByTestId('button-surface-altin').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="button-surface-altin"]')?.getAttribute('aria-pressed') === 'true');
  assert.ok((await page.getByTestId('reader-surface-root').getAttribute('style'))?.includes('background'),
    'reader surface selection should render its background');
  await pool.query(
    `UPDATE authored_books
       SET publication='draft',published_data=NULL,published_at=NULL,publication_first_at=NULL
       WHERE id=$1 AND author_id=$2`,
    [originalId, userId],
  );
  const privatePreviewResponse = await fetch(new URL(`/api/share/books/${originalId}`, appOrigin));
  assert.equal(privatePreviewResponse.status, 404, 'draft books must not expose share preview metadata');

  assert.deepEqual(pageErrors, [], 'writer routes must not throw browser runtime errors');
  console.log('PASS writer browser flow: first-publication share actions, public-only preview metadata, phone/tablet editor, offline recovery, copy and safe cleanup.');
}

async function removeDisposableAccount() {
  if (!userId) {
    const found = await pool.query(
      `SELECT a.user_id FROM afilli_auth_accounts a
       JOIN community_users u ON u.id=a.user_id WHERE a.email=$1 AND u.nickname=$2 LIMIT 1`,
      [email, nickname],
    );
    userId = found.rows[0]?.user_id;
  }
  if (!userId) return;
  if (!email.startsWith('test-auto-') || !/^TEST-AUTO-[A-F0-9]{5}$/.test(nickname) || !userId.startsWith('af_')) {
    throw new Error('Refusing cleanup because the target is not the generated test account.');
  }

  const requestId = randomUUID();
  rememberAuthLimit('delete-own-account', userId);
  rememberAuthLimit('account-deletion-status', requestId);
  if (verifiedToken) {
    try {
      const response = await fetch(new URL('/api/auth/account', appOrigin), {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${verifiedToken}`,
          'X-Afilli-Client': 'native',
        },
        body: JSON.stringify({ password, confirmation: nickname, requestId }),
      });
      accountCleaned = response.status === 204;
    } catch {
      accountCleaned = false;
    }
  }

  if (!accountCleaned) {
    await transaction(async (db) => deleteOwnAccount(db, userId, nickname, requestId));
    accountCleaned = true;
  }
  const receipt = await postJson(new URL('/api/auth/account/deletion-status', appOrigin), { requestId });
  assert.equal(receipt.status, 200);
  assert.equal((await receipt.json()).deleted, true, 'synthetic account cleanup should be recorded');
}

try {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH ?? '/repl/tools/bin/chromium',
    args: ['--no-sandbox'],
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.__writerSharePayloads = [];
    window.__writerOpenedShares = [];
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (payload) => { window.__writerSharePayloads.push(payload); },
    });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
    window.open = (url) => { window.__writerOpenedShares.push(String(url)); return null; };
  });
  await registerThroughWebUi(page, context);
  if (process.env.WRITER_E2E_SKIP_BOTTOM_NAV !== '1') await exerciseBottomNavigation(page);
  await exerciseWriterFlows(page);
  await context.close();
} finally {
  if (browser) await browser.close();
  await removeDisposableAccount();
  if (authLimitKeys.size) {
    await pool.query('DELETE FROM afilli_auth_limits WHERE key=ANY($1::text[])', [[...authLimitKeys]]);
  }
  await pool.end();
  if (!accountCleaned && userId) throw new Error('Disposable writer account was not cleaned.');
}
