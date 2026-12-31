import app from "./app";
import { createServer } from 'node:http';
import { pool } from '@workspace/db';
import { attachThemeSocketServer } from './lib/theme-realtime';
import { attachOkeySocketServer } from './lib/okey-realtime';
import { logger } from "./lib/logger";
import { bootstrapAdministrator } from './lib/admin-bootstrap';
import { getWriterCleanupHealth, recordWriterCleanupAlertTransition } from './lib/writer-cleanup-health';
import { assertAuthReleaseReady } from './lib/auth-release';
import { ensureAuthWebSessionBindingSchema } from './lib/auth-web-session-schema';
import { cleanDeletedAccountMedia } from './lib/admin-account-delete';
import { assertBookCommunitySchema } from './lib/book-community-schema';
import { assertDirectMessageSchema } from './lib/direct-messages';
import { assertGifLibrarySchema } from './lib/gif-library';
import { assertKlipyDiagnosticsSchema } from './lib/klipy-diagnostics';
import { assertPremiumSchema, revokeLegacyStorePremiumAccess, schedulePremiumExpiryReminders } from './lib/premium';
import { assertAccountAppealsSchema } from './lib/account-appeals';
import { purgeDirectPhotoQueue, sweepExpiredDirectMedia } from './lib/direct-media';
import { recordWriterPopularitySnapshot, syncWriterPopularityBadgeNotifications } from './lib/writer-achievements';
import {
  assertCommunityChatSchema, ensureChatRoomPrivateReadSchema, ensureCommunityChatGuestSessionsSchema, ensureCommunityChatPreferencesSchema,
  ensureCommunityChatRoomRequestStatusSchema, ensureWriterChatRoom,
} from './lib/community-chat-read';
import { ensureStaffRoleAppearanceSchema, ensureStaffRoleSchema } from './lib/staff-role-schema';
import { ensureLocaleSchema } from './lib/locale-schema';
import { purgeExpiredAccountTranslations, purgeExpiredPublicSeoTranslations } from './lib/content-translation';
import { sweepCommunityChatMedia } from './lib/community-chat-media';
import { sweepExpiredCommunityChatRooms, sweepExpiringCommunityChatRoomWarnings, assertCommunityChatRoomWarningSchema } from './lib/community-chat-room-expiry';
import { assertVideoSchema, sweepVideoMedia } from './lib/video-cleanup';
import { sweepScheduledBookRemovals } from './lib/book-publication';
import { bookRemovalWorkerHealth } from './lib/book-removal-worker-health';
import { assertAfilliBotSchema, ensureAfilliBotIdentity } from './lib/afilli-bot-identity';
import {
  ensureCommunityChatTermModerationSchema, sweepExpiredCommunityChatTermMutes,
} from './lib/community-chat-term-moderation';
import { assertCommunityChatMembershipSchema } from './lib/community-chat-membership-schema';
import { sweepDueCommunityChatMembershipActivationNotices } from './lib/community-chat-membership-notices';
import { processPushNotificationQueue } from './lib/push-notifications';
import { processExpiredOkeyTurns } from './lib/okey-service';

const visualStoryIsolatedTestMode = process.env.VISUAL_STORY_TEST_DISABLE_BACKGROUND_WORKERS === '1';
if (visualStoryIsolatedTestMode && (
  process.env.NODE_ENV !== 'development' ||
  process.env.REPLIT_DEPLOYMENT === '1' ||
  !process.env.VISUAL_STORY_TEST_DATABASE_URL ||
  process.env.DATABASE_URL !== process.env.VISUAL_STORY_TEST_DATABASE_URL
)) {
  throw new Error('Visual Story test worker suppression requires the dedicated development test database.');
}

