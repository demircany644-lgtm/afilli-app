import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1'
  || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Push category opt-out tests only run in the Replit development environment.');
}

const testDatabaseUrl = process.env.VISUAL_STORY_TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('Set VISUAL_STORY_TEST_DATABASE_URL to a dedicated PostgreSQL test database.');
}
if (process.env.DATABASE_URL) {
  const databaseTarget = (value) => {
    const url = new URL(value);
    return `${url.protocol}//${url.hostname}:${url.port || '5432'}${url.pathname}`;
  };
  if (databaseTarget(testDatabaseUrl) === databaseTarget(process.env.DATABASE_URL)) {
    throw new Error('The push category test database must be separate from DATABASE_URL.');
  }
}

process.env.DATABASE_URL = testDatabaseUrl;
const { pool } = await import('@workspace/db');
const { processPushNotificationQueue } = await import('../src/lib/push-notifications.ts');
const { deleteBookNotification } = await import('../src/lib/book-notifications.ts');

const marker = randomUUID().replaceAll('-', '');
const recipientId = `push_category_${marker}_recipient`;
const actorId = `push_category_${marker}_actor`;
const controlRecipientId = `push_category_${marker}_control`;
const browserRecipientId = `push_category_${marker}_browser`;
const followNotificationId = randomUUID();
const likeNotificationId = randomUUID();
const reenabledFollowNotificationId = randomUUID();
const soundOnNotificationId = randomUUID();
const deletedNotificationId = randomUUID();
const controlNotificationId = randomUUID();
const browserOldNotificationId = randomUUID();
const browserNewNotificationId = randomUUID();
const browserSoundOnNotificationId = randomUUID();
const browserLikeOffNotificationId = randomUUID();
const browserCommentOffNotificationId = randomUUID();
const browserLikeOnNotificationId = randomUUID();
const browserCommentOnNotificationId = randomUUID();
const browserVisualLikeOffNotificationId = randomUUID();
const browserVisualCommentOffNotificationId = randomUUID();
const browserVisualLikeOnNotificationId = randomUUID();
const browserVisualCommentOnNotificationId = randomUUID();
const browserChapterOffNotificationId = randomUUID();
const browserChapterOnNotificationId = randomUUID();
const browserOutageNotificationId = randomUUID();
const bookId = randomUUID();
const followEventId = randomUUID();
const likeEventId = randomUUID();
const followDeliveryId = randomUUID();
const likeDeliveryId = randomUUID();
const deletedEventId = randomUUID();
const deletedDeliveryId = randomUUID();
const controlEventId = randomUUID();
const controlDeliveryId = randomUUID();
const browserOldEventId = randomUUID();
const browserOldDeliveryId = randomUUID();
const browserOutageEventId = randomUUID();
const browserOutageDeliveryId = randomUUID();
const subscriptionId = randomUUID();
const deviceId = randomUUID();
const controlSubscriptionId = randomUUID();
const controlDeviceId = randomUUID();
const browserSubscriptionId = randomUUID();
const browserDeviceId = randomUUID();
const browserBookId = randomUUID();
const browserCommentOffId = randomUUID();
const browserCommentOnId = randomUUID();
const browserVisualStoryId = randomUUID();
const browserChapterId = randomUUID();
const followSocialEventKey = `follow:${actorId}:${marker}`;
const likeSocialEventKey = `book-like:${bookId}:${actorId}:${marker}`;
const followPushEventKey = `social:${followSocialEventKey}`;
const likePushEventKey = `social:${likeSocialEventKey}`;
const reenabledFollowSocialEventKey = `follow:${actorId}:${marker}:reenabled`;
const reenabledFollowPushEventKey = `social:${reenabledFollowSocialEventKey}`;
const soundOnSocialEventKey = `follow:${actorId}:${marker}:sound-on`;
const soundOnPushEventKey = `social:${soundOnSocialEventKey}`;
const deletedSocialEventKey = `account-appeal:${marker}`;
const deletedPushEventKey = `social:${deletedSocialEventKey}`;
const controlSocialEventKey = `account-appeal:control:${marker}`;
const controlPushEventKey = `social:${controlSocialEventKey}`;
const browserOldSocialEventKey = `follow:${actorId}:browser-old:${marker}`;
const browserNewSocialEventKey = `follow:${actorId}:browser-new:${marker}`;
const browserSoundOnSocialEventKey = `follow:${actorId}:browser-sound-on:${marker}`;
const browserLikeOffSocialEventKey = `book-like:${browserBookId}:${actorId}:sound-off:${marker}`;
const browserCommentOffSocialEventKey = `book-comment:${browserCommentOffId}:sound-off:${marker}`;
const browserLikeOnSocialEventKey = `book-like:${browserBookId}:${controlRecipientId}:sound-on:${marker}`;
const browserCommentOnSocialEventKey = `book-comment:${browserCommentOnId}:sound-on:${marker}`;
const browserVisualLikeOffSocialEventKey = `visual-story-like:${browserVisualStoryId}:${actorId}:sound-off:${marker}`;
const browserVisualCommentOffSocialEventKey = `visual-story-comment:${browserVisualStoryId}:${actorId}:sound-off:${marker}`;
const browserVisualLikeOnSocialEventKey = `visual-story-like:${browserVisualStoryId}:${controlRecipientId}:sound-on:${marker}`;
const browserVisualCommentOnSocialEventKey = `visual-story-comment:${browserVisualStoryId}:${controlRecipientId}:sound-on:${marker}`;
const browserChapterOffSocialEventKey = `chapter:${bookId}:${browserChapterId}:sound-off:${marker}`;
const browserChapterOnSocialEventKey = `chapter:${bookId}:${browserChapterId}:sound-on:${marker}`;
const browserOldPushEventKey = `social:${browserOldSocialEventKey}`;
const browserNewPushEventKey = `social:${browserNewSocialEventKey}`;
const browserSoundOnPushEventKey = `social:${browserSoundOnSocialEventKey}`;
const browserLikeOffPushEventKey = `social:${browserLikeOffSocialEventKey}`;
const browserCommentOffPushEventKey = `social:${browserCommentOffSocialEventKey}`;
const browserLikeOnPushEventKey = `social:${browserLikeOnSocialEventKey}`;
const browserCommentOnPushEventKey = `social:${browserCommentOnSocialEventKey}`;
const browserVisualLikeOffPushEventKey = `social:${browserVisualLikeOffSocialEventKey}`;
const browserVisualCommentOffPushEventKey = `social:${browserVisualCommentOffSocialEventKey}`;
const browserVisualLikeOnPushEventKey = `social:${browserVisualLikeOnSocialEventKey}`;
const browserVisualCommentOnPushEventKey = `social:${browserVisualCommentOnSocialEventKey}`;
const browserChapterOffPushEventKey = `social:${browserChapterOffSocialEventKey}`;
const browserChapterOnPushEventKey = `social:${browserChapterOnSocialEventKey}`;
const browserOutageSocialEventKey = `follow:${actorId}:browser-outage:${marker}`;
const browserOutagePushEventKey = `social:${browserOutageSocialEventKey}`;
const browserEndpoint = `https://push.mock.invalid/subscription/${marker}`;
const originalFetch = globalThis.fetch;
const providerPayloads = [];
const webPushRequests = [];
const fetchRequests = [];

