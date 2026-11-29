import assert from "node:assert/strict";
import test from "node:test";
import { PlatoAIService, renderPromptTemplate, resolveActivePrompts } from "../src/aiService.ts";
import { extractNoteContext, findSelectionOffsetsInMarkdown } from "../src/context.ts";
import { computePillPosition } from "../src/floatingPill.ts";
import { importFromPlatoReaderDesktop } from "../src/platoConfigImporter.ts";
import { createDefaultSettings } from "../src/types.ts";

test("extractNoteContext returns full note and heading breadcrumb for short notes", () => {
  const note = [
    "# Republic Book I",
    "## Thrasymachus on Justice",
    "Justice is nothing other than the advantage of the stronger.",
    "Socrates questions whether rulers can err about their own advantage.",
  ].join("\n\n");

  const selection = "advantage of the stronger";
  const start = note.indexOf(selection);
  const res = extractNoteContext({
    noteTitle: "Plato Summary",
    noteText: note,
    selection,
    startOffset: start,
    endOffset: start + selection.length,
    startLine: 5,
    endLine: 5,
  });

  assert.equal(res.noteTitle, "Plato Summary");
  assert.equal(res.sectionDisplay, "Thrasymachus on Justice · Line 5");
  assert.ok(res.contextText.includes("Note: Plato Summary"));
  assert.ok(res.contextText.includes("Justice is nothing other than the advantage of the stronger."));
});

test("extractNoteContext slices long notes around selection and preserves heading breadcrumb", () => {
  const intro = "# Plato\n\n## Book IV\n\n" + "Intro paragraph. ".repeat(120) + "\n\n";
  const target = "The tripartite soul consists of reason, spirit, and appetite.\n\n";
  const outro = "Closing notes. ".repeat(120);
  const note = intro + target + outro;

  const start = note.indexOf("tripartite soul");
  const res = extractNoteContext({
    noteTitle: "Republic Notes",
    noteText: note,
    selection: "tripartite soul",
    startOffset: start,
    endOffset: start + "tripartite soul".length,
    maxContextChars: 800,
  });

  assert.ok(res.contextText.includes("Section: Plato > Book IV"));
  assert.ok(res.contextText.includes("tripartite soul"));
  assert.ok(res.contextText.length < 1100);
});

test("findSelectionOffsetsInMarkdown matches rendered text across markdown formatting", () => {
  const md = "In Aristotle's **Nicomachean Ethics**, *eudaimonia* means flourishing.";
  const found = findSelectionOffsetsInMarkdown(
    md,
    "Nicomachean Ethics, eudaimonia means flourishing",
  );
  assert.ok(found !== null);
  assert.ok(md.slice(found.start, found.end).includes("Nicomachean Ethics"));
});

test("resolveActivePrompts uses Short & Clear default and Simpler override", () => {
  const settings = createDefaultSettings();
  const normal = resolveActivePrompts(settings, false);
  assert.ok(normal.systemPrompt.includes("concise, insightful reading companion"));

  const simpler = resolveActivePrompts(settings, true);
  assert.ok(simpler.systemPrompt.includes("simple, everyday English"));

  const rendered = renderPromptTemplate(normal.template, {
    selection: "dikaiosyne",
    pageContext: "Surrounding paragraph",
  });
  assert.ok(rendered.includes('"""Surrounding paragraph"""'));
  assert.ok(rendered.includes('"""dikaiosyne"""'));
});

test("PlatoAIService explain calls primary provider and falls back on failure", async () => {
  const settings = createDefaultSettings();
  settings.selectedProvider = "groq";
  settings.apiKeys.groq = "groq-test-key";
  settings.fallbackProvider = "openrouter";
  settings.fallbackModel = "deepseek/deepseek-r1-0528";
  settings.apiKeys.openrouter = "or-test-key";

  const calls: string[] = [];
  const service = new PlatoAIService(async (req) => {
    calls.push(req.url);
    if (req.url.includes("api.groq.com")) {
      return {
        status: 429,
        json: { error: { message: "Rate limit" } },
        text: "Rate limit",
      };
    }
    return {
      status: 200,
      json: {
        choices: [{ message: { content: "Plain explanation from fallback." } }],
      },
      text: "",
    };
  });

  const result = await service.explain({
    selection: "kallipolis",
    pageContext: "Plato describes the kallipolis in Book V.",
    settings,
  });

  assert.equal(calls[0], "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(calls[1], "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(result.text, "Plain explanation from fallback.");
  assert.equal(result.fallbackUsed, "OpenRouter (Claude, DeepSeek, etc.) (deepseek/deepseek-r1-0528)");
  assert.ok(result.modelDisplay.includes("[Fallback]"));
});

test("PlatoAIService supports Gemini request and doubt follow-up", async () => {
  const settings = createDefaultSettings();
  settings.selectedProvider = "gemini";
  settings.fallbackProvider = null;
  settings.apiKeys.gemini = "gem-test-key";

  let lastBody = "";
  const service = new PlatoAIService(async (req) => {
    lastBody = req.body ?? "";
    return {
      status: 200,
      json: {
        candidates: [{ content: { parts: [{ text: "Thrasymachus argues power defines right." }] } }],
      },
      text: "",
    };
  });

  const doubtRes = await service.answerDoubt({
    selection: "advantage of the stronger",
    pageContext: "Book I debate",
    previousExplanation: "Initial summary",
    doubtHistory: [{ question: "Who says this?", answer: "Thrasymachus." }],
    doubt: "Why does Socrates reject it?",
    settings,
  });

  assert.equal(doubtRes.text, "Thrasymachus argues power defines right.");
  assert.ok(lastBody.includes("Earlier Follow-Up Discussion"));
  assert.ok(lastBody.includes("Why does Socrates reject it?"));
});

test("importFromPlatoReaderDesktop imports configured settings on host", () => {
  const settings = createDefaultSettings();
  const summary = importFromPlatoReaderDesktop(settings);
  if (summary) {
    assert.ok(summary.importedKeys.length > 0);
  }
});

test("computePillPosition places pill above on desktop and below on iPad/touch", () => {
  const rect = { left: 200, right: 320, top: 180, bottom: 204 };
  const desktop = computePillPosition({
    rect,
    viewportWidth: 1024,
    viewportHeight: 768,
    pillWidth: 86,
    pillHeight: 28,
    preferBelow: false,
  });
  assert.ok(desktop.y < rect.top);

  const ipad = computePillPosition({
    rect,
    viewportWidth: 1024,
    viewportHeight: 768,
    pillWidth: 96,
    pillHeight: 34,
    preferBelow: true,
  });
  assert.ok(ipad.y > rect.bottom);
});
