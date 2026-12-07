import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useDriveUpApi } from "../api/ApiContext";
import type { AvatarKind } from "../api/avatar";
import { abortError, ApiError, isAbortError } from "../api/errors";
import type { DriveUpApi } from "../api/types";
import { LatestRequest } from "../lib/latestRequest";

type AvatarRead =
  | { status: "loading" | "unavailable" | "error"; kind: null }
  | { status: "ready"; kind: AvatarKind | null };

type AvatarContext = AvatarRead & {
  reload?: () => void;
  choose?: (kind: AvatarKind) => Promise<void>;
};

const Avatar = createContext<AvatarContext>({
  status: "unavailable",
  kind: null,
});

export const useMemberAvatar = () => useContext(Avatar);

export default function MemberAvatarProvider({
  children,
}: {
  children: ReactNode;
}) {
  const api = useDriveUpApi();
  const supported = Boolean(api.getAvatar && api.chooseAvatar);
  const latest = useRef(new LatestRequest());
  const [read, setRead] = useState<(AvatarRead & { owner: DriveUpApi }) | null>(
    null,
  );

  const reload = useCallback(async () => {
    if (!api.getAvatar || !supported) return;
    const request = latest.current.start();
    setRead({ owner: api, status: "loading", kind: null });
    try {
      const avatar = await api.getAvatar({ signal: request.signal });
      if (request.isCurrent())
        setRead({ owner: api, status: "ready", kind: avatar.avatar_kind });
    } catch (error) {
      if (request.isCurrent() && !isAbortError(error))
        setRead({
          owner: api,
          status:
            error instanceof ApiError && error.status === 404
              ? "unavailable"
              : "error",
          kind: null,
        });
    } finally {
      request.finish();
    }
  }, [api, supported]);

  useEffect(() => {
    const requests = latest.current;
    void reload();
    return () => requests.cancel();
  }, [reload]);

  const choose = useCallback(
    async (kind: AvatarKind) => {
      if (!api.chooseAvatar)
        throw new ApiError("not_configured", "아바타 선택을 저장할 수 없어요.");
      const request = latest.current.start();
      try {
        let avatar;
        try {
          avatar = await api.chooseAvatar(kind, { signal: request.signal });
        } catch (error) {
          if (
            !(error instanceof ApiError && error.status === 409) ||
            !api.getAvatar
          )
            throw error;
          // Another signed-in device can have made the first choice in the meantime.
          avatar = await api.getAvatar({ signal: request.signal });
        }
        if (!request.isCurrent()) throw abortError();
        if (!avatar.avatar_kind)
          throw new ApiError("contract", "저장된 아바타를 확인하지 못했어요.");
        setRead({ owner: api, status: "ready", kind: avatar.avatar_kind });
      } finally {
        request.finish();
      }
    },
    [api],
  );

  const current: AvatarRead = !supported
    ? { status: "unavailable", kind: null }
    : read?.owner === api
      ? read
      : { status: "loading", kind: null };
  return (
    <Avatar.Provider value={{ ...current, reload, choose }}>
      {children}
    </Avatar.Provider>
  );
}
