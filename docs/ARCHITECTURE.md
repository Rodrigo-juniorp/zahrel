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
| `set_nvidia_key` / `clear_nvidia_key` | `key` | `bool` (chave no cofre DPAPI, nunca sai do backend) |
| `list_knowledge_notes` | — | `KnowledgeNote[]` |
| `add_knowledge_note` | `titulo`, `conteudo` | `KnowledgeNote` |
| `import_knowledge_note` | `nome`, `conteudo` | `KnowledgeNote` |
| `delete_knowledge_note` | `arquivo` | `()` |
| `open_knowledge_folder` | — | `string` (caminho aberto no Explorador) |
| `whisper_status` | — | `{ instalado, modelos[] }` |
| `download_whisper_engine` / `download_whisper_model` | `Channel<f64>` (%) | `()` (download sob demanda) |
| `transcribe_audio` | `audioBase64`, `idioma`, `modelo` | `string` (texto reconhecido) |

`StreamEvent` é uma união discriminada por `type`: `start`, `token`, `done`, `error`. O `token` carrega `thinking: bool` para separar raciocínio de resposta.

**Reconexão com o Ollama (`App.tsx`)**: `app_status` é barato (GET `/api/version`, timeout 2 s) e roda em ciclo — a cada 5 s enquanto offline e a cada 30 s quando online, para notar queda. O `refresh()` completo (modelos, agentes, skills) só roda quando `reachable` muda de falso para verdadeiro; não há consulta pesada por ciclo. Sem esse ciclo, ligar o Ollama depois de abrir o app deixava a barra em "offline" até clicar em "recarregar modelos" ou reabrir.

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

## Camada visual

Nada aqui guarda estado de negócio: é apresentação sobre o mesmo núcleo.

### Orbe neural (`src/lib/orb/`)

`orb.ts` é um renderer WebGL2 portado do OpenUltron (Apache 2.0, ver `NOTICE`), reescrito para a rampa amarela da marca. Ele desenha uma nuvem de grãos que se deforma, uma teia de sinapses que dispara e um brilho composto em duas passadas de desfoque:

1. um único render target float (`RGBA16F`) acumula grãos, poeira, brasas e sinapses;
2. meia resolução para o brilho médio, um quarto para o halo largo;
3. o composite mapeia a intensidade pela rampa (`preto → âmbar → #FDC104 → branco quente`) e soma borda, energia e anéis de choque.

Três decisões que economizam trabalho:

- **Sem `uHue`.** A referência girava a matiz num shader; a marca tem uma cor só, então a rampa é constante.
- **96.000 grãos, como a referência.** Chegamos a cortar para 36.000 e o resultado foi pior sem ganho: o custo é de preenchimento (a área da esfera), não de vértices. Medido com `gl.finish()` a 368×368, 36 mil custa 0,46 ms e 96 mil custa 0,47 ms por quadro. Menos grãos só engrossa o grão da nuvem.
- **Sem WebGL2, esfera em CSS.** `NeuralOrb.create()` sonda um canvas descartável antes: um canvas mantém o primeiro tipo de contexto que entrega, então falhar no canvas real travaria o fallback.

Custo medido com `gl.finish()`: **0,47 ms por quadro** a 368×368 e 0,59 ms a 392×392 — cerca de 3% do orçamento de 60 fps.

A construção é uma vez só, no mount: ~130 ms (shaders, texturas e os 96 mil grãos em `Float32Array`, 4,4 MB de VRAM). É o preço do primeiro quadro do orbe, não de cada quadro.

O movimento respeita `prefers-reduced-motion` (desenha só na troca de fase) e não desenha nada com `document.hidden`.

### Fase do orbe

`src/lib/orb/signal.ts` é um store externo mínimo (`useSyncExternalStore`). O chat publica `thinking`/`speaking`/`error`/`idle`; a sidebar só lê. Sem isso, a fase teria que atravessar toda a árvore como prop, e o chat re-renderizaria a cada troca.

A fase também vai para `data-phase` no `.orb` — é o que os testes no navegador checam, em vez de adivinhar por pixel.

### Paleta de comandos

`CommandPalette.tsx` recebe a lista de ações pronta do `App` e não conhece sessão, modelo nem agente. Busca sem acento e sem caixa (`normalize("NFD")`), navegação por setas/Home/End, `aria-activedescendant` e foco devolvido ao elemento anterior ao fechar.

### Layout da sidebar

