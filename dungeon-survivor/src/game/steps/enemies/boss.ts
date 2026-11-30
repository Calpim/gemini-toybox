import { hasLineOfSight, resolveCircleGridCollision } from '../../../core/collision';
import { isWallAtWorld } from '../../../core/dungeon';
import type { createRng } from '../../../core/rng';
import { emitSound, pushNotification, spawnParticles, triggerShake } from '../../effects';
import type { ComputedSkillModifiers } from '../../skillTree';
import type { BossLaserState, EnemyState, GameState, Vec2 } from '../../types';
import { applyPlayerHitDamage, tryTacticalStepEvade } from './playerHit';

/**
 * Computes the active beam width of a Grand Boss laser as it expands from thin to full width.
 * Returns 0 during windup telegraph.
 */
export function getActiveBossLaserWidth(laser: BossLaserState): number {
  if (laser.elapsed < laser.windup) return 0;
  const activeElapsed = laser.elapsed - laser.windup;
  const growSpan = Math.min(0.18, Math.max(0.01, (laser.duration - laser.windup) * 0.5));
  const t = Math.max(0, Math.min(1, activeElapsed / growSpan));
  const ease = 1 - (1 - t) * (1 - t);
  return laser.width * (0.28 + 0.72 * ease);
}

function spawnBossPhaseRing(state: GameState, enemy: EnemyState, count: number, color: string): void {
  const spd = 175;
  const dmg = Math.round(enemy.damage * 0.85);
  for (let k = 0; k < count; k++) {
    const a = (k * Math.PI * 2) / count;
    state.enemyProjectiles.push({
      id: state.nextEntityId++,
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      radius: 6.5,
      damage: dmg,
      life: 2.2,
      pierceDefense: false,
      color,
    });
  }
}

export function checkBossPhaseTransition(state: GameState, enemy: EnemyState): void {
  if (enemy.hp <= 0 || (!enemy.isRoomBoss && !enemy.isGrandBoss)) return;
  const currentPhase = enemy.bossPhase ?? 1;
  const hpRatio = enemy.hp / Math.max(1, enemy.maxHp);
  const isGrand = Boolean(enemy.isGrandBoss);

  if (isGrand && hpRatio <= 0.25 && currentPhase < 3) {
    enemy.bossPhase = 3;
    state.hitStopTimer = Math.max(state.hitStopTimer ?? 0, 0.4);
    emitSound(state, 'boss_phase');
    triggerShake(state, 9, 0.36);
    spawnParticles(state, enemy.x, enemy.y, '#f43f5e', 24, 65, 220, 3.6, 0.52);
    state.visualFx.push(
      { kind: 'pulse', x: enemy.x, y: enemy.y, radius: 130, color: '#f43f5e', life: 0.65, maxLife: 0.65 },
      { kind: 'pulse', x: enemy.x, y: enemy.y, radius: 85, color: '#fbbf24', life: 0.45, maxLife: 0.45 },
    );
    pushNotification(state, 'alert', '🔥 FINAL PHASE // OVERDRIVE — 大ボス最終形態！', '#f43f5e', 3.2);
    return;
  }

  if (hpRatio <= 0.5 && currentPhase < 2) {
    enemy.bossPhase = 2;
    state.hitStopTimer = Math.max(state.hitStopTimer ?? 0, 0.35);
    emitSound(state, 'boss_phase');
    triggerShake(state, isGrand ? 7.5 : 6, 0.28);
    const color = isGrand ? '#fbbf24' : '#e879f9';
    spawnParticles(state, enemy.x, enemy.y, color, 18, 55, 190, 3.2, 0.46);
    state.visualFx.push({ kind: 'pulse', x: enemy.x, y: enemy.y, radius: 105, color, life: 0.55, maxLife: 0.55 });
    pushNotification(
      state,
      'alert',
      isGrand ? '⚡ PHASE 2 // ENRAGED — 大ボス第2形態！' : '⚡ PHASE 2 // ENRAGED — ガーディアン激昂！',
      '#f59e0b',
      3.0,
    );
    if (isGrand) {
      spawnBossPhaseRing(state, enemy, 12, '#f59e0b');
    }
  }
}