try {
  await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2),($3,$4),($5,$6),($7,$8)', [
    recipientId, `CategoryRecipient${marker.slice(0, 6)}`, actorId, `CategoryActor${marker.slice(0, 6)}`,
    controlRecipientId, `CategoryControl${marker.slice(0, 6)}`,
    browserRecipientId, `CategoryBrowser${marker.slice(0, 6)}`,
  ]);
  await pool.query(`INSERT INTO push_notification_preferences(user_id,all_push_enabled,sound_enabled)
    VALUES($1,true,false)`, [recipientId]);
  await pool.query(`INSERT INTO push_notification_preferences(user_id,all_push_enabled)
    VALUES($1,true)`, [controlRecipientId]);
  await pool.query(`INSERT INTO push_notification_preferences
    (user_id,all_push_enabled,follows_enabled,sound_enabled)
    VALUES($1,true,false,false)`, [browserRecipientId]);
  await pool.query(`INSERT INTO push_subscriptions
    (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
    VALUES($1,$2,$3,$4,'expo',true,$5)`,
  [subscriptionId, recipientId, deviceId, `synthetic-category-${marker}`, `ExponentPushToken[category-${marker}]`]);
  await pool.query(`INSERT INTO push_subscriptions
    (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,expo_push_token)
    VALUES($1,$2,$3,$4,'expo',true,$5)`,
  [controlSubscriptionId, controlRecipientId, controlDeviceId,
    `synthetic-control-${marker}`, `ExponentPushToken[control-${marker}]`]);
  await pool.query(`INSERT INTO push_subscriptions
    (id,owner_id,device_id,device_secret_hash,platform,notifications_enabled,endpoint,p256dh_key,auth_key)
    VALUES($1,$2,$3,$4,'web',true,$5,$6,$7)`,
  [browserSubscriptionId, browserRecipientId, browserDeviceId, `synthetic-browser-${marker}`,
    browserEndpoint, Buffer.alloc(65, 7).toString('base64'), Buffer.alloc(16, 9).toString('base64')]);
  await pool.query(`INSERT INTO authored_books
    (id,author_id,local_id,title,body,published_data,publication,published_at,publication_first_at,publication_cycle_at)
    VALUES($1,$2,$3,$4,'Synthetic book body',$5::jsonb,'published',now(),now(),now())`,
  [bookId, recipientId, `push-category:${marker}`, `Push category test ${marker.slice(0, 6)}`,
    JSON.stringify({
      title: `Push category test ${marker.slice(0, 6)}`,
      description: 'Synthetic push category test',
      genres: ['Dram'],
      chapters: [{ id: browserChapterId, title: 'Synthetic chapter sound test', html: '<p>Test chapter</p>' }],
    })]);
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,book_type,created_at)
    VALUES($1,$2,$3,$4,$5,'visual_story',now())`,
  [browserVisualStoryId, browserRecipientId, `visual-story:${browserVisualStoryId}`,
    `Visual sound test ${marker.slice(0, 6)}`, 'Synthetic visual story notification test']);
  await pool.query(`INSERT INTO visual_story_books
    (id,owner_id,title,description,categories,status,published_at)
    VALUES($1,$2,$3,$4,$5,'published',now())`,
  [browserVisualStoryId, browserRecipientId, `Visual sound test ${marker.slice(0, 6)}`,
    'Synthetic visual story notification test', ['Dram']]);
  await pool.query(`INSERT INTO authored_books
    (id,author_id,local_id,title,body,published_data,publication,published_at,publication_first_at,publication_cycle_at)
    VALUES($1,$2,$3,$4,'Synthetic browser book body',$5::jsonb,'published',now(),now(),now())`,
  [browserBookId, browserRecipientId, `push-browser-category:${marker}`,
    `Browser category test ${marker.slice(0, 6)}`, JSON.stringify({
      title: `Browser category test ${marker.slice(0, 6)}`,
      description: 'Synthetic browser notification sound test',
      genres: ['Dram'],
      chapters: [],
    })]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'follow',$4,'Synthetic follow notification')`,
  [followNotificationId, recipientId, actorId, followSocialEventKey]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,book_id,notification_body)
    VALUES($1,$2,$3,'book_like',$4,$5,'Synthetic book like notification')`,
  [likeNotificationId, recipientId, actorId, likeSocialEventKey, bookId]);
  await pool.query(`INSERT INTO push_notification_events
    (id,recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,$3,'Synthetic follow','Synthetic follow notification',$4::jsonb,true,now(),now()+interval '1 hour')`,
  [followEventId, recipientId, followPushEventKey,
    JSON.stringify({ sourceType: 'social_notification', sourceId: followNotificationId, kind: 'follow' })]);
  await pool.query(`INSERT INTO push_notification_deliveries
    (id,event_id,subscription_id,status,attempts,next_attempt_at,last_error)
    VALUES($1,$2,$3,'pending',1,now()+interval '1 minute','Synthetic initial provider failure')`,
  [followDeliveryId, followEventId, subscriptionId]);
  await pool.query(`INSERT INTO push_notification_events
    (id,recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,$3,'Synthetic book like','Synthetic book like notification',$4::jsonb,true,now(),now()+interval '1 hour')`,
  [likeEventId, recipientId, likePushEventKey,
    JSON.stringify({ sourceType: 'social_notification', sourceId: likeNotificationId, kind: 'book_like' })]);
  await pool.query(`INSERT INTO push_notification_deliveries
    (id,event_id,subscription_id,status,attempts,next_attempt_at,last_error)
    VALUES($1,$2,$3,'pending',1,now()+interval '1 minute','Synthetic initial provider failure')`,
  [likeDeliveryId, likeEventId, subscriptionId]);

  await pool.query(`UPDATE push_notification_preferences
    SET follows_enabled=false,updated_at=now() WHERE user_id=$1`, [recipientId]);
  const preferences = (await pool.query(`SELECT all_push_enabled AS "allPushEnabled",
      follows_enabled AS "followsEnabled",comments_enabled AS "commentsEnabled",
      likes_enabled AS "likesEnabled"
    FROM push_notification_preferences WHERE user_id=$1`, [recipientId])).rows[0];
  assert.deepEqual(preferences, {
    allPushEnabled: true, followsEnabled: false, commentsEnabled: true, likesEnabled: true,
  }, 'Only the follow category must be disabled; global push and other categories stay enabled.');
  await pool.query(`UPDATE push_notification_deliveries
    SET next_attempt_at=now()-interval '1 second'
    WHERE id=ANY($1::uuid[]) AND status='pending' AND attempts=1`, [[followDeliveryId, likeDeliveryId]]);
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    fetchRequests.push(url);
    if (url !== 'https://exp.host/--/api/v2/push/send') {
      throw new Error('Unexpected outbound request in the isolated category opt-out test.');
    }
    providerPayloads.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ data: { status: 'ok' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  await processPushNotificationQueue({ recipientId });

  assert.equal(providerPayloads.length, 1,
    'Only the enabled category must call the provider, exactly once.');
  assert.equal(providerPayloads[0].data.sourceId, likeNotificationId,
    'The allowed provider request must belong to the enabled book-like category.');
  assert.equal(providerPayloads[0].data.kind, 'book_like');
  const deliveryRows = (await pool.query(`SELECT id,status,attempts,sent_at AS "sentAt"
    FROM push_notification_deliveries WHERE id=ANY($1::uuid[]) ORDER BY id`, [
    [followDeliveryId, likeDeliveryId],
  ])).rows;
  assert.equal(deliveryRows.length, 2);
  const followDelivery = deliveryRows.find((delivery) => delivery.id === followDeliveryId);
  const likeDelivery = deliveryRows.find((delivery) => delivery.id === likeDeliveryId);
  assert.equal(followDelivery?.status, 'delivered', 'The disabled follow retry must be closed.');
  assert.equal(followDelivery?.attempts, 2);
  assert.ok(followDelivery?.sentAt);
  assert.equal(likeDelivery?.status, 'delivered', 'The enabled book-like retry must be sent.');
  assert.equal(likeDelivery?.attempts, 2);
  assert.ok(likeDelivery?.sentAt);

  const inboxRows = (await pool.query(`SELECT id,read FROM social_notifications
    WHERE id=ANY($1::uuid[]) AND recipient_id=$2 ORDER BY id`, [
    [followNotificationId, likeNotificationId], recipientId,
  ])).rows;
  assert.deepEqual(inboxRows, [
    { id: followNotificationId, read: false },
    { id: likeNotificationId, read: false },
  ].sort((a, b) => a.id.localeCompare(b.id)),
  'Both notifications must remain unread in the in-app inbox.');
  const retained = (await pool.query(`SELECT
      (SELECT count(*)::int FROM push_notification_events WHERE id=ANY($1::uuid[]) AND recipient_id=$2) AS events,
      (SELECT count(*)::int FROM push_notification_deliveries WHERE id=ANY($3::uuid[])) AS deliveries`,
  [[followEventId, likeEventId], recipientId, [followDeliveryId, likeDeliveryId]])).rows[0];
  assert.deepEqual(retained, { events: 2, deliveries: 2 },
    'Both push events and delivery records must remain available.');

  await pool.query(`UPDATE push_notification_preferences
    SET follows_enabled=true,updated_at=now() WHERE user_id=$1`, [recipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'follow',$4,'New follow after re-enabling pushes')`,
  [reenabledFollowNotificationId, recipientId, actorId, reenabledFollowSocialEventKey]);
  await processPushNotificationQueue({ recipientId });

  assert.equal(providerPayloads.length, 2,
    'Re-enabling follows must send only the newly created follow push.');
  assert.deepEqual(providerPayloads.map((payload) => payload.data.sourceId),
    [likeNotificationId, reenabledFollowNotificationId],
    'The previously suppressed follow alert must not be replayed.');
  assert.equal(providerPayloads[1].data.kind, 'follow');
  assert.equal(providerPayloads[1].channelId, 'followers');
  assert.equal(providerPayloads[1].sound, null);
  assert.equal(providerPayloads[1].data.pushSound, 'disabled');
  assert.ok(providerPayloads[1].data.mobilePath.includes(`pushNotificationId=${reenabledFollowNotificationId}`));

  const reenabledRows = (await pool.query(`SELECT e.id AS "eventId",e.is_eligible AS eligible,
      d.id AS "deliveryId",d.status,d.attempts,d.sent_at AS "sentAt"
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
  [recipientId, reenabledFollowPushEventKey, subscriptionId])).rows;
  assert.equal(reenabledRows.length, 1);
  assert.equal(reenabledRows[0].eligible, true);
  assert.equal(reenabledRows[0].status, 'delivered');
  assert.equal(reenabledRows[0].attempts, 1);
  assert.ok(reenabledRows[0].sentAt);

  const oldSuppressedRetry = (await pool.query(`SELECT status,attempts,sent_at AS "sentAt"
    FROM push_notification_deliveries WHERE id=$1`, [followDeliveryId])).rows[0];
  assert.equal(oldSuppressedRetry?.status, 'delivered');
  assert.equal(oldSuppressedRetry?.attempts, 2);
  assert.ok(oldSuppressedRetry?.sentAt);

  const allInboxRows = (await pool.query(`SELECT id,read FROM social_notifications
    WHERE id=ANY($1::uuid[]) AND recipient_id=$2 ORDER BY id`, [
    [followNotificationId, likeNotificationId, reenabledFollowNotificationId], recipientId,
  ])).rows;
  assert.deepEqual(allInboxRows, [
    { id: followNotificationId, read: false },
    { id: likeNotificationId, read: false },
    { id: reenabledFollowNotificationId, read: false },
  ].sort((a, b) => a.id.localeCompare(b.id)),
  'The old inbox alert stays unread and the new one is retained.');

  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=true,updated_at=now() WHERE user_id=$1`, [recipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'follow',$4,'Synthetic sound-enabled mobile follow')`,
  [soundOnNotificationId, recipientId, actorId, soundOnSocialEventKey]);
  await processPushNotificationQueue({ recipientId });
  assert.equal(providerPayloads.length, 3);
  assert.equal(providerPayloads[2].data.sourceId, soundOnNotificationId);
  assert.equal(providerPayloads[2].channelId, 'followers-sound');
  assert.equal(providerPayloads[2].sound, 'default');
  assert.equal(providerPayloads[2].data.pushSound, 'enabled');
  assert.ok(providerPayloads[2].data.mobilePath.includes(`pushNotificationId=${soundOnNotificationId}`));
  assert.ok(providerPayloads[2].data.webPath.includes(`pushNotificationId=${soundOnNotificationId}`));
  const soundOnDelivery = (await pool.query(`SELECT d.status,d.attempts,d.sent_at AS "sentAt"
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
  [recipientId, soundOnPushEventKey, subscriptionId])).rows[0];
  assert.equal(soundOnDelivery?.status, 'delivered');
  assert.equal(soundOnDelivery?.attempts, 1);
  assert.ok(soundOnDelivery?.sentAt);

  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'account_appeal',$4,'Synthetic alert to delete'),
      ($5,$6,$3,'account_appeal',$7,'Unrelated queued alert')`,
  [deletedNotificationId, recipientId, actorId, deletedSocialEventKey,
    controlNotificationId, controlRecipientId, controlSocialEventKey]);
  await pool.query(`INSERT INTO push_notification_events
    (id,recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,$3,'Deleted alert','Synthetic alert to delete',$4::jsonb,true,now(),now()+interval '1 hour'),
      ($5,$6,$7,'Unrelated alert','Unrelated queued alert',$8::jsonb,true,now(),now()+interval '1 hour')`,
  [deletedEventId, recipientId, deletedPushEventKey,
    JSON.stringify({ sourceType: 'social_notification', sourceId: deletedNotificationId, kind: 'account_appeal' }),
    controlEventId, controlRecipientId, controlPushEventKey,
    JSON.stringify({ sourceType: 'social_notification', sourceId: controlNotificationId, kind: 'account_appeal' })]);
  await pool.query(`INSERT INTO push_notification_deliveries
    (id,event_id,subscription_id,status,attempts,next_attempt_at,last_error)
    VALUES($1,$2,$3,'pending',1,now()+interval '1 minute','Synthetic retry waiting'),
      ($4,$5,$6,'pending',1,now()-interval '1 second','Unrelated due retry')`,
  [deletedDeliveryId, deletedEventId, subscriptionId,
    controlDeliveryId, controlEventId, controlSubscriptionId]);

  const unreadBeforeDelete = (await pool.query(`SELECT read FROM social_notifications
    WHERE id=$1 AND recipient_id=$2`, [deletedNotificationId, recipientId])).rows[0];
  assert.deepEqual(unreadBeforeDelete, { read: false });
  await deleteBookNotification(recipientId, deletedNotificationId);

  const deletedState = (await pool.query(`SELECT
      (SELECT count(*)::int FROM social_notifications WHERE id=$1 AND recipient_id=$2) AS "inboxRows",
      e.is_eligible AS eligible,d.status,d.attempts,d.last_error AS "lastError"
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.id=$3 AND e.recipient_id=$2 AND d.id=$4`,
  [deletedNotificationId, recipientId, deletedEventId, deletedDeliveryId])).rows[0];
  assert.deepEqual(deletedState, {
    inboxRows: 0, eligible: false, status: 'expired', attempts: 1, lastError: 'notification_removed',
  }, 'Deleting the unread alert must cancel its waiting retry.');

  await processPushNotificationQueue({ recipientId });
  await processPushNotificationQueue({ recipientId });
  assert.equal(providerPayloads.length, 3,
    'A deleted alert must not send, and unrelated due work must not reach the provider.');
  assert.equal(providerPayloads.some((payload) =>
    payload.data.sourceId === deletedNotificationId || payload.data.sourceId === controlNotificationId), false);

  const deletedRetryAfterPasses = (await pool.query(`SELECT status,attempts,last_error AS "lastError"
    FROM push_notification_deliveries WHERE id=$1`, [deletedDeliveryId])).rows[0];
  assert.deepEqual(deletedRetryAfterPasses, {
    status: 'expired', attempts: 1, lastError: 'notification_removed',
  }, 'A second queue pass must not retry the deleted notification.');
  const unrelatedRetryAfterPasses = (await pool.query(`SELECT status,attempts
    FROM push_notification_deliveries WHERE id=$1`, [controlDeliveryId])).rows[0];
  assert.deepEqual(unrelatedRetryAfterPasses, { status: 'pending', attempts: 1 },
    'Processing one account must leave another account’s due queue item unchanged.');

  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'follow',$4,'Old browser follow alert')`,
  [browserOldNotificationId, browserRecipientId, actorId, browserOldSocialEventKey]);
  await pool.query(`INSERT INTO push_notification_events
    (id,recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,$3,'Old follow','Old browser follow alert',$4::jsonb,true,now(),now()+interval '1 hour')`,
  [browserOldEventId, browserRecipientId, browserOldPushEventKey,
    JSON.stringify({
      sourceType: 'social_notification', sourceId: browserOldNotificationId, kind: 'follow',
    })]);
  await pool.query(`INSERT INTO push_notification_deliveries
    (id,event_id,subscription_id,status,attempts,next_attempt_at,last_error)
    VALUES($1,$2,$3,'pending',1,now()-interval '1 second','Synthetic browser retry')`,
  [browserOldDeliveryId, browserOldEventId, browserSubscriptionId]);
  const webPushSender = async (subscription, payload, options) => {
    webPushRequests.push({
      endpoint: subscription.endpoint,
      payload: JSON.parse(payload),
      options,
    });
    return { statusCode: 201 };
  };
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 0,
    'A browser retry in the disabled follow category must not call Web Push.');
  const oldBrowserRetry = (await pool.query(`SELECT status,attempts,sent_at AS "sentAt"
    FROM push_notification_deliveries WHERE id=$1`, [browserOldDeliveryId])).rows[0];
  assert.equal(oldBrowserRetry?.status, 'delivered');
  assert.equal(oldBrowserRetry?.attempts, 2);
  assert.ok(oldBrowserRetry?.sentAt);

  await pool.query(`UPDATE push_notification_preferences
    SET follows_enabled=true,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'follow',$4,'New browser follow alert')`,
  [browserNewNotificationId, browserRecipientId, actorId, browserNewSocialEventKey]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });

  assert.equal(webPushRequests.length, 1,
    'Re-enabling the category must send the new browser push exactly once.');
  assert.equal(webPushRequests[0].endpoint, browserEndpoint);
  assert.equal(webPushRequests[0].payload.silent, true,
    'A browser notification must be silent when the sound preference is off.');
  assert.ok(webPushRequests[0].payload.data.url.includes(browserNewNotificationId));
  assert.ok(webPushRequests[0].payload.data.url.includes('notifications=1'));
  assert.equal(webPushRequests[0].payload.data.url.includes(browserOldNotificationId), false,
    'The old browser alert must not be replayed.');
  const newBrowserRetry = (await pool.query(`SELECT e.is_eligible AS eligible,d.status,d.attempts,
      d.sent_at AS "sentAt"
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
  [browserRecipientId, browserNewPushEventKey, browserSubscriptionId])).rows[0];
  assert.equal(newBrowserRetry?.eligible, true);
  assert.equal(newBrowserRetry?.status, 'delivered');
  assert.equal(newBrowserRetry?.attempts, 1);
  assert.ok(newBrowserRetry?.sentAt);

  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=true,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'follow',$4,'Browser follow alert with sound enabled')`,
  [browserSoundOnNotificationId, browserRecipientId, actorId, browserSoundOnSocialEventKey]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 2,
    'A second new browser notification must be sent once after enabling sound.');
  assert.equal(webPushRequests[1].payload.silent, false,
    'A browser notification must not be silent when the sound preference is on.');
  assert.ok(webPushRequests[1].payload.data.url.includes(browserSoundOnNotificationId));
  assert.ok(webPushRequests[1].payload.data.url.includes('notifications=1'));
  const soundEnabledRetry = (await pool.query(`SELECT e.is_eligible AS eligible,d.status,d.attempts,
      d.sent_at AS "sentAt"
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
  [browserRecipientId, browserSoundOnPushEventKey, browserSubscriptionId])).rows[0];
  assert.equal(soundEnabledRetry?.eligible, true);
  assert.equal(soundEnabledRetry?.status, 'delivered');
  assert.equal(soundEnabledRetry?.attempts, 1);
  assert.ok(soundEnabledRetry?.sentAt);

  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 2, 'A second browser queue pass must not duplicate either alert.');
  const browserInbox = (await pool.query(`SELECT id,read FROM social_notifications
    WHERE recipient_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
  [browserRecipientId, [browserOldNotificationId, browserNewNotificationId, browserSoundOnNotificationId]])).rows;
  assert.deepEqual(browserInbox, [
    { id: browserOldNotificationId, read: false },
    { id: browserNewNotificationId, read: false },
    { id: browserSoundOnNotificationId, read: false },
  ].sort((a, b) => a.id.localeCompare(b.id)));

  await pool.query(`INSERT INTO writer_comment_nodes(id,book_id)
    VALUES($1,$3),($2,$3) ON CONFLICT(id) DO NOTHING`,
  [browserCommentOffId, browserCommentOnId, browserBookId]);
  await pool.query(`INSERT INTO writer_comments(id,book_id,author_id,client_id,body)
    VALUES($1,$2,$3,$4,'Synthetic comment with sound off'),
      ($5,$2,$6,$7,'Synthetic comment with sound on')`,
  [browserCommentOffId, browserBookId, actorId, randomUUID(),
    browserCommentOnId, controlRecipientId, randomUUID()]);
  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=false,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,book_id,comment_id,notification_body)
    VALUES($1,$2,$3,'book_like',$4,$5,NULL,'Synthetic book like with sound off'),
      ($6,$2,$3,'book_comment',$7,$5,$8,'Synthetic book comment with sound off')`,
  [browserLikeOffNotificationId, browserRecipientId, actorId, browserLikeOffSocialEventKey,
    browserBookId, browserCommentOffNotificationId, browserCommentOffSocialEventKey, browserCommentOffId]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 4);

  const browserRequestFor = (notificationId) => {
    const request = webPushRequests.find((item) => {
      const url = new URL(item.payload.data.url, 'https://afilli.site');
      return url.searchParams.get('pushNotificationId') === notificationId;
    });
    assert.ok(request, `Web Push must include the matching notification ${notificationId}.`);
    const url = new URL(request.payload.data.url, 'https://afilli.site');
    assert.equal(url.searchParams.get('notifications'), '1');
    const expectedTarget = notificationId === browserCommentOffNotificationId
      ? `/kitap/${browserBookId}?focusComment=${browserCommentOffId}`
      : notificationId === browserCommentOnNotificationId
        ? `/kitap/${browserBookId}?focusComment=${browserCommentOnId}`
        : [browserChapterOffNotificationId, browserChapterOnNotificationId].includes(notificationId)
          ? `/oku/${bookId}/${browserChapterId}`
        : [browserVisualLikeOffNotificationId, browserVisualCommentOffNotificationId,
          browserVisualLikeOnNotificationId, browserVisualCommentOnNotificationId].includes(notificationId)
          ? `/gorsel-hikaye/${browserVisualStoryId}`
        : `/kitap/${browserBookId}`;
    assert.equal(url.searchParams.get('pushTarget'), expectedTarget);
    return request;
  };
  const browserLikeOffRequest = browserRequestFor(browserLikeOffNotificationId);
  const browserCommentOffRequest = browserRequestFor(browserCommentOffNotificationId);
  assert.equal(browserLikeOffRequest.payload.silent, true);
  assert.equal(browserCommentOffRequest.payload.silent, true);
  const soundOffCategoryRows = (await pool.query(`SELECT e.event_key,d.status,d.attempts
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=ANY($2::text[]) AND d.subscription_id=$3`,
  [browserRecipientId, [browserLikeOffPushEventKey, browserCommentOffPushEventKey],
    browserSubscriptionId])).rows;
  assert.equal(soundOffCategoryRows.length, 2);
  assert.ok(soundOffCategoryRows.every((row) => row.status === 'delivered' && row.attempts === 1));

  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=true,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,book_id,comment_id,notification_body)
    VALUES($1,$2,$3,'book_like',$4,$5,NULL,'Synthetic book like with sound on'),
      ($6,$2,$7,'book_comment',$8,$5,$9,'Synthetic book comment with sound on')`,
  [browserLikeOnNotificationId, browserRecipientId, controlRecipientId, browserLikeOnSocialEventKey,
    browserBookId, browserCommentOnNotificationId, controlRecipientId,
    browserCommentOnSocialEventKey, browserCommentOnId]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 6);
  const browserLikeOnRequest = browserRequestFor(browserLikeOnNotificationId);
  const browserCommentOnRequest = browserRequestFor(browserCommentOnNotificationId);
  assert.equal(browserLikeOnRequest.payload.silent, false);
  assert.equal(browserCommentOnRequest.payload.silent, false);
  const soundOnCategoryRows = (await pool.query(`SELECT e.event_key,d.status,d.attempts
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=ANY($2::text[]) AND d.subscription_id=$3`,
  [browserRecipientId, [browserLikeOnPushEventKey, browserCommentOnPushEventKey],
    browserSubscriptionId])).rows;
  assert.equal(soundOnCategoryRows.length, 2);
  assert.ok(soundOnCategoryRows.every((row) => row.status === 'delivered' && row.attempts === 1));

  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=false,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,visual_story_book_id,notification_body)
    VALUES($1,$2,$3,'visual_story_like',$4,$5,'Synthetic visual story like with sound off'),
      ($6,$2,$3,'visual_story_comment',$7,$5,'Synthetic visual story comment with sound off')`,
  [browserVisualLikeOffNotificationId, browserRecipientId, actorId, browserVisualLikeOffSocialEventKey,
    browserVisualStoryId, browserVisualCommentOffNotificationId,
    browserVisualCommentOffSocialEventKey]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 8);
  const browserVisualLikeOffRequest = browserRequestFor(browserVisualLikeOffNotificationId);
  const browserVisualCommentOffRequest = browserRequestFor(browserVisualCommentOffNotificationId);
  assert.equal(browserVisualLikeOffRequest.payload.silent, true);
  assert.equal(browserVisualCommentOffRequest.payload.silent, true);
  const visualSoundOffRows = (await pool.query(`SELECT e.event_key,e.is_eligible AS eligible,
      d.status,d.attempts
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=ANY($2::text[]) AND d.subscription_id=$3`,
  [browserRecipientId, [browserVisualLikeOffPushEventKey, browserVisualCommentOffPushEventKey],
    browserSubscriptionId])).rows;
  assert.equal(visualSoundOffRows.length, 2);
  assert.ok(visualSoundOffRows.every((row) =>
    row.eligible && row.status === 'delivered' && row.attempts === 1));

  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=true,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,visual_story_book_id,notification_body)
    VALUES($1,$2,$3,'visual_story_like',$4,$5,'Synthetic visual story like with sound on'),
      ($6,$2,$3,'visual_story_comment',$7,$5,'Synthetic visual story comment with sound on')`,
  [browserVisualLikeOnNotificationId, browserRecipientId, controlRecipientId,
    browserVisualLikeOnSocialEventKey, browserVisualStoryId,
    browserVisualCommentOnNotificationId, browserVisualCommentOnSocialEventKey]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 10);
  const browserVisualLikeOnRequest = browserRequestFor(browserVisualLikeOnNotificationId);
  const browserVisualCommentOnRequest = browserRequestFor(browserVisualCommentOnNotificationId);
  assert.equal(browserVisualLikeOnRequest.payload.silent, false);
  assert.equal(browserVisualCommentOnRequest.payload.silent, false);
  const visualSoundOnRows = (await pool.query(`SELECT e.event_key,e.is_eligible AS eligible,
      d.status,d.attempts
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=ANY($2::text[]) AND d.subscription_id=$3`,
  [browserRecipientId, [browserVisualLikeOnPushEventKey, browserVisualCommentOnPushEventKey],
    browserSubscriptionId])).rows;
  assert.equal(visualSoundOnRows.length, 2);
  assert.ok(visualSoundOnRows.every((row) =>
    row.eligible && row.status === 'delivered' && row.attempts === 1));

  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=false,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,book_id,chapter_id,notification_body)
    VALUES($1,$2,$3,'chapter',$4,$5,$6,'Synthetic chapter notification with sound off')`,
  [browserChapterOffNotificationId, browserRecipientId, recipientId,
    browserChapterOffSocialEventKey, bookId, browserChapterId]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 11);
  const browserChapterOffRequest = browserRequestFor(browserChapterOffNotificationId);
  assert.equal(browserChapterOffRequest.payload.silent, true);
  const chapterSoundOffRows = (await pool.query(`SELECT e.event_key,e.is_eligible AS eligible,
      d.status,d.attempts
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
  [browserRecipientId, browserChapterOffPushEventKey, browserSubscriptionId])).rows;
  assert.equal(chapterSoundOffRows.length, 1);
  assert.ok(chapterSoundOffRows.every((row) =>
    row.eligible && row.status === 'delivered' && row.attempts === 1));

  await pool.query(`UPDATE push_notification_preferences
    SET sound_enabled=true,updated_at=now() WHERE user_id=$1`, [browserRecipientId]);
  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,book_id,chapter_id,notification_body)
    VALUES($1,$2,$3,'chapter',$4,$5,$6,'Synthetic chapter notification with sound on')`,
  [browserChapterOnNotificationId, browserRecipientId, recipientId,
    browserChapterOnSocialEventKey, bookId, browserChapterId]);
  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 12);
  const browserChapterOnRequest = browserRequestFor(browserChapterOnNotificationId);
  assert.equal(browserChapterOnRequest.payload.silent, false);
  const chapterSoundOnRows = (await pool.query(`SELECT e.event_key,e.is_eligible AS eligible,
      d.status,d.attempts
    FROM push_notification_events e
    JOIN push_notification_deliveries d ON d.event_id=e.id
    WHERE e.recipient_id=$1 AND e.event_key=$2 AND d.subscription_id=$3`,
  [browserRecipientId, browserChapterOnPushEventKey, browserSubscriptionId])).rows;
  assert.equal(chapterSoundOnRows.length, 1);
  assert.ok(chapterSoundOnRows.every((row) =>
    row.eligible && row.status === 'delivered' && row.attempts === 1));

  await processPushNotificationQueue({ recipientId: browserRecipientId, webPushSender });
  assert.equal(webPushRequests.length, 12, 'A second pass must not duplicate category sound tests.');
  const allBrowserNotificationIds = [
    browserOldNotificationId, browserNewNotificationId, browserSoundOnNotificationId,
    browserLikeOffNotificationId, browserCommentOffNotificationId,
    browserLikeOnNotificationId, browserCommentOnNotificationId,
    browserVisualLikeOffNotificationId, browserVisualCommentOffNotificationId,
    browserVisualLikeOnNotificationId, browserVisualCommentOnNotificationId,
    browserChapterOffNotificationId, browserChapterOnNotificationId,
  ];
  const allBrowserInbox = (await pool.query(`SELECT id,read FROM social_notifications
    WHERE recipient_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
  [browserRecipientId, allBrowserNotificationIds])).rows;
  assert.deepEqual(allBrowserInbox,
    allBrowserNotificationIds.map((id) => ({ id, read: false })).sort((a, b) => a.id.localeCompare(b.id)));

  await pool.query(`INSERT INTO social_notifications
    (id,recipient_id,actor_id,kind,event_key,notification_body)
    VALUES($1,$2,$3,'follow',$4,'Browser alert during a temporary provider outage')`,
  [browserOutageNotificationId, browserRecipientId, actorId, browserOutageSocialEventKey]);
  await pool.query(`INSERT INTO push_notification_events
    (id,recipient_id,event_key,title,body,data,is_eligible,created_at,expires_at)
    VALUES($1,$2,$3,'Temporary outage','Browser alert during a temporary provider outage',
      $4::jsonb,true,now(),now()+interval '1 hour')`,
  [browserOutageEventId, browserRecipientId, browserOutagePushEventKey,
    JSON.stringify({
      sourceType: 'social_notification', sourceId: browserOutageNotificationId, kind: 'follow',
      webPath: `/test-alert/${browserOutageNotificationId}`,
    })]);
  await pool.query(`INSERT INTO push_notification_deliveries
    (id,event_id,subscription_id,status,attempts,next_attempt_at)
    VALUES($1,$2,$3,'pending',0,now()-interval '1 second')`,
  [browserOutageDeliveryId, browserOutageEventId, browserSubscriptionId]);

  const fetchRequestsBeforeOutage = fetchRequests.length;
  const outageProviderCalls = [];
  const failOnceThenSucceed = async (subscription, payload, options) => {
    outageProviderCalls.push({
      endpoint: subscription.endpoint,
      payload: JSON.parse(payload),
      options,
    });
    if (outageProviderCalls.length === 1) {
      throw Object.assign(new Error('Synthetic temporary Web Push outage'), { statusCode: 503 });
    }
    return { statusCode: 201 };
  };
  await processPushNotificationQueue({
    recipientId: browserRecipientId,
    webPushSender: failOnceThenSucceed,
  });

  assert.equal(outageProviderCalls.length, 1,
    'The first browser provider call must fail once without a premature retry.');
  assert.equal(outageProviderCalls[0].endpoint, browserEndpoint);
  assert.equal(outageProviderCalls[0].payload.data.url, `/test-alert/${browserOutageNotificationId}`);
  const outagePending = (await pool.query(`SELECT status,attempts,
      extract(epoch FROM next_attempt_at-now())::float AS "delaySeconds",
      sent_at AS "sentAt",last_error AS "lastError"
    FROM push_notification_deliveries WHERE id=$1`, [browserOutageDeliveryId])).rows[0];
  assert.equal(outagePending?.status, 'pending',
    'A temporary Web Push provider error must return the delivery to pending.');
  assert.equal(outagePending?.attempts, 1);
  assert.ok(outagePending.delaySeconds >= 4 && outagePending.delaySeconds <= 5,
    `The first retry must be scheduled about five seconds later; got ${outagePending?.delaySeconds}.`);
  assert.equal(outagePending?.sentAt, null);
  assert.equal(outagePending?.lastError, 'provider_unavailable');
  assert.equal(fetchRequests.length, fetchRequestsBeforeOutage,
    'The mocked browser provider must not make any network request.');

  await pool.query(`UPDATE push_notification_deliveries
    SET next_attempt_at=now()-interval '1 second'
    WHERE id=$1 AND status='pending' AND attempts=1`, [browserOutageDeliveryId]);
  await processPushNotificationQueue({
    recipientId: browserRecipientId,
    webPushSender: failOnceThenSucceed,
  });

  assert.equal(outageProviderCalls.length, 2,
    'The due browser retry must reach the provider exactly once after the temporary failure.');
  assert.equal(fetchRequests.length, fetchRequestsBeforeOutage,
    'Retrying the browser alert must still avoid real network requests.');
  const recoveredDelivery = (await pool.query(`SELECT status,attempts,sent_at AS "sentAt",
      last_error AS "lastError"
    FROM push_notification_deliveries WHERE id=$1`, [browserOutageDeliveryId])).rows[0];
  assert.equal(recoveredDelivery?.status, 'delivered');
  assert.equal(recoveredDelivery?.attempts, 2);
  assert.ok(recoveredDelivery?.sentAt, 'The successful retry must record its delivery time.');
  assert.equal(recoveredDelivery?.lastError, null);
  await processPushNotificationQueue({
    recipientId: browserRecipientId,
    webPushSender: failOnceThenSucceed,
  });
  assert.equal(outageProviderCalls.length, 2,
    'A later queue pass must not duplicate the successful browser delivery.');
} finally {
  globalThis.fetch = originalFetch;
  const recipientPushEventKeys = [
    followPushEventKey, likePushEventKey, reenabledFollowPushEventKey, soundOnPushEventKey, deletedPushEventKey,
  ];
  const browserPushEventKeys = [
    browserOldPushEventKey, browserNewPushEventKey, browserSoundOnPushEventKey,
    browserLikeOffPushEventKey, browserCommentOffPushEventKey,
    browserLikeOnPushEventKey, browserCommentOnPushEventKey,
    browserVisualLikeOffPushEventKey, browserVisualCommentOffPushEventKey,
    browserVisualLikeOnPushEventKey, browserVisualCommentOnPushEventKey,
    browserChapterOffPushEventKey, browserChapterOnPushEventKey,
    browserOutagePushEventKey,
  ];
  await pool.query(`DELETE FROM push_notification_deliveries d
    WHERE d.id=ANY($1::uuid[]) OR EXISTS (
      SELECT 1 FROM push_notification_events e WHERE e.id=d.event_id AND
        ((e.recipient_id=$2 AND e.event_key=ANY($3::text[])) OR
         (e.recipient_id=$4 AND e.event_key=$5) OR
         (e.recipient_id=$6 AND e.event_key=ANY($7::text[]))))`,
  [[followDeliveryId, likeDeliveryId, deletedDeliveryId, controlDeliveryId,
    browserOldDeliveryId, browserOutageDeliveryId], recipientId, recipientPushEventKeys, controlRecipientId,
    controlPushEventKey, browserRecipientId, browserPushEventKeys]);
  await pool.query(`DELETE FROM push_notification_events
    WHERE (recipient_id=$1 AND event_key=ANY($2::text[]))
      OR (recipient_id=$3 AND event_key=$4)
      OR (recipient_id=$5 AND event_key=ANY($6::text[]))`,
  [recipientId, recipientPushEventKeys, controlRecipientId, controlPushEventKey,
    browserRecipientId, browserPushEventKeys]);
  await pool.query('DELETE FROM social_notifications WHERE id=ANY($1::uuid[])',
    [[followNotificationId, likeNotificationId, reenabledFollowNotificationId,
      soundOnNotificationId, deletedNotificationId, controlNotificationId, browserOldNotificationId, browserNewNotificationId,
      browserSoundOnNotificationId, browserLikeOffNotificationId, browserCommentOffNotificationId,
      browserLikeOnNotificationId, browserCommentOnNotificationId,
      browserVisualLikeOffNotificationId, browserVisualCommentOffNotificationId,
      browserVisualLikeOnNotificationId, browserVisualCommentOnNotificationId,
      browserChapterOffNotificationId, browserChapterOnNotificationId,
      browserOutageNotificationId]]);
  await pool.query('DELETE FROM push_subscriptions WHERE id=ANY($1::uuid[]) AND owner_id=ANY($2::text[])',
    [[subscriptionId, controlSubscriptionId, browserSubscriptionId],
      [recipientId, controlRecipientId, browserRecipientId]]);
  await pool.query('DELETE FROM push_notification_preferences WHERE user_id=ANY($1::text[])',
    [[recipientId, controlRecipientId, browserRecipientId]]);
  await pool.query('DELETE FROM writer_comments WHERE id=ANY($1::uuid[])',
    [[browserCommentOffId, browserCommentOnId]]);
  await pool.query('DELETE FROM writer_comment_nodes WHERE id=ANY($1::uuid[])',
    [[browserCommentOffId, browserCommentOnId]]);
  await pool.query('DELETE FROM visual_story_books WHERE id=$1 AND owner_id=$2',
    [browserVisualStoryId, browserRecipientId]);
  await pool.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[]) AND author_id=ANY($2::text[])',
    [[bookId, browserBookId, browserVisualStoryId],
      [recipientId, browserRecipientId, browserRecipientId]]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])',
    [[recipientId, actorId, controlRecipientId, browserRecipientId]]);
  const remaining = (await pool.query(`SELECT
      (SELECT count(*)::int FROM community_users WHERE id=ANY($1::text[])) AS users,
      (SELECT count(*)::int FROM push_notification_preferences WHERE user_id=ANY($2::text[])) AS preferences,
      (SELECT count(*)::int FROM social_notifications WHERE id=ANY($3::uuid[])) AS notifications,
      (SELECT count(*)::int FROM push_subscriptions WHERE id=ANY($4::uuid[])) AS subscriptions,
      (SELECT count(*)::int FROM authored_books WHERE id=ANY($5::uuid[])) AS books,
      (SELECT count(*)::int FROM push_notification_events
        WHERE (recipient_id=$6 AND event_key=ANY($7::text[]))
          OR (recipient_id=$8 AND event_key=$9)
          OR (recipient_id=$10 AND event_key=ANY($11::text[]))) AS events,
      (SELECT count(*)::int FROM push_notification_deliveries d
        WHERE d.id=ANY($12::uuid[]) OR EXISTS (
          SELECT 1 FROM push_notification_events e WHERE e.id=d.event_id AND
            ((e.recipient_id=$6 AND e.event_key=ANY($7::text[])) OR
             (e.recipient_id=$8 AND e.event_key=$9) OR
             (e.recipient_id=$10 AND e.event_key=ANY($11::text[]))))) AS deliveries,
      (SELECT count(*)::int FROM writer_comments WHERE id=ANY($13::uuid[])) AS comments,
      (SELECT count(*)::int FROM writer_comment_nodes WHERE id=ANY($13::uuid[])) AS "commentNodes",
      (SELECT count(*)::int FROM visual_story_books WHERE id=$14) AS "visualStories"`,
  [[recipientId, actorId, controlRecipientId, browserRecipientId],
    [recipientId, controlRecipientId, browserRecipientId],
    [followNotificationId, likeNotificationId, reenabledFollowNotificationId,
      soundOnNotificationId, deletedNotificationId, controlNotificationId, browserOldNotificationId,
      browserNewNotificationId, browserSoundOnNotificationId, browserLikeOffNotificationId,
      browserCommentOffNotificationId, browserLikeOnNotificationId, browserCommentOnNotificationId,
      browserVisualLikeOffNotificationId, browserVisualCommentOffNotificationId,
      browserVisualLikeOnNotificationId, browserVisualCommentOnNotificationId,
      browserChapterOffNotificationId, browserChapterOnNotificationId,
      browserOutageNotificationId],
    [subscriptionId, controlSubscriptionId, browserSubscriptionId],
    [bookId, browserBookId, browserVisualStoryId],
    recipientId, recipientPushEventKeys, controlRecipientId, controlPushEventKey,
    browserRecipientId, browserPushEventKeys,
    [followDeliveryId, likeDeliveryId, deletedDeliveryId, controlDeliveryId,
      browserOldDeliveryId, browserOutageDeliveryId],
    [browserCommentOffId, browserCommentOnId], browserVisualStoryId])).rows[0];
  assert.deepEqual(remaining, {
    users: 0, preferences: 0, notifications: 0, subscriptions: 0, books: 0,
    events: 0, deliveries: 0, comments: 0, commentNodes: 0, visualStories: 0,
  }, 'The dedicated database must contain no synthetic category opt-out rows after cleanup.');
  await pool.end();
}

console.log('PASS category opt-outs, mobile/browser sound preferences (including Visual Story and chapter alerts), browser outage recovery, deleted alerts, and queue isolation are verified.');
