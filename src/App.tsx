import { useCallback, useEffect, useState } from "react";
import { Sidebar, type View } from "./components/Sidebar";
import { AgentsView } from "./features/agents/AgentsView";
import { ChatView } from "./features/chat/ChatView";
import { SettingsView } from "./features/settings/SettingsView";
import { SkillsView } from "./features/skills/SkillsView";
import { appStatus, isTauri, listAgents, listModels, listSkills } from "./lib/api";
import { useSessions } from "./lib/sessions";
import type { AgentPreset, AppStatus, OllamaModel, SkillSummary } from "./lib/types";

const FALLBACK_MODEL = "qwen3.5:9b";

export default function App() {
  const sessionsApi = useSessions();
  const [view, setView] = useState<View>("chat");
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [models, setModels] = useState<OllamaModel[]>([]);
  const [agents, setAgents] = useState<AgentPreset[]>([]);
  const [skills, setSkills] = useState<SkillSummary[]>([]);

  const refresh = useCallback(async () => {
    const [nextStatus, nextAgents] = await Promise.all([
      appStatus().catch(() => null),
      listAgents().catch(() => [] as AgentPreset[]),
    ]);
    setStatus(nextStatus);
    setAgents(nextAgents);

    const [nextModels, nextSkills] = await Promise.all([
      listModels().catch(() => [] as OllamaModel[]),
      listSkills().catch(() => [] as SkillSummary[]),
    ]);
    setModels(nextModels);
    setSkills(nextSkills);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function useAgent(agentId: string) {
    const active = sessionsApi.active;
    if (active) sessionsApi.update(active.id, { agentId });
    else sessionsApi.create(models[0]?.name ?? FALLBACK_MODEL, agentId);
    setView("chat");
  }

  return (
    <div className="app">
      <Sidebar view={view} onChange={setView} status={status} />

      <main className="main">
        {view === "chat" && (
          <ChatView sessions={sessionsApi} models={models} agents={agents} fallbackModel={FALLBACK_MODEL} />
        )}
        {view === "agents" && <AgentsView agents={agents} onUse={useAgent} />}
        {view === "skills" && <SkillsView skills={skills} root={status?.skillsRoot ?? "skills/"} />}
        {view === "settings" && (
          <SettingsView
            status={status}
            models={models}
            onRefresh={() => void refresh()}
            onClearSessions={() => {
              localStorage.removeItem("zahrel.sessions.v1");
              window.location.reload();
            }}
          />
        )}
      </main>

      {!isTauri && view === "chat" && (
        <div className="sr-only" aria-live="polite">
          Modo navegador: falando direto com o Ollama local.
        </div>
      )}
    </div>
  );
}
