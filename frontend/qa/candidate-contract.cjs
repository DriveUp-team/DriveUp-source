const assert = require("node:assert/strict");

function assertCandidates({ routes, fastest_route_id, recommended_route_id, allowed_extra_sec, score_version }) {
  assert.equal(score_version, "driveup-preference-v1");
  assert.equal(recommended_route_id, null);
  assert(routes.length >= 1 && routes.length <= 3);
  assert.equal(new Set(routes.map(item => item.id)).size, routes.length);
  const fastest = routes.find(route => route.id === fastest_route_id);
  assert(fastest);
  assert.equal(fastest.duration_sec, Math.min(...routes.map(route => route.duration_sec)));
  assert(Number.isInteger(allowed_extra_sec) && allowed_extra_sec >= 0);
  for (let i = 0; i < routes.length; i++) {
    const route = routes[i];
    assert.equal(route.within_time_budget, route.duration_sec - fastest.duration_sec <= allowed_extra_sec);
    assert(route.burden_score === null || (route.burden_score >= 0 && route.burden_score <= 100));
    if (i) {
      const previous = routes[i - 1];
      const currentScore = route.burden_score ?? Infinity;
      const previousScore = previous.burden_score ?? Infinity;
      assert(previousScore <= currentScore);
      if (currentScore === previousScore) assert(previous.duration_sec <= route.duration_sec);
    }
  }
  return fastest;
}

function assertZeroAllowance(normal, zero) {
  assertCandidates(normal);
  const fastest = assertCandidates(zero);
  assert.equal(zero.allowed_extra_sec, 0);
  assert.equal(fastest.id, normal.fastest_route_id);
}

function assertRightTurnChoices(body) {
  assertCandidates(body);
  const counts = body.routes.map(route => route.right_turns);
  if (counts.every(Number.isInteger)) {
    assert.deepEqual(counts, [...counts].sort((a, b) => a - b));
  }
}

module.exports = { assertCandidates, assertRightTurnChoices, assertZeroAllowance };
