import { useCallback, useEffect, useState } from "react";
import { useDriveUpApi } from "../api/ApiContext";
import { parsePlace } from "../api/http/contract";
import type { Place } from "../types/driveUp";

export type SavedPlaceSlot = "home" | "school" | "work";
export const savedPlaceLabels = {
  home: "집",
  school: "학교",
  work: "회사",
} as const;
export type SavedPlace = {
  id: string;
  label: string;
  slot: SavedPlaceSlot | null;
  place: Place;
};
const changedEvent = "driveup-saved-places-changed";
const limit = 30;

function parseSaved(raw: unknown): SavedPlace {
  if (!raw || typeof raw !== "object") throw Error("invalid saved place");
  const value = raw as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    !value.id ||
    typeof value.label !== "string" ||
    !value.label.trim() ||
    value.label.length > 40 ||
    !(
      value.slot === null ||
      value.slot === "home" ||
      value.slot === "school" ||
      value.slot === "work"
    )
  )
    throw Error("invalid saved place");
  const place = parsePlace(value.place);
  if (
    !place.name.trim() ||
    Math.abs(place.latitude) > 90 ||
    Math.abs(place.longitude) > 180
  )
    throw Error("invalid saved place");
  return { id: value.id, label: value.label.trim(), slot: value.slot, place };
}

function read(key: string): { places: SavedPlace[]; storageError: string } {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { places: [], storageError: "" };
    const stored = JSON.parse(raw);
    if (
      stored.version !== 1 ||
      !Array.isArray(stored.places) ||
      stored.places.length > limit
    )
      throw Error("invalid saved places");
    const places = stored.places.map(parseSaved) as SavedPlace[];
    if (
      new Set(places.map((p) => p.id)).size !== places.length ||
      new Set(places.flatMap((p) => (p.slot ? [p.slot] : []))).size !==
        places.filter((p) => p.slot).length
    )
      throw Error("duplicate saved places");
    return { places, storageError: "" };
  } catch {
    return {
      places: [],
      storageError:
        "이 기기에 저장한 장소를 읽지 못했어요. 브라우저 저장 공간을 확인해 주세요.",
    };
  }
}

/** Explicit user-selected places only. Separate sample, REPLAY and connected data. */
export function useSavedPlaces() {
  const { source } = useDriveUpApi();
  const scope = `${source.kind}.${import.meta.env.VITE_DRIVEUP_REPLAY === "true" ? "replay" : "normal"}`;
  const key = `driveup.saved-places.v1.${scope}`;
  const [state, setState] = useState(() => ({ key, ...read(key) }));
  const refresh = useCallback(() => setState({ key, ...read(key) }), [key]);
  useEffect(() => {
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener(changedEvent, refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener(changedEvent, refresh);
    };
  }, [refresh]);
  const write = (places: SavedPlace[]) => {
    try {
      localStorage.setItem(key, JSON.stringify({ version: 1, places }));
    } catch {
      throw Error(
        "장소를 저장하지 못했어요. 브라우저 저장 공간을 확인해 주세요.",
      );
    }
    setState({ key, places, storageError: "" });
    window.dispatchEvent(new Event(changedEvent));
  };
  return {
    ...(state.key === key ? state : read(key)),
    save: (input: Omit<SavedPlace, "id"> & { id?: string }) => {
      const current = read(key);
      if (current.storageError) throw Error(current.storageError);
      const saved = parseSaved({
        ...input,
        id: input.id ?? crypto.randomUUID(),
      });
      const next = current.places.filter(
        (p) => p.id !== saved.id && (!saved.slot || p.slot !== saved.slot),
      );
      if (next.length >= limit)
        throw Error(
          "장소는 30개까지 저장할 수 있어요. 필요 없는 장소를 먼저 삭제해 주세요.",
        );
      write([...next, saved]);
    },
    remove: (id: string) => {
      const current = read(key);
      if (current.storageError) throw Error(current.storageError);
      write(current.places.filter((p) => p.id !== id));
    },
  };
}
