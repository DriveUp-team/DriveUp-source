import {
  atMemberDestination,
  browserFixLifetimeMs,
  browserRouteProgress,
  browserVehicleCourse,
  distanceTo,
  goodBrowserFix,
} from "./browserRouteProgress";
import {
  isMemberNavigationEnded,
  newMemberNavigationRequestId,
  type MemberFix,
  type MemberGuidanceBundle,
  type MemberNavigationAttempt,
  type MemberNavigationClient,
} from "./memberNavigation";
import { readGuidanceMuted } from "../lib/guidancePreferences";
import { PassageSamples } from "./passageSamples";
import { BrowserSpeedAlert } from "./browserSpeedAlert";
import type { MemberNavigationEntry } from "./MemberNavigationScreen";
import type { LatLng } from "../types/driveUp";
import {
  lanePreparationSpeech,
  providerLanePreview,
  spokenManeuver,
  spokenRouteDistance,
  turnPreparationSpeech,
  type ConfirmedLanePreparation,
} from "./lanePreparation";

type Phase =
  | "idle"
  | "locating"
  | "navigating"
  | "rerouting"
  | "paused"
  | "finishing"
  | "error"
  | "ended";
type Plan = ReturnType<typeof browserRouteProgress>;
type Progress = ReturnType<Plan["instruction"]> & {
  destinationDistance: number | null;
  position: LatLng;
  heading: number;
  path: { progressM: number; observedAt: number; pointAt: Plan["pointAt"] };
};
type Match = { progress: number; time: number };

export type BrowserGuidanceSnapshot = {
  phase: Phase;
  message: string;
  attempt: MemberNavigationAttempt | null;
  bundle: MemberGuidanceBundle | null;
  progress: Progress | null;
  speedKmh: number | null;
  overspeed: boolean;
  speedValidUntil: number | null;
  lastPosition: { position: LatLng; heading?: number; observedAt: number } | null;
  voice: boolean;
  arrivalPending: boolean;
  arrivalSavedNow: boolean;
};

export class BrowserMemberGuidance {
  private readonly passageSamples: PassageSamples;
  private capture: number | undefined;
  private captureVersion = 0;
  private timer: number | undefined;
  private operation: AbortController | null = null;
  private statusCheck: AbortController | null = null;
  private disposed = false;
  private plan: Plan | null = null;
  private lastFix = 0;
  private lastSpeedFix = 0;
  private lastCheck = 0;
  private lastReroute = 0;
  private previous: Match | null = null;
  private stable = 0;
  private offRoute = 0;
  private arrivalFix: MemberFix | null = null;
  private spoken = new Set<string>();
  private spokenHotspots = new Set<number>();
  private changedRoutePending = false;
  private activeSpeech: { utterance: SpeechSynthesisUtterance; kind: "maneuver" | "speed" } | null = null;
  private readonly speedAlert = new BrowserSpeedAlert();
  private lanePreparations: ConfirmedLanePreparation[] = [];
  private snapshot: BrowserGuidanceSnapshot = {
    arrivalPending: false,
    arrivalSavedNow: false,
    phase: "idle",
    message: "",
    attempt: null,
    bundle: null,
    progress: null,
    speedKmh: null,
    overspeed: false,
    speedValidUntil: null,
    lastPosition: null,
    voice:
      "speechSynthesis" in window &&
      "SpeechSynthesisUtterance" in window,
  };

  constructor(
    private readonly client: MemberNavigationClient,
    private readonly entry: MemberNavigationEntry,
    private readonly update: (value: BrowserGuidanceSnapshot) => void,
  ) {
    this.passageSamples = new PassageSamples(client);
    if ("attempt" in entry) this.snapshot.attempt = entry.attempt;
  }

  private publish(changes: Partial<BrowserGuidanceSnapshot>) {
    this.snapshot = { ...this.snapshot, ...changes };
    if (this.snapshot.phase !== "navigating" || this.snapshot.speedKmh === null)
      this.snapshot.overspeed = false;
    if (!this.disposed) this.update(this.snapshot);
  }

  private silence() {
    this.speedAlert.silence();
    if (this.activeSpeech) {
      this.activeSpeech = null;
      window.speechSynthesis.cancel();
    }
  }

