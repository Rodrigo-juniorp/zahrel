# ZAHREL

Hub de agentes e skills de IA que roda **na sua máquina**. Conversa com modelos locais via Ollama, carrega skills em Markdown e mantém o histórico local.

Amarelo e preto. Serif nos títulos, sans no corpo. Sem nuvem obrigatória.

## Por que existe

O Epaminondas Hub cumpriu o papel de protótipo, mas carregava 346 MB de Electron para fazer o que um WebView resolve. O ZAHREL é a reescrita: o mesmo princípio — um hub de IA no desktop, com agentes e biblioteca de skills — com o núcleo em Rust e uma interface que cabe em poucos megabytes.

| | Epaminondas Hub | **ZAHREL** |
|---|---|---|
| Base | Electron | Tauri 2 (WebView2 + Rust) |
| Instalação | ~346 MB | alvo: < 15 MB |
| Modelo | nuvem por chave de API | Ollama local, nuvem opcional |
| Skills | texto solto no prompt | pasta `SKILL.md` versionada |
| Dados | config JSON no AppData | local, com SQLite na etapa 4 |

## Stack

- **Rust** — núcleo: HTTP streaming, carregamento de skills, estado, segurança
- **TypeScript** — UI e contratos tipados com o backend
- **CSS** — design system próprio com tokens e `@layer` (sem framework de UI)
- **MDX/Markdown** — respostas com código, tabela e citação
- **JavaScript** — scripts de integração quando TS não compensa
- **Shell** — automação de ambiente e build

## Estrutura

```
ZAHREL/
  src-tauri/src/
    lib.rs          estado, resolução de caminhos, bootstrap
    commands.rs     contrato IPC (invoke)
    ollama.rs       listagem de modelos e streaming NDJSON
    persona.rs      identidade, valores e presets de agente
    skills.rs       leitor de SKILL.md
  src/
    App.tsx         navegação
    features/       chat, agents, skills, settings
    components/     Sidebar, Markdown
    lib/            api (IPC + fallback web), sessões, tipos
    styles/         tokens.css, app.css
  skills/           repositório de skills em Markdown
  scripts/          doctor.ps1, dev.ps1
  docs/             ARCHITECTURE.md, ROADMAP.md
```

## Rodar

Pré-requisitos: Node 22+, Rust (rustup), Ollama com pelo menos um modelo.

```powershell
ollama pull qwen3.5:9b    # 9B, bom equilíbrio
.\scripts\doctor.ps1      # confere o ambiente
.\scripts\dev.ps1         # abre o app
```

Somente UI, sem Rust: `cmd /c "npm run dev"` — nesse modo a interface fala direto com o Ollama em `127.0.0.1:11434`.

Build do instalador: `cmd /c "npm run app:build"`.

## Identidade

O ZAHREL tem caráter cristão na conduta: honestidade, humildade e cuidado com o próximo. Isso significa dizer "não sei" quando não sabe, apontar erro sem humilhar e recusar pedido que machuca alguém.

O **Modo Caminho** é opcional. Ligado, entrega leitura bíblica com contexto, devocional curto, oração e reflexão — nunca inventando versículo. Desligado, não empurra religião em tarefa técnica.

## Skills

Cada skill é uma pasta com `SKILL.md`:

```markdown
---
name: revisao-seguranca
description: Revisa código com foco em entrada não confiável e segredos.
---

# Revisão de segurança
...
```

É o mesmo formato do OpenCode, do Claude e do repositório `emilkowalski/skills`, então skills de fora entram sem conversão.

## Estado atual

Funciona: conversa com streaming via Ollama, seleção de modelo e agente, Modo Caminho, leitura de skills da pasta `skills/`, histórico local.

Ainda não existe: criação de agente pela interface, ferramentas de agente (arquivo, shell, web), SQLite, importação de skill por URL, assinatura de skill.

Detalhes em [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) e [docs/ROADMAP.md](docs/ROADMAP.md).

## Licença

MIT.
