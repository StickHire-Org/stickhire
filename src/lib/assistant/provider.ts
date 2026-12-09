import type { Language } from "@/db/schema";

/**
 * The in-sandbox AI assistant. The provider is not chosen yet: the
 * architecture document leaves "[provider and model]" open, and the choice
 * needs a hosting region, a no-training-on-prompts commitment and a
 * transfer mechanism recorded first. Until then only the placeholder below
 * exists. A real provider implements the same interface.
 */
export interface AssistantTurn {
  sender: "candidate" | "assistant";
  content: string;
}

export interface AssistantContext {
  language: Language;
  instructions: string;
}

export interface AssistantProvider {
  name: string;
  reply(history: AssistantTurn[], context: AssistantContext): Promise<string>;
}

const EXAMPLE: Record<Language, string> = {
  python: "def example(value):\n    # Placeholder suggestion: check this before using it.\n    return value\n",
  javascript: "function example(value) {\n  // Placeholder suggestion: check this before using it.\n  return value;\n}\n",
};

/** Canned replies, clearly labelled, so the workspace and its capture can be built and tested. */
export const placeholderAssistant: AssistantProvider = {
  name: "placeholder",
  async reply(_history, context) {
    return [
      "[Placeholder assistant] No AI provider is connected in this prototype, so this is a fixed reply, not an answer to your question.",
      "",
      "Here is an example suggestion you can insert into your solution:",
      "",
      "```" + context.language,
      EXAMPLE[context.language].trimEnd(),
      "```",
    ].join("\n");
  },
};

export function assistantProvider(): AssistantProvider {
  return placeholderAssistant;
}