function fireBossLasers(state: GameState, enemy: EnemyState, player: GameState['player']): void {
  const { map } = state;
  const leadPx = player.x + (player.velX ?? 0) * 0.45;
  const leadPy = player.y + (player.velY ?? 0) * 0.45;
  const baseAngle = Math.atan2(leadPy - enemy.y, leadPx - enemy.x);
  const phase = enemy.bossPhase ?? 1;
  const offsets = phase >= 3 ? [0, -0.384, 0.384] : phase === 2 ? [-0.314, 0.314] : [0];
  if (!state.bossLasers) state.bossLasers = [];

  for (const offset of offsets) {
    const laserAngle = baseAngle + offset;
    let ldx = Math.cos(laserAngle);
    let ldy = Math.sin(laserAngle);
    let lx = enemy.x;
    let ly = enemy.y;
    const points: Vec2[] = [{ x: lx, y: ly }];
    const stepSize = 6;
    let bounces = 0;
    const maxBounces = 2;
    let traveled = 0;
    const maxLaserDist = 1800;
    while (traveled < maxLaserDist) {
      const nx = lx + ldx * stepSize;
      const ny = ly + ldy * stepSize;
      if (isWallAtWorld(map, nx, ny)) {
        points.push({ x: lx, y: ly });
        if (bounces >= maxBounces) break;
        const hitX = isWallAtWorld(map, nx, ly);
        const hitY = isWallAtWorld(map, lx, ny);
        if (hitX) ldx = -ldx;
        if (hitY) ldy = -ldy;
        if (!hitX && !hitY) {
          ldx = -ldx;
          ldy = -ldy;
        }
        bounces++;
      } else {
        lx = nx;
        ly = ny;
      }
      traveled += stepSize;
    }
    const lastPt = points[points.length - 1];
    if (points.length === 1 || !lastPt || Math.hypot(lx - lastPt.x, ly - lastPt.y) > 4) {
      points.push({ x: lx, y: ly });
    }
    state.bossLasers.push({
      id: state.nextEntityId++,
      points,
      width: 22,
      damage: Math.round(enemy.damage * 1.15),
      elapsed: 0,
      windup: 0.72,
      duration: 1.12,
      hitPlayer: false,
      spawnAfterglow: phase >= 2,
    });
  }
  if (phase >= 3) {
    spawnLaserCrossMortars(state, enemy, player);
  }
}

function spawnLaserCrossMortars(state: GameState, enemy: EnemyState, player: GameState['player']): void {
  const { map } = state;
  const offsets = [
    { dx: 70, dy: -55 },
    { dx: -70, dy: 55 },
  ];
  for (const off of offsets) {
    const resolved = resolveCircleGridCollision(player.x + off.dx, player.y + off.dy, player.radius, map);
    state.mortarZones.push({
      id: state.nextEntityId++,
      startX: enemy.x,
      startY: enemy.y,
      targetX: resolved.x,
      targetY: resolved.y,
      radius: 64,
      damage: Math.round(enemy.damage * 1.15),
      elapsed: -0.15,
      duration: 0.95,
    });
  }
}

function spawnLaserAfterglowBullets(state: GameState, laser: BossLaserState): void {
  const stepSpacing = 110;
  const maxPointsPerLaser = 5;
  const spd = 115;
  const dmg = Math.max(1, Math.round(laser.damage * 0.65));
  let emitted = 0;

  for (let i = 0; i < laser.points.length - 1 && emitted < maxPointsPerLaser; i++) {
    const a = laser.points[i];
    const b = laser.points[i + 1];
    if (!a || !b) continue;
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 20) continue;
    const nx = -(b.y - a.y) / segLen;
    const ny = (b.x - a.x) / segLen;
    const samples = Math.max(1, Math.floor(segLen / stepSpacing));
    for (let s = 1; s <= samples && emitted < maxPointsPerLaser; s++) {
      const t = s / (samples + 1);
      const px = a.x + (b.x - a.x) * t;
      const py = a.y + (b.y - a.y) * t;
      for (const side of [-1, 1]) {
        state.enemyProjectiles.push({
          id: state.nextEntityId++,
          x: px,
          y: py,
          vx: nx * side * spd,
          vy: ny * side * spd,
          radius: 5.5,
          damage: dmg,
          life: 2.2,
          pierceDefense: false,
          color: '#fb7185',
        });
      }
      emitted++;
    }
  }
}

