import { isNativeApp, nativeRequest } from "./native";

export type NotificationKind = "saved" | "level";
export type NotificationPreferences = Record<NotificationKind, boolean>;
export const notificationPrefix = "driveup.in-app-notices.v1.";

function readWeb(): NotificationPreferences {
  function enabled(kind: NotificationKind) {
    const value = window.localStorage.getItem(notificationPrefix + kind);
    return value === null || value === "on";
  }
  return { saved: enabled("saved"), level: enabled("level") };
}

function parse(value: unknown): NotificationPreferences {
  const prefs = value as Partial<NotificationPreferences> | null;
  if (typeof prefs?.saved !== "boolean" || typeof prefs.level !== "boolean")
    throw Error("알림 설정을 읽지 못했어요.");
  return { saved: prefs.saved, level: prefs.level };
}

export async function readNotificationPreferences(
  signal?: AbortSignal,
): Promise<NotificationPreferences> {
  if (!isNativeApp()) return readWeb();
  let legacy: NotificationPreferences | undefined;
  try {
    legacy = readWeb();
  } catch {
    // If migration is still needed, native must report failure rather than defaulting a muted setting to on.
  }
  return parse(
    await nativeRequest("notifications.read", legacy ? { legacy } : {}, signal),
  );
}

export async function writeNotificationPreference(
  kind: NotificationKind,
  enabled: boolean,
  signal?: AbortSignal,
): Promise<NotificationPreferences> {
  if (isNativeApp())
    return parse(
      await nativeRequest("notifications.write", { kind, enabled }, signal),
    );
  window.localStorage.setItem(
    notificationPrefix + kind,
    enabled ? "on" : "off",
  );
  return readWeb();
}
