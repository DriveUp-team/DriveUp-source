import { useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { isNativeApp } from "../lib/native";

type Action = (() => void) | null;
const layerEvent = "driveup-back-layer";
const marker = "driveupScreenBack";

/** A nested view gets first refusal, e.g. an editor inside Saved Places. */
export function useBackLayer(action: Action) {
  useLayoutEffect(() => {
    if (!action) return;
    const handle = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      action();
    };
    window.addEventListener(layerEvent, handle);
    return () => window.removeEventListener(layerEvent, handle);
  }, [action]);
}

/** Use the same cancel/return action as the visible back button. Never put
 * trip data or a live guidance token in browser history. Only one extra entry
 * is needed regardless of depth; at the root Back leaves the document. */
export function useScreenBack(action: Action) {
  const current = useRef(action);
  const reconcile = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    current.current = action;
    reconcile.current?.();
  }, [action]);

  useLayoutEffect(() => {
    function back() {
      const fallback = current.current;
      if (!fallback) return false;
      flushSync(() => {
        if (window.dispatchEvent(new Event(layerEvent, { cancelable: true })))
          fallback();
      });
      return true;
    }
    if (isNativeApp()) {
      const nativeBack = (event: Event) => {
        if (!event.defaultPrevented && back()) event.preventDefault();
      };
      window.addEventListener("driveup-back", nativeBack);
      return () => window.removeEventListener("driveup-back", nativeBack);
    }

    const guarded = () => history.state?.[marker] === true;
    let armed = guarded(),
      retiring = history.state?.[marker] === "retiring",
      handlingPop = false;
    const sync = () => {
      if (handlingPop || retiring) return;
      armed = guarded();
      if (current.current && !armed) {
        history.pushState({ ...history.state, [marker]: true }, "");
        armed = true;
      } else if (!current.current && armed) {
        // An in-app button already returned to the root. Discard our entry
        // without performing a second back action when the pop arrives.
        retiring = true;
        history.replaceState({ ...history.state, [marker]: "retiring" }, "");
        history.back();
      }
    };
    const pop = () => {
      const leftGuard = armed && !guarded();
      handlingPop = true;
      try {
        if (!retiring && leftGuard) back();
      } finally {
        handlingPop = false;
        retiring = false;
        sync();
      }
    };
    reconcile.current = sync;
    window.addEventListener("popstate", pop);
    sync();
    return () => {
      reconcile.current = null;
      window.removeEventListener("popstate", pop);
    };
  }, []);
}
