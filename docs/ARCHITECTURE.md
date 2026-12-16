# Arquitetura — ZAHREL

## Princípio

Uma regra decide quase tudo: **o núcleo é Rust, a interface é descartável**.

Se a UI precisar ser reescrita amanhã, os agentes, skills, histórico e provedores continuam intactos. Por isso nada de lógica de negócio em TSX.

## Camadas

```
┌─────────────────────────────────────────────┐
│  UI (React + TS + CSS)                      │
│  features/chat · agents · skills · settings │
└──────────────────┬──────────────────────────┘
                   │ invoke() / Channel (IPC tipado)
┌──────────────────▼──────────────────────────┐
│  Núcleo Rust (Tauri)                        │
│  commands · ollama · persona · skills       │
└──────────────────┬──────────────────────────┘
                   │ HTTP 127.0.0.1:11434
┌──────────────────▼──────────────────────────┐
│  Ollama (modelos locais)                    │
└─────────────────────────────────────────────┘
```

## Contrato IPC

| Comando | Entrada | Saída |
|---|---|---|
| `app_status` | — | `{ version, ollamaBase, reachable, skillsRoot }` |
| `list_models` | — | `OllamaModel[]` |
| `list_agents` | — | `AgentPreset[]` |
| `list_skills` | — | `SkillSummary[]` |
| `chat_stream` | `ChatRequest` + `Channel<StreamEvent>` | `()` |
| `cancel_generation` | — | `()` |

`StreamEvent` é uma união discriminada por `type`: `start`, `token`, `done`, `error`. O `token` carrega `thinking: bool` para separar raciocínio de resposta.

O nome dos campos viaja em camelCase do Rust para o TS; o `serde(rename_all = "camelCase")` garante isso nas structs de status, e a enum usa `tag = "type"`.

### Por que Channel e não evento global

`Channel` pertence à invocação: quando a janela fecha ou o componente desmonta, o canal morre junto. Um `emit` global vazaria tokens de uma conversa para outra.

## Streaming

1. UI chama `chat_stream` com modelo, histórico e system prompt.
2. Rust abre `POST /api/chat` com `stream: true`.
3. O corpo chega como NDJSON (`{"message":{"content":"..."},"done":false}`).
4. O provider acumula no buffer, corta por `\n`, desserializa linha a linha e emite `token`.
5. `done: true` fecha com contagem de tokens e tempo.
6. `cancel_generation` levanta um `AtomicBool` lido dentro do loop — a resposta para no próximo chunk.

Buffer é essencial: um chunk TCP pode cortar uma linha JSON no meio. Parsear chunk por chunk perde token.

### Modelos de raciocínio

`deepseek-r1` e `qwen3` transmitem o pensamento no campo `message.thinking`, e `message.content` fica **vazio** até o raciocínio terminar. Quem lê só `content` mostra uma tela parada por 20 segundos ou mais — foi o primeiro bug real encontrado em uso.

Por isso o parser lê os dois campos e cada `StreamEvent::Token` diz de onde veio. Na UI, o raciocínio aparece num bloco `details` aberto enquanto o modelo pensa e recolhido assim que a resposta começa. Ele não é gravado no `localStorage`: é longo e não serve de contexto na próxima mensagem.

## Persistência local (etapa 1)

Sessões ficam em `localStorage`, escritas por versões anteriores do app. `read()` sanitiza tudo: mensagem cujo `content` não é `string` é descartada. Sem isso, um histórico salvo por uma versão com bug derruba a interface inteira no carregamento (aconteceu durante o desenvolvimento).

## Skills

`skills/<nome>/SKILL.md` com front-matter mínimo:

```yaml
---
name: explicar-codigo
description: Explica um trecho em camadas.
---
```

O leitor aceita `---` na primeira linha não vazia, lê até 40 linhas e para no `---` de fechamento. Sem front-matter, cai no nome da pasta e descrição vazia — skill quebrada não derruba o app.

Ordem de resolução da pasta: `skills/` ao lado do executável (build) e, em desenvolvimento, a raiz do projeto.

## Persona

`persona.rs` concentra a identidade:

- `BASE` — honestidade, incerteza explícita, recusa a pedido que machuca, sem proselitismo em tarefa técnica.
- `CAMINHO` — anexado só quando o agente é o preset `caminho` ou o toggle está ligado.

Agentes são presets imutáveis nesta etapa. Na etapa 2 viram arquivos `agents/*.toml` editáveis.

## Decisões e consequências

| Decisão | Ganho | Custo |
|---|---|---|
| Tauri em vez de Electron | instalador ~20x menor, Rust no núcleo | depende de WebView2 (padrão no Win 10/11) |
| CSS puro com tokens | zero dependência de UI, controle total | componentes base precisam ser escritos |
| Ollama como provedor principal | roda offline, sem chave | exige modelo baixado e RAM |
| JSON em localStorage (etapa 1) | zero migração, rápido de iterar | sem busca, limite de quota |
| Skills em Markdown | portável entre ferramentas | sem sandbox: skill é instrução, não código |

## Riscos conhecidos

- **Toolchain GNU no Windows**: exige MinGW no PATH, `target-dir` fora de caminho com espaço e ícone em caminho ASCII. `scripts/_env.ps1` cobre os três; o toolchain MSVC não precisa de nenhum.
- **`crate-type = ["rlib"]`**: o template do Tauri traz `cdylib`/`staticlib` para build mobile. Em desktop o `cdylib` só atrapalha no GNU (`export ordinal too large`). Para Android/iOS, reative os dois e compile por MSVC.
- **Aviso `.rsrc merge failure: multiple non-default manifests`**: o `ld` do MinGW acusa dois manifestos no executável (um do `tauri-build`, outro do toolchain). O app abre normalmente; ficou registrado como aviso esperado no GNU. Se um dia aparecer problema de DPI ou de elevação no Windows, é o primeiro lugar a investigar.
- **Modelo pequeno alucina**: a persona manda admitir incerteza, mas modelo 4B ainda inventa. Não use saída do ZAHREL como fonte única em decisão crítica.
- **WebView2 ausente** em Windows antigo: instalar o runtime.
- **Sem sandbox de skill**: skill é instrução em Markdown, não código executável. Se um dia houver execução de script de skill, precisa de permissão explícita e confirmação por passo.