  private speechBusy = () => {
    const synth = window.speechSynthesis;
    return !!this.activeSpeech || !!synth && (synth.speaking || synth.pending);
  };

  private playSpeech(text: string, kind: "maneuver" | "speed" = "maneuver") {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ko-KR";
    this.activeSpeech = { utterance, kind };
    utterance.onend = () => {
      if (this.activeSpeech?.utterance !== utterance) return;
      this.activeSpeech = null;
      // A turn or lane could have passed during speech. Re-read the latest fix.
      queueMicrotask(() => this.speakCurrent());
    };
    utterance.onerror = () => {
      if (this.activeSpeech?.utterance === utterance) this.activeSpeech = null;
    };
    try {
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      this.activeSpeech = null;
      return false;
    }
  }

  /** For a verified provider adapter. No lane facts are inferred from turns. */
  setLanePreparations(
    attemptId: string,
    items: readonly ConfirmedLanePreparation[],
  ): boolean {
    const { attempt, bundle, phase } = this.snapshot;
    if (
      this.disposed ||
      phase === "ended" ||
      phase === "finishing" ||
      !bundle ||
      !attempt ||
      attempt.id !== attemptId ||
      !Array.isArray(items) ||
      items.some(
        (item) =>
          !item ||
          item.searchId !== bundle.search_id ||
          item.routeId !== bundle.route_id ||
          item.routeVersion !== bundle.route_version,
      )
    )
      return false;
    this.lanePreparations = items.map((item) => ({
      ...item,
      laneNumbers: Array.isArray(item.laneNumbers) ? [...item.laneNumbers] : [],
      window: item.window
        ? {
            start: { ...item.window.start },
            laneStart: { ...item.window.laneStart },
            end: { ...item.window.end },
          }
        : item.window,
    }));
    return true;
  }

  private nearDistance() {
    const speedMps = (this.snapshot.speedKmh ?? 0) / 3.6;
    return Math.min(130, Math.max(65, speedMps * 5));
  }

  private advanceDistance() {
    const speedMps = (this.snapshot.speedKmh ?? 0) / 3.6;
    return Math.min(450, Math.max(180, speedMps * 12));
  }

  private reserveManeuverSpeech() {
    const next = this.snapshot.progress;
    const speedMps = (this.snapshot.speedKmh ?? 0) / 3.6;
    if (!next || speedMps <= 0 || [0, 29, 100, 101, 1000].includes(next.guide.type)) return false;
    return this.changedRoutePending || next.distanceToGuide <= this.nearDistance() + 7 * speedMps ||
      (!this.spoken.has(next.guide.guide_id + "/advance") && next.distanceToGuide <= this.advanceDistance() + 7 * speedMps);
  }

  private speakCurrent() {
    const { phase, progress, bundle } = this.snapshot;
    if (this.disposed || document.hidden || phase !== "navigating" || !progress || !bundle) return;
    const age = Date.now() - progress.path.observedAt;
    if (age < 0 || age > browserFixLifetimeMs) return;
    const { guide, distanceToGuide } = progress;
    if (!this.snapshot.voice || readGuidanceMuted()) {
      this.changedRoutePending = false;
      return;
    }
    if (this.activeSpeech?.kind !== "speed" && this.speechBusy()) return;
    if (this.changedRoutePending && guide.type !== 100) {
      this.changedRoutePending = false;
      if (this.activeSpeech?.kind === "speed") this.silence();
      else this.speedAlert.silence();
      const speedMps = (this.snapshot.speedKmh ?? 0) / 3.6;
      if (distanceToGuide <= this.advanceDistance() + 4 * speedMps) this.spoken.add(guide.guide_id + "/advance");
      if (distanceToGuide <= this.nearDistance() + 3 * speedMps) this.spoken.add(guide.guide_id + "/near");
      if (providerLanePreview(guide.text, distanceToGuide)) this.spoken.add(guide.guide_id + "/source-lane");
      let firstAction = spokenManeuver(guide.text, distanceToGuide, guide.type, true);
      if (guide.type === 1000) firstAction = "다음 경유지까지 안내할게요.";
      if (guide.type === 101) firstAction = distanceToGuide < 15 ? "목적지 부근까지 안내할게요."
        : `안내 경로 끝까지 약 ${spokenRouteDistance(distanceToGuide)} 남았어요.`;
      this.playSpeech(`경로가 바뀌었어요. ${firstAction}`);
      return;
    }
    if (!this.speakTurnIfDue(bundle, progress)) this.speakHotspotIfDue(bundle, progress);
  }

