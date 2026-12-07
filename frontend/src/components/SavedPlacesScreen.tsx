import { useState } from "react";
import { useBackLayer } from "../navigation/useScreenBack";
import {
  useSavedPlaces,
  savedPlaceLabels,
  type SavedPlace,
  type SavedPlaceSlot,
} from "../lib/savedPlaces";
import type { Place } from "../types/driveUp";
import PlaceSearch from "./PlaceSearch";
import Mascot from "./Mascot";
import AppIcon from "./AppIcon";
import { Button, IconBtn, Notice } from "./ui";
import "./local-pages.css";

export default function SavedPlacesScreen({
  initialSlot,
  onBack,
  onChoose,
}: {
  initialSlot?: SavedPlaceSlot;
  onBack: () => void;
  onChoose: (place: Place) => void;
}) {
  const { places, storageError, save, remove } = useSavedPlaces();
  const quickSearchSlot =
    initialSlot === "school" || initialSlot === "work"
      ? initialSlot
      : undefined;
  const [mode, setMode] = useState<"list" | "edit" | "search" | "quickSearch">(
    quickSearchSlot ? "quickSearch" : initialSlot ? "edit" : "list",
  );
  const [draft, setDraft] = useState<{
    id?: string;
    label: string;
    slot: SavedPlaceSlot | null;
    place: Place | null;
  }>(() => ({
    label: initialSlot ? savedPlaceLabels[initialSlot] : "",
    slot: initialSlot ?? null,
    place: null,
  }));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const back = () => {
    if (deleting) setDeleting(null);
    else if (mode === "search") setMode("edit");
    else if (mode === "edit") setMode("list");
    else onBack();
  };
  useBackLayer(deleting || mode !== "list" ? back : null);
  const edit = (entry?: SavedPlace, slot: SavedPlaceSlot | null = null) => {
    setDraft(
      entry ?? { label: slot ? savedPlaceLabels[slot] : "", slot, place: null },
    );
    setError("");
    setNotice("");
    setDeleting(null);
    setMode("edit");
  };
  if (mode === "search" || mode === "quickSearch")
    return (
      <PlaceSearch
        target="dest"
        placeLabel={
          mode === "quickSearch" && quickSearchSlot
            ? savedPlaceLabels[quickSearchSlot] + " 장소"
            : undefined
        }
        otherPlace={null}
        onBack={back}
        onPick={(place) => {
          setDraft((previous) => ({
            ...previous,
            place,
            label: previous.label || place.name,
          }));
          setMode("edit");
        }}
      />
    );
  const replacement =
    draft.slot &&
    places.find((p) => p.slot === draft.slot && p.id !== draft.id);
  return (
    <section
      className="secondary-screen local-page saved-places-page"
      aria-labelledby="saved-places-title"
    >
      <header>
        <IconBtn label="이전 화면으로" onClick={back}>
          ←
        </IconBtn>
        <h1 id="saved-places-title">
          {mode === "edit"
            ? draft.id
              ? "저장 장소 수정"
              : "장소 등록"
            : "즐겨찾는 장소"}
        </h1>
        {mode === "list" && (
          <button type="button" className="saved-add" onClick={() => edit()}>
            <span aria-hidden="true">＋</span> 장소 추가
          </button>
        )}
      </header>
      {storageError && (
        <Notice tone="error" title="저장 공간을 확인해 주세요">
          {storageError}
        </Notice>
      )}
      {error && (
        <p role="alert" className="local-page-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="inline-message">
          {notice}
        </p>
      )}
      {mode === "edit" ? (
        <form
          className="local-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.place || !draft.label.trim()) return;
            try {
              save({ ...draft, place: draft.place, label: draft.label.trim() });
              setNotice("이 기기에 장소를 저장했어요.");
              setError("");
              setMode("list");
            } catch (e) {
              setError(e instanceof Error ? e.message : "저장하지 못했어요.");
            }
          }}
        >
          <div className="local-place-selection">
            <span className="local-field-title">장소</span>
            <button
              className="saved-search-place"
              type="button"
              onClick={() => {
                setError("");
                setMode("search");
              }}
            >
              <AppIcon name="search" size={19} />
              {draft.place ? "장소 변경" : "장소 검색"}
            </button>
            {draft.place && (
              <div className="saved-selected-place">
                <strong>{draft.place.name}</strong>
                <p>{draft.place.address}</p>
              </div>
            )}
          </div>
          <label>
            빠른 선택
            <select
              aria-label="빠른 선택"
              value={draft.slot ?? ""}
              onChange={(e) =>
                setDraft((previous) => ({
                  ...previous,
                  slot: e.target.value
                    ? (e.target.value as SavedPlaceSlot)
                    : null,
                }))
              }
            >
              <option value="">일반 즐겨찾기</option>
              {Object.entries(savedPlaceLabels).map(([slot, label]) => (
                <option key={slot} value={slot}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            저장할 이름
            <input
              aria-label="저장할 이름"
              maxLength={40}
              required
              value={draft.label}
              onChange={(e) =>
                setDraft((previous) => ({ ...previous, label: e.target.value }))
              }
            />
          </label>
          {replacement && (
            <p className="small-note">
              저장하면 기존 {savedPlaceLabels[draft.slot!]} 장소를 변경해요.
            </p>
          )}
          <Button
            type="submit"
            className="w-full"
            disabled={!draft.place || !draft.label.trim()}
          >
            이 기기에 저장
          </Button>
        </form>
      ) : (
        <>
          <section
            className="saved-shortcuts"
            aria-labelledby="saved-shortcuts-title"
          >
            <h2 id="saved-shortcuts-title">빠른 선택</h2>
            <div>
              {(Object.keys(savedPlaceLabels) as SavedPlaceSlot[]).map(
                (slot) => {
                  const entry = places.find((place) => place.slot === slot);
                  return (
                    <button
                      type="button"
                      key={slot}
                      aria-label={
                        savedPlaceLabels[slot] +
                        (entry ? " 바로 선택" : " 등록")
                      }
                      onClick={() =>
                        entry ? onChoose(entry.place) : edit(undefined, slot)
                      }
                    >
                      <AppIcon name={slot} size={22} />
                      <strong>{savedPlaceLabels[slot]}</strong>
                      <small>{entry ? "선택" : "등록"}</small>
                    </button>
                  );
                },
              )}
            </div>
          </section>
          <h2 className="saved-list-heading">
            저장한 장소 <span>{places.length}</span>
          </h2>
          {places.length ? (
            <ul className="saved-place-list" aria-label="저장한 장소">
              {places.map((entry) => (
                <li key={entry.id} className="saved-place-card">
                  <div className="saved-place-heading">
                    <strong>{entry.label}</strong>
                    {entry.slot &&
                      entry.label !== savedPlaceLabels[entry.slot] && (
                        <span className="saved-place-slot">
                          {savedPlaceLabels[entry.slot]}
                        </span>
                      )}
                  </div>
                  {entry.label !== entry.place.name && (
                    <p>{entry.place.name}</p>
                  )}
                  <p className="saved-address">{entry.place.address}</p>
                  <div className="local-actions">
                    <Button
                      onClick={() => onChoose(entry.place)}
                      aria-label={`${entry.label} 목적지로 사용`}
                    >
                      목적지로 사용
                    </Button>
                    <Button
                      variant="light"
                      onClick={() => edit(entry)}
                      aria-label={`${entry.label} 수정`}
                    >
                      수정
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => setDeleting(entry.id)}
                      aria-label={`${entry.label} 삭제`}
                    >
                      삭제
                    </Button>
                  </div>
                  {deleting === entry.id && (
                    <div
                      className="local-delete-confirm"
                      role="group"
                      aria-label={`${entry.label} 삭제 확인`}
                    >
                      <p>이 기기에 저장한 ‘{entry.label}’ 장소를 삭제할까요?</p>
                      <button
                        data-action="secondary"
                        onClick={() => {
                          try {
                            remove(entry.id);
                            setDeleting(null);
                            setError("");
                            setNotice("저장한 장소를 삭제했어요.");
                          } catch (e) {
                            setError(
                              e instanceof Error
                                ? e.message
                                : "삭제하지 못했어요.",
                            );
                          }
                        }}
                      >
                        삭제 확인
                      </button>
                      <button
                        data-action="quiet"
                        onClick={() => setDeleting(null)}
                      >
                        취소
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="saved-empty">
              <Mascot pose="empty" />
              <h2>저장한 장소가 없어요</h2>
              <p>자주 가는 곳을 등록하면 목적지로 바로 고를 수 있어요.</p>
            </div>
          )}
        </>
      )}
      <p className="saved-privacy">
        장소는 이 기기에만 저장되며, 같은 기기를 쓰는 사람에게 보일 수 있어요.
      </p>
    </section>
  );
}
