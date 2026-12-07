const muteKey = "driveup.guidance-muted.v1";

export function readGuidanceMuted(): boolean {
  try {
    return window.localStorage.getItem(muteKey) === "on";
  } catch {
    return false;
  }
}

export function writeGuidanceMuted(muted: boolean): void {
  window.localStorage.setItem(muteKey, muted ? "on" : "off");
}
