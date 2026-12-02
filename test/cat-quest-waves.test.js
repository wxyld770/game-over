const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const html = readFileSync(join(__dirname, '../public/games/cat-quest.html'), 'utf8');
function sourceBetween(start, end) {
  const first = html.indexOf(start);
  const last = html.indexOf(end, first);
  assert.ok(first >= 0 && last > first, 'missing game source: ' + start);
  return html.slice(first, last);
}
class Position {
  constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); }
  clone() { return new Position(this.x, this.y, this.z); }
  add(other) { this.x += other.x; this.y += other.y; this.z += other.z; return this; }
  copy(other) { Object.assign(this, other); }
}
const makeDirector = vm.runInNewContext(
  sourceBetween('const CHALLENGE_WAVES =', 'function attachChallenge(i)') + '\ncreateChallengeDirector',
  { W: Position },
);
const stages = vm.runInNewContext(sourceBetween('const CAMPAIGN_MISSIONS =', 'const CAMPAIGN_SAVE_KEY') + '\nCAMPAIGN_MISSIONS');
const resupply = new vm.Script(sourceBetween('  weapon.resupplyMagazines =', '  function reset()'));
const noop = () => {};

function arena(mission = stages[0]) {
  const player = { alive: true, pos: new Position(), eye: new Position(), health: 100, maxHealth: 100,
    heal(n) { this.health = Math.min(this.maxHealth, this.health + n); } };
  const slots = [{ reserve: 90 }, { reserve: 24 }];
  const profiles = [{ magSize: 30, reserveMax: 90 }, { magSize: 8, reserveMax: 24 }];
  const weapon = { ...profiles[0], get reserve() { return slots[0].reserve; },
    set reserve(n) { slots[0].reserve = n; } };
  resupply.runInNewContext({ weapon, slots, profiles });
  const points = ['medical', 'ammo'].map((supplyType, id) => ({ id, supplyType, pos: new Position(id * 8), sign: {} }));
  const enemies = { list: [], alert: noop };
  const game = {
    state: 'playing', poolFull: false,
    spawnChallenge(type) {
      if (this.poolFull) return null;
      const enemy = { type, alive: true, pos: new Position(), lastKnown: new Position() };
      enemies.list.push(enemy);
      return enemy;
    },
    finishChallenge() { this.state = 'complete'; },
  };
  const challenge = makeDirector({ mission, player, weapon, enemies, game, level: { supplyPoints: points },
    events: { on: noop, emit: noop }, input: { down: () => true }, physics: { lineOfSight: () => true },
    hud: { setRelays: noop, setMarkers: noop, setPrompt: noop, setObjective: noop, warn: noop, message: noop } });
  challenge.reset();
  return {
    player, weapon, slots, game, challenge, enemies,
    startWave() { challenge.nextWave(); challenge.update(0); },
    clearWave() {
      for (let n = 0; n <= challenge.total && challenge.phase === 'combat'; n++) {
        enemies.list.forEach(enemy => { enemy.alive = false; });
        challenge.update(1);
      }
      assert.notEqual(challenge.phase, 'combat', 'wave never finished');
    },
  };
}

test('each stage clears six waves and retries a full pool without losing its final boss', () => {
  assert.equal(stages.length, 5);
  const formations = new Set();
  for (const stage of stages) {
    const a = arena(stage);
    for (let wave = 1; wave <= 6; wave++) {
      a.startWave();
      const initial = a.enemies.list.length;
      const total = a.challenge.total;
      a.game.poolFull = true;
      a.challenge.update(1);
      assert.equal(a.challenge.remaining, total);
      assert.equal(a.enemies.list.length, initial);
      a.game.poolFull = false;
      a.clearWave();
      const spawned = a.enemies.list.slice(initial);
      assert.equal(spawned.length, total);
      assert.equal(spawned.filter(e => e.type === 'brute' && e.challengeRank === 'boss').length, wave === 6 ? 1 : 0);
      if (stage.theme === 'mall') assert.ok(!spawned.some(e => e.type === 'gull'));
    }
    formations.add(a.enemies.list.map(e => e.type).join(','));
    assert.equal(a.game.state, 'complete');
  }
  assert.equal(formations.size, stages.length);
});

test('stations preserve full resources, cap gains and refresh once at the start of each break', () => {
  const a = arena();
  a.challenge.update(1);
  a.player.pos.x = 8; a.challenge.update(1);
  assert.equal(a.challenge.usedSupplies.size, 0);
  a.player.pos.x = 0; a.player.health = 97; a.challenge.update(.9);
  assert.equal(a.player.health, 100);
  a.player.pos.x = 8; a.weapon.reserve = 87; a.challenge.update(.9);
  assert.equal(a.weapon.reserve, 90);
  assert.equal(a.challenge.usedSupplies.size, 2);
  a.startWave();
  a.weapon.reserve = 0; a.slots[1].reserve = 23; a.player.health = 20;
  a.challenge.update(1);
  assert.equal(a.weapon.reserve, 0);
  a.player.pos.x = 0; a.challenge.update(1);
  assert.equal(a.player.health, 20);
  a.player.pos.x = 20; a.clearWave();
  assert.equal(a.player.health, 40);
  assert.deepEqual(a.slots.map(s => s.reserve), [30, 24]);
  assert.equal(a.challenge.usedSupplies.size, 0);
  a.player.pos.x = 0; a.challenge.update(1);
  assert.equal(a.player.health, 95);
  a.startWave(); a.challenge.update(1);
  assert.equal(a.player.health, 95, 'a station used during the break cannot be used again at wave start');
});
