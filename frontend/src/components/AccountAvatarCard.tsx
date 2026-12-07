import type { AvatarKind } from "../api/avatar";
import { useGrowthSnapshot } from "../hooks/useGrowthSnapshot";
import AvatarArt, { avatarNames } from "./AvatarArt";
import Mascot from "./Mascot";

export default function AccountAvatarCard({
  kind,
  onOpen,
}: {
  kind: AvatarKind | null;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="avatar-profile-link"
      data-action="card"
      aria-label="내 아바타 상세 보기"
      onClick={onOpen}
    >
      {kind ? (
        <AccountAvatarIdentity kind={kind} />
      ) : (
        <>
          <span className="account-avatar-copy">
            <strong>내 아바타</strong>
            <span className="account-avatar-caption">레벨과 업적 보기</span>
          </span>
          <Mascot pose="profile" />
        </>
      )}
      <span className="account-arrow" aria-hidden="true" />
    </button>
  );
}

function AccountAvatarIdentity({ kind }: { kind: AvatarKind }) {
  const { data } = useGrowthSnapshot();
  const selected = data?.avatar_kind ?? kind;
  return (
    <>
      <span className="account-avatar-copy">
        <span className="account-avatar-label">내 아바타</span>
        <strong>{avatarNames[selected]}</strong>
        <span className="account-avatar-caption">
          {data
            ? `Lv. ${data.level} · ${data.avatar_stage}`
            : "레벨과 업적 보기"}
        </span>
        {data && (
          <span className="account-avatar-xp">
            {data.xp.toLocaleString("ko-KR")} XP
          </span>
        )}
      </span>
      <AvatarArt kind={selected} level={data?.level} />
    </>
  );
}
