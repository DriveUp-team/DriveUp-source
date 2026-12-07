import Mascot, { type MascotPose } from "./Mascot";

export default function JourneyHero({
  pose = "search",
}: {
  pose?: MascotPose;
}) {
  return (
    <section className="journey-hero" aria-label="DriveUp 시작 안내">
      <div className="hero-top">
        <span>DRIVEUP / START SMALL. GO FAR.</span>
        <span className="hero-tag">나만의 속도로 ↗</span>
      </div>
      <div className="hero-copy">
        <p className="eyebrow">A LITTLE BRAVER, EVERY DRIVE</p>
        <h2>
          가장 빠른 길보다,
          <br />
          <span>나에게 편한 길.</span>
        </h2>
        <p>
          익숙하지 않은 길도,
          <br />
          나에게 맞는 길이 될 수 있도록.
        </p>
      </div>
      <div className="hero-art" aria-hidden="true">
        <svg viewBox="0 0 800 440" fill="none">
          <path
            className="hero-road-base"
            d="M-80 360 C170 500 550 400 460 270 S130 260 300 170 S690 150 870 0"
          />
          <path
            className="hero-road-dashes"
            d="M-80 360 C170 500 550 400 460 270 S130 260 300 170 S690 150 870 0"
          />
        </svg>
        <div className="mascot-orbit">
          <Mascot pose={pose} />
        </div>
        <span className="art-caption">작은 출발, 새로운 자신감.</span>
      </div>
      <div className="hero-bottom">
        <div>
          <span>01</span>
          <p>목적지를 고르고</p>
        </div>
        <div>
          <span>02</span>
          <p>편한 길을 비교하고</p>
        </div>
        <div>
          <span>03</span>
          <p>나의 속도로 출발</p>
        </div>
      </div>
    </section>
  );
}
