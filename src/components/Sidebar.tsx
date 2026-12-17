import type { JSX } from "react";
import logo from "../assets/zahrel-mark.png";
import { useOrbPhase } from "../lib/orb/signal";
import type { AppStatus } from "../lib/types";
import { Orb } from "./Orb";

export type View = "chat" | "nucleo" | "agents" | "skills" | "knowledge" | "settings";

const ICONS: Record<View, JSX.Element> = {
  chat: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M4 5.5h16v11H9l-5 4z" strokeLinejoin="round" />
    </svg>
  ),
  nucleo: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-20 12 12)" />
    </svg>
  ),
  agents: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5.5 19.5c0-3.3 2.9-5.5 6.5-5.5s6.5 2.2 6.5 5.5" strokeLinecap="round" />
    </svg>
  ),
  skills: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M12 3.5 14.6 9l6 .8-4.4 4.2 1.1 5.9L12 17.1 6.7 19.9l1.1-5.9L3.4 9.8l6-.8z" strokeLinejoin="round" />
    </svg>
  ),
  knowledge: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" strokeLinecap="round" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" strokeLinejoin="round" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M18 6l-1.4 1.4M7.4 16.6 6 18" strokeLinecap="round" />
    </svg>
  ),
};

const LABELS: Record<View, string> = {
  chat: "Conversa",
  nucleo: "Núcleo",
  agents: "Agentes",
  skills: "Skills",
  knowledge: "Conhecimento",
  settings: "Ajustes",
};

export function Sidebar({
  view,
  onChange,
  status,
  onOpenPalette,
}: {
  view: View;
  onChange: (view: View) => void;
  status: AppStatus | null;
  onOpenPalette: () => void;
}) {
  const phase = useOrbPhase();

  return (
    <aside className="sidebar">
      <div className="brand">
        <img
          className="brand-logo"
          src={logo}
          alt=""
          width={36}
          height={36}
          aria-hidden="true"
        />
        <div>
          <div className="brand-name">ZAHREL</div>
          <span className="brand-sub">hub local</span>
        </div>
      </div>

      {/* só esta parte rola: a marca e o status ficam sempre à vista */}
      <div className="sidebar-scroll">
        <Orb phase={phase} />

        <button type="button" className="sidebar-search" onClick={onOpenPalette}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4 4" strokeLinecap="round" />
          </svg>
          <span>Buscar</span>
          <kbd>Ctrl K</kbd>
        </button>

        <nav className="nav" aria-label="Navegação principal">
          {(Object.keys(LABELS) as View[]).map((item) => (
            <button
              key={item}
              type="button"
              className="nav-item"
              aria-current={view === item ? "page" : undefined}
              onClick={() => onChange(item)}
            >
              {ICONS[item]}
              {LABELS[item]}
            </button>
          ))}
        </nav>
      </div>

      <div className="status-card">
        <div className="status-row">
          <span className="dot" data-state={status?.reachable ? "ok" : "off"} />
          <span>{status?.reachable ? "Ollama conectado" : "Ollama offline"}</span>
        </div>
        <div className="status-row mono" style={{ fontSize: "0.6875rem", opacity: 0.7 }}>
          {status?.ollamaBase ?? "127.0.0.1:11434"}
        </div>
        <div className="status-row" style={{ opacity: 0.6 }}>
          v{status?.version ?? "0.1.0"}
        </div>
      </div>
    </aside>
  );
}
