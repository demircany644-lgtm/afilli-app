import {
  check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { communityUsers } from './community';

export const okeyGames = pgTable('okey_games', {
  id: uuid('id').defaultRandom().primaryKey(),
  mode: text('mode').notNull(),
  visibility: text('visibility').notNull(),
  status: text('status').notNull().default('waiting'),
  ownerId: text('owner_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  inviteTokenHash: text('invite_token_hash').notNull().unique(),
  state: jsonb('state'),
  version: integer('version').notNull().default(0),
  winnerUserId: text('winner_user_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (table) => [
  check('okey_games_mode_check', sql`${table.mode} IN ('single','pairs')`),
  check('okey_games_visibility_check', sql`${table.visibility} IN ('public','invite')`),
  check('okey_games_status_check', sql`${table.status} IN ('waiting','playing','finished','abandoned','cancelled')`),
  check('okey_games_version_check', sql`${table.version} >= 0`),
  index('okey_games_waiting_lookup').on(table.mode, table.createdAt).where(sql`${table.status} = 'waiting' AND ${table.visibility} = 'public'`),
  index('okey_games_expiry_lookup').on(table.expiresAt).where(sql`${table.status} = 'waiting'`),
]);

export const okeyGamePlayers = pgTable('okey_game_players', {
  gameId: uuid('game_id').notNull().references(() => okeyGames.id, { onDelete: 'cascade' }),
  seat: integer('seat').notNull(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.gameId, table.seat] }),
  uniqueIndex('okey_game_players_unique_user').on(table.gameId, table.userId),
  index('okey_game_players_user_recent').on(table.userId, table.joinedAt),
  check('okey_game_players_seat_check', sql`${table.seat} BETWEEN 0 AND 3`),
]);

export const okeyLiveConnections = pgTable('okey_live_connections', {
  socketId: text('socket_id').primaryKey(),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  sessionHash: text('session_hash').notNull(),
  scope: text('scope').notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('okey_live_connections_user_seen').on(table.userId, table.lastSeenAt),
  index('okey_live_connections_scope_seen').on(table.scope, table.lastSeenAt),
]);

export const okeyPlayerScores = pgTable('okey_player_scores', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  points: integer('points').notNull().default(0),
  wins: integer('wins').notNull().default(0),
  losses: integer('losses').notNull().default(0),
  teamWins: integer('team_wins').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('okey_player_scores_ranking').on(table.points, table.wins, table.updatedAt),
  check('okey_player_scores_nonnegative', sql`${table.points} >= 0 AND ${table.wins} >= 0 AND ${table.losses} >= 0 AND ${table.teamWins} >= 0`),
]);

export const okeyGameRematches = pgTable('okey_game_rematches', {
  originalGameId: uuid('original_game_id').primaryKey().references(() => okeyGames.id, { onDelete: 'cascade' }),
  requesterId: text('requester_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  nextGameId: uuid('next_game_id').notNull().unique().references(() => okeyGames.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('okey_game_rematches_status_check', sql`${table.status} IN ('pending','ready')`),
]);

export const okeyGameRematchResponses = pgTable('okey_game_rematch_responses', {
  originalGameId: uuid('original_game_id').notNull()
    .references(() => okeyGameRematches.originalGameId, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => communityUsers.id, { onDelete: 'cascade' }),
  decision: text('decision').notNull().default('pending'),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.originalGameId, table.userId] }),
  check('okey_game_rematch_responses_decision_check', sql`${table.decision} IN ('pending','accepted','declined')`),
]);

export const okeyLeagueSettings = pgTable('okey_league_settings', {
  id: integer('id').primaryKey().default(1),
  noviceMax: integer('novice_max').notNull().default(499),
  rookieMax: integer('rookie_max').notNull().default(1499),
  masterMax: integer('master_max').notNull().default(3499),
  updatedBy: text('updated_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('okey_league_settings_singleton_check', sql`${table.id} = 1`),
  check('okey_league_settings_order_check', sql`${table.noviceMax} >= 0 AND ${table.rookieMax} > ${table.noviceMax} AND ${table.masterMax} > ${table.rookieMax}`),
]);

export const okeyVipMemberships = pgTable('okey_vip_memberships', {
  userId: text('user_id').primaryKey().references(() => communityUsers.id, { onDelete: 'cascade' }),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  source: text('source').notNull().default('admin'),
  createdBy: text('created_by').references(() => communityUsers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('okey_vip_memberships_source_check', sql`${table.source} IN ('admin','payment','migration')`),
  index('okey_vip_memberships_expiry_idx').on(table.expiresAt),
]);

export const okeyAdminAudit = pgTable('okey_admin_audit', {
  id: uuid('id').defaultRandom().primaryKey(),
  actorId: text('actor_id').notNull(),
  action: text('action').notNull(),
  targetUserId: text('target_user_id').references(() => communityUsers.id, { onDelete: 'set null' }),
  gameId: uuid('game_id').references(() => okeyGames.id, { onDelete: 'set null' }),
  details: jsonb('details').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('okey_admin_audit_created_idx').on(table.createdAt),
]);
