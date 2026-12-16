import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChatMessage, Session } from "./types";

const STORAGE_KEY = "zahrel.sessions.v1";

function uid(): string {
  return crypto.randomUUID();
}

/**
 * O histórico vive no localStorage, que também é escrito por versões antigas
 * do app. Nada garante que o formato salvo seja válido: descartamos o que não
 * for mensagem de texto em vez de quebrar a renderização.
 */
function sanitize(value: unknown): Session[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const session = raw as Partial<Session>;
    if (typeof session.id !== "string") return [];

    const messages = Array.isArray(session.messages)
      ? session.messages.flatMap((message) => {
          if (!message || typeof message !== "object") return [];
          const { role, content } = message as Partial<ChatMessage>;
          if (role !== "user" && role !== "assistant" && role !== "system") return [];
          if (typeof content !== "string") return [];
          return [{ role, content }];
        })
      : [];

    return [
      {
        id: session.id,
        title: typeof session.title === "string" ? session.title : "Nova conversa",
        model: typeof session.model === "string" ? session.model : "",
        agentId: typeof session.agentId === "string" ? session.agentId : "zahrel",
        messages,
        createdAt: typeof session.createdAt === "number" ? session.createdAt : Date.now(),
        updatedAt: typeof session.updatedAt === "number" ? session.updatedAt : Date.now(),
      },
    ];
  });
}

function read(): Session[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return sanitize(JSON.parse(raw));
  } catch {
    return [];
  }
}

function write(sessions: Session[]): void {
  try {
    // O raciocínio dos modelos é longo e não precisa sobreviver ao reload.
    const lean = sessions.map((session) => ({
      ...session,
      messages: session.messages.map((message) => ({ role: message.role, content: message.content })),
    }));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(lean));
  } catch {
    // quota cheia: mantemos só em memória
  }
}

/** Título automático a partir da primeira mensagem do usuário */
export function titleFrom(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === "user")?.content ?? "Nova conversa";
  const clean = first.replace(/\s+/g, " ").trim();
  return clean.length > 52 ? `${clean.slice(0, 52)}…` : clean || "Nova conversa";
}

export function useSessions() {
  const [sessions, setSessions] = useState<Session[]>(() => read());
  const [activeId, setActiveId] = useState<string | null>(() => read()[0]?.id ?? null);

  useEffect(() => {
    write(sessions);
  }, [sessions]);

  const active = useMemo(
    () => sessions.find((s) => s.id === activeId) ?? null,
    [sessions, activeId],
  );

  const create = useCallback((model: string, agentId: string): Session => {
    const session: Session = {
      id: uid(),
      title: "Nova conversa",
      model,
      agentId,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setSessions((prev) => [session, ...prev]);
    setActiveId(session.id);
    return session;
  }, []);

  const update = useCallback((id: string, patch: Partial<Session>) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === id ? { ...s, ...patch, updatedAt: Date.now() } : s,
      ),
    );
  }, []);

  const remove = useCallback((id: string) => {
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      setActiveId((current) => (current === id ? next[0]?.id ?? null : current));
      return next;
    });
  }, []);

  const appendMessage = useCallback((id: string, message: ChatMessage) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === id
          ? {
              ...s,
              messages: [...s.messages, message],
              title: s.messages.length === 0 ? titleFrom([message]) : s.title,
              updatedAt: Date.now(),
            }
          : s,
      ),
    );
  }, []);

  const patchLast = useCallback((id: string, patch: (message: ChatMessage) => ChatMessage) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const messages = [...s.messages];
        const last = messages[messages.length - 1];
        if (!last) return s;
        messages[messages.length - 1] = patch(last);
        return { ...s, messages, updatedAt: Date.now() };
      }),
    );
  }, []);

  // NOVAS FUNCIONALIDADES

  /** Renomeia uma sessão (salva novo título no localStorage) */
  const renameSession = useCallback((id: string, newTitle: string) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === id ? { ...s, title: newTitle.trim() || "Nova conversa", updatedAt: Date.now() } : s,
      ),
    );
  }, []);

  /** Exporta uma sessão como string JSON (pode ser salvo como arquivo .zahrel) */
  const exportSession = useCallback((id: string): string => {
    const session = sessions.find((s) => s.id === id);
    if (!session) return "";
    const lean = session.messages.map((msg) => ({ role: msg.role, content: msg.content }));
    return JSON.stringify({
      id: session.id,
      title: session.title,
      model: session.model,
      agentId: session.agentId,
      messages: lean,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    });
  }, [sessions]);

  /** Importa uma sessão a partir de string JSON (cria nova sessão na lista) */
  const importSession = useCallback((data: string): { id: string; shouldFocus: boolean } => {
    try {
      const parsed = JSON.parse(data);
      if (!parsed.id || !parsed.title) return { id: "", shouldFocus: false };
      const newSession: Session = {
        id: parsed.id,
        title: parsed.title || "Conversa importada",
        model: parsed.model || "qwen3.5:9b",
        agentId: parsed.agentId || "zahrel",
        messages: parsed.messages || [],
        createdAt: parsed.createdAt ?? Date.now(),
        updatedAt: parsed.updatedAt ?? Date.now(),
      };
      setSessions((prev) => [newSession, ...prev]);
      setActiveId(parsed.id);
      return { id: parsed.id, shouldFocus: true };
    } catch {
      return { id: "", shouldFocus: false };
    }
  }, []);

  /** Busca mensagens por termo dentro de uma sessão */
  const searchMessages = useCallback((id: string, query: string): ChatMessage[] => {
    const session = sessions.find((s) => s.id === id);
    if (!session) return [];
    const lowerQuery = query.toLowerCase();
    return session.messages.filter((msg) =>
      msg.content?.toLowerCase().includes(lowerQuery) ||
      (msg.thinking?.toLowerCase().includes(lowerQuery) ?? false)
    );
  }, [sessions]);

  return { sessions, active, activeId, setActiveId, create, update, remove, appendMessage, patchLast, renameSession, exportSession, importSession, searchMessages };
}