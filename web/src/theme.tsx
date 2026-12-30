import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

/** The look is kept on this device only. public/theme.js draws it before the first paint. */
export type Theme = "light" | "dark" | "device";
const read = (): Theme => { try { const c = localStorage.getItem("elf-theme"); return c === "dark" || c === "device" ? c : "light"; } catch { return "light"; } };
export const setTheme = (t: Theme) => { try { localStorage.setItem("elf-theme", t); } catch { /* private browsing: stays light */ } window.dispatchEvent(new Event("elf:theme-set")); };
export function useTheme() {
  const now = () => ({ choice: read(), dark: document.documentElement.dataset.theme === "dark" }), [t, set] = useState(now);
  useEffect(() => { const f = () => set(now()); window.addEventListener("elf:theme", f); return () => window.removeEventListener("elf:theme", f); }, []);
  return t;
}

export function ThemeButton({ corner = false }: { corner?: boolean }) {
  const { dark } = useTheme(), label = dark ? "Use light mode" : "Use dark mode";
  return <button type="button" className={`icon${corner ? " corner" : ""}`} title={label} aria-label={label} onClick={() => setTheme(dark ? "light" : "dark")}>{dark ? <Sun size={20} aria-hidden /> : <Moon size={20} aria-hidden />}</button>;
}

export function Appearance() {
  const { choice } = useTheme();
  return <section className="panel" data-demo-ok><h2>Appearance</h2><p className="quiet">Saved on this device only.</p><div className="filters" role="group" aria-label="Appearance">{([["light", "Light"], ["dark", "Dark"], ["device", "Match my device"]] as const).map(([k, l]) => <button type="button" key={k} aria-pressed={choice === k} onClick={() => setTheme(k)}>{l}</button>)}</div></section>;
}
