"use client";
import { Icon } from "./Icon";

export function ThemeToggle() {
  return (
    <button
      type="button" className="btn flex-none !px-0" aria-label="Switch between light and dark" title="Switch between light and dark"
      onClick={() => {
        const root = document.documentElement;
        const dark = root.dataset.theme === "dark" || (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
        root.dataset.theme = dark ? "light" : "dark";
        try { localStorage.setItem("theme", root.dataset.theme); } catch { /* private mode: choice just is not remembered */ }
      }}
    >
      <span className="theme-light-only"><Icon name="moon" /></span>
      <span className="theme-dark-only"><Icon name="sun" /></span>
    </button>
  );
}
