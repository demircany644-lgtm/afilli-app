import { randomInt, randomUUID } from 'node:crypto';

export const OKEY_SEATS = 4;
export type OkeyMode = 'single' | 'pairs';
export type OkeyColor = 'red' | 'blue' | 'black' | 'yellow';
export type OkeyFace = { color: OkeyColor; number: number };
export type OkeyTile = OkeyFace & { id: string; isFalseJoker: boolean };
export type OkeyDiscard = { tile: OkeyTile; seat: number };
export type OkeyRoundState = {
  phase: 'draw' | 'discard' | 'finished';
  indicator: OkeyTile;
  okeyFace: OkeyFace;
  drawPile: OkeyTile[];
  discards: OkeyDiscard[];
  hands: Record<string, OkeyTile[]>;
  turnSeat: number | null;
  turnDeadlineAt: string | null;
  winnerSeat: number | null;
  drawReason: 'wall_empty' | null;
};

export const OKEY_TURN_DURATION_MS = 60_000;

export class OkeyRuleError extends Error {
  constructor(message: string, public readonly code: 'turn' | 'phase' | 'tile' | 'pile') {
    super(message);
  }
}

const COLORS: OkeyColor[] = ['red', 'blue', 'black', 'yellow'];
const secureIndex = (length: number) => randomInt(length);

