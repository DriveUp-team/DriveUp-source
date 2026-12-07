import search from "../assets/mascots/search.png";
import celebrate from "../assets/mascots/celebrate.png";
import growth from "../assets/mascots/growth.png";
import profile from "../assets/mascots/profile.png";
import empty from "../assets/mascots/empty.png";
import retry from "../assets/mascots/retry.png";
import prepare from "../assets/mascots/prepare.png";
import waiting from "../assets/mascots/waiting.png";

const images = {
  search,
  celebrate,
  growth,
  profile,
  empty,
  retry,
  prepare,
  waiting,
};
export type MascotPose = keyof typeof images;
/** Decorative by default: the adjacent text communicates state. */
export default function Mascot({
  pose,
  className = "",
  alt = "",
}: {
  pose: MascotPose;
  className?: string;
  alt?: string;
}) {
  return (
    <img
      src={images[pose]}
      alt={alt}
      data-mascot={pose}
      width="128"
      height="128"
      className={`context-mascot ${className}`}
    />
  );
}
