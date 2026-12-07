import { useSyncExternalStore, type ReactNode } from "react";
import { DriveUpApiProvider } from "../api/ApiContext";
import type { BrowserUserSession } from "./BrowserUserSession";

/** Opt-in embedding boundary. Existing main.tsx/native/guest mode is unchanged. */
export function AuthenticatedAppBoundary({
  session,
  children,
  signedOut,
}: {
  session: BrowserUserSession;
  children: ReactNode;
  signedOut: ReactNode;
}) {
  const state = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  if (state.status !== "ready") return <>{signedOut}</>;
  return (
    <DriveUpApiProvider key={state.revision} api={session.api}>
      {children}
    </DriveUpApiProvider>
  );
}