function shuffle<T>(items: T[], nextIndex: (length: number) => number) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = nextIndex(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function createRegularTiles(idFactory: () => string): OkeyTile[] {
  const tiles: OkeyTile[] = [];
  for (const color of COLORS) {
    for (let number = 1; number <= 13; number += 1) {
      for (let copy = 0; copy < 2; copy += 1) {
        tiles.push({ id: idFactory(), color, number, isFalseJoker: false });
      }
    }
  }
  return tiles;
}

export function createOkeyRound(
  seats: number[],
  nextIndex: (length: number) => number = secureIndex,
  idFactory: () => string = randomUUID,
  now = Date.now(),
): OkeyRoundState {
  if (seats.length !== OKEY_SEATS || new Set(seats).size !== OKEY_SEATS
    || seats.some((seat) => !Number.isInteger(seat) || seat < 0 || seat >= OKEY_SEATS)) {
    throw new Error('Okey masası dört farklı koltukla başlamalı.');
  }

  const regularTiles = shuffle(createRegularTiles(idFactory), nextIndex);
  const indicator = regularTiles.pop();
  if (!indicator) throw new Error('Gösterge taşı dağıtılamadı.');
  const okeyFace = { color: indicator.color, number: indicator.number === 13 ? 1 : indicator.number + 1 };
  const drawPile = shuffle([
    ...regularTiles,
    { ...indicator, id: idFactory(), isFalseJoker: true },
    { ...indicator, id: idFactory(), isFalseJoker: true },
  ], nextIndex);

  const startSeat = seats[nextIndex(seats.length)]!;
  const hands: Record<string, OkeyTile[]> = Object.fromEntries(seats.map((seat) => [seat, []]));
  for (let tileNo = 0; tileNo < 14; tileNo += 1) {
    for (let offset = 0; offset < OKEY_SEATS; offset += 1) {
      const seat = (startSeat + offset) % OKEY_SEATS;
      const tile = drawPile.pop();
      if (!tile) throw new Error('Taş dağıtımı tamamlanamadı.');
      hands[String(seat)]!.push(tile);
    }
  }
  const startingTile = drawPile.pop();
  if (!startingTile) throw new Error('Başlangıç eli tamamlanamadı.');
  hands[String(startSeat)]!.push(startingTile);

  return {
    phase: 'discard',
    indicator,
    okeyFace,
    drawPile,
    discards: [],
    hands,
    turnSeat: startSeat,
    turnDeadlineAt: new Date(now + OKEY_TURN_DURATION_MS).toISOString(),
    winnerSeat: null,
    drawReason: null,
  };
}

export function isOkey(tile: OkeyTile, okeyFace: OkeyFace) {
  return !tile.isFalseJoker && tile.color === okeyFace.color && tile.number === okeyFace.number;
}

function validRun(group: OkeyTile[], okeyFace: OkeyFace, wildCount: number) {
  const natural = group.filter((tile) => !tile.isFalseJoker);
  const nonWild = natural.filter((tile) => !isOkey(tile, okeyFace));
  if (nonWild.length > 0 && nonWild.some((tile) => tile.color !== nonWild[0]!.color)) return false;
  const numbers = nonWild.map((tile) => tile.number);
  if (new Set(numbers).size !== numbers.length) return false;
  const minStart = Math.max(1, Math.max(...numbers) - group.length + 1);
  const maxStart = Math.min(Math.min(...numbers), 13 - group.length + 1);
  for (let start = minStart; start <= maxStart; start += 1) {
    const run = new Set(Array.from({ length: group.length }, (_, index) => start + index));
    if (numbers.every((number) => run.has(number)) && group.length - nonWild.length <= wildCount) return true;
  }
  if (nonWild.length === 0) return wildCount === group.length;
  return false;
}

function validSet(group: OkeyTile[], okeyFace: OkeyFace, wildCount: number) {
  const natural = group.filter((tile) => !isOkey(tile, okeyFace));
  if (natural.length > 0 && natural.some((tile) => tile.number !== natural[0]!.number)) return false;
  const colors = natural.map((tile) => tile.color);
  return new Set(colors).size === colors.length && group.length <= COLORS.length
    && group.length - natural.length <= COLORS.length - colors.length
    && wildCount === group.length - natural.length;
}

function isValidMeld(group: OkeyTile[], okeyFace: OkeyFace) {
  if (group.length < 3 || group.length > 4) return false;
  const wildCount = group.filter((tile) => isOkey(tile, okeyFace)).length;
  return validRun(group, okeyFace, wildCount) || validSet(group, okeyFace, wildCount);
}

function combinationsContaining(indexes: number[], anchor: number, size: number) {
  const results: number[][] = [];
  const rest = indexes.filter((index) => index !== anchor);
  const choose = (from: number, selected: number[]) => {
    if (selected.length === size - 1) {
      results.push([anchor, ...selected]);
      return;
    }
    for (let i = from; i <= rest.length - (size - 1 - selected.length); i += 1) {
      selected.push(rest[i]!);
      choose(i + 1, selected);
      selected.pop();
    }
  };
  if (size === 1) return [[anchor]];
  choose(0, []);
  return results;
}

function canFormMelds(tiles: OkeyTile[], okeyFace: OkeyFace, pairMode: boolean): boolean {
  if (tiles.length === 0) return true;
  const anchor = tiles.findIndex((tile) => !isOkey(tile, okeyFace));
  const first = anchor >= 0 ? anchor : 0;
  const groupSizes = pairMode ? [2] : [3, 4];
  for (const size of groupSizes) {
    if (tiles.length < size) continue;
    for (const indexes of combinationsContaining(tiles.map((_, index) => index), first, size)) {
      const group = indexes.map((index) => tiles[index]!);
      const valid = pairMode
        ? pairIsValid(group, okeyFace)
        : isValidMeld(group, okeyFace);
      if (!valid) continue;
      const chosen = new Set(indexes);
      const remainder = tiles.filter((_, index) => !chosen.has(index));
      if (canFormMelds(remainder, okeyFace, pairMode)) return true;
    }
  }
  return false;
}

function pairIsValid(pair: OkeyTile[], okeyFace: OkeyFace) {
  const natural = pair.filter((tile) => !isOkey(tile, okeyFace));
  if (natural.length === 0) return true;
  if (natural.length === 1) return true;
  return natural[0]!.number === natural[1]!.number && natural[0]!.color === natural[1]!.color;
}

export function isWinningOkeyHand(hand: OkeyTile[], okeyFace: OkeyFace) {
  return hand.length === 14 && (
    canFormMelds(hand, okeyFace, false)
    || canFormMelds(hand, okeyFace, true)
  );
}

export function drawOkeyTile(state: OkeyRoundState, seat: number, source: 'wall' | 'discard'): OkeyRoundState {
  if (state.phase !== 'draw') throw new OkeyRuleError('Önce elindeki taşı bırakmalısın.', 'phase');
  if (state.turnSeat !== seat) throw new OkeyRuleError('Sıra sende değil.', 'turn');
  const next: OkeyRoundState = {
    ...state,
    drawPile: [...state.drawPile],
    discards: [...state.discards],
    hands: { ...state.hands, [String(seat)]: [...(state.hands[String(seat)] ?? [])] },
  };
  if (source === 'wall') {
    const tile = next.drawPile.pop();
    if (!tile) {
      next.phase = 'finished';
      next.turnSeat = null;
      next.turnDeadlineAt = null;
      next.drawReason = 'wall_empty';
      return next;
    }
    next.hands[String(seat)]!.push(tile);
  } else {
    const discard = next.discards.pop();
    if (!discard) throw new OkeyRuleError('Ortada alınacak taş yok.', 'pile');
    next.hands[String(seat)]!.push(discard.tile);
  }
  next.phase = 'discard';
  return next;
}

export function discardOkeyTile(
  state: OkeyRoundState,
  seat: number,
  tileId: string,
  now = Date.now(),
): { state: OkeyRoundState; won: boolean } {
  if (state.phase !== 'discard') throw new OkeyRuleError('Önce taş çekmelisin.', 'phase');
  if (state.turnSeat !== seat) throw new OkeyRuleError('Sıra sende değil.', 'turn');
  const hand = state.hands[String(seat)] ?? [];
  if (hand.length !== 15) throw new OkeyRuleError('Atılacak taş bulunamadı.', 'phase');
  const tileIndex = hand.findIndex((tile) => tile.id === tileId);
  if (tileIndex < 0) throw new OkeyRuleError('Bu taş senin elinde değil.', 'tile');
  const tile = hand[tileIndex]!;
  const nextHand = hand.filter((_, index) => index !== tileIndex);
  const won = isWinningOkeyHand(nextHand, state.okeyFace);
  const next: OkeyRoundState = {
    ...state,
    discards: [...state.discards, { tile, seat }],
    hands: { ...state.hands, [String(seat)]: nextHand },
    turnSeat: won ? null : (seat + 1) % OKEY_SEATS,
    turnDeadlineAt: won ? null : new Date(now + OKEY_TURN_DURATION_MS).toISOString(),
    phase: won ? 'finished' : 'draw',
    winnerSeat: won ? seat : null,
    drawReason: null,
  };
  return { state: next, won };
}

export function autoPlayOkeyTurn(
  state: OkeyRoundState,
  nextIndex: (length: number) => number = secureIndex,
  now = Date.now(),
): { state: OkeyRoundState; won: boolean } {
  if (state.turnSeat === null) throw new OkeyRuleError('Sırası gelen oyuncu bulunamadı.', 'turn');
  const seat = state.turnSeat;
  const readyToDiscard = state.phase === 'draw' ? drawOkeyTile(state, seat, 'wall') : state;
  if (readyToDiscard.phase === 'finished') return { state: readyToDiscard, won: false };
  const hand = readyToDiscard.hands[String(seat)] ?? [];
  if (hand.length === 0) throw new OkeyRuleError('Otomatik atılacak taş bulunamadı.', 'phase');
  const tile = hand[nextIndex(hand.length)];
  if (!tile) throw new OkeyRuleError('Otomatik taş seçilemedi.', 'tile');
  return discardOkeyTile(readyToDiscard, seat, tile.id, now);
}
