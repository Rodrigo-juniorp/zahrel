# ZAHREL

Hub de agentes e skills de IA que roda **na sua máquina**. Conversa com modelos locais via Ollama, carrega skills em Markdown e mantém o histórico local.

Amarelo e preto. Serif nos títulos, sans no corpo. Sem nuvem obrigatória.

## Por que existe

O Epaminondas Hub cumpriu o papel de protótipo, mas carregava 346 MB de Electron para fazer o que um WebView resolve. O ZAHREL é a reescrita: o mesmo princípio — um hub de IA no desktop, com agentes e biblioteca de skills — com o núcleo em Rust e uma interface que cabe em poucos megabytes.

| | Epaminondas Hub | **ZAHREL** |
|---|---|---|
| Base | Electron | Tauri 2 (WebView2 + Rust) |
| Instalação | ~346 MB | ~2,6 MB (MSI Windows) |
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
    App.tsx         navegação e paleta de comandos
    features/       chat, nucleo (HUD), agents, skills, settings
    components/     Sidebar, Orb, CommandPalette, Markdown
    lib/            api (IPC + fallback web), sessões, tipos
    lib/orb/        renderer WebGL2 e estados do orbe
    styles/         tokens.css, app.css
  skills/           repositório de skills em Markdown
  scripts/          doctor.ps1, dev.ps1
  docs/             ARCHITECTURE.md, ROADMAP.md
  NOTICE            atribuição de código derivado (OpenUltron, Apache 2.0)
```

## Rodar

Pré-requisitos: Node 22+, Rust (rustup), Ollama com pelo menos um modelo.

```powershell
ollama pull qwen3.5:9b    # 9B, bom equilíbrio
.\scripts\doctor.cmd      # confere o ambiente
.\scripts\dev.cmd         # abre o app
```

Somente UI, sem Rust: `cmd /c "npm run dev"` — nesse modo a interface fala direto com o Ollama em `127.0.0.1:11434`.

**Perfil de precisão (padrão):** temperatura 0,1 (teto 0,3 no Rust), `num_ctx` 4096, `top_p` 0,9, seed fixa e `keep_alive` de 30 min — o ZAHREL prefere responder certo a responder rápido e criativo. O raciocínio do Qwen vem desligado por padrão (rápido; botão **Raciocínio** no chat liga o "pensar antes de responder" para problemas difíceis) e o modelo padrão é pré-carregado em segundo plano ao abrir o app (`ZAHREL_PRELOAD_MODEL=none` desliga). Skills com `always: true` no front-matter (ex.: `skills/precisao-verificacao/`) têm o corpo injetado no prompt de toda conversa como conhecimento local prioritário; as demais são só listadas. Para alimentar um tema novo, crie `skills/<nome>/SKILL.md` com `always: true`.

Build do instalador: `.\scripts\build.cmd`.

### Ambiente Windows (toolchain GNU)

A máquina de referência usa `stable-x86_64-pc-windows-gnu`. `scripts/_env.ps1` (carregado por `dev.ps1` e `build.ps1`) resolve três armadilhas de uma vez:

1. **MinGW no PATH.** Sem `dlltool.exe`, qualquer proc-macro falha com `error calling dlltool`. O script adiciona o WinLibs instalado pelo winget.
2. **`target-dir` fora do caminho do projeto.** O linker GNU monta `-Wl,<caminho>` sem aspas e quebra em `Projeto Padrão`. O script grava `.cargo/config.toml` (não versionado) apontando para `%USERPROFILE%\zahrel-build`.
3. **Ícone do recurso Windows.** O `windres` não abre caminho com acento, então o script copia `icon.ico` para um diretório ASCII e passa a lista de ícones via `TAURI_CONFIG`.

Em ambiente MSVC nada disso é necessário — basta remover as variáveis que o script define.

## Identidade

O ZAHREL tem caráter cristão na conduta: honestidade, humildade e cuidado com o próximo. Isso significa dizer "não sei" quando não sabe, apontar erro sem humilhar e recusar pedido que machita alguém.

O **Modo Caminho** é opcional. Ligado, entrega leitura bíblica com contexto, devocional curto, oração e reflexão — nunca inventando versículo. Desligado, não empurra religião em tarefa técnica.

## Modo Agente

O ZAHREL agora suporta **"Modo Agente"** — perfis de agente definidos no backend Rust que selecionam o sistema prompt, skills/tools permitidas e conduzem o comportamento da IA. Quatro modos estão disponíveis por padrão:

| Modo | Descrição | Tags UI |
|------|-----------|---------|
| **standard** | Assistente base, direto e honesto. | 🟡 Amarelo |
| **tool-use** | Pode ler, editar e rodar comandos na pasta do Zahrel (com aprovação do usuário). | � cyan |
| **research** | Focado em pesquisas e análise de informações. | 🟢 Verde |
| **code** | Projeta sistemas, lista decisões e alternativas antes de escolher. | 🟣 Roxo |

Cada agente tem:
- `system`: o prompt de sistema que guia o modelo
- `modulo`: o modo que determina quais skills estão disponíveis
- `tools`: ids de skills/tools permitidas para aquele agente
- `habilidades`: nomes de skills carregáveis

Os agentes embutidos são: **ZAHREL** (padrão), **Arquiteto**, **Revisor** e **Caminho** (Modo Caminho bíblico). Mais agentes podem ser criados editando `src-tauri/src/persona.rs` ou adicionando novas pastas `skills/<nome>/SKILL.md` com `always: true` e `categoria: "code" | "research" | "analysis"` no front-matter.

O Modo Agente substitui a antiga seleção simples de agente por uma escolha de perfil comportamental, permitindo que o mesmo modelo tenha personalidades e capacidades diferentes dependendo do modo escolhido.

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

Funciona: conversa com streaming via Ollama (perfil de precisão: temperatura 0,1, contexto 4096, raciocínio do Qwen desligável) e, opcionalmente, cinco modelos Nemotron via NVIDIA NIM — cole a chave em Ajustes (cofre DPAPI do Windows) ou defina `NVIDIA_API_KEY`; seleção de modelo e agente, Modo Caminho, leitura de skills da pasta `skills/` (corpo injetado no prompt quando `always: true`), **base de conhecimento** própria na tela Conhecimento (trechos relevantes das suas notas entram no contexto de todos os modelos), **voz** com dois motores de reconhecimento — Web Speech do navegador ou **Whisper local** 100% no PC (motor/modelo baixados sob demanda em Ajustes → Voz) —, ferramentas de código com aprovação do usuário presas à pasta do projeto, histórico local, orbe neural que reage ao estado da conversa, tela Núcleo em HUD com anéis orbitais ao redor do orbe e paleta de comandos (`Ctrl+K`).

Ainda não existe: criação de agente pela interface, ferramentas web, SQLite, importação de skill por URL, assinatura de skill.

Detalhes em [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) e [docs/ROADMAP.md](docs/ROADMAP.md).

## Licença

MIT. O renderer do orbe é derivado do OpenUltron sob Apache 2.0 — a atribuição está em [NOTICE](NOTICE).