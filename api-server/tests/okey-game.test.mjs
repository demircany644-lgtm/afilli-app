import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createOkeyRound,
  autoPlayOkeyTurn,
  discardOkeyTile,
  drawOkeyTile,
  isWinningOkeyHand,
  OkeyRuleError,
} from '../src/lib/okey-game.ts';

const makeIdFactory = () => {
  let sequence = 1;
  return () => `00000000-0000-4000-8000-${String(sequence++).padStart(12, '0')}`;
};

const tile = (color, number, id, isFalseJoker = false) => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
  color,
  number,
  isFalseJoker,
});

test('creates a full 106-tile set and deals 15/14/14/14 with a valid indicator', () => {
  const state = createOkeyRound([0, 1, 2, 3], () => 0, makeIdFactory());
  const hands = Object.values(state.hands);
  assert.deepEqual(hands.map((hand) => hand.length).sort((a, b) => a - b), [14, 14, 14, 15]);
  assert.equal(state.drawPile.length, 48);
  assert.equal(state.discards.length, 0);
  assert.equal(state.phase, 'discard');
  assert.ok(state.turnSeat !== null);
  assert.equal(hands.flat().length + state.drawPile.length + 1, 106);
  assert.equal(new Set([state.indicator, ...hands.flat(), ...state.drawPile].map((value) => value.id)).size, 106);
  const falseJokers = [...hands.flat(), ...state.drawPile].filter((value) => value.isFalseJoker);
  assert.equal(falseJokers.length, 2);
  assert.ok(falseJokers.every((value) => value.color === state.indicator.color && value.number === state.indicator.number));
  assert.deepEqual(state.okeyFace, {
    color: state.indicator.color,
    number: state.indicator.number === 13 ? 1 : state.indicator.number + 1,
  });
});

test('requires four distinct seats before a round can start', () => {
  assert.throws(() => createOkeyRound([0, 1, 2], () => 0), /dört farklı koltukla/);
  assert.throws(() => createOkeyRound([0, 1, 1, 3], () => 0), /dört farklı koltukla/);
});

test('recognizes valid runs, sets, seven pairs, and a true joker substitution', () => {
  const face = { color: 'yellow', number: 13 };
  const completeMelds = [
    tile('red', 1, 1), tile('red', 2, 2), tile('red', 3, 3),
    tile('blue', 5, 4), tile('black', 5, 5), tile('yellow', 5, 6),
    tile('blue', 7, 7), tile('blue', 8, 8), tile('blue', 9, 9), tile('blue', 10, 10),
    tile('black', 1, 11), tile('black', 2, 12), tile('black', 3, 13), tile('black', 4, 14),
  ];
  assert.equal(isWinningOkeyHand(completeMelds.slice(0, 13), face), false);
  assert.equal(isWinningOkeyHand(completeMelds, face), true);

  const sevenPairs = [
    tile('red', 1, 20), tile('red', 1, 21),
    tile('blue', 2, 22), tile('blue', 2, 23),
    tile('black', 3, 24), tile('black', 3, 25),
    tile('yellow', 4, 26), tile('yellow', 4, 27),
    tile('red', 6, 28), tile('red', 6, 29),
    tile('blue', 8, 30), tile('blue', 8, 31),
    tile('black', 11, 32), tile('black', 11, 33),
  ];
  assert.equal(isWinningOkeyHand(sevenPairs, face), true);
  const jokerFace = { color: 'yellow', number: 5 };
  const jokerHand = [
    tile('red', 1, 40), tile('red', 2, 41), tile('yellow', 5, 42),
    tile('blue', 5, 43), tile('black', 5, 44), tile('red', 5, 45),
    tile('blue', 7, 46), tile('blue', 8, 47), tile('blue', 9, 48),
    tile('blue', 10, 54), tile('black', 1, 49), tile('black', 2, 50),
    tile('black', 3, 51), tile('black', 4, 52),
  ];
  assert.equal(isWinningOkeyHand(jokerHand, jokerFace), true);
});

