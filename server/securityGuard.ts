export interface SecurityLimitsConfig {
  maxConnectionsPerIp: number;
  maxTotalConnections: number;
  highFreqRatePerSec: number;
  highFreqBurst: number;
  tacticalRatePerSec: number;
  tacticalBurst: number;
  maxPolicyStrikes: number;
}

export const DEFAULT_SECURITY_LIMITS: SecurityLimitsConfig = {
  maxConnectionsPerIp: 24,
  maxTotalConnections: 250,
  highFreqRatePerSec: 80,
  highFreqBurst: 110,
  tacticalRatePerSec: 12,
  tacticalBurst: 18,
  maxPolicyStrikes: 15,
};

class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;
  private readonly ratePerSec: number;
  private readonly capacity: number;

  constructor(ratePerSec: number, capacity: number, nowMs = Date.now()) {
    this.ratePerSec = ratePerSec;
    this.capacity = capacity;
    this.tokens = capacity;
    this.lastRefillMs = nowMs;
  }

  tryConsume(cost = 1, nowMs = Date.now()): boolean {
    const elapsedSec = Math.max(0, (nowMs - this.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.ratePerSec);
      this.lastRefillMs = nowMs;
    }
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }
}

export class ConnectionRateGuard {
  private readonly highFreqBucket: TokenBucket;
  private readonly tacticalBucket: TokenBucket;
  private readonly maxStrikes: number;
  private strikes = 0;

  constructor(
    config: SecurityLimitsConfig = DEFAULT_SECURITY_LIMITS,
    nowMs = Date.now(),
  ) {
    this.highFreqBucket = new TokenBucket(
      config.highFreqRatePerSec,
      config.highFreqBurst,
      nowMs,
    );
    this.tacticalBucket = new TokenBucket(
      config.tacticalRatePerSec,
      config.tacticalBurst,
      nowMs,
    );
    this.maxStrikes = config.maxPolicyStrikes;
  }

  checkMessageAllowed(
    isHighFreq: boolean,
    nowMs = Date.now(),
  ): { allowed: boolean; shouldDisconnect: boolean; reason?: string } {
    const bucket = isHighFreq ? this.highFreqBucket : this.tacticalBucket;
    if (bucket.tryConsume(1, nowMs)) {
      return { allowed: true, shouldDisconnect: false };
    }

    // Tactical spam accumulates strikes faster than slight 60fps jitter
    this.strikes += isHighFreq ? 0.5 : 1;
    const shouldDisconnect = this.strikes >= this.maxStrikes;
    return {
      allowed: false,
      shouldDisconnect,
      reason: isHighFreq
        ? 'Input command rate limit exceeded'
        : 'Tactical action rate limit exceeded',
    };
  }

  recordInvalidPayloadStrike(): { shouldDisconnect: boolean; strikes: number } {
    this.strikes += 1;
    return {
      shouldDisconnect: this.strikes >= this.maxStrikes,
      strikes: this.strikes,
    };
  }

  getStrikes(): number {
    return this.strikes;
  }
}

export class ServerConnectionLimiter {
  private readonly countsByIp = new Map<string, number>();
  private totalConnections = 0;
  private readonly config: SecurityLimitsConfig;

  constructor(config: SecurityLimitsConfig = DEFAULT_SECURITY_LIMITS) {
    this.config = config;
  }

  tryAcquire(ip: string): { ok: boolean; reason?: string } {
    const key = ip || 'unknown';
    if (this.totalConnections >= this.config.maxTotalConnections) {
      return { ok: false, reason: 'Server at maximum player capacity' };
    }
    const currentIpCount = this.countsByIp.get(key) ?? 0;
    if (currentIpCount >= this.config.maxConnectionsPerIp) {
      return { ok: false, reason: 'Too many concurrent connections from IP' };
    }
    this.countsByIp.set(key, currentIpCount + 1);
    this.totalConnections += 1;
    return { ok: true };
  }

  release(ip: string): void {
    const key = ip || 'unknown';
    const current = this.countsByIp.get(key) ?? 0;
    if (current <= 1) {
      this.countsByIp.delete(key);
    } else {
      this.countsByIp.set(key, current - 1);
    }
    this.totalConnections = Math.max(0, this.totalConnections - 1);
  }

  getTotalConnections(): number {
    return this.totalConnections;
  }
}
