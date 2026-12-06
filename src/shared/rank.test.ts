import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atLeastRank, decodeRank, isLegacyRank, rankScore } from './rank.ts';

const at = (iso: string) => Date.parse(iso);
const ordered = (...values: number[]) => values.every((v, i) => i === 0 || values[i - 1]! < v);

test('more slimes pushed off ranks first, then more points, then whoever got there first', () => {
  assert.ok(ordered(rankScore(4, 400, at('2026-12-05T10:00:00Z')), rankScore(3, 2000, at('2026-12-04T10:00:00Z'))));
  assert.ok(ordered(rankScore(3, 520, at('2026-12-05T10:00:00Z')), rankScore(3, 510, at('2026-12-04T10:00:00Z'))));
  assert.ok(ordered(rankScore(3, 510, at('2026-12-04T10:00:00Z')), rankScore(3, 510, at('2026-12-04T10:00:02Z'))));
});

test('moments a couple of seconds apart stay in order years from now', () => {
  for (const day of ['2026-12-04', '2030-06-01', '2034-01-01'])
    assert.ok(ordered(rankScore(0, 0, at(`${day}T10:00:00Z`)), rankScore(0, 0, at(`${day}T10:00:02Z`))), day);
});

test('the score and points come back out unchanged', () => {
  for (const [best, points] of [[0, 0], [3, 312], [5, 1777], [9, 99_999]] as const)
    assert.deepEqual(decodeRank(rankScore(best, points, at('2027-03-01T23:59:59Z'))), { score: best, points });
});

test('a best saved with no points reads back as none, and ranks last among equals', () => {
  assert.deepEqual(decodeRank(rankScore(3, 0, 0)), { score: 3, points: undefined });
  assert.ok(ordered(rankScore(3, 300, at('2034-01-01T00:00:00Z')), rankScore(3, 0, 0)));
});

test('values from before points are told apart and still read', () => {
  const old = (100 - 3) * 1e6 + 2 + 0.5;
  assert.ok(isLegacyRank(old));
  assert.deepEqual(decodeRank(old), { score: 3, points: undefined });
  assert.ok(!isLegacyRank(rankScore(0, 0, at('2034-01-01T00:00:00Z'))));
});

test('the clear count range holds every clear and nothing short of one', () => {
  const late = at('2034-01-01T00:00:00Z');
  assert.ok(rankScore(4, 0, late) <= atLeastRank(4));
  assert.ok(rankScore(5, 100, late) <= atLeastRank(4));
  assert.ok(rankScore(3, 99_999, at('2026-01-01T00:00:00Z')) > atLeastRank(4));
});
