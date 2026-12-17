import { useCallback, useEffect, useState } from "react";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { Sidebar, type View } from "./components/Sidebar";
import { AgentsView } from "./features/agents/AgentsView";
import { ChatView } from "./features/chat/ChatView";
import { KnowledgeView } from "./features/knowledge/KnowledgeView";
import { NucleoView } from "./features/nucleo/NucleoView";
import { SettingsView } from "./features/settings/SettingsView";
import { SkillsView } from "./features/skills/SkillsView";
import { appStatus, isTauri, listAgents, listModels, listToolsGlobais } from "./lib/api";
import { useSessions } from "./lib/sessions";
import type { AgentPreset, AppStatus, OllamaModel, SkillSummary, AgentMode } from "./lib/types";

const FALLBACK_MODEL = "qwen3.5:9b";

export default function App() {
  const sessionsApi = useSessions();
  const [view, setView] = useState<View>("chat");
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [models, setModels] = useState<OllamaModel[]>([]);
  const [agents, setAgents] = useState<AgentPreset[]>([]);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [agenteModo, setAgenteModo] = useState<AgentMode>("standard");
  // splash de abertura (HUD do OpenUltron): some sozinho e nunca bloqueia clique
  const [splash, setSplash] = useState(true);

  useEffect(() => {
    const id = window.setTimeout(() => setSplash(false), 2500);
    return () => window.clearTimeout(id);
  }, []);

  const refresh = useCallback(async () => {
    const [nextStatus, nextAgents] = await Promise.all([
      appStatus().catch(() => null),
      listAgents().catch(() => [] as AgentPreset[]),
    ]);
    setStatus(nextStatus);
    setAgents(nextAgents);

    const [nextModels, nextSkills] = await Promise.all([
      listModels().catch(() => [] as OllamaModel[]),
      listToolsGlobais().catch(() => [] as SkillSummary[]),
    ]);
    setModels(nextModels);
    setSkills(nextSkills);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Reconexão automática com o Ollama: o status só era lido ao abrir o app,
  // então ligar o Ollama depois deixava a barra em "offline" até recarregar.
  // Aqui só a checagem barata de status (GET /api/version, timeout 2 s) roda
  // em ciclo — 5 s enquanto offline, 30 s quando online para notar queda. O
  // `refresh()` completo (modelos, skills) só roda quando o estado muda.
  const reachable = status?.reachable ?? false;
  useEffect(() => {
    let cancelled = false;
    let last = reachable;
    let timer: number | undefined;

    async function tick() {
      const next = await appStatus().catch(() => null);
      if (cancelled) return;
      if (next) {
        setStatus(next);
        if (next.reachable !== last) {
          last = next.reachable;
          if (next.reachable) void refresh();
        }
      }
      schedule();
    }

    function schedule() {
      if (cancelled) return;
      timer = window.setTimeout(() => void tick(), last ? 30_000 : 5_000);
    }

    schedule();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [reachable, refresh]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const model = sessionsApi.active?.model ?? models[0]?.name ?? FALLBACK_MODEL;
  const agentId = sessionsApi.active?.agentId ?? "zahrel";
  const agent = agents.find((a) => a.id === agentId);
  const caminhoOn = agent?.caminho ?? false;

  function useAgent(nextAgentId: string) {
    const active = sessionsApi.active;
    if (active) sessionsApi.update(active.id, { agentId: nextAgentId });
    else sessionsApi.create(model, nextAgentId);
    setView("chat");
  }

  function useModel(nextModel: string) {
    const active = sessionsApi.active;
    if (active) sessionsApi.update(active.id, { model: nextModel });
    else sessionsApi.create(nextModel, agentId);
    setView("chat");
  }

  function novaConversa() {
    sessionsApi.create(model, agentId);
    setView("chat");
  }

  const commands: Command[] = [
    { id: "nova", group: "Ações", label: "Nova conversa", hint: "+", run: novaConversa },
    {
      id: "caminho",
      group: "Ações",
      label: caminhoOn ? "Desligar Modo Caminho" : "Ligar Modo Caminho",
      keywords: "biblia devocional reflexao fe",
      run: () => useAgent(caminhoOn ? "zahrel" : "caminho"),
    },
    ...(["chat", "nucleo", "agents", "skills", "knowledge", "settings"] as View[]).map((target) => ({
      id: `ir-${target}`,
      group: "Navegar",
      label: `Ir para ${LABELS[target]}`,
      run: () => setView(target),
    })),
    ...models.map((m) => ({
      id: `modelo-${m.name}`,
      group: "Modelos",
      label: m.name,
      keywords: "modelo usar trocar",
      hint: m.name === model ? "em uso" : undefined,
      run: () => useModel(m.name),
    })),
    ...agents.map((a) => ({
      id: `agente-${a.id}`,
      group: "Agentes",
      label: a.name,
      keywords: `agente usar ${a.description}`,
      hint: a.id === agentId ? "em uso" : undefined,
      run: () => useAgent(a.id),
    })),
  ];

  return (
    <div className="app">
      <Sidebar
        view={view}
        onChange={setView}
        status={status}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      <main className="main">
        {view === "chat" && (
          <ChatView sessions={sessionsApi} models={models} agents={agents} fallbackModel={FALLBACK_MODEL} />
        )}
        {view === "nucleo" && (
          <NucleoView
            sessions={sessionsApi}
            models={models}
            agents={agents}
            fallbackModel={FALLBACK_MODEL}
            status={status}
            skillsCount={skills.length}
          />
        )}
        {view === "agents" && <AgentsView agents={agents} onUse={useAgent} onModeChange={setAgenteModo} />}
        {view === "skills" && <SkillsView skills={skills} root={status?.skillsRoot ?? "skills/"} />}
        {view === "knowledge" && <KnowledgeView root={status?.knowledgeRoot} />}
        {view === "settings" && (
          <SettingsView
            status={status}
            models={models}
            onRefresh={() => void refresh()}
          />
        )}
      </main>

      <CommandPalette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />

      {splash && (
        <div className="splash" aria-hidden="true">
          <div className="splash-brand">ZAHREL</div>
          <div className="splash-sub">hub local de agentes e skills</div>
        </div>
      )}
      {status && (
        <div className="header-agent-modo">
          <span>Modo: </span>
          <span className={agenteModo === "standard" ? "tag-amber" : ""}>
            {agenteModo === "standard" ? "Padrão" : ""}
          </span>
          <span className={agenteModo === "tool-use" ? "tag-cyan" : ""}>
            {agenteModo === "tool-use" ? "Tool-use" : ""}
          </span>
          <span className={agenteModo === "research" ? "tag-green" : ""}>
            {agenteModo === "research" ? "Pesquisa" : ""}
          </span>
          <span className={agenteModo === "code" ? "tag-purple" : ""}>
            {agenteModo === "code" ? "Code" : ""}
          </span>
        </div>
      )}

      {!isTauri && view === "chat" && (
        <div className="sr-only" aria-live="polite">
          Modo navegador: falando direto com o Ollama local.
        </div>
      )}
    </div>
  );
}

const LABELS: Record<View, string> = {
  chat: "Conversa",
  nucleo: "Núcleo",
  agents: "Agentes",
  skills: "Skills",
  knowledge: "Conhecimento",
  settings: "Ajustes",
};