function fireGuardianWallCombo(
  state: GameState,
  enemy: EnemyState,
  aimAngle: number,
  dmgVal: number,
  rng: ReturnType<typeof createRng>,
): void {
  const count = 4;
  const spd = 168;
  const pSlotA = rng.int(0, count - 1);
  for (let k = 0; k < count; k++) {
    const a = aimAngle + (k - (count - 1) / 2) * 0.34;
    const isPiercing = k === pSlotA;
    state.enemyProjectiles.push({
      id: state.nextEntityId++,
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(a) * spd,
      vy: Math.sin(a) * spd,
      radius: isPiercing ? 6.5 : 6,
      damage: dmgVal,
      life: 2.8,
      bouncesLeft: 1,
      pierceDefense: isPiercing,
      color: isPiercing ? '#e879f9' : '#fbbf24',
    });
  }
  if ((enemy.bossPhase ?? 1) >= 2) {
    for (const side of [-0.55, 0.55]) {
      const a = aimAngle + side;
      state.enemyProjectiles.push({
        id: state.nextEntityId++,
        x: enemy.x,
        y: enemy.y,
        vx: Math.cos(a) * 142,
        vy: Math.sin(a) * 142,
        radius: 6.5,
        damage: dmgVal,
        life: 2.5,
        homingRate: 1.35,
        pierceDefense: false,
        color: '#c084fc',
      });
    }
  }
}

function initBossDashModifiers(enemy: EnemyState, isGrand: boolean): void {
  const phase = enemy.bossPhase ?? 1;
  if (isGrand) {
    enemy.dashBouncesLeft = phase >= 3 ? 1 : 0;
    enemy.dashTurnsLeft = phase >= 3 ? 2 : phase === 2 ? 1 : 0;
  } else {
    enemy.dashBouncesLeft = 0;
    enemy.dashTurnsLeft = phase >= 2 ? 1 : 0;
  }
}

function spawnDashLandingBurst(state: GameState, enemy: EnemyState, isGrand: boolean): void {
  const { player } = state;
  const burstCount = isGrand ? 8 : 4;
  const burstSpd = isGrand ? 195 : 170;
  const baseBurstAngle = Math.atan2(player.y - enemy.y, player.x - enemy.x);
  for (let k = 0; k < burstCount; k++) {
    const ba = baseBurstAngle + (k * Math.PI * 2) / burstCount;
    state.enemyProjectiles.push({
      id: state.nextEntityId++,
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(ba) * burstSpd,
      vy: Math.sin(ba) * burstSpd,
      radius: 5.5,
      damage: Math.round(enemy.damage * 0.78),
      life: 1.7,
      pierceDefense: false,
      color: '#f97316',
    });
  }
}

function finishBossDashSegment(state: GameState, enemy: EnemyState, isGrand: boolean): void {
  spawnDashLandingBurst(state, enemy, isGrand);
  if ((enemy.dashTurnsLeft ?? 0) > 0) {
    enemy.dashTurnsLeft = (enemy.dashTurnsLeft ?? 1) - 1;
    enemy.dashState = 'turn_windup';
    enemy.dashTimer = 0.58;
    triggerShake(state, 3.2, 0.12);
    spawnParticles(state, enemy.x, enemy.y, '#fbbf24', 10, 50, 150, 2.8, 0.28);
    return;
  }
  enemy.dashState = 'recovering';
  enemy.dashTimer = isGrand ? 1.5 : 1.15;
}

function sweepBossTurnAim(enemy: EnemyState, player: GameState['player'], clampedDt: number): void {
  if (!enemy.dashDir || (enemy.dashTimer ?? 0) <= 0.14) return;
  const curAngle = Math.atan2(enemy.dashDir.y, enemy.dashDir.x);
  const targetAngle = Math.atan2(player.y - enemy.y, player.x - enemy.x);
  let diff = targetAngle - curAngle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const maxStep = 6.2 * clampedDt;
  const nextAngle = Math.abs(diff) <= maxStep ? targetAngle : curAngle + Math.sign(diff) * maxStep;
  enemy.dashDir = { x: Math.cos(nextAngle), y: Math.sin(nextAngle) };
}

