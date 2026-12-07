import { useEffect, useState } from "react";

function nightNow() {
  const hour = new Date().getHours();
  return hour >= 18 || hour < 6 || window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function useNavigationNight() {
  const [night, setNight] = useState(nightNow);
  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setNight(nightNow());
    const timer = window.setInterval(update, 30_000);
    scheme.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      scheme.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return night;
}