A linha do grid `.app` precisa de `grid-template-rows: minmax(0, 1fr)`: sem isso a linha cresce com o conteúdo do chat e empurra a marca e o orbe para fora da tela em janelas baixas. Dentro da sidebar, só `.sidebar-scroll` rola — marca e cartão de status ficam presos.

### Tela Núcleo — HUD e splash

`src/features/nucleo/NucleoView.tsx` porta a vitrine do modo de voz do OpenUltron (`UltronPage`, Apache 2.0) para o padrão amarelo/preto:

- **Anéis orbitais em SVG** ao redor do orbe — mesma geometria e `stroke-dasharray` da referência, em âmbar sobre preto. Giram em velocidades próprias; em `thinking` dois anéis aceleram e um anel rápido aparece; em `idle` o conjunto escurece. São CSS puro (GPU), sem custo de JS por quadro.
- **Painéis com cantos marcados** (transcrição e sistema), recolhíveis com `aria-expanded` e estado persistido em `zahrel.hud.folded.v1`. O corpo usa `[hidden]` com `display: none` explícito — sem isso, o `display: flex` do CSS vence o atributo e o painel dobrado continua visível.
- **Cabeçalho com relógio** (intervalo de 1 s só enquanto a tela está montada) e **grade de fundo** com máscara radial.
- **Splash de abertura** (`App.tsx`): marca sobre preto por 2,5 s, `pointer-events: none`, sai do DOM ao acabar e não existe com `prefers-reduced-motion`.

A barra digitada **reusa a mesma sessão e o mesmo `chat_stream`** da tela de conversa — é outra superfície sobre o mesmo histórico, não um segundo chat. Tocar o núcleo foca a barra; ocupado, interrompe a geração.

O que ficou de fora de propósito do port: modo humanoid e os drawers de atividade/configurações da referência, que dependem do monólito Python do OpenUltron. Voz entrou depois como decisão de produto, em implementação própria — ver a seção **Voz** abaixo.

Coexistem dois orbes nessa tela (sidebar + hero). Medido com `gl.finish()`: o hero custa **0,49 ms a 376×376 e 0,89 ms a 752×752** (DPR 2) — somados ao da sidebar, menos de 2 ms por quadro.

Responsivo: até 1100 px de janela a tela vira coluna única (núcleo em cima, transcrição abaixo, painel Sistema oculto, relógio oculto) — na janela padrão de 1196 px as três colunas cabem (944 px livres para ~844 px mínimos).

## Voz (dois motores de STT)

Voz é uma etapa própria, sem servidor Python. Há dois motores de entrada (STT) escolhíveis em Ajustes → Voz (`VoiceSettings.engine`), com a mesma promessa de nunca enviar sozinho:

- **`navegador`** — reconhecedor do próprio WebView2/Chromium (Web Speech API). Nada é baixado, mas o áudio é processado pelo serviço de voz do fabricante.
- **`whisper`** — whisper.cpp local (backend Rust, `whisper.rs`): grava WAV 16 kHz no PC, detecta o fim da frase pelo silêncio e transcreve na máquina. Motor (~9 MB) e modelo (`base` ~141 MB / `small` ~465 MB) são baixados sob demanda em Ajustes, com progresso — o instalador continua ~2 MB. Medido no i7-4770 da máquina de referência: `base` ~3 s/frase, `small` ~13 s/frase.

**Entrada (STT)** — `src/lib/speech.ts`:

- Um único reconhecedor para o app inteiro (microfone é exclusivo): `startListening(options)` recebe `language`, `continuous`, `deviceId` e `onFinal(text)`; `stopListening()` fecha. Chat e Núcleo só podem ouvir um de cada vez.
- O estado (`starting`/`listening`/`error`/`idle`) e o texto parcial ficam num store externo (`useSpeechStatus`, `useSpeechInterim`) — os botões e o HUD assinam sem passar estado por props.
- Modo contínuo é reinício manual: o Chromium encerra o reconhecimento após silêncio (`onend`), então `onend` reabre depois de 250 ms enquanto o usuário quiser ouvir. `no-speech`/`aborted` são rotina e não viram erro; `not-allowed`, `audio-capture` e `network` desligam e mostram mensagem (sem laço de reinício). No modo de uma frase (`continuous: false`), o primeiro trecho finalizado encerra a sessão (`rec.stop()`), sem ficar ouvindo até parar na mão.
- **Microfone escolhido** (`src/lib/microphones.ts` + `speech.ts`): Ajustes lista os dispositivos via `enumerateDevices()` (nomes só aparecem após a permissão — há botão "Permitir e listar microfones"; o alias `communications` é descartado e o `default` vira "Padrão do sistema"). A escolha fica em `VoiceSettings.deviceId` (`""` = padrão). Com `deviceId` preenchido e suporte do motor, o STT abre a captura com `getUserMedia({ audio: { deviceId: { exact } } })` e entrega a `MediaStreamTrack` a `SpeechRecognition.start(track)` (Chrome/Edge 135+): reconhece exatamente o aparelho escolhido. A captura vive enquanto a sessão durar (reaproveitada nos reinícios do contínuo) e é fechada em `stopListening`/saída da tela. Sem suporte (WebView antigo), cai no microfone padrão do Windows — Ajustes avisa. `supportsTrackInput()` detecta pela versão no user agent (Chrome/Chromium ou Edge ≥ 135), pois o Blink expõe `start.length === 0` mesmo com o overload de track. Falhas do `getUserMedia` viram mensagem (`not-allowed`, microfone não encontrado, em uso) e encerram a escuta sem laço.
- **Teste de microfone** em Ajustes: abre o dispositivo escolhido e mostra uma barra de nível RMS ao vivo (`startLevelMeter`, `AnalyserNode`), sem `alert`; "Parar teste" ou sair da tela encerra as tracks. Serve para confirmar que o aparelho escolhido é o certo.
- **Nunca envia sozinho.** O trecho finalizado é anexado ao campo da mensagem (chat) ou da barra (Núcleo); enviar continua sendo Enter/botão. Não existe auto-envio por voz.
- O botão de microfone só aparece com a voz ligada em Ajustes (`VoiceSettings.enabled`, padrão desligado). Enquanto ouve: chat mostra a linha `ouvindo… <parcial>`, Núcleo mostra a parcial sob o orbe e o orbe vai para a fase `listening` (estado `listen` do renderer, já existente).
- Sair da tela fecha o microfone (cleanup no unmount).

**Saída (TTS)** — `speakText(text, lang)` em `src/lib/api.ts` usa `speechSynthesis`, escolhe voz pelo idioma pedido e cancela a fala anterior; `stopSpeaking()` interrompe. É o botão "Falar" do chat e o interruptor "Ler respostas em voz alta" em Ajustes (`VoiceSettings.speakReplies`).

**Configuração compartilhada** — `src/lib/settings.ts` é a fonte única de `voice` (enabled, language, continuous, speakReplies, permission, deviceId) e `providers`, persistida em `zahrel.settings.v2` no formato antigo (`voiceConfig`/`providerConfigs`) e observável com `useSyncExternalStore`. Antes cada tela guardava a sua cópia e só Ajustes lia o armazenamento — o idioma escolhido nunca chegava ao chat.

**Privacidade — o limite real**: na Web Speech API o áudio é processado pelo serviço de voz do fabricante do navegador (Microsoft/Google), não no PC. O app avisa isso explicitamente em Ajustes e mantém a voz desligada por padrão. O motor **`whisper`** resolve o limite sem pesar o instalador: o modelo é baixado uma vez, sob demanda, para a pasta de dados do app (`%APPDATA%\app.zahrel.desktop\whisper`) e a transcrição roda 100% na máquina.

## Nemotron via NVIDIA NIM (chave no cofre)

- **Modelos**: com a chave presente, o seletor ganha os cinco Nemotron verificados no catálogo da NIM (`nvidia/nemotron-3.5-super-vl-120b-a12b` — padrão —, `lightning-30b-a3b`, `nano-omni-30b-a3b-reasoning`, `ultra-550b-a55b`, `bolt-e4b`). Qualquer `model` começando com `nvidia/` (`nvidia.rs::is_nvidia_model`) roteia para a NIM; o resto vai ao Ollama. A NIM não expõe modelo de ASR no catálogo — por isso o STT local é whisper.cpp, não nuvem.
- **Chave**: `NVIDIA_API_KEY`/`ZAHREL_NVIDIA_API_KEY` (ambiente) continuam valendo e têm prioridade. Sem ambiente, Ajustes → "Salvar e conferir chave" grava a chave protegida com **DPAPI** do usuário atual (`secret.rs`, `CryptProtectData`/`CryptUnprotectData` via `crypt32`): o arquivo `nvidia_key.bin` nunca contém a chave em texto puro e só a mesma conta do Windows abre. A chave é conferida ao vivo (`GET /models`) antes de salvar e **nunca volta para a interface** — `app_status` só diz `nvidiaConfigured`/`nvidiaFromEnv`, e a chave vigente vive num `Mutex` no estado para trocar sem reabrir o app.

