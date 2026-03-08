import type { SessionRecord } from "./types";

export class InMemorySessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  create(session: SessionRecord): string {
    const id = crypto.randomUUID();
    this.sessions.set(id, session);
    return id;
  }

  get(id: string): SessionRecord | undefined {
    return this.sessions.get(id);
  }

  set(id: string, session: SessionRecord): void {
    this.sessions.set(id, session);
  }
}
