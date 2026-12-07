import { createContext, useContext, type ReactNode } from "react";
import type { DriveUpApi } from "./types";

const DriveUpApiContext = createContext<DriveUpApi | null>(null);

/** 화면 트리에 API 구현을 주입한다. 테스트나 실제 서버 전환 시 api 만 바꾸면 된다. */
export function DriveUpApiProvider({
  api,
  children,
}: {
  api: DriveUpApi;
  children: ReactNode;
}) {
  return (
    <DriveUpApiContext.Provider value={api}>
      {children}
    </DriveUpApiContext.Provider>
  );
}

export function useDriveUpApi(): DriveUpApi {
  const api = useContext(DriveUpApiContext);
  if (!api) throw new Error("DriveUpApiProvider 가 필요해요.");
  return api;
}