## Base de conhecimento (notas do usuário)

- **Onde**: arquivos `.md`/`.markdown`/`.txt` em `%APPDATA%\app.zahrel.desktop\conhecimento` (`ZAHREL_KNOWLEDGE_DIR` sobrescreve). A tela **Conhecimento** cria/importa/remove notas; título vira nome de arquivo seguro (`slug`), importação nunca sai da pasta nem sobrescreve (sufixo `-2`, `-3`…), teto de 200 mil caracteres por nota.
- **Como alimenta**: a cada `chat_stream`, o backend busca os trechos mais relevantes para a **última pergunta do usuário** e injeta só esses trechos (teto ~3.000 caracteres) no system prompt, depois das skills `always: true` — vale para Ollama e Nemotron, sem parâmetro novo na UI.
- **Busca**: lexical BM25 sem dependências (`knowledge.rs`): normaliza acento/caixa (inclui NFD), remove palavras vazias pt/en, quebra em blocos de ~1.100 caracteres e pontua com título pesado. Não é semântica: pergunta e nota precisam compartilhar termos. Em troca não há índice persistido — relê a pasta (até 200 notas/2 MB) a cada mensagem.

## Decisões e consequências

| Decisão | Ganho | Custo |
|---|---|---|
| Tauri em vez de Electron | instalador ~20x menor, Rust no núcleo | depende de WebView2 (padrão no Win 10/11) |
| CSS puro com tokens | zero dependência de UI, controle total | componentes base precisam ser escritos |
| Ollama como provedor principal | roda offline, sem chave | exige modelo baixado e RAM |
| JSON em localStorage (etapa 1) | zero migração, rápido de iterar | sem busca, limite de quota |
| Skills em Markdown | portável entre ferramentas | sem sandbox: skill é instrução, não código |
| Orbe em WebGL2 puro | identidade visual sem dependência e a ~0,5 ms/quadro | exige WebGL2 e render target float; há fallback em CSS |
| Paleta de comandos sem lib | zero dependência, controle de teclado e a11y | precisou ser escrita (lista, foco, filtro) |

## Riscos conhecidos

- **Toolchain GNU no Windows**: exige MinGW no PATH, `target-dir` fora de caminho com espaço e ícone em caminho ASCII. `scripts/_env.ps1` cobre os três; o toolchain MSVC não precisa de nenhum.
- **`crate-type = ["rlib"]`**: o template do Tauri traz `cdylib`/`staticlib` para build mobile. Em desktop o `cdylib` só atrapalha no GNU (`export ordinal too large`). Para Android/iOS, reative os dois e compile por MSVC.
- **Aviso `.rsrc merge failure: multiple non-default manifests`**: o `ld` do MinGW acusa dois manifestos no executável (um do `tauri-build`, outro do toolchain). O app abre normalmente; ficou registrado como aviso esperado no GNU. Se um dia aparecer problema de DPI ou de elevação no Windows, é o primeiro lugar a investigar.
- **Instalador com tela preta**: o frontend é embutido no `.exe` em tempo de compilação. Se o `beforeBuildCommand` for trocado por um no-op (`echo ...`) ou o `dist/` estiver vazio na hora do `cargo build`, o app instala e abre preto com `asset not found: index.html`. Sintoma: a janela abre, mas o UI Automation só mostra `Pane: tauri.localhost` e esse texto. `scripts/build.ps1` recusa o build se `dist/index.html` ou `dist/assets` estiverem vazios. Para diagnosticar um instalado, rode o `.exe` e leia a árvore de acessibilidade da janela (PowerShell + `UIAutomationClient`): se aparecer a interface, o frontend está embutido.
- **Modelo pequeno alucina**: a persona manda admitir incerteza, mas modelo 4B ainda inventa. Não use saída do ZAHREL como fonte única em decisão crítica.
- **WebView2 ausente** em Windows antigo: instalar o runtime.
- **Sem sandbox de skill**: skill é instrução em Markdown, não código executável. Se um dia houver execução de script de skill, precisa de permissão explícita e confirmação por passo.
