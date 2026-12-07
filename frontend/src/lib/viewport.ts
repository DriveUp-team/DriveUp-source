/** WebView may report CSS viewport units as zero during attachment/resume.
 * Use the measured visual viewport, updated for rotation and keyboard changes. */
export function installViewportSizing() {
  const update = () => {
    const height = window.visualViewport?.height || window.innerHeight;
    if (height > 0)
      document.documentElement.style.setProperty(
        "--app-viewport-height",
        `${height}px`,
      );
  };
  update();
  window.addEventListener("resize", update);
  window.addEventListener("pageshow", update);
  window.addEventListener("driveup-native-resume", update);
  window.visualViewport?.addEventListener("resize", update);
  document.addEventListener("visibilitychange", update);
}