test('draw and discard enforce turn order and preserve the 14-tile turn cycle', () => {
  const state = createOkeyRound([0, 1, 2, 3], () => 0, makeIdFactory());
  const firstSeat = state.turnSeat;
  assert.throws(() => drawOkeyTile(state, firstSeat, 'wall'), OkeyRuleError);
  const firstHand = state.hands[String(firstSeat)];
  const afterDiscard = discardOkeyTile(state, firstSeat, firstHand[0].id);
  assert.equal(afterDiscard.state.phase, 'draw');
  assert.equal(afterDiscard.state.turnSeat, (firstSeat + 1) % 4);
  assert.equal(afterDiscard.state.hands[String(firstSeat)].length, 14);
  assert.equal(afterDiscard.state.discards.length, 1);

  const nextSeat = afterDiscard.state.turnSeat;
  const afterDraw = drawOkeyTile(afterDiscard.state, nextSeat, 'discard');
  assert.equal(afterDraw.phase, 'discard');
  assert.equal(afterDraw.turnSeat, nextSeat);
  assert.equal(afterDraw.discards.length, 0);
  assert.equal(afterDraw.hands[String(nextSeat)].length, 15);
  assert.throws(() => drawOkeyTile(afterDiscard.state, firstSeat, 'wall'), OkeyRuleError);
});

test('automatic play discards in the current phase and gives the next seat a fresh minute', () => {
  const now = Date.now();
  const state = createOkeyRound([0, 1, 2, 3], () => 0, makeIdFactory(), now);
  const seat = state.turnSeat;
  assert.ok(seat !== null);

  const autoDiscard = autoPlayOkeyTurn(state, () => 0, now + 61_000);
  assert.equal(autoDiscard.state.phase, 'draw');
  assert.equal(autoDiscard.state.turnSeat, (seat + 1) % 4);
  assert.equal(autoDiscard.state.hands[String(seat)].length, 14);
  assert.equal(autoDiscard.state.discards.length, 1);
  assert.equal(Date.parse(autoDiscard.state.turnDeadlineAt), now + 121_000);
});

test('automatic play draws from the wall before discarding when the turn has not drawn yet', () => {
  const now = Date.now();
  const state = createOkeyRound([0, 1, 2, 3], () => 0, makeIdFactory(), now);
  const seat = state.turnSeat;
  assert.ok(seat !== null);
  const afterPreviousTurn = discardOkeyTile(state, seat, state.hands[String(seat)][0].id, now).state;
  const timedOutSeat = afterPreviousTurn.turnSeat;
  assert.ok(timedOutSeat !== null);

  const timedOut = autoPlayOkeyTurn(afterPreviousTurn, () => 0, now + 61_000);
  assert.equal(timedOut.state.phase, 'draw');
  assert.equal(timedOut.state.turnSeat, (timedOutSeat + 1) % 4);
  assert.equal(timedOut.state.hands[String(timedOutSeat)].length, 14);
  assert.equal(timedOut.state.discards.length, 2);
  assert.equal(timedOut.state.drawPile.length, 47);
});

test('an empty wall ends the timed-out round without advancing to a nonexistent turn', () => {
  const now = Date.now();
  const state = createOkeyRound([0, 1, 2, 3], () => 0, makeIdFactory(), now);
  const seat = state.turnSeat;
  assert.ok(seat !== null);
  const afterPreviousTurn = discardOkeyTile(state, seat, state.hands[String(seat)][0].id, now).state;
  afterPreviousTurn.drawPile = [];

  const timedOut = autoPlayOkeyTurn(afterPreviousTurn, () => 0, now + 61_000);
  assert.equal(timedOut.state.phase, 'finished');
  assert.equal(timedOut.state.turnSeat, null);
  assert.equal(timedOut.state.turnDeadlineAt, null);
  assert.equal(timedOut.state.drawReason, 'wall_empty');
});