export function stepBossBehavior(
  state: GameState,
  enemy: EnemyState,
  dx: number,
  dy: number,
  distToPlayer: number,
  wasAwake: boolean,
  clampedDt: number,
  rng: ReturnType<typeof createRng>,
): void {
  checkBossPhaseTransition(state, enemy);
  const { player, map } = state;
  const isGrand = Boolean(enemy.isGrandBoss);
  const phase = enemy.bossPhase ?? 1;
  if (
    wasAwake &&
    enemy.dashState !== 'dashing' &&
    enemy.dashState !== 'windup' &&
    enemy.dashState !== 'turn_windup' &&
    enemy.dashState !== 'recovering'
  ) {
    enemy.mortarCooldown = Math.max(0, (enemy.mortarCooldown ?? 0.6) - clampedDt);
    const canBossMortar = distToPlayer > 1e-3 && distToPlayer <= (isGrand ? 780 : 400);
    if (canBossMortar && (enemy.mortarCooldown ?? 0) <= 0) {
      const mortarDuration = 0.85;
      const burstCount = isGrand ? (phase >= 2 ? 4 : 3) : 2;
      const mortarRadius = isGrand ? 68 : 52;
      const maxLeadDist = isGrand ? 155 : 115;
      for (let b = 0; b < burstCount; b++) {
        const leadTime = b === 0 ? 0 : b === 1 ? 0.55 : 0.85 + (b - 2) * 0.25;
        let leadDx = (player.velX ?? 0) * leadTime;
        let leadDy = (player.velY ?? 0) * leadTime;
        const leadLen = Math.hypot(leadDx, leadDy);
        if (leadLen > maxLeadDist) {
          leadDx = (leadDx / leadLen) * maxLeadDist;
          leadDy = (leadDy / leadLen) * maxLeadDist;
        }
        let tx = player.x;
        let ty = player.y;
        const steps = 5;
        for (let s = 0; s < steps; s++) {
          const stepped = resolveCircleGridCollision(tx + leadDx / steps, ty + leadDy / steps, player.radius, map);
          tx = stepped.x;
          ty = stepped.y;
        }
        state.mortarZones.push({
          id: state.nextEntityId++,
          startX: enemy.x,
          startY: enemy.y,
          targetX: tx,
          targetY: ty,
          radius: mortarRadius,
          damage: Math.round(enemy.damage * 1.2),
          elapsed: -b * 0.24,
          duration: mortarDuration,
        });
      }
      enemy.mortarCooldown = isGrand ? 2.6 : 2.6;
    }
  }

  if (enemy.dashState === 'windup' || enemy.dashState === 'turn_windup') {
    const isTurnResume = enemy.dashState === 'turn_windup';
    enemy.dashTimer = Math.max(0, (enemy.dashTimer ?? 0) - clampedDt);
    if (isTurnResume) {
      sweepBossTurnAim(enemy, player, clampedDt);
    }
    if ((enemy.dashTimer ?? 0) <= 0) {
      enemy.dashState = 'dashing';
      if (isTurnResume) {
        const followSpeed = Math.round((isGrand ? 540 : 480) * 1.15);
        enemy.dashSpeed = followSpeed;
        enemy.dashTimer = Math.max(0.45, Math.min(1.15, (distToPlayer + 80) / followSpeed));
      } else {
        enemy.dashSpeed = isGrand ? 540 : 480;
        enemy.dashTimer = isGrand ? 0.72 : 0.62;
        initBossDashModifiers(enemy, isGrand);
      }
      emitSound(state, 'boss_dash');
    }
  } else if (enemy.dashState === 'dashing' && enemy.dashDir) {
    const dashSpd = enemy.dashSpeed ?? (isGrand ? 540 : 480);
    const stepDist = dashSpd * clampedDt;
    const resolvedDash = resolveCircleGridCollision(
      enemy.x + enemy.dashDir.x * stepDist,
      enemy.y + enemy.dashDir.y * stepDist,
      enemy.radius,
      map,
    );
    const moved = Math.hypot(resolvedDash.x - enemy.x, resolvedDash.y - enemy.y);
    enemy.x = resolvedDash.x;
    enemy.y = resolvedDash.y;
    spawnParticles(state, enemy.x, enemy.y, isGrand ? '#fbbf24' : '#f43f5e', 1, 10, 40, 2.6, 0.22);
    enemy.dashTimer = Math.max(0, (enemy.dashTimer ?? 0) - clampedDt);

    const hitWall = stepDist > 1e-4 && moved < stepDist * 0.65;
    let endedDash = (enemy.dashTimer ?? 0) <= 0;
    if (hitWall) {
      if ((enemy.dashBouncesLeft ?? 0) > 0) {
        const rx = resolveCircleGridCollision(enemy.x + enemy.dashDir.x * stepDist, enemy.y, enemy.radius, map);
        const ry = resolveCircleGridCollision(enemy.x, enemy.y + enemy.dashDir.y * stepDist, enemy.radius, map);
        const blockedX =
          Math.abs(enemy.dashDir.x) > 1e-3 && Math.abs(rx.x - enemy.x) < Math.abs(enemy.dashDir.x) * stepDist * 0.65;
        const blockedY =
          Math.abs(enemy.dashDir.y) > 1e-3 && Math.abs(ry.y - enemy.y) < Math.abs(enemy.dashDir.y) * stepDist * 0.65;
        if (blockedX) enemy.dashDir.x = -enemy.dashDir.x;
        if (blockedY) enemy.dashDir.y = -enemy.dashDir.y;
        if (!blockedX && !blockedY) {
          enemy.dashDir.x = -enemy.dashDir.x;
          enemy.dashDir.y = -enemy.dashDir.y;
        }
        enemy.dashBouncesLeft = (enemy.dashBouncesLeft ?? 1) - 1;
        triggerShake(state, 3.5, 0.12);
        spawnParticles(state, enemy.x, enemy.y, '#fbbf24', 6, 40, 120, 2.4, 0.25);
      } else {
        endedDash = true;
      }
    }

    if (endedDash) {
      finishBossDashSegment(state, enemy, isGrand);
    }
  } else if (enemy.dashState === 'recovering') {
    enemy.dashTimer = Math.max(0, (enemy.dashTimer ?? 0) - clampedDt);
    if ((enemy.dashTimer ?? 0) <= 0) {
      enemy.dashState = 'none';
    }
  } else {
    const inSight =
      distToPlayer > 1e-3 &&
      distToPlayer <= (isGrand ? 780 : 300) &&
      hasLineOfSight(enemy.x, enemy.y, player.x, player.y, map);
    if (inSight && wasAwake) {
      if ((enemy.attackCooldown ?? 0) > 0) {
        enemy.attackCooldown = Math.max(0, (enemy.attackCooldown ?? 0) - clampedDt);
      }
      if ((enemy.attackCooldown ?? 0) <= 0) {
        const pattern = enemy.bossPatternIndex ?? 0;
        const aimAngle = Math.atan2(dy, dx);
        const dmgVal = Math.round(enemy.damage * 0.8);

        if (pattern === 0) {
          const count = isGrand ? 12 : 8;
          const spd = isGrand ? 195 : 172;
          const pierceCount = isGrand ? 3 : 2;
          const pierceStart = rng.int(0, count - 1);
          const pierceStep = Math.floor(count / pierceCount);
          for (let k = 0; k < count; k++) {
            const a = aimAngle + (k * Math.PI * 2) / count;
            const isPiercing =
              (k - pierceStart + count) % pierceStep === 0 &&
              Math.floor(((k - pierceStart + count) % count) / pierceStep) < pierceCount;
            state.enemyProjectiles.push({
              id: state.nextEntityId++,
              x: enemy.x,
              y: enemy.y,
              vx: Math.cos(a) * spd,
              vy: Math.sin(a) * spd,
              radius: isPiercing ? 6.5 : 6,
              damage: dmgVal,
              life: 2.1,
              pierceDefense: isPiercing,
              color: isPiercing ? '#e879f9' : isGrand ? '#f43f5e' : '#fb7185',
            });
          }
        } else if (pattern === 1) {
          const count = isGrand ? 6 : 4;
          const spread = isGrand ? 1.85 : 1.45;
          const baseSpd = isGrand ? 168 : 148;
          for (let k = 0; k < count; k++) {
            const t = count > 1 ? k / (count - 1) - 0.5 : 0; // -0.5 .. +0.5
            const edgeFactor = Math.abs(t) * 2; // 0 (center) .. 1 (outer)
            const a = aimAngle + t * spread;
            const spd = baseSpd - edgeFactor * 36;
            const homingRate = (isGrand ? 1.55 : 1.3) + edgeFactor * (isGrand ? 1.05 : 0.85);
            state.enemyProjectiles.push({
              id: state.nextEntityId++,
              x: enemy.x,
              y: enemy.y,
              vx: Math.cos(a) * spd,
              vy: Math.sin(a) * spd,
              radius: 6.5,
              damage: dmgVal,
              life: 2.6,
              homingRate,
              color: '#c084fc',
            });
          }
        } else if (pattern === 2) {
          if (isGrand) {
            fireBossLasers(state, enemy, player);
          } else {
            fireGuardianWallCombo(state, enemy, aimAngle, dmgVal, rng);
          }
        } else {
          const leadPx = player.x + (player.velX ?? 0) * 0.35;
          const leadPy = player.y + (player.velY ?? 0) * 0.35;
          const dashAngle = Math.atan2(leadPy - enemy.y, leadPx - enemy.x);
          enemy.dashState = 'windup';
          enemy.dashTimer = isGrand ? 0.55 : 0.58;
          enemy.dashDir = { x: Math.cos(dashAngle), y: Math.sin(dashAngle) };
          enemy.dashSpeed = isGrand ? 540 : 480;
          enemy.dashBouncesLeft = isGrand ? 1 : 0;
        }
        enemy.bossPatternIndex = (pattern + 1) % 4;
        const baseCd = isGrand ? 1.35 : 1.5;
        enemy.attackCooldown = isGrand ? (phase >= 3 ? baseCd * 0.85 : baseCd) : phase >= 2 ? baseCd * 0.8 : baseCd;
      }
    }
  }
}

