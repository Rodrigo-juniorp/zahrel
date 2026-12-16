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
      prev.map((s) => (s.id === id ? { ...s, ...patch, updatedAt: Date.now() } : s)),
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

  return { sessions, active, activeId, setActiveId, create, update, remove, appendMessage, patchLast };
}
