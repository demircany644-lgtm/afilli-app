export const OKEY_LEAGUES = [
  { id: 'acemiler', name: 'Acemiler' },
  { id: 'caylaklar', name: 'Çaylaklar' },
  { id: 'ustalar', name: 'Ustalar' },
  { id: 'profesyoneller', name: 'Profesyoneller' },
] as const;

export type OkeyLeagueId = typeof OKEY_LEAGUES[number]['id'];
export type LeagueThresholds = { noviceMax: number; rookieMax: number; masterMax: number };

export const DEFAULT_LEAGUE_THRESHOLDS: LeagueThresholds = {
  noviceMax: 499,
  rookieMax: 1499,
  masterMax: 3499,
};

export function leagueForPoints(points: number, thresholds: LeagueThresholds): OkeyLeagueId {
  if (points <= thresholds.noviceMax) return 'acemiler';
  if (points <= thresholds.rookieMax) return 'caylaklar';
  if (points <= thresholds.masterMax) return 'ustalar';
  return 'profesyoneller';
}

export function isOkeyLeagueUnlocked(
  currentLeague: OkeyLeagueId,
  requestedLeague: OkeyLeagueId,
  isVip: boolean,
): boolean {
  return isVip
    || OKEY_LEAGUES.findIndex((league) => league.id === currentLeague)
      >= OKEY_LEAGUES.findIndex((league) => league.id === requestedLeague);
}

export function isOkeyLeagueThresholdsValid(thresholds: LeagueThresholds): boolean {
  const { noviceMax, rookieMax, masterMax } = thresholds;
  return [noviceMax, rookieMax, masterMax].every(Number.isSafeInteger)
    && noviceMax >= 0
    && rookieMax > noviceMax
    && masterMax > rookieMax
    && masterMax <= 2_000_000_000;
}
