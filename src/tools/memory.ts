import type { SessionMemory } from "../memory/session-memory.js";
import { ForgetSchema, RecallSchema, RememberSchema } from "./schemas.js";
import { maskedErrorResult, textResult, type ToolResult } from "./types.js";

/** Shared with the hosted bootstrap so both paths validate identically. */
export const MemorySchemas = { RememberSchema, RecallSchema, ForgetSchema };

export function createMemoryHandlers({ sessionMemory }: { sessionMemory: SessionMemory }) {
  return {
    async remember(args: unknown): Promise<ToolResult> {
      const { text, topic, tags, session } = RememberSchema.parse(args);
      try {
        const note = sessionMemory.remember(text, {
          ...(topic !== undefined ? { topic } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(session !== undefined ? { session } : {}),
        });
        return textResult(`Remembered (id=${note.id}, topic=${note.topic}, session=${note.session}): ${note.text}`, {
          id: note.id,
          text: note.text,
          topic: note.topic,
          tags: note.tags,
          session: note.session,
          timestamp: note.timestamp,
        });
      } catch (error) {
        return maskedErrorResult("remember_failed", error, "remember");
      }
    },

    async recall(args: unknown): Promise<ToolResult> {
      const { query, topic, session, limit = 10 } = RecallSchema.parse(args ?? {});
      const filter = {
        ...(topic !== undefined ? { topic } : {}),
        ...(session !== undefined ? { session } : {}),
        limit,
      };
      const notes = query?.trim() ? sessionMemory.search(query, filter) : sessionMemory.list(filter);

      const stats = sessionMemory.getStats();
      const payload = {
        totalCount: stats.count,
        sessions: stats.sessions,
        notes: notes.map((note) => ({
          id: note.id,
          text: note.text,
          topic: note.topic,
          tags: note.tags,
          session: note.session,
          timestamp: note.timestamp,
        })),
      };
      if (notes.length === 0) {
        return textResult(
          `No memory notes matched. (${stats.count} notes stored across ${stats.sessions} sessions)`,
          payload,
        );
      }

      const lines = notes.map(
        (note, index) =>
          `${index + 1}. [${note.id}] (${note.topic}${note.tags.length ? `, ${note.tags.join(",")}` : ""}) ${note.text}`,
      );
      return textResult(`Session memory (${stats.count} notes total):\n\n${lines.join("\n")}`, payload);
    },

    async forget(args: unknown): Promise<ToolResult> {
      const { id } = ForgetSchema.parse(args);
      const deleted = sessionMemory.delete(id);
      return {
        content: [{ type: "text", text: deleted ? `Deleted note ${id}` : `No note found with id ${id}` }],
        structuredContent: { id, deleted },
        ...(deleted ? {} : { isError: true }),
      };
    },
  };
}
