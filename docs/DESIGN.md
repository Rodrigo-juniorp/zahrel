# Design — ZAHREL

## Paleta

| Token | Valor | Uso |
|---|---|---|
| `--amber` | `#ffc21a` | ação primária, foco, destaque de marca |
| `--amber-strong` | `#ffb300` | fim do gradiente do botão primário |
| `--bg` | `#08080a` | fundo do app |
| `--surface` | `#121215` | cards, composer |
| `--surface-2` | `#17171b` | controles, hover |
| `--border` | `#26262c` | divisórias de 1px |
| `--text` | `#f4f2ec` | texto principal (branco levemente quente) |
| `--text-dim` | `#8b887f` | texto secundário |

Regra: amarelo é acento, não fundo de área grande. Área grande amarela cansa em tela escura. Quando precisa de destaque de área, use `rgba(255,194,26,0.08)`.

Contraste: `--text` sobre `--bg` passa AA com folga. `--text-dim` só em texto auxiliar, nunca em corpo de leitura longa.

## Tipografia

- Títulos e marca: `--font-serif` (Iowan/Palatino/Georgia) — peso 600, `letter-spacing: -0.01em`.
- Corpo e controles: `--font-sans` (Inter/Segoe UI).
- Código: `--font-mono` (Cascadia/JetBrains).
- Escala: 12 / 13 / 15 / 17 / 22 / 28 px. Corpo em 15px, `line-height: 1.55`.

## Espaçamento e forma

Grade de 4px. Raios: 8 (controle), 12 (card), 16 (composer), pill para tags. Sombra só em dois níveis: `--shadow-1` para elevação discreta, `--shadow-2` para o composer.

## Movimento

Regras herdadas da prática de Emil Kowalski:

1. **Entrada com `ease-out`**, saída mais rápida que a entrada.
2. Animar **opacity e transform** apenas. Nunca `height`, `top` ou `width` em loop.
3. Duração: 120ms para feedback de hover/press, 180ms para mudança de estado, 280ms para entrada de mensagem.
4. `scale(0.98)` no `:active` de botão — o suficiente para sentir, não para balançar.
5. Nada anima em ação de teclado repetida (scroll, setas) nem em dado que atualiza sozinho.
6. `prefers-reduced-motion` zera as durações nos tokens — um lugar só, o resto obedece.

## Componentes base

- **Botão**: 34px de altura, raio 8, borda 1px. Primário é gradiente amarelo com texto `#14100a`. Fantasma sem borda, só hover.
- **Composer**: borda que acende em amarelo no `:focus-within`; `textarea` auto-cresce até 220px.
- **Mensagem**: usuário à direita em bloco amarelo translúcido; assistente à esquerda sem bolha, texto direto — bolha em texto longo atrapalha a leitura.
- **Tag**: 11px, pill, borda 1px, fundo quase invisível; variante âmbar para estado ativo.

## Estados que não podem faltar

`hover`, `active`, `focus-visible` (anel amarelo de 2px), `disabled` (opacidade 0.45), `loading` e `error`. Botão sem `:active` parece travado; campo sem `:focus-visible` quebra teclado.

## O que evitar

- Gradiente colorido em texto.
- Sombra difusa pesada como decoração.
- Mais de um acento por tela.
- Animação em cada elemento que aparece — movimento perde sentido quando tudo se move.