// Do not accept production traffic with an incomplete legacy-account transition.
if (process.env.NODE_ENV !== 'production') await ensureAuthWebSessionBindingSchema();
await assertAuthReleaseReady();
await assertKlipyDiagnosticsSchema();
await assertAfilliBotSchema();
await ensureAfilliBotIdentity();
await ensureStaffRoleSchema();
await ensureStaffRoleAppearanceSchema();
await ensureLocaleSchema();
await purgeExpiredAccountTranslations().catch((error: unknown) => {
  logger.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Expired translations could not be removed during startup');
});
await purgeExpiredPublicSeoTranslations().catch((error: unknown) => {
  logger.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Expired public SEO translations could not be removed during startup');
});
await bootstrapAdministrator().catch((error: unknown) => {
  logger.error({ errorType: error instanceof Error ? error.name : 'Unknown' },
    'İlk yönetici kurulumu tamamlanamadı; yönetici işlemleri kapalı kalır');
});
if (process.env.NODE_ENV === 'production') {
  await assertBookCommunitySchema();
  await assertDirectMessageSchema();
  await assertGifLibrarySchema();
  await assertPremiumSchema();
  const revokedStoreAccess = await revokeLegacyStorePremiumAccess();
  if (revokedStoreAccess) {
    logger.info({ count: revokedStoreAccess }, 'Eski mağaza kaynaklı Premium erişimleri kapatıldı; işlem iade değildir');
  }
  await assertAccountAppealsSchema();
  await assertCommunityChatSchema();
  await assertCommunityChatRoomWarningSchema();
  await assertVideoSchema();
}
if (!visualStoryIsolatedTestMode) {
  setInterval(() => {
    void purgeExpiredAccountTranslations().catch((error: unknown) => {
      logger.warn({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Expired translations could not be removed');
    });
  }, 24 * 60 * 60_000).unref();
}
if (process.env.NODE_ENV !== 'production') {
  // The dev database can be older than the checked-in schema after a project merge.
  await ensureChatRoomPrivateReadSchema();
  await ensureCommunityChatGuestSessionsSchema();
  await ensureCommunityChatPreferencesSchema();
  await ensureCommunityChatRoomRequestStatusSchema();
  await ensureCommunityChatTermModerationSchema();
  await ensureWriterChatRoom();
}
await assertCommunityChatMembershipSchema();

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

if (visualStoryIsolatedTestMode) {
  app.get('/api/__test/shutdown-drain', (_req, res) => {
    res.setHeader('X-Test-Request-State', 'started');
    res.flushHeaders();
    const responseTimer = setTimeout(() => {
      res.end(JSON.stringify({ completed: true }));
    }, 1500);
    res.once('close', () => clearTimeout(responseTimer));
  });
}

const httpServer = createServer(app);
const themeSocketServer = attachThemeSocketServer(httpServer);
const okeySocketServer = attachOkeySocketServer(httpServer);
let activeHttpRequests = 0;
let shutdownStarted = false;
httpServer.on('request', (_req, res) => {
  activeHttpRequests += 1;
  let requestFinished = false;
  const markRequestFinished = () => {
    if (requestFinished) return;
    requestFinished = true;
    activeHttpRequests -= 1;
    if (shutdownStarted && activeHttpRequests === 0) httpServer.closeAllConnections();
  };
  res.once('finish', markRequestFinished);
  res.once('close', markRequestFinished);
});
httpServer.once('error', (err) => {
  logger.error({ err }, "Error listening on port");
  process.exit(1);
});
httpServer.listen(port, () => {
  logger.info({ port }, "Server listening");
  let okeyTurnTimer: NodeJS.Timeout | null = null;
  let processingOkeyTurns = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    if (okeyTurnTimer) clearInterval(okeyTurnTimer);
    httpServer.close((error) => {
      if (error) {
        process.exitCode = 1;
        logger.error({ err: error }, 'API server could not close cleanly');
      }
      void pool.end().then(() => {
        logger.info('API server shutdown complete');
      }).catch((poolError: unknown) => {
        process.exitCode = 1;
        logger.error({ err: poolError }, 'Database connections could not close cleanly');
      });
    });
    httpServer.closeIdleConnections();
    if (activeHttpRequests === 0) httpServer.closeAllConnections();
    themeSocketServer.engine.close();
    okeySocketServer.engine.close();
    logger.info({ signal }, 'API server is draining requests and rejecting new connections');
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  if (visualStoryIsolatedTestMode) {
    logger.info('Background workers disabled for isolated Visual Story test server');
    return;
  }
  logger.info('Starting API background workers');
  void processPushNotificationQueue();
  const pushNotificationTimer = setInterval(() => void processPushNotificationQueue(), 10_000);
  pushNotificationTimer.unref();
  const processOkeyTimeouts = async () => {
    if (processingOkeyTurns || shutdownStarted) return;
    processingOkeyTurns = true;
    try {
      const processed = await processExpiredOkeyTurns();
      if (processed) logger.info({ processed }, 'Expired Okey turns were auto-played');
    } catch (error) {
      logger.error({ err: error }, 'Expired Okey turn worker failed');
    } finally {
      processingOkeyTurns = false;
    }
  };
  void processOkeyTimeouts();
  okeyTurnTimer = setInterval(() => void processOkeyTimeouts(), 5_000);
  okeyTurnTimer.unref();
  let removingScheduledBooks = false;
  const removeScheduledBooks = async () => {
    if (removingScheduledBooks) return;
    removingScheduledBooks = true;
    bookRemovalWorkerHealth.started();
    try {
      await sweepScheduledBookRemovals();
      bookRemovalWorkerHealth.succeeded();
    }
    catch (error) {
      bookRemovalWorkerHealth.failed();
      logger.error({ err: error }, 'Planlanan kitap kaldırmaları uygulanamadı; yeniden denenecek');
    }
    finally { removingScheduledBooks = false; }
  };
  void removeScheduledBooks();
  setInterval(() => { void removeScheduledBooks(); }, 15_000).unref();
  let cleaningAccountMedia = false;
  const cleanAccountMedia = async () => {
    if (cleaningAccountMedia) return;
    cleaningAccountMedia = true;
    try { await cleanDeletedAccountMedia(); }
    catch { logger.warn({ warning: 'account_media_cleanup_unavailable' }, 'Hesap görsel temizliği çalıştırılamadı'); }
    finally { cleaningAccountMedia = false; }
  };
  void cleanAccountMedia();
  setInterval(() => { void cleanAccountMedia(); }, 60_000).unref();
  let sweepingChatTermMutes = false;
  const sweepChatTermMutes = async () => {
    if (sweepingChatTermMutes) return;
    sweepingChatTermMutes = true;
    try { await sweepExpiredCommunityChatTermMutes(); }
    catch (error) { logger.error({ err: error }, 'Yasaklı kelime susturmalarının süresi temizlenemedi; yeniden denenecek'); }
    finally { sweepingChatTermMutes = false; }
  };
  void sweepChatTermMutes();
  setInterval(() => { void sweepChatTermMutes(); }, 30_000).unref();
  let cleaningDirectMedia = false;
  const cleanDirectMessageMedia = async () => {
    if (cleaningDirectMedia) return;
    cleaningDirectMedia = true;
    try {
      await sweepExpiredDirectMedia();
      await purgeDirectPhotoQueue();
    } catch {
      logger.warn({ warning: 'direct_media_cleanup_unavailable' }, 'Özel mesaj medyası temizliği yeniden denenecek');
    } finally { cleaningDirectMedia = false; }
  };
  void cleanDirectMessageMedia();
  setInterval(() => { void cleanDirectMessageMedia(); }, 60_000).unref();
  let cleaningCommunityChatMedia = false;
  const cleanCommunityChatMedia = async () => {
    if (cleaningCommunityChatMedia) return;
    cleaningCommunityChatMedia = true;
    try {
      const result = await sweepCommunityChatMedia();
      if (result.removed || result.expiredPhotos || result.expiredGifs) {
        logger.info({ removed: result.removed, expiredPhotos: result.expiredPhotos, expiredGifs: result.expiredGifs },
          'Topluluk sohbeti medya temizliği tamamlandı');
      }
      if (result.retryNeeded) logger.warn({ warning: 'community_chat_media_cleanup_retry' }, 'Topluluk sohbeti medyası yeniden denenecek');
    } catch {
      logger.warn({ warning: 'community_chat_media_cleanup_unavailable' }, 'Topluluk sohbeti medya temizliği yeniden denenecek');
    } finally { cleaningCommunityChatMedia = false; }
  };
  void cleanCommunityChatMedia();
  setInterval(() => { void cleanCommunityChatMedia(); }, 60_000).unref();
  let expiringCommunityChatRooms = false;
  const expireCommunityChatRooms = async () => {
    if (expiringCommunityChatRooms) return;
    expiringCommunityChatRooms = true;
    try {
      const result = await sweepExpiredCommunityChatRooms();
      if (result.closed) logger.info({ closed: result.closed }, 'Ücretli CHT odalarının süresi doldu ve odalar kapatıldı');
    } catch {
      logger.warn({ warning: 'community_chat_room_expiry_retry' }, 'Süresi dolan CHT odaları yeniden denenecek');
    } finally { expiringCommunityChatRooms = false; }
  };
  void expireCommunityChatRooms();
  setInterval(() => { void expireCommunityChatRooms(); }, 60_000).unref();
  let warningCommunityChatRooms = false;
  const warnCommunityChatRooms = async () => {
    if (warningCommunityChatRooms) return;
    warningCommunityChatRooms = true;
    try {
      const warned = await sweepExpiringCommunityChatRoomWarnings();
      if (warned) logger.info({ warned }, 'Ücretli CHT odalarının sahiplerine süre bitiş uyarısı gönderildi');
    } catch {
      logger.warn({ warning: 'community_chat_room_warning_retry' }, 'CHT oda süresi uyarıları yeniden denenecek');
    } finally { warningCommunityChatRooms = false; }
  };
  void warnCommunityChatRooms();
  setInterval(() => { void warnCommunityChatRooms(); }, 60_000).unref();
  let activatingCommunityChatMemberships = false;
  const activateCommunityChatMemberships = async () => {
    if (activatingCommunityChatMemberships) return;
    activatingCommunityChatMemberships = true;
    try {
      const notified = await sweepDueCommunityChatMembershipActivationNotices();
      if (notified) logger.info({ notified }, 'Başlayan CHT üyelikleri için etkinleştirme bildirimi gönderildi');
    } catch {
      logger.warn({ warning: 'community_chat_membership_activation_notice_retry' },
        'Başlayan CHT üyeliklerinin bildirimi yeniden denenecek');
    } finally {
      activatingCommunityChatMemberships = false;
    }
  };
  void activateCommunityChatMemberships();
  setInterval(() => { void activateCommunityChatMemberships(); }, 15_000).unref();
  let cleaningVideoMedia = false;
  const cleanVideoMedia = async () => {
    if (cleaningVideoMedia) return;
    cleaningVideoMedia = true;
    try { await sweepVideoMedia(); }
    catch {
      logger.warn({ warning: 'video_media_cleanup_unavailable' }, 'Video depolaması temizliği yeniden denenecek');
    } finally { cleaningVideoMedia = false; }
  };
  void cleanVideoMedia();
  setInterval(() => { void cleanVideoMedia(); }, 60_000).unref();
  let recordingWriterPopularity = false;
  const recordDailyWriterPopularity = async () => {
    if (recordingWriterPopularity) return;
    recordingWriterPopularity = true;
    try {
      const count = await recordWriterPopularitySnapshot();
      if (count) logger.info({ count }, 'Günlük yazar sıralama geçmişi kaydedildi');
    } catch {
      logger.warn({ warning: 'writer_popularity_history_unavailable' }, 'Yazar sıralama geçmişi kaydedilemedi; daha sonra yeniden denenecek');
    }
    try {
      const count = await syncWriterPopularityBadgeNotifications();
      if (count) logger.info({ count }, 'Popüler Yazar rozet değişikliği bildirimleri gönderildi');
    } catch {
      logger.warn({ warning: 'writer_popularity_badge_notifications_unavailable' }, 'Popüler Yazar rozet bildirimleri gönderilemedi; daha sonra yeniden denenecek');
    } finally { recordingWriterPopularity = false; }
  };
  void recordDailyWriterPopularity();
  setInterval(() => { void recordDailyWriterPopularity(); }, 60 * 60_000).unref();
  let schedulingPremiumReminders = false;
  const schedulePremiumReminders = async () => {
    if (schedulingPremiumReminders) return;
    schedulingPremiumReminders = true;
    try {
      const count = await schedulePremiumExpiryReminders();
      if (count) logger.info({ count }, 'Premium bitiş hatırlatmaları gönderildi');
    } catch {
      logger.warn({ warning: 'premium_expiry_reminder_unavailable' }, 'Premium bitiş hatırlatmaları yeniden denenecek');
    } finally {
      schedulingPremiumReminders = false;
    }
  };
  if (process.env.AFILLI_BILLING_ENABLED === 'true') {
    void schedulePremiumReminders();
    setInterval(() => { void schedulePremiumReminders(); }, 15 * 60_000).unref();
  }
  // Read-only warning, not a cleanup job or a scheduler.
  void getWriterCleanupHealth().then(async health => {
    try {
      const result = await recordWriterCleanupAlertTransition(health.warnings);
      if (result.transition === 'alert') {
        logger.warn({ writerCleanup: health }, 'Yazar temizliği işletmen denetimi gerektiriyor');
      } else if (result.transition === 'recovered') {
        logger.info({ warning: 'writer_cleanup_recovered' }, 'Yazar temizliği uyarıları giderildi');
      }
    } catch {
      // Keep the existing status log useful if the additive alert-state table
      // has not reached this environment yet; never block API startup.
      if (health.warnings.length) logger.warn({ writerCleanup: health }, 'Yazar temizliği işletmen denetimi gerektiriyor');
      logger.warn({ warning: 'cleanup_alert_state_unavailable' }, 'Temizlik uyarısı kaydedilemedi; durum şeması eşitlemesini denetleyin');
    }
  }).catch(() => {
    logger.warn({ warning: 'cleanup_monitoring_unavailable' }, 'Yazar temizliği durumu okunamadı; şema ve bağlantıyı denetleyin');
  });
});
