# Roadmap — ZAHREL

Cada etapa termina com algo usável, não com metade de duas coisas.

## Etapa 1 — Base conversável (atual)

- [x] Casca Tauri 2 + Vite + React + TS
- [x] Design system amarelo/preto com tokens
- [x] Streaming de token via Ollama
- [x] Raciocínio (`thinking`) separado da resposta
- [x] Seleção de modelo e agente
- [x] Modo Caminho opcional
- [x] Leitor de `SKILL.md`
- [x] Histórico local em localStorage
- [x] Validar build com toolchain GNU (`cargo build` + janela abrindo)
- [x] Ícone e instalador
- [x] Orbe neural em WebGL2 reagindo ao estado do chat
- [x] Paleta de comandos (Ctrl+K)
- [x] Tela Núcleo (HUD): anéis orbitais, splash de abertura, painéis recolhíveis
- [x] Chave NVIDIA no cofre DPAPI do app + 5 modelos Nemotron no seletor (Ajustes → Reforço em nuvem)
- [x] Base de conhecimento local (tela Conhecimento, busca BM25 injetada no prompt de todos os modelos)
- [x] STT 100% local com whisper.cpp (motor/modelo baixados sob demanda em Ajustes → Voz)

## Etapa 2 — Agentes editáveis

- [ ] `agents/*.toml` com nome, prompt, modelo padrão, skills permitidas
- [ ] Tela de criação e edição de agente
- [ ] Ferramentas: ler arquivo, escrever arquivo, shell com confirmação
- [ ] Loop ReAct com limite de passos e botão de parar

## Etapa 3 — Repositório de skills

- [ ] Instalar skill por URL git (clone raso em `skills/`)
- [ ] Busca e categorias
- [ ] Ativar/desativar skill por agente
- [ ] Hash sha256 para detectar alteração
- [ ] Importar as skills do `emilkowalski/skills` como pacote

## Etapa 4 — Persistência de verdade

- [ ] SQLite (rusqlite bundled): sessões, mensagens, agentes, skills
- [ ] Busca full-text no histórico
- [ ] Exportar conversa em Markdown
- [ ] Migração do localStorage existente

## Etapa 5 — Alcance

- [ ] Provedores opcionais: OpenAI-compatível, OpenRouter
- [x] Chave no cofre do SO — DPAPI para a chave NVIDIA (`secret.rs`); demais provedores ainda não
- [ ] Embeddings locais para memória
- [ ] Roteador de modelo por tarefa (código, raciocínio, resumo)

## Etapa 6 — Acabamento

- [ ] Atalhos globais
- [ ] Tema claro
- [ ] Acessibilidade: foco, contraste, leitor de tela
- [ ] Assinatura do instalador
- [ ] Documentação de uso

## Fora de escopo por enquanto

- Multiusuário e sincronização em nuvem
- Marketplace público com pagamento
- Execução de skill como código arbitrário