  private speakTurnIfDue(bundle: MemberGuidanceBundle, progress: Progress) {
    const { guide, distanceToGuide } = progress;
    if (
      [100, 101, 1000].includes(guide.type) ||
      distanceToGuide < 12
    )
      return false;
    const laneText = lanePreparationSpeech(
      bundle,
      guide,
      progress.geometryIndex,
      this.lanePreparations,
      progress.laneProgress,
    );
    const providerPreview = providerLanePreview(guide.text, distanceToGuide);
    // 500m is an initial replay threshold, not a verified safety distance.
    if (distanceToGuide > (laneText || providerPreview ? 500 : this.advanceDistance())) return false;
    const stage =
      distanceToGuide <= this.nearDistance()
        ? "near"
        : laneText
          ? "lane"
          : providerPreview
            ? "source-lane"
            : "advance";
    const key = guide.guide_id + "/" + stage;
    if (this.spoken.has(key)) return false;
    this.spoken.add(key);
    if (stage !== "advance") this.spoken.add(guide.guide_id + "/advance");
    if (stage === "lane" || stage === "near")
      this.spoken.add(guide.guide_id + "/source-lane");
    if (stage === "near") this.spoken.add(guide.guide_id + "/lane");
    const direction = spokenManeuver(guide.text, distanceToGuide, guide.type, stage === "near");
    const preparation = stage === "near" ? null : laneText ?? turnPreparationSpeech(guide.type);
    const message = stage === "source-lane" ? providerPreview!
      : preparation ? `${direction.replace(/[.!?]+$/, "")}. ${preparation}` : direction;
    if (this.activeSpeech?.kind === "speed") this.silence();
    else this.speedAlert.silence();
    return this.playSpeech(message);
  }

  private speakHotspotIfDue(bundle: MemberGuidanceBundle, progress: Progress) {
    const length = this.plan?.geometryLengthM;
    const distances = bundle.accident_hotspot_distances_m;
    if (bundle.location_source !== "LIVE" || !length || !distances?.length || this.speechBusy()) return;
    // The feed expresses its offset as a fraction of the stored route distance.
    const offset = progress.path.progressM / length * bundle.distance_m;
    const lead = this.advanceDistance();
    const next = distances.find(distance => distance >= offset && distance - offset <= lead &&
      !this.spokenHotspots.has(distance));
    if (next === undefined) return;
    this.speedAlert.silence();
    if (!this.playSpeech("잠시 후 사고 다발 구간입니다. 주의해서 지나가세요.")) return;
    for (const distance of distances) {
      if (distance >= next && distance <= next + 120) this.spokenHotspots.add(distance);
    }
  }

  private resetPosition() {
    this.speedAlert.reset();
    this.previous = null;
    this.stable = 0;
    this.offRoute = 0;
  }

  private hold(message: string, finishManeuver = false) {
    this.speedAlert.reset();
    if (!finishManeuver || this.activeSpeech?.kind !== "maneuver") this.silence();
    this.previous = null;
    this.stable = 0;
    this.publish({ phase: "locating", message, progress: null });
  }

  private stopCapture() {
    this.lastSpeedFix = 0;
    this.snapshot = { ...this.snapshot, lastPosition: null, speedKmh: null, speedValidUntil: null };
    ++this.captureVersion;
    if (this.capture !== undefined)
      navigator.geolocation.clearWatch(this.capture);
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.capture = undefined;
    this.timer = undefined;
    this.operation?.abort();
    this.operation = null;
    this.statusCheck?.abort();
    this.statusCheck = null;
    this.silence();
    this.plan = null;
    this.resetPosition();
  }

