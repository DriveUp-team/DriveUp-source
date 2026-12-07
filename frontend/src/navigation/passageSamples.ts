import type { MemberNavigationAttempt, MemberNavigationClient, MemberPassageFix } from "./memberNavigation";

// Retain only a short in-memory window from this live navigation session.
export class PassageSamples {
  private pending: MemberPassageFix[] = [];
  private sending: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private lastSentAt = 0;
  private lastObservation = 0;

  constructor(private readonly client: MemberNavigationClient) {}

  observe(attempt: MemberNavigationAttempt | null, fix: MemberPassageFix) {
    if (!attempt || !this.client.samples ||
        !(attempt.supports_distance_samples || (attempt.route_version === 1 && attempt.supports_passage_samples)) ||
        attempt.location_source !== "LIVE" || attempt.state !== "NAVIGATING" ||
        fix.observed_at_ms <= this.lastObservation || fix.observed_at_ms > Date.now() ||
        !Number.isFinite(fix.accuracy_m) || fix.accuracy_m <= 0 ||
        !Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) return;
    this.lastObservation = fix.observed_at_ms;
    this.pending.push(fix);
    this.pending = this.pending.slice(-24);
    if (Date.now() - this.lastSentAt >= 5000) void this.send(attempt);
  }

  private send(attempt: MemberNavigationAttempt): Promise<void> {
    if (this.sending) return this.sending;
    const batch = this.pending.filter(fix => Date.now() - fix.observed_at_ms < 80000);
    if (!batch.length || !this.client.samples) return Promise.resolve();
    this.lastSentAt = Date.now();
    const controller = new AbortController();
    this.controller = controller;
    const deadline = setTimeout(() => controller.abort(), 4000);
    this.sending = this.client.samples(attempt, batch, controller.signal)
      .then(() => {
        if (this.controller === controller)
          this.pending = this.pending.filter(fix => fix.observed_at_ms > batch[batch.length - 1].observed_at_ms);
      })
      .catch(() => {}) // A failed evidence upload must never interrupt guidance.
      .finally(() => {
        clearTimeout(deadline);
        if (this.controller === controller) {
          this.controller = null;
          this.sending = null;
        }
      });
    return this.sending;
  }

  async finish(attempt: MemberNavigationAttempt, maxWaitMs = 1200) {
    if (maxWaitMs <= 0 || !this.pending.length) {
      this.clear();
      return;
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          if (this.sending) await this.sending;
          if (this.pending.length) await this.send(attempt);
        })(),
        new Promise<void>(resolve => { timeout = setTimeout(resolve, maxWaitMs); }),
      ]);
    } finally {
      clearTimeout(timeout);
      this.clear();
    }
  }

  clear() {
    this.controller?.abort();
    this.controller = null;
    this.sending = null;
    this.pending = [];
    this.lastSentAt = 0;
    this.lastObservation = 0;
  }
}
