const test = require('node:test');
const assert = require('node:assert/strict');
const { drawSecretSanta } = require('../src/matcher');

function makeParticipants(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `p-${i + 1}`,
    name: `Участник ${i + 1}`
  }));
}

function assertValidBijection(participants, pairs, exclusions = []) {
  assert.equal(pairs.length, participants.length);
  const ids = new Set(participants.map((p) => p.id));
  const givers = new Set();
  const receivers = new Set();

  for (const { giverId, receiverId } of pairs) {
    assert.ok(ids.has(giverId), `Unknown giver ${giverId}`);
    assert.ok(ids.has(receiverId), `Unknown receiver ${receiverId}`);
    assert.notEqual(giverId, receiverId, 'Nobody can gift themselves');

    const forbidden = exclusions.some(
      (e) => e.giverId === giverId && e.receiverId === receiverId
    );
    assert.equal(forbidden, false, `Forbidden pair ${giverId} -> ${receiverId}`);

    givers.add(giverId);
    receivers.add(receiverId);
  }

  assert.equal(givers.size, participants.length, 'Every participant must give once');
  assert.equal(receivers.size, participants.length, 'Every participant must receive once');
}

test('throws when fewer than 3 participants', () => {
  assert.throws(() => drawSecretSanta([]), /минимум 3/i);
  assert.throws(() => drawSecretSanta(makeParticipants(2)), /минимум 3/i);
});

test('produces valid derangement for 3 participants', () => {
  const participants = makeParticipants(3);
  for (let i = 0; i < 50; i++) {
    const pairs = drawSecretSanta(participants);
    assertValidBijection(participants, pairs);
  }
});

test('produces valid single cycle without 2-cycles for a class of 30', () => {
  const participants = makeParticipants(30);
  const pairs = drawSecretSanta(participants);
  assertValidBijection(participants, pairs);

  const map = new Map(pairs.map((p) => [p.giverId, p.receiverId]));
  for (const [giver, receiver] of map) {
    assert.notEqual(map.get(receiver), giver, 'Should avoid 2-cycles when unconstrained');
  }
});

test('respects directional and mutual exclusions across 200 runs', () => {
  const participants = makeParticipants(12);
  const exclusions = [
    { giverId: 'p-1', receiverId: 'p-2' },
    { giverId: 'p-2', receiverId: 'p-1' },
    { giverId: 'p-3', receiverId: 'p-4' },
    { giverId: 'p-5', receiverId: 'p-6' },
    { giverId: 'p-6', receiverId: 'p-5' }
  ];

  for (let i = 0; i < 200; i++) {
    const pairs = drawSecretSanta(participants, exclusions);
    assertValidBijection(participants, pairs, exclusions);
  }
});

test('handles disconnected valid sub-cycles via backtracking fallback', () => {
  // Group {1,2} and {3,4,5}: 1<->2 must gift each other if 1,2 cannot gift 3,4,5
  const participants = makeParticipants(5);
  const exclusions = [];
  for (const a of ['p-1', 'p-2']) {
    for (const b of ['p-3', 'p-4', 'p-5']) {
      exclusions.push({ giverId: a, receiverId: b });
    }
  }
  const pairs = drawSecretSanta(participants, exclusions);
  assertValidBijection(participants, pairs, exclusions);
});

test('throws helpful error when exclusions make draw impossible', () => {
  const participants = makeParticipants(4);
  const exclusions = [
    { giverId: 'p-1', receiverId: 'p-2' },
    { giverId: 'p-1', receiverId: 'p-3' },
    { giverId: 'p-1', receiverId: 'p-4' }
  ];
  assert.throws(() => drawSecretSanta(participants, exclusions), /исключен/i);
});

test('never draws self or 2-cycles across 1000 runs on a 21-person group and starts with empty default roster', () => {
  const { DEFAULT_CLASS_ROSTER } = require('../src/roster');
  assert.equal(DEFAULT_CLASS_ROSTER.length, 0);

  const participants = makeParticipants(21);
  const byId = new Map(participants.map((p) => [p.id, p]));
  const organizer = participants[0];
  assert.ok(organizer);

  for (let round = 0; round < 1000; round += 1) {
    const pairs = drawSecretSanta(participants, []);
    assert.equal(pairs.length, participants.length);

    const map = new Map();
    for (const pair of pairs) {
      assert.notEqual(pair.giverId, pair.receiverId);
      const giver = byId.get(pair.giverId);
      const receiver = byId.get(pair.receiverId);
      assert.ok(giver && receiver);
      assert.notEqual(giver.name, receiver.name);
      if (pair.giverId === organizer.id) {
        assert.notEqual(receiver.name, organizer.name);
      }
      map.set(pair.giverId, pair.receiverId);
    }

    assert.equal(map.size, participants.length);
    for (const [giverId, receiverId] of map.entries()) {
      assert.notEqual(map.get(receiverId), giverId);
    }
  }
});

test('rejects duplicate participant IDs and keeps same normalized names mutually excluded', () => {
  assert.throws(
    () =>
      drawSecretSanta(
        [
          { id: 'dup-1', name: 'Алексей' },
          { id: 'dup-1', name: 'Ольга' },
          { id: 'p-3', name: 'Иван' }
        ],
        []
      ),
    /дубликат/i
  );

  const participants = [
    { id: 'p-1', name: 'Артём' },
    { id: 'p-2', name: '  артем ' },
    { id: 'p-3', name: 'Алексей' },
    { id: 'p-4', name: 'Ольга' }
  ];
  for (let i = 0; i < 60; i += 1) {
    const pairs = drawSecretSanta(participants, []);
    const map = new Map(pairs.map((p) => [p.giverId, p.receiverId]));
    assert.notEqual(map.get('p-1'), 'p-2');
    assert.notEqual(map.get('p-2'), 'p-1');
  }
});
