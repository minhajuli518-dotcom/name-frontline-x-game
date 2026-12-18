import {
  ARENA_HALF_D,
  ARENA_HALF_W,
  sectorFromX,
  type BorderGate,
  type ControlInput,
  type UnitEntity,
} from '../types.ts';

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function dist2D(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(bx - ax, bz - az);
}

export function dist3D(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  return Math.hypot(bx - ax, by - ay, bz - az);
}

export function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

export function applyBorderAndBounds(
  unit: Pick<UnitEntity, 'x' | 'z'>,
  nx: number,
  nz: number,
  gates: readonly Pick<BorderGate, 'x' | 'breached'>[],
): void {
  const clampedX = clamp(nx, -ARENA_HALF_W + 8, ARENA_HALF_W - 8);
  let clampedZ = clamp(nz, -ARENA_HALF_D + 8, ARENA_HALF_D - 8);

  // Border wall at z = 0 blocks ground/armor units unless passing through a breached gate corridor
  const crossesBorder =
    (unit.z < -2.6 && clampedZ >= -2.6) || (unit.z > 2.6 && clampedZ <= 2.6);
  if (crossesBorder || Math.abs(clampedZ) < 2.8) {
    const canPass = gates.some((g) => g.breached && Math.abs(clampedX - g.x) < 12.5);
    if (!canPass) {
      clampedZ = unit.z < 0 ? -2.8 : 2.8;
    }
  }

  unit.x = clampedX;
  unit.z = clampedZ;
}

/**
 * Deterministic player unit kinematics shared identically between the 20Hz
 * authoritative server and 60fps client-side local prediction.
 */
export function stepUnitKinematics(
  unit: UnitEntity,
  dt: number,
  input: Pick<
    ControlInput,
    'moveX' | 'moveY' | 'aimDeltaYaw' | 'aimDeltaPitch' | 'sprint'
  >,
  gates: readonly Pick<BorderGate, 'x' | 'breached'>[],
): void {
  if (!unit.alive || unit.role === 'radar') {
    return;
  }

  unit.yaw += input.aimDeltaYaw;
  unit.pitch = clamp(unit.pitch + input.aimDeltaPitch, -0.58, 0.62);

  if (unit.role === 'ground') {
    const moveSpeed = input.sprint ? 19.5 : 13.5;
    const sinY = Math.sin(unit.yaw);
    const cosY = Math.cos(unit.yaw);
    const rightX = cosY;
    const rightZ = -sinY;

    const worldX = sinY * input.moveY + rightX * input.moveX;
    const worldZ = cosY * input.moveY + rightZ * input.moveX;
    const mag = Math.hypot(worldX, worldZ);
    if (mag > 0.05) {
      const nx = unit.x + (worldX / mag) * moveSpeed * dt;
      const nz = unit.z + (worldZ / mag) * moveSpeed * dt;
      applyBorderAndBounds(unit, nx, nz, gates);
    }
    unit.y = 0;
    unit.turretYaw = unit.yaw;
    unit.sector = sectorFromX(unit.x);
    return;
  }

  if (unit.role === 'tank' || unit.role === 'mlrs') {
    const disabledFactor =
      unit.disabledTimer > 0 || unit.hp <= unit.maxHp * 0.25 ? 0.35 : 1;
    const maxDriveSpeed = (unit.role === 'tank' ? 16 : 18) * disabledFactor;
    unit.yaw -= input.moveX * 1.45 * dt;
    unit.turretYaw += input.aimDeltaYaw;

    const sinY = Math.sin(unit.yaw);
    const cosY = Math.cos(unit.yaw);
    const nx = unit.x + sinY * input.moveY * maxDriveSpeed * dt;
    const nz = unit.z + cosY * input.moveY * maxDriveSpeed * dt;
    applyBorderAndBounds(unit, nx, nz, gates);
    unit.y = 0;
    unit.sector = sectorFromX(unit.x);
    return;
  }

  // Strike Fighter Jet
  const targetSpeed = input.moveY > 0.25 ? 58 : input.moveY < -0.25 ? 28 : 42;
  unit.speed += (targetSpeed - unit.speed) * Math.min(1, dt * 3);
  unit.yaw -= input.moveX * 1.65 * dt;
  unit.roll = clamp(-input.moveX * 0.65, -0.75, 0.75);
  unit.pitch = clamp(unit.pitch + input.moveY * 0.35 * dt, -0.52, 0.52);

  const sinY = Math.sin(unit.yaw);
  const cosY = Math.cos(unit.yaw);
  unit.x = clamp(unit.x + sinY * unit.speed * dt, -ARENA_HALF_W + 10, ARENA_HALF_W - 10);
  unit.z = clamp(unit.z + cosY * unit.speed * dt, -ARENA_HALF_D + 10, ARENA_HALF_D - 10);
  unit.y = clamp(unit.y + Math.sin(unit.pitch) * unit.speed * dt, 22, 92);
  unit.sector = sectorFromX(unit.x);
}
