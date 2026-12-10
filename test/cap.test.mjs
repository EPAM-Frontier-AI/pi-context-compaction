import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCap } from '../cap.mjs';

test('fires once per crossing and not at or under the cap', () => {
  const cap = createCap();
  assert.equal(cap.check(1000, 1000), false, 'at the cap is not past it');
  assert.equal(cap.check(1001, 1000), true);
  assert.equal(cap.check(1500, 1000), false, 'still over: already fired');
});

test('re-arms after the context was seen at or under the cap', () => {
  const cap = createCap();
  assert.equal(cap.check(2000, 1000), true);
  assert.equal(cap.check(900, 1000), false);
  assert.equal(cap.check(2000, 1000), true, 'a second crossing fires again');
});

test('a completed compaction re-arms only when Pi expects the new size to be under the cap', () => {
  const cap = createCap();
  cap.check(2000, 1000);
  cap.compacted(1500, 1000);
  assert.equal(cap.check(1600, 1000), false, 'still over the cap: no loop');
  cap.compacted(undefined, 1000);
  assert.equal(cap.check(1600, 1000), false, 'unknown new size changes nothing');
  cap.compacted(400, 1000);
  assert.equal(cap.check(2000, 1000), true);
});

test('an unknown size, no cap or a nonsense size never fires and never changes the state', () => {
  const cap = createCap();
  for (const tokens of [null, undefined, NaN, Infinity]) assert.equal(cap.check(tokens, 1000), false);
  assert.equal(cap.check(5000, 0), false, '0 switches the cap off');
  assert.equal(cap.check(5000, 1000), true, 'still armed');
  cap.reset();
  assert.equal(cap.check(5000, 1000), true, 'a new session starts armed');
});
