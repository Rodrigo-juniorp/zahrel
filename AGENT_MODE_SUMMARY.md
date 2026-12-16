ZAHREL - Modo Agente implementado

Changes summary:
- src/lib/types.ts: AgentPreset with modulo, caminho, tools, habilidades
- src-tauri/src/persona.rs: AgentPreset struct + 4 presets (zahrel, arquiteto, revisor, caminho)
- src/lib/api.ts: listToolsGlobais(), devToolsGlobais(), respondToolApproval(), devAgents()
- src/features/agents/AgentsView.tsx: Modo selector UI (4 modes with color tags)
- src/App.tsx: agenteModo state, splash screen, mode display in header
- README.md: Documentation of Agent Mode feature
- Build: MSI 2.68 MiB / setup 2.02 MiB (already built)

Agent modes:
- standard: base assistant (amber tag)
- tool-use: code reading/editing with user approval (cyan tag)
- research: information analysis (green tag)
- code: system design, alternatives before choosing (purple tag)

4 built-in agents: ZAHREL (standard), Arquiteto (code), Revisor (standard), Caminho (standard + biblical mode)