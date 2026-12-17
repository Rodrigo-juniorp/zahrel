import { useEffect, useRef, useState } from "react";
import {
  addKnowledgeNote,
  deleteKnowledgeNote,
  importKnowledgeNote,
  isTauri,
  listKnowledgeNotes,
  openKnowledgeFolder,
} from "../../lib/api";
import type { KnowledgeNote } from "../../lib/types";

/**
 * Base de conhecimento do usuário: notas que alimentam todos os modelos.
 *
 * Cada nota vira um arquivo na pasta de conhecimento do app. A cada conversa
 * o backend busca os trechos mais relevantes para a pergunta (BM25) e injeta
 * só esses trechos no prompt — vale para Ollama local e Nemotron na nuvem.
 */
export function KnowledgeView({ root }: { root?: string }) {
  const [notes, setNotes] = useState<KnowledgeNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [titulo, setTitulo] = useState("");
  const [conteudo, setConteudo] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function refresh(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      setNotes(await listKnowledgeNotes());
    } catch (err) {
      setError((err as Error).message ?? String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function salvar(): Promise<void> {
    if (busy || !titulo.trim() || !conteudo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await addKnowledgeNote(titulo, conteudo);
      setTitulo("");
      setConteudo("");
      await refresh();
    } catch (err) {
      setError((err as Error).message ?? String(err));
    } finally {
      setBusy(false);
    }
  }

  async function importar(file: File): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const texto = await file.text();
      await importKnowledgeNote(file.name, texto);
      await refresh();
    } catch (err) {
      setError((err as Error).message ?? String(err));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function remover(arquivo: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteKnowledgeNote(arquivo);
      await refresh();
    } catch (err) {
      setError((err as Error).message ?? String(err));
    } finally {
      setBusy(false);
    }
  }

  async function abrirPasta(): Promise<void> {
    try {
      await openKnowledgeFolder();
    } catch (err) {
      setError((err as Error).message ?? String(err));
    }
  }

  return (
    <div className="page">
      <div className="page-inner">
        <div>
          <h2 className="page-title">Conhecimento</h2>
          <p className="page-subtitle">
            Suas notas alimentam todos os modelos (locais e Nemotron). A cada pergunta, o ZAHREL busca os trechos
            mais relevantes e os coloca no contexto — sem termo em comum, nada entra.
          </p>

          <section className="card">
            <h3>Nova nota</h3>
            <div className="field">
              <label htmlFor="nota-titulo">Título</label>
              <input
                id="nota-titulo"
                value={titulo}
                onChange={(e) => setTitulo(e.target.value)}
                placeholder="Ex.: Build do ferreiro lendário"
                maxLength={120}
              />
            </div>
            <div className="field">
              <label htmlFor="nota-conteudo">Conteúdo</label>
              <textarea
                id="nota-conteudo"
                rows={6}
                value={conteudo}
                onChange={(e) => setConteudo(e.target.value)}
                placeholder="Escreva fatos, regras, anotações… Markdown funciona."
              />
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void salvar()}
                disabled={!isTauri || busy || !titulo.trim() || !conteudo.trim()}
              >
                {busy ? "Salvando…" : "Salvar nota"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => fileRef.current?.click()}
                disabled={!isTauri || busy}
              >
                Importar .md / .txt
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                className="sr-only"
                aria-label="Importar arquivo de texto"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void importar(file);
                }}
              />
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void abrirPasta()} disabled={!isTauri}>
                Abrir pasta das notas
              </button>
            </div>
            {root && (
              <small>
                Pasta: <span className="mono">{root}</span> — pode colocar arquivos .md/.txt direto lá; eles são lidos
                a cada conversa.
              </small>
            )}
            {error && (
              <p className="mono" style={{ fontSize: "0.8125rem", marginTop: 8, color: "var(--danger)" }} role="alert">
                {error}
              </p>
            )}
          </section>

          <section className="card">
            <h3>Notas ({notes.length})</h3>
            {loading ? (
              <p>Carregando…</p>
            ) : notes.length === 0 ? (
              <p>
                Nenhuma nota ainda. Escreva a primeira acima ou importe um .md/.txt — a partir daí o ZAHREL passa a
                responder usando as suas notas como referência.
              </p>
            ) : (
              <div className="grid-cards">
                {notes.map((n) => (
                  <div key={n.arquivo} className="card">
                    <h3 style={{ fontSize: "0.9375rem" }}>{n.titulo}</h3>
                    <p>{n.previa || "—"}</p>
                    <p className="card-meta mono">
                      {n.arquivo} · {n.caracteres.toLocaleString("pt-BR")} caracteres
                    </p>
                    <div>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => void remover(n.arquivo)}
                        disabled={busy}
                        aria-label={`Remover nota ${n.titulo}`}
                      >
                        remover
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
