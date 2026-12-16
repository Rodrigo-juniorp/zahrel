---
name: explicar-codigo
description: Explica um trecho de código em camadas — o que faz, por que está assim, o que quebra se mudar — sem reescrever por conta própria.
---

# Explicar código

## Ordem da explicação

1. **Uma frase**: o que este trecho resolve.
2. **Fluxo**: entrada → transformação → saída, na ordem em que executa.
3. **Decisões**: por que está escrito assim e não do jeito óbvio.
4. **Riscos**: o que quebra se alguém mudar uma linha, um tipo ou a ordem.

## Regras

- Cite linha ou nome de função. Explicação sem âncora no código não ajuda.
- Não reescreva o trecho a menos que o usuário peça.
- Se o código estiver errado, diga o erro antes de explicar a intenção.
- Termo técnico no original (mutex, borrow, backpressure), explicação em português.
