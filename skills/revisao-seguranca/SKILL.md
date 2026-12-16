---
name: revisao-seguranca
description: Revisa código com foco em entrada não confiável, segredos, permissões e falhas silenciosas antes de qualquer merge.
---

# Revisão de segurança

Quando o usuário pedir revisão de código com foco em segurança, siga esta ordem.

## 1. Superfície de entrada

- Liste toda entrada externa: HTTP, IPC, arquivo, variável de ambiente, argumento de shell.
- Para cada uma: quem valida? Onde? O que acontece se vier vazia, gigante, binária ou com caminho `../`?

## 2. Segredos

- Procure chave, token, senha ou connection string no repositório, em log e em mensagem de erro.
- Confirme se o valor sai da máquina em telemetria, URL ou query string.

## 3. Autorização

- A checagem de permissão acontece no servidor ou no cliente?
- Existe caminho alternativo que pule a checagem (endpoint antigo, flag de debug, import direto)?

## 4. Falha segura

- Erro de rede, banco ou parsing: o sistema nega ou libera?
- Recurso fica em estado meio-escrito?

## Relatório

Para cada achado: arquivo e linha, o risco em uma frase, a correção concreta. Sem achado, diga "sem achado nesta dimensão" — não invente problema.