  pause() {
    if (this.capture === undefined) return;
    this.stopCapture();
    this.publish({
      phase: "paused",
      progress: null,
      message:
        "안내가 일시 정지됐어요. 위치를 다시 확인한 뒤 이어갈 수 있어요.",
    });
  }

  start() {
    if (this.disposed || this.capture !== undefined || this.operation) return;
    if (this.arrivalFix && this.snapshot.attempt) {
      this.finish(this.snapshot.attempt, this.arrivalFix);
      return;
    }
    if (!window.isSecureContext || !navigator.geolocation) {
      this.publish({
        phase: "error",
        message: "위치 안내에는 HTTPS와 위치를 지원하는 브라우저가 필요해요.",
      });
      return;
    }
    this.plan = null;
    this.lastFix = 0;
    this.publish({
      phase: "locating",
      progress: null,
      message: "정확한 현재 위치를 확인하고 있어요.",
    });
    const version = ++this.captureVersion;
    try {
      this.capture = navigator.geolocation.watchPosition(
        (position) => {
          if (version === this.captureVersion && !document.hidden)
            this.receive(position);
        },
        (error) => {
          if (version !== this.captureVersion) return;
          this.offRoute = 0;
          if (error.code === 1) {
            this.stopCapture();
            this.publish({
              phase: "error",
              progress: null,
              message:
                "위치 권한을 사용할 수 없어요. 브라우저 설정을 확인해 주세요.",
            });
          } else {
            this.publish({ speedKmh: null, speedValidUntil: null });
            if (!this.operation) this.hold(
              "기기 위치를 받지 못했어요. 위치가 확인되면 안내를 이어가요.",
            );
          }
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
      );
      this.timer = window.setInterval(() => this.tick(), 1000);
    } catch {
      this.stopCapture();
      this.publish({
        phase: "error",
        message: "현재 위치 요청을 시작하지 못했어요.",
      });
    }
  }

  private async run(
    work: (signal: AbortSignal) => Promise<void>,
    failure: string,
    recover = false,
  ) {
    const controller = new AbortController();
    this.operation = controller;
    try {
      await work(controller.signal);
    } catch {
      if (!controller.signal.aborted) {
        if (recover) this.hold(failure);
        else {
          this.stopCapture();
          this.publish({ phase: "error", message: failure, progress: null });
        }
      }
    } finally {
      if (this.operation === controller) this.operation = null;
    }
  }

  private accept(
    attempt: MemberNavigationAttempt,
    bundle: MemberGuidanceBundle,
  ) {
    this.silence();
    const previous = this.snapshot.bundle;
    if (
      !previous ||
      previous.navigation_attempt_id !== bundle.navigation_attempt_id ||
      previous.search_id !== bundle.search_id ||
      previous.route_id !== bundle.route_id ||
      previous.route_version !== bundle.route_version
    ) {
      this.passageSamples.clear();
      this.spoken.clear();
      this.spokenHotspots.clear();
      this.changedRoutePending = !!previous && previous.navigation_attempt_id === bundle.navigation_attempt_id &&
        bundle.route_version > previous.route_version;
      this.lanePreparations = [];
    }
    this.plan = browserRouteProgress(bundle);
    this.resetPosition();
    this.lastCheck = Date.now();
    this.publish({
      attempt,
      bundle,
      phase: "locating",
      progress: null,
      message: "선택 경로에서 현재 위치를 확인하고 있어요.",
    });
  }

  private acceptEnd(attempt: MemberNavigationAttempt) {
    this.passageSamples.clear();
    const arrivalSavedNow = this.arrivalFix !== null && attempt.state === "ARRIVAL_ESTIMATED";
    this.stopCapture();
    this.lanePreparations = [];
    this.arrivalFix = null;
    this.publish({ attempt, phase: "ended", progress: null, arrivalPending: false, arrivalSavedNow });
  }

  private prepare(fix: MemberFix) {
    this.lastCheck = Date.now();
    void this.run(async (signal) => {
      const active = this.snapshot.attempt;
      const attempt = active
        ? await this.client.get(active.id, signal)
        : "selection" in this.entry
          ? await this.client.create(
              {
                request_id: this.entry.selection.requestId,
                search_id: this.entry.selection.searchId,
                route_id: this.entry.selection.route.id,
                location_source: "LIVE",
              },
              signal,
            )
          : await this.client.get(this.entry.attempt.id, signal);
      if (signal.aborted) return;
      if (isMemberNavigationEnded(attempt)) {
        this.acceptEnd(attempt);
        return;
      }
      this.publish({ attempt });
      const bundle = await this.client.guidance(attempt, signal);
      if (!signal.aborted) {
        this.accept(attempt, bundle);
        this.arrive(attempt, bundle, fix);
      }
    }, "경로 연결이 지연됐어요. 연결을 다시 확인하고 있어요.", true);
  }

  private receive({ coords, timestamp }: GeolocationPosition) {
    if (timestamp <= this.lastSpeedFix) return;
    const fix = {
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracy_m: coords.accuracy,
      observed_at_ms: Math.floor(timestamp),
    };
    const good = goodBrowserFix(fix);
    if (timestamp <= Date.now()) this.lastSpeedFix = timestamp;
    const speed = coords.speed;
    this.passageSamples.observe(this.snapshot.attempt, {
      ...fix, ...(speed !== null && Number.isFinite(speed) && speed >= 0 ? {speed_mps: speed} : {}),
    });
    this.publish({
      // The vehicle may keep moving while a request or route match is pending.
      // This fix only moves the map; maneuver and arrival gates still run below.
      ...(good ? { lastPosition: { position: { latitude: fix.latitude, longitude: fix.longitude }, observedAt: timestamp,
        heading: browserVehicleCourse(coords) ?? this.snapshot.lastPosition?.heading } } : {}),
      speedKmh: good && speed !== null && Number.isFinite(speed) && speed >= 0 ? Math.round(speed * 3.6) : null,
      speedValidUntil: good ? timestamp + browserFixLifetimeMs : null,
    });
    if (timestamp <= this.lastFix || this.operation) return;
    if (!good) {
      this.offRoute = 0;
      this.hold("위치가 정확하지 않아요. 최신 위치를 확인하고 있어요.");
      return;
    }
    if (timestamp - this.lastFix > browserFixLifetimeMs) this.resetPosition();
    this.lastFix = timestamp;
    const { attempt, bundle } = this.snapshot;
    const plan = this.plan;
    if (!attempt || !bundle || !plan) {
      if (Date.now() - this.lastCheck >= 3000) this.prepare(fix);
      return;
    }
    if (this.arrive(attempt, bundle, fix)) return;
    const course = browserVehicleCourse(coords);
    const match = plan.project(fix, course, attempt.state === "READY");
    if (attempt.state === "REROUTING" || match.status === "off-route") {
      this.hold("현재 위치에서 목적지까지 새 경로를 확인하고 있어요.");
      if (++this.offRoute >= 3 && Date.now() - this.lastReroute >= 12000)
        this.reroute(attempt, fix, course);
      return;
    }
    if (match.status !== "matched") {
      this.offRoute = 0;
      this.hold("현재 위치가 어느 경로 구간인지 다시 확인하고 있어요.",
        match.reason === "ambiguous" && fix.accuracy_m <= 20);
      return;
    }
    const delta = this.previous ? match.progress - this.previous.progress : 0;
    const dt = this.previous ? (timestamp - this.previous.time) / 1000 : 0;
    const movingAway =
      course !== undefined && Math.abs(((course - match.heading + 540) % 360) - 180) > 100;
    if (movingAway && (attempt.state === "READY" || fix.accuracy_m <= 12)) {
      this.hold("진행 방향을 확인하고 있어요.");
      if (++this.offRoute >= 3 && Date.now() - this.lastReroute >= 12000)
        this.reroute(attempt, fix, course);
      return;
    }
    this.offRoute = 0;
    if (attempt.state === "READY" && !movingAway) {
      void this.run(async (signal) => {
        const matched = await this.client.matched(attempt, fix, signal);
        if (!signal.aborted) {
          this.publish({ attempt: matched });
          this.arrive(matched, bundle, fix);
        }
      }, "서버 연결을 다시 확인하고 있어요.", true);
      return;
    }
    if (movingAway || delta < -12 || delta > dt * 40 + fix.accuracy_m + 12) {
      this.hold("진행 방향과 GPS 위치를 다시 확인하고 있어요.");
      return;
    }
    const progress = Math.max(match.progress, this.previous?.progress ?? 0);
    this.previous = { progress, time: timestamp };
    if (++this.stable < 2) return;
    const view = {
      ...plan.instruction(progress, fix.accuracy_m),
      destinationDistance: fix.accuracy_m <= 20 ? distanceTo(fix, bundle.request_snapshot.destination) : null,
      position: plan.pointAt(progress),
      heading: course ?? match.heading,
      path: { progressM: progress, observedAt: timestamp, pointAt: plan.pointAt },
    };
    this.publish({
      phase: "navigating",
      overspeed: this.speedAlert.observe(view.speedLimit, coords.speed, timestamp),
      progress: view,
      lastPosition: { position: view.position, heading: view.heading, observedAt: timestamp },
      message: "",
    });
    this.speakCurrent();
    this.speedAlert.update(view.speedLimit, coords.speed, timestamp, readGuidanceMuted(),
      this.speechBusy,
      (limit) => {
        if (this.disposed || this.snapshot.phase !== "navigating" || !this.snapshot.voice || readGuidanceMuted() ||
            this.snapshot.progress?.speedLimit !== limit || this.reserveManeuverSpeech()) return false;
        return this.playSpeech(`제한속도 시속 ${limit}킬로미터입니다. 속도를 줄여 주세요.`, "speed");
      },
    );
  }

  private arrive(attempt: MemberNavigationAttempt, bundle: MemberGuidanceBundle, fix: MemberFix) {
    if (attempt.state !== "NAVIGATING" || attempt.location_source !== "LIVE" ||
        bundle.navigation_attempt_id !== attempt.id || bundle.route_version !== attempt.route_version ||
        !atMemberDestination(fix, bundle.request_snapshot.destination)) return false;
    this.finish(attempt, fix);
    return true;
  }

  private reroute(attempt: MemberNavigationAttempt, fix: MemberFix, course?: number) {
    this.lastReroute = Date.now();
    this.silence();
    this.publish({
      phase: "rerouting",
      progress: null,
      message: "같은 목적지로 새 경로를 찾고 있어요.",
    });
    void this.run(async (signal) => {
      await this.passageSamples.finish(attempt, 500);
      if (signal.aborted) return;
      const result = await this.client.reroute(
        attempt,
        {
          request_id: newMemberNavigationRequestId(),
          fix,
          course_deg: course,
        },
        signal,
      );
      if (!signal.aborted) this.accept(result.attempt, result.bundle);
    }, "현재 위치에서 새 경로를 다시 찾고 있어요.", true);
  }

  tick() {
    if (readGuidanceMuted() && this.activeSpeech) this.silence();
    if (document.hidden) {
      if (this.snapshot.progress || this.activeSpeech) this.hold("화면으로 돌아오면 위치를 다시 확인해요.");
      return;
    }
    const now = Date.now();
    if (this.snapshot.speedValidUntil !== null && now >= this.snapshot.speedValidUntil)
      this.publish({ speedValidUntil: null, speedKmh: null });
    if (now - this.lastFix > browserFixLifetimeMs && (this.snapshot.progress || this.activeSpeech)) {
      this.hold("최신 위치가 필요해요. 위치가 확인되면 안내를 이어가요.");
    }
    if (this.snapshot.overspeed && !this.speedAlert.sustained(now)) this.publish({ overspeed: false });
    if (this.operation || this.statusCheck) return;
    const { attempt } = this.snapshot;
    if (!this.plan || !attempt || now - this.lastCheck < 15000) return;
    this.lastCheck = now;
    void this.checkStatus(attempt);
  }

  private async checkStatus(attempt: MemberNavigationAttempt) {
    const controller = new AbortController();
    const { signal } = controller;
    this.statusCheck = controller;
    const currentAttempt = () => !signal.aborted && !this.operation &&
      this.snapshot.attempt?.id === attempt.id &&
      this.snapshot.attempt.route_version === attempt.route_version;
    try {
      const current = await this.client.get(attempt.id, signal);
      if (!currentAttempt()) return;
      if (isMemberNavigationEnded(current)) {
        this.acceptEnd(current);
      } else if (current.route_version !== attempt.route_version) {
        this.hold("변경된 안내 경로를 확인하고 있어요.");
        const bundle = await this.client.guidance(current, signal);
        if (currentAttempt()) this.accept(current, bundle);
      } else {
        if (current.state !== attempt.state) {
          this.resetPosition();
          this.hold("변경된 안내 상태를 확인하고 있어요.");
        }
        this.publish({ attempt: current });
      }
    } catch {
      // Follow the current route during a transient status request failure.
    } finally {
      if (this.statusCheck === controller) this.statusCheck = null;
    }
  }

  end() {
    const { attempt, phase } = this.snapshot;
    if (attempt && !this.arrivalFix && phase !== "finishing" && phase !== "ended")
      this.finish(attempt);
  }

  private finish(attempt: MemberNavigationAttempt, fix?: MemberFix) {
    const firstArrival = !!fix && !this.arrivalFix;
    if (fix) this.arrivalFix = fix;
    this.stopCapture();
    this.lanePreparations = [];
    if (firstArrival && this.snapshot.voice && !readGuidanceMuted()) {
      try {
        const arrival = new SpeechSynthesisUtterance("목적지 부근에 도착하여 경로 안내를 종료합니다.");
        arrival.lang = "ko-KR";
        // The final announcement must finish after guidance leaves the screen.
        window.speechSynthesis.speak(arrival);
      } catch { /* Speech availability does not affect saving arrival. */ }
    }
    this.publish({
      phase: "finishing",
      arrivalPending: !!fix,
      progress: null,
      message: fix ? "목적지에 도착했어요. 주행 기록을 저장하고 있어요." : "안내를 종료하고 있어요.",
    });
    void this.run(async (signal) => {
      let current = firstArrival ? attempt : await this.client.get(attempt.id, signal);
      if (signal.aborted) return;
      if (fix && !isMemberNavigationEnded(current)) {
        const destination = this.snapshot.bundle?.request_snapshot.destination;
        if (!destination || current.route_version !== attempt.route_version || current.state !== "NAVIGATING")
          throw Error("도착 지점을 확인할 수 없어요.");
        if (!atMemberDestination(fix, destination)) {
          const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
            navigator.geolocation.getCurrentPosition(resolve, reject,
              { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 }));
          if (signal.aborted) return;
          fix = {latitude: pos.coords.latitude, longitude: pos.coords.longitude,
            accuracy_m: pos.coords.accuracy, observed_at_ms: Math.floor(pos.timestamp)};
          if (!atMemberDestination(fix, destination)) throw Error("도착 지점을 확인할 수 없어요.");
          this.arrivalFix = fix;
        }
        try {
          // Leave time to submit the arrival fix within the server's five-second window.
          const waitMs = Math.min(1200, fix.observed_at_ms + 3000 - Date.now());
          await this.passageSamples.finish(current, waitMs);
          if (signal.aborted) return;
          current = await this.client.finish(current, { outcome: "ARRIVAL_ESTIMATED", fixes: [fix] }, signal);
        } catch (error) {
          if (signal.aborted) return;
          // A successful write can lose its response. Recover it before any repeat POST.
          const latest = await this.client.get(current.id, signal);
          if (!isMemberNavigationEnded(latest)) throw error;
          current = latest;
        }
      } else if (!isMemberNavigationEnded(current)) {
        await this.passageSamples.finish(current);
        if (signal.aborted) return;
        current = await this.client.finish(current, { outcome: "ABORTED" }, signal);
      }
      if (!signal.aborted) this.acceptEnd(current);
    }, fix ? "도착 기록을 확인하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요."
      : "종료 기록을 확인하지 못했어요. 다시 연결해서 이용 기록을 확인해 주세요.");
  }

  dispose() {
    this.disposed = true;
    this.passageSamples.clear();
    this.stopCapture();
    this.lanePreparations = [];
  }
}
