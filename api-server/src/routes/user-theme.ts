import { Router, type IRouter, type Request, type Response } from 'express';
import { pool } from '@workspace/db';
import {
  GetAvailableUserThemesResponse,
  UpdateUserThemeBody,
  UpdateUserThemeColorsBody,
  UpdateUserThemeModeBody,
} from '@workspace/api-zod';
import {
  THEME_CATALOG,
  makeThemeSettings,
  normalizeThemeSettings,
  type AccountThemeSettings,
  type ThemeColorSet,
} from '@workspace/afilli-theme';
import { authenticatedUserId } from '../lib/auth-session';
import { emitUserThemeUpdated } from '../lib/theme-realtime';
import { fail, parse, requirePerson, route } from '../lib/community';

const router: IRouter = Router();

router.get('/user/theme', route(async (req, res) => {
  const person = await requirePerson(req);
  const result = await pool.query<{ theme_settings: unknown }>(
    'SELECT theme_settings FROM community_users WHERE id=$1', [person.id],
  );
  res.json(normalizeThemeSettings(result.rows[0]?.theme_settings));
}));

router.get('/user/theme/available', route(async (req, res) => {
  await requirePerson(req);
  res.json(GetAvailableUserThemesResponse.parse({ items: THEME_CATALOG }));
}));

async function saveTheme(
  req: Request,
  res: Response,
  expectedVersion: number,
  buildNext: (current: AccountThemeSettings) => AccountThemeSettings,
) {
  const userId = authenticatedUserId(req);
  if (!userId) return fail(401, 'Devam etmek için giriş yap.');
  const client = await pool.connect();
  let next: AccountThemeSettings | null = null;
  let conflict: AccountThemeSettings | null = null;
  try {
    await client.query('BEGIN');
    const found = await client.query<{ theme_settings: unknown }>(
      'SELECT theme_settings FROM community_users WHERE id=$1 FOR UPDATE', [userId],
    );
    if (!found.rows[0]) return fail(401, 'Hesabın bulunamadı. Yeniden giriş yap.');
    const current = normalizeThemeSettings(found.rows[0].theme_settings);
    if (current.version !== expectedVersion) {
      conflict = current;
      await client.query('ROLLBACK');
    } else {
      const candidate = buildNext(current);
      next = {
        ...candidate,
        version: current.version + 1,
        updatedAt: new Date().toISOString(),
      };
      await client.query('UPDATE community_users SET theme_settings=$2::jsonb WHERE id=$1',
        [userId, JSON.stringify(next)]);
      await client.query('COMMIT');
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  if (conflict) {
    res.status(409).json({
      error: 'Tema başka bir cihazda değişti. En güncel tema ayarı döndürüldü.',
      themeSettings: conflict,
    });
    return;
  }
  if (!next) return fail(500, 'Tema ayarı kaydedilemedi.');
  emitUserThemeUpdated(userId, next);
  res.json(next);
}

router.put('/user/theme', route(async (req, res) => {
  await requirePerson(req);
  const input = parse(UpdateUserThemeBody, req.body);
  await saveTheme(req, res, input.expectedVersion, () => makeThemeSettings(
    input.themeId, input.mode, 0, new Date().toISOString(), input.colors as ThemeColorSet,
  ));
}));

router.put('/user/theme/mode', route(async (req, res) => {
  await requirePerson(req);
  const input = parse(UpdateUserThemeModeBody, req.body);
  await saveTheme(req, res, input.expectedVersion, current => makeThemeSettings(
    current.themeId, input.mode, 0, new Date().toISOString(),
  ));
}));

router.put('/user/theme/colors', route(async (req, res) => {
  await requirePerson(req);
  const input = parse(UpdateUserThemeColorsBody, req.body);
  await saveTheme(req, res, input.expectedVersion, (current) => ({
    ...current,
    colors: input.colors as ThemeColorSet,
  }));
}));

router.post('/user/theme/sync', route(async (req, res) => {
  await requirePerson(req);
  const input = parse(UpdateUserThemeBody, req.body);
  await saveTheme(req, res, input.expectedVersion, () => makeThemeSettings(
    input.themeId, input.mode, 0, new Date().toISOString(), input.colors as ThemeColorSet,
  ));
}));

export default router;
