// Keep only the active trip's display name. Its coordinates come from the verified route.
const storageKey = "driveup.active-destination.v1";

export function activeDestinationName(attemptId: string): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    return saved?.attemptId === attemptId && typeof saved.name === "string" ? saved.name : null;
  } catch {
    return null;
  }
}

export function rememberDestination(attemptId: string, name: string) {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ attemptId, name: name.trim().slice(0, 256) }));
  } catch {
    // The current screen still owns the selected place when storage is disabled.
  }
}

export function clearDestination(attemptId: string) {
  try {
    if (activeDestinationName(attemptId) !== null) localStorage.removeItem(storageKey);
  } catch {
    // Storage is optional.
  }
}
