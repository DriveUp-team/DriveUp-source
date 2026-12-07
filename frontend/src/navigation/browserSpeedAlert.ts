let audio: AudioContext | undefined;

export function primeSpeedAlert() {
  if (typeof AudioContext === "undefined") return;
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch {
    // Some browsers disable navigation audio.
  }
}

export class BrowserSpeedAlert {
  private limit: number | null = null;
  private since = 0;
  private lastFix = 0;
  private lastSound = -Infinity;
  private lastSpoken = -Infinity;
  private spokenLimit: number | null = null;
  private stopChime?: () => void;

  // Web Geolocation provides speed in m/s but no speed-accuracy field.
  // Use the same 3 km/h allowance as Android when that measurement is absent.
  observe(limit: number | null, speed: number | null, timestamp: number): boolean {
    if (timestamp < this.lastFix) return false;
    if (limit === null || !Number.isInteger(limit) || limit < 10 || limit > 130 ||
        speed === null || !Number.isFinite(speed) || speed * 3.6 <= limit + 3) {
      this.reset();
      return false;
    }
    if (limit !== this.limit || timestamp - this.lastFix > 2500) {
      this.reset();
      this.since = timestamp;
    }
    this.limit = limit;
    this.lastFix = timestamp;
    return this.sustained(timestamp);
  }

  sustained(now: number): boolean {
    return this.limit !== null && this.lastFix - this.since >= 2000 &&
      now >= this.lastFix && now - this.lastFix <= 2500;
  }

  update(
    limit: number | null,
    speed: number | null,
    timestamp: number,
    silent: boolean,
    speechBusy: () => boolean,
    speak: (limit: number) => boolean,
  ) {
    const exceeded = this.observe(limit, speed, timestamp);
    if (silent || speechBusy()) {
      this.silence();
      return;
    }
    if (!exceeded || limit === null || timestamp - this.lastSound < 12000 || this.stopChime) return;
    const remind = () => {
      const now = Date.now();
      if (this.limit !== limit || now - this.lastFix > 2500 || document.hidden || speechBusy() ||
          (this.spokenLimit === limit && now - this.lastSpoken < 60_000)) return false;
      if (!speak(limit)) return false;
      this.lastSpoken = now;
      this.spokenLimit = limit;
      return true;
    };
    if (this.playChime(remind) || remind()) {
      this.lastSound = timestamp;
    }
  }

  private playChime(after: () => void): boolean {
    if (audio?.state !== "running") return false;
    try {
      const bell = audio.createOscillator();
      const volume = audio.createGain();
      bell.frequency.value = 220;
      const start = audio.currentTime;
      for (const beat of [start, start + 1]) {
        volume.gain.setValueAtTime(0, beat);
        volume.gain.linearRampToValueAtTime(0.13, beat + 0.035);
        volume.gain.exponentialRampToValueAtTime(0.001, beat + 0.32);
        volume.gain.linearRampToValueAtTime(0, beat + 0.36);
      }
      bell.connect(volume).connect(audio.destination);
      const stop = () => {
        bell.onended = null;
        bell.disconnect();
        volume.disconnect();
        try { bell.stop(); } catch { /* The tone already ended. */ }
        this.stopChime = undefined;
      };
      this.stopChime = stop;
      bell.onended = () => {
        if (this.stopChime !== stop) return;
        stop();
        after();
      };
      bell.start(start);
      bell.stop(start + 1.36);
      return true;
    } catch {
      this.stopChime?.();
      return false;
    }
  }

  reset() {
    this.limit = null;
    this.silence();
  }

  silence() {
    this.stopChime?.();
  }
}
