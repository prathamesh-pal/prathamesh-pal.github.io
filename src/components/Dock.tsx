import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SECTIONS } from "../content";
import { createThemeSwitch, type EffectName, type ThemeName } from "../lib/theme-switch-engine";

type Props = { active: string; theme: ThemeName; onSet: (theme: ThemeName) => void };

/* "droplet" | "rain" | "diwali" */
const EFFECT: EffectName = "rain";

/* what the flood paints: the page's own backgrounds. ring = ripple colour, seen over the old theme. */
const COLORS = {
  light: { bg: "#f4f1e8", ring: "rgba(244, 241, 232, 0.35)" },
  dark: { bg: "#000000", ring: "rgba(0, 0, 0, 0.35)" },
};

export default function Dock({ active, theme, onSet }: Props) {
  const veil = useRef<HTMLDivElement>(null);
  const veilFx = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const onSetRef = useRef(onSet);
  useEffect(() => { onSetRef.current = onSet; });
  const dock = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const items = useRef<(HTMLLIElement | null)[]>([]);
  const [hover, setHover] = useState<number | null>(null);
  const activeIdx = Math.max(0, SECTIONS.findIndex((s) => s.id === active));
  const target = hover ?? activeIdx;

  // The theme switch: floods the page from the button, then commits the new theme.
  useEffect(() => {
    const root = veil.current, fx = veilFx.current, button = btn.current;
    if (!root || !fx || !button) return;
    const engine = createThemeSwitch({
      root, fx, button,
      colors: COLORS,
      effect: () => EFFECT,
      sound: () => true,
      onCommit: (next) => onSetRef.current(next),
    });
    return () => engine.destroy();
  }, []);

  // The pill glides to whichever item is hovered, focused, or current.
  const place = useCallback(() => {
    const el = items.current[target];
    if (el && list.current) {
      list.current.style.setProperty("--x", `${el.offsetLeft}px`);
      list.current.style.setProperty("--w", `${el.offsetWidth}px`);
    }
  }, [target]);
  useLayoutEffect(place, [place]);
  useEffect(() => {
    window.addEventListener("resize", place);
    document.fonts?.ready.then(place);
    return () => window.removeEventListener("resize", place);
  }, [place]);

  // Reading progress draws along the bottom edge of the dock.
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const max = document.documentElement.scrollHeight - innerHeight;
      dock.current?.style.setProperty("--p", String(max > 0 ? Math.min(1, scrollY / max) : 0));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    addEventListener("scroll", onScroll, { passive: true });
    return () => { removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, []);

  // Sheen follows the pointer; items swell slightly toward it.
  const magnify = (e: React.PointerEvent) => {
    const box = dock.current?.getBoundingClientRect();
    if (box) dock.current!.style.setProperty("--mx", `${e.clientX - box.left}px`);

    if (e.pointerType !== "mouse" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    items.current.forEach((li) => {
      if (!li) return;
      const r = li.getBoundingClientRect();
      const d = Math.abs(e.clientX - (r.left + r.width / 2));
      li.style.setProperty("--s", String(1 + 0.14 * Math.max(0, 1 - d / 90)));
    });
  };
  const rest = () => {
    setHover(null);
    items.current.forEach((li) => li?.style.removeProperty("--s"));
  };

  return (
    <>
      {/* effect layers are fixed siblings: .dock has a transform and would trap fixed children */}
      <div ref={veil} className="veil" data-theme={theme} aria-hidden="true" />
      <div ref={veilFx} className="veil-fx" aria-hidden="true" />

      <div className="dock" ref={dock} data-pts-target="">
        <span className="sheen" aria-hidden="true" />
        <nav aria-label="Sections">
          <ul ref={list} onPointerMove={magnify} onPointerLeave={rest}>
            <li className="pill" aria-hidden="true" />
            {SECTIONS.map((s, i) => (
              <li
                key={s.id}
                ref={(el) => { items.current[i] = el; }}
                data-on={i === target}
                onPointerEnter={(e) => e.pointerType === "mouse" && setHover(i)}
              >
                <a
                  href={`#${s.id}`}
                  aria-label={s.title}
                  aria-current={s.id === active ? "location" : undefined}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                >
                  <span>{s.short}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <i className="divider" aria-hidden="true" />
        <button
          ref={btn}
          type="button"
          className="theme-btn"
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
        >
          <svg className="ico moon" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M20.985 12.486C20.8913 14.2221 20.2967 15.894 19.2731 17.2994C18.2495 18.7048 16.8407 19.7837 15.217 20.4055C13.5934 21.0274 11.8243 21.1656 10.1238 20.8035C8.42322 20.4414 6.86395 19.5945 5.63446 18.3652C4.40497 17.1358 3.55789 15.5766 3.19562 13.8761C2.83334 12.1756 2.97139 10.4065 3.59308 8.78282C4.21476 7.15909 5.29346 5.75019 6.69877 4.72644C8.10409 3.70268 9.77586 3.1079 11.512 3.014C11.917 2.992 12.129 3.474 11.914 3.817C11.1949 4.96755 10.887 6.32787 11.0405 7.67595C11.194 9.02403 11.7999 10.2803 12.7593 11.2397C13.7187 12.1991 14.975 12.805 16.323 12.9585C17.6711 13.112 19.0314 12.8041 20.182 12.085C20.526 11.87 21.007 12.081 20.985 12.486Z"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            />
          </svg>
          <svg className="ico sun" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <g stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2V4M12 20V22M4.93 4.93L6.34 6.34M17.66 17.66L19.07 19.07M2 12H4M20 12H22M6.34 17.66L4.93 19.07M19.07 4.93L17.66 6.34" />
            </g>
          </svg>
        </button>
      </div>
    </>
  );
}