export function stepMortarZones(state: GameState, mods: ComputedSkillModifiers, clampedDt: number): boolean {
  const { player } = state;
  for (let i = state.mortarZones.length - 1; i >= 0; i--) {
    const zone = state.mortarZones[i];
    if (!zone) continue;
    zone.elapsed += clampedDt;
    if (zone.elapsed >= zone.duration) {
      state.mortarZones.splice(i, 1);
      spawnParticles(state, zone.targetX, zone.targetY, '#c084fc', 10, 55, 160, 2.8, 0.36);
      if (Math.hypot(player.x - zone.targetX, player.y - zone.targetY) <= 260) {
        triggerShake(state, 2.8, 0.11);
      }
      state.visualFx.push({
        kind: 'pulse',
        x: zone.targetX,
        y: zone.targetY,
        radius: zone.radius,
        color: '#c084fc',
        life: 0.28,
        maxLife: 0.28,
      });
      if (
        player.invulnTimer <= 0 &&
        Math.hypot(player.x - zone.targetX, player.y - zone.targetY) <= zone.radius + player.radius * 0.5
      ) {
        if (!tryTacticalStepEvade(state, mods)) {
          if (applyPlayerHitDamage(state, zone.damage, 6.5, 0.2, '#f87171', 7)) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export function stepBossLasers(state: GameState, mods: ComputedSkillModifiers, clampedDt: number): boolean {
  const { player } = state;
  if (state.bossLasers && state.bossLasers.length > 0) {
    for (let i = state.bossLasers.length - 1; i >= 0; i--) {
      const laser = state.bossLasers[i];
      if (!laser) continue;
      laser.elapsed += clampedDt;
      if (laser.elapsed >= laser.windup && !laser.hitPlayer && player.invulnTimer <= 0) {
        let minDist = Infinity;
        for (let p = 0; p < laser.points.length - 1; p++) {
          const a = laser.points[p];
          const b = laser.points[p + 1];
          if (!a || !b) continue;
          const abx = b.x - a.x;
          const aby = b.y - a.y;
          const abLenSq = abx * abx + aby * aby;
          const t =
            abLenSq > 1e-6 ? Math.max(0, Math.min(1, ((player.x - a.x) * abx + (player.y - a.y) * aby) / abLenSq)) : 0;
          const cx = a.x + abx * t;
          const cy = a.y + aby * t;
          minDist = Math.min(minDist, Math.hypot(player.x - cx, player.y - cy));
        }
        const activeWidth = getActiveBossLaserWidth(laser);
        if (activeWidth > 0 && minDist <= player.radius + activeWidth * 0.5) {
          laser.hitPlayer = true;
          if (!tryTacticalStepEvade(state, mods)) {
            if (applyPlayerHitDamage(state, laser.damage, 7, 0.22, '#f43f5e', 8)) {
              return true;
            }
          }
        }
      }
      if (laser.elapsed >= laser.duration) {
        if (laser.spawnAfterglow) {
          spawnLaserAfterglowBullets(state, laser);
        }
        state.bossLasers.splice(i, 1);
      }
    }
  }
  return false;
}
