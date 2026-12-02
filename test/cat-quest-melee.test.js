const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

// Run the shipped Three.js actors and collision world without starting a WebGL renderer.
const html = readFileSync(join(__dirname, '../public/games/cat-quest.html'), 'utf8');
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('  window.__frames = 0;'));
const { THREE, makePhysics, makeEnemies } = vm.runInNewContext(
  script + 'return { THREE: lt, makePhysics: d3, makeEnemies: Em }; })();',
  { location: { protocol: 'http:' }, window: {}, AbortController, console },
);
const vector = (x, y, z) => new THREE.Vector3(x, y, z);
const types = ['infected', 'gunner', 'hound', 'gull', 'brute'];

async function arena() {
  const events = [];
  const material = () => new THREE.MeshBasicMaterial();
  const player = { pos: vector(0, 0, 0), eye: vector(0, 1.6, 0), alive: true,
    damage(amount) { events.push({ name: 'damage', amount }); } };
  const world = {
    THREE, params: {}, scene: new THREE.Scene(), player,
    mats: { get: material, emissive: material, label: () => ({ material: material(), aspect: 2 }) },
    events: { on() {}, emit(name, info) { events.push({ name, ...info }); } },
    fx: { dust() {}, smoke() {}, sparks() {}, debris() {}, explosion() {} },
  };
  world.physics = makePhysics(world);
  const enemies = await makeEnemies(world);
  return {
    events, player, world, enemies,
    spawn(type, z = -4) {
      return enemies.spawn(type, vector(0, type === 'gull' ? 3 : 0, z), { state: 'alert', yaw: 0 });
    },
    advance(until, seconds = 15) {
      for (let tick = 0; tick < seconds * 30 && !until(); tick++) enemies.update(1 / 30);
      return until();
    },
  };
}

test('each enemy approaches from range, warns first, then hits only in melee reach', async () => {
  const a = await arena();
  for (const type of types) {
    a.enemies.clear(); a.events.length = 0;
    const actor = a.spawn(type, -9);
    assert.ok(a.advance(() => a.events.some(e => e.name === 'enemy:telegraph')), type + ' warning');
    assert.ok(!a.events.some(e => e.name === 'damage'), type + ' damaged before warning');
    assert.ok(a.advance(() => a.events.some(e => e.name === 'damage')), type + ' hit');
    assert.ok(Math.hypot(actor.pos.x - a.player.pos.x, actor.pos.z - a.player.pos.z) < 2.8, type + ' reach');
    assert.ok(!a.events.some(e => e.name === 'enemy:fire'), type + ' fired');
  }
});

test('all committed attacks miss when a wall appears or the player retreats during windup', async () => {
  for (const change of ['wall', 'retreat']) {
    const a = await arena();
    for (const type of types) {
      a.enemies.clear(); a.events.length = 0;
      a.player.pos.set(0, 0, 0); a.player.eye.set(0, 1.6, 0);
      const actor = a.spawn(type);
      assert.ok(a.advance(() => a.events.some(e => e.name === 'enemy:telegraph')), type + ' warning');
      const wallZ = (actor.pos.z + a.player.pos.z) / 2;
      let wall;
      if (change === 'wall') wall = a.world.physics.addBox([-25, 0, wallZ-.05], [25, 6, wallZ+.05]);
      else { a.player.pos.z += 12; a.player.eye.z += 12; }
      a.advance(() => false, 1.5);
      assert.ok(!a.events.some(e => e.name === 'damage'), type + ': ' + change);
      if (wall) a.world.physics.removeBox(wall);
    }
  }
});

test('ground and flying enemies route around cover before reaching the player', async () => {
  const a = await arena();
  a.world.physics.addBox([-1.5,0,-4.25], [1.5,5,-3.75]);
  for (const type of types) {
    a.enemies.clear(); a.events.length = 0;
    const actor = a.spawn(type, -8);
    let passedSide = false;
    assert.ok(a.advance(() => {
      if (Math.abs(actor.pos.z + 4) < .6 && Math.abs(actor.pos.x) > 1.5) passedSide = true;
      return a.events.some(e => e.name === 'damage');
    }, 25), type + ' could not reach player');
    assert.ok(passedSide, type + ' crossed obstacle');
  }
});

test('the boss has a shorter enraged windup and a core hit interrupts its committed slam', async () => {
  const a = await arena();
  let normalWindup;
  for (const enraged of [false, true]) {
    a.enemies.clear(); a.events.length = 0;
    const boss = a.spawn('brute', -2);
    boss.challengeEnraged = enraged;
    const warning = () => a.events.find(e => e.name === 'enemy:telegraph');
    assert.ok(a.advance(warning));
    if (enraged) assert.ok(warning().time < normalWindup);
    else normalWindup = warning().time;
    boss.damage(10, boss.headPos, null, 'body');
    assert.equal(boss.attackPhase, 'windup');
    boss.damage(10, boss.weakPos, null, 'weak');
    assert.equal(boss.attackPhase, 'idle');
    assert.ok(boss.stunTime >= .8);
    a.advance(() => false, .8);
    assert.ok(!a.events.some(e => e.name === 'damage'));
  }
});
