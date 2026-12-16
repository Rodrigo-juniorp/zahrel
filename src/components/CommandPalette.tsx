import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

export interface Command {
  id: string;
  label: string;
  group: string;
  hint?: string;
  /** termos extras para busca (ex.: "modelo", "limpar") */
  keywords?: string;
  run: () => void;
}

/** Compara sem acento e sem caixa: "ajustes" acha "Ajustes", "caminho" acha "Modo Caminho". */
function normalizar(texto: string): string {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function filtrar(commands: Command[], query: string): Command[] {
  const termo = normalizar(query.trim());
  if (!termo) return commands;
  const palavras = termo.split(/\s+/);
  return commands.filter((c) => {
    const alvo = normalizar(`${c.label} ${c.group} ${c.keywords ?? ""}`);
    return palavras.every((p) => alvo.includes(p));
  });
}

/**
 * Paleta de comandos (Ctrl+K).
 *
 * Sem dependência de UI: um campo, uma lista agrupada e navegação por teclado.
 * As ações vêm do App, então a paleta não conhece sessão, modelo nem agente.
 */
export function CommandPalette({
  open,
  commands,
  onClose,
}: {
  open: boolean;
  commands: Command[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => filtrar(commands, query), [commands, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    const anterior = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      anterior?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${index}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!open) return null;

  function executar(command: Command | undefined) {
    if (!command) return;
    onClose();
    command.run();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const total = results.length;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (total) setIndex((i) => (i + 1) % total);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (total) setIndex((i) => (i - 1 + total) % total);
    } else if (event.key === "Home") {
      event.preventDefault();
      setIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setIndex(Math.max(0, total - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      executar(results[index]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  // agrupa preservando a ordem de chegada das ações
  const grupos: { nome: string; itens: Command[] }[] = [];
  for (const command of results) {
    const grupo = grupos.find((g) => g.nome === command.group);
    if (grupo) grupo.itens.push(command);
    else grupos.push({ nome: command.group, itens: [command] });
  }

  let cursor = -1;

  return (
    <div className="cmdk-overlay" onMouseDown={onClose} role="presentation">
      <div
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label="Paleta de comandos"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <input
          ref={inputRef}
          className="cmdk-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar comando, modelo, agente…"
          aria-label="Buscar comando"
          aria-controls="cmdk-lista"
          aria-activedescendant={results[index] ? `cmdk-${results[index].id}` : undefined}
          autoComplete="off"
          spellCheck={false}
        />

        <div className="cmdk-list" id="cmdk-lista" role="listbox" ref={listRef}>
          {results.length === 0 && <div className="cmdk-empty">Nada encontrado para “{query}”.</div>}

          {grupos.map((grupo) => (
            <div key={grupo.nome} role="group" aria-label={grupo.nome}>
              <div className="cmdk-group">{grupo.nome}</div>
              {grupo.itens.map((command) => {
                cursor += 1;
                const posicao = cursor;
                return (
                  <button
                    key={command.id}
                    id={`cmdk-${command.id}`}
                    data-idx={posicao}
                    type="button"
                    role="option"
                    aria-selected={posicao === index}
                    className="cmdk-item"
                    onMouseMove={() => setIndex(posicao)}
                    onClick={() => executar(command)}
                    tabIndex={-1}
                  >
                    <span>{command.label}</span>
                    {command.hint && <kbd>{command.hint}</kbd>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="cmdk-foot">
          <span>↑ ↓ navegar</span>
          <span>Enter executar</span>
          <span>Esc fechar</span>
        </div>
      </div>
    </div>
  );
}
