import assert from "node:assert/strict";
import test from "node:test";
import {
  PlatoAIService,
  buildCustomActionPrompts,
  buildMultipartAudioBody,
  renderPromptTemplate,
  resolveActivePrompts,
} from "../src/aiService.ts";
import {
  extractNoteContext,
  findSelectionOffsetsInMarkdown,
  insertCollapsedCalloutBelowSelection,
} from "../src/context.ts";
import { extractJsonArray } from "../src/visualConceptExtractor.ts";
import {
  DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
} from "../src/visualTypes.ts";
import {
  hasAdjacentImageOrGallery,
  insertVisualsIntoMarkdown,
  matchNoteHeadingForSection,
  mergeSlideIntoAdjacentImageOrGallery,
} from "../src/visualInserter.ts";
import {
  buildCarouselSectionQuery,
  buildNoteChunkMessage,
  buildNoteImagesAiPrompt,
  cleanExtractedAiModeText,
  cleanSelectionQuery,
  extractDroppedImageCandidates,
  extractHdImageFromHtml,
  extractInstagramEmbedUrl,
  extractOriginalUrlFromGoogleScripts,
  hasRegisteredWebViewer,
  isCroppedOrThumbUrl,
  parseSvgNaturalSize,
  splitNoteIntoPromptParts,
  toggleQueryFragment,
} from "../src/visualQueryHelpers.ts";
import { computePillPosition } from "../src/floatingPill.ts";
import { importFromPlatoReaderDesktop } from "../src/platoConfigImporter.ts";
import {
  checkContentIntegrity,
  containsNotebookLmLatex,
  extractSectionForSelection,
  insertMermaidAfterSelection,
  insertMermaidAtTopOfNote,
  maskPreservedBlocks,
  normalizeNotebookLmLatex,
  restorePreservedBlocks,
  sanitizeMermaidDiagram,
  splitNoteIntoFormatChunks,
  unwrapFormattedMarkdown,
} from "../src/noteStudioHelpers.ts";
import { ANSHUL_MODEL_CHAIN, DEFAULT_SELECTION_PILL_ITEMS, applyAnshulConfig, createDefaultSettings } from "../src/types.ts";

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
  settings.modelChain = [];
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
  assert.equal(result.fallbackUsed, "OpenRouter (deepseek/deepseek-r1-0528)");
  assert.ok(result.modelDisplay.includes("[Fallback]"));
});

test("PlatoAIService follows multi-step modelChain hierarchy in exact order", async () => {
  const settings = createDefaultSettings();
  settings.apiKeys.groq = "g-key";
  settings.apiKeys.gemini = "gem-key";
  settings.apiKeys.openrouter = "or-key";
  settings.modelChain = [
    { provider: "groq", model: "openai/gpt-oss-120b" },
    { provider: "gemini", model: "gemini-2.5-flash" },
    { provider: "openrouter", model: "deepseek/deepseek-r1-0528" },
  ];

  const calls: string[] = [];
  const service = new PlatoAIService(async (req) => {
    calls.push(req.url);
    if (req.url.includes("groq.com") || req.url.includes("generativelanguage")) {
      return { status: 500, json: { error: { message: "Down" } }, text: "Down" };
    }
    return {
      status: 200,
      json: { choices: [{ message: { content: "Answered by #3 in hierarchy." } }] },
      text: "",
    };
  });

  const res = await service.chatInSidebar({
    message: "Summarize the argument",
    noteTitle: "Plato",
    noteContext: "Note: Plato\n\nSocrates argues justice is harmony.",
    recentEntries: [],
    settings,
  });

  assert.equal(calls.length, 3);
  assert.ok(calls[0].includes("groq.com"));
  assert.ok(calls[1].includes("generativelanguage"));
  assert.ok(calls[2].includes("openrouter.ai"));
  assert.equal(res.text, "Answered by #3 in hierarchy.");
});

test("PlatoAIService supports Gemini request and doubt follow-up", async () => {
  const settings = createDefaultSettings();
  settings.modelChain = [{ provider: "gemini", model: "gemini-2.5-flash" }];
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

test("computePillPosition clears iPad native edit menu and avoids open popover", () => {
  const rect = { left: 100, right: 200, top: 330, bottom: 355 };
  const desktop = computePillPosition({
    rect,
    viewportWidth: 1024,
    viewportHeight: 768,
    pillWidth: 86,
    pillHeight: 28,
    preferClearOfNativeMenu: false,
  });
  assert.ok(desktop.y < rect.top);

  const ipad = computePillPosition({
    rect,
    viewportWidth: 768,
    viewportHeight: 1024,
    pillWidth: 96,
    pillHeight: 34,
    preferClearOfNativeMenu: true,
  });
  // Must leave at least 60px clearance below rect.bottom so Apple's ~52px bar fits without overlap
  assert.ok(ipad.y >= rect.bottom + 60);

  // If popover occupies space below, flip cleanly above with 60px clearance
  const ipadAvoidPopover = computePillPosition({
    rect,
    viewportWidth: 768,
    viewportHeight: 1024,
    pillWidth: 96,
    pillHeight: 34,
    preferClearOfNativeMenu: true,
    avoidRect: { left: 40, right: 400, top: 390, bottom: 720 },
  });
  assert.ok(ipadAvoidPopover.y + 34 <= rect.top - 60);
});

test("PlatoAIService chatInSidebar includes focusedSelection along with noteContext", async () => {
  const settings = createDefaultSettings();
  settings.modelChain = [{ provider: "groq", model: "openai/gpt-oss-120b" }];
  settings.apiKeys.groq = "g-key";

  let sentBody = "";
  const service = new PlatoAIService(async (req) => {
    sentBody = req.body ?? "";
    return {
      status: 200,
      json: { choices: [{ message: { content: "Reification means treating social constructs as natural." } }] },
      text: "",
    };
  });

  const res = await service.chatInSidebar({
    message: "Why does Cox use this word?",
    noteTitle: "QA Critical Theory",
    noteContext: "Problem-solving theory reifies existing structures.",
    focusedSelection: "reifies",
    recentEntries: [],
    settings,
  });

  assert.ok(sentBody.includes("Focused / Selected Line in Note"));
  assert.ok(sentBody.includes("reifies"));
  assert.ok(sentBody.includes("Problem-solving theory reifies existing structures."));
  assert.ok(res.text.includes("Reification"));
});

test("visual integration helpers clean AI Mode text, toggle tags, and place callouts/images safely", () => {
  const cleaned = cleanExtractedAiModeText(
    "Open sidebarNew threadAI Mode reply for UT Model: [Highlight start] ## Two Tiers\n**Delhi** has a legislature. [Highlight end]\nAI can make mistakes, so double-check responses",
    "UT Model",
  );
  assert.equal(cleaned, "## Two Tiers\n**Delhi** has a legislature.");

  const first = toggleQueryFragment("Basic Structure Doctrine", "diagram");
  assert.equal(first.next, "Basic Structure Doctrine diagram");
  const second = toggleQueryFragment(first.next, "diagram");
  assert.equal(second.next, "Basic Structure Doctrine");

  // Heading match accuracy & exclusion across sections
  const multiHeadingNote = [
    "### 1. The Starting Point",
    "Intro line.",
    "",
    "#### Step 1: Sense Experience",
    "Impressions and ideas.",
    "",
    "#### Step 2: Cause and Effect",
    "Problem of induction.",
  ].join("\n");
  const used = new Set<string>();
  const humeMatch1 = matchNoteHeadingForSection(
    "Step 1: Impressions & Ideas",
    "Sense experience",
    multiHeadingNote,
    used,
  );
  assert.equal(humeMatch1.anchorHeading, "Step 1: Sense Experience");
  if (humeMatch1.anchorHeading) used.add(humeMatch1.anchorHeading);
  const humeMatch2 = matchNoteHeadingForSection(
    "Step 2: Cause and Effect",
    "Induction",
    multiHeadingNote,
    used,
  );
  assert.equal(humeMatch2.anchorHeading, "Step 2: Cause and Effect");

  assert.equal(cleanSelectionQuery("## ==**Justice**== as fairness", "diagram"), "Justice as fairness diagram");
  assert.deepEqual(extractJsonArray("```json\n[{\"concept\":\"Polis\"}]\n```"), [{ concept: "Polis" }]);

  const wholeNotePrompt = buildNoteImagesAiPrompt(
    "Unit 3 Federalism",
    "---\ntags: upsc\n---\n\n### Asymmetry\nIndia has 8 UTs.\n```visual-gallery\n{\"slides\":[]}\n```\n![old](https://x/y.png)",
  );
  assert.ok(wholeNotePrompt.includes("Note: Unit 3 Federalism"));
  assert.ok(wholeNotePrompt.includes("### Asymmetry"));
  assert.equal(wholeNotePrompt.includes("visual-gallery"), false);
  assert.equal(wholeNotePrompt.includes("https://x/y.png"), false);

  const customNotePrompt = buildNoteImagesAiPrompt(
    "Unit 3 Federalism",
    "### Asymmetry\nIndia has 8 UTs.",
    9500,
    "Find strictly UPSC PYQ mindmaps and clean timeline charts:",
  );
  assert.ok(customNotePrompt.startsWith("Find strictly UPSC PYQ mindmaps and clean timeline charts:"));
  const fallbackNotePrompt = buildNoteImagesAiPrompt("Unit 3 Federalism", "### Asymmetry\nIndia has 8 UTs.", 9500, "   ");
  assert.ok(fallbackNotePrompt.startsWith("Find the best educational images"));

  const generateDefaultPrompt = buildNoteImagesAiPrompt(
    "Unit 3 Federalism",
    "### Section 1: Centre-State\nDetails.\n### Section 2: Fiscal\nGST details.",
    9500,
    "   ",
    DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  );
  assert.ok(generateDefaultPrompt.startsWith("Act as a subject specialist."));
  assert.ok(generateDefaultPrompt.includes("Ignore Markdown headings"));
  assert.ok(generateDefaultPrompt.includes("Visual 1 ONLY"));
  assert.ok(generateDefaultPrompt.includes("replicate in an exam"));
  assert.ok(generateDefaultPrompt.includes("'next'"));
  assert.ok(generateDefaultPrompt.includes("Note: Unit 3 Federalism"));

  const longNote = [
    "## Part 1: Intro",
    "Detailed paragraph ".repeat(30),
    "",
    "### Part 2: Fifth Schedule",
    "More text about tribal councils ".repeat(25),
    "",
    "### Part 3: Sixth Schedule & ADCs",
    "Assam Meghalaya Tripura Mizoram details ".repeat(20),
    "",
    "**Key Constitutional Articles Summary**",
    "Art 239AA and 240 summary.",
  ].join("\n");

  const tightPrompt = buildNoteImagesAiPrompt("Long Note", longNote, 580);
  assert.ok(tightPrompt.includes("[Remaining Note Outline:]"));
  assert.ok(tightPrompt.includes("### Part 3: Sixth Schedule & ADCs"));
  assert.ok(tightPrompt.includes("- Key Constitutional Articles Summary"));
  assert.ok(tightPrompt.length <= 860, `Prompt stayed compact (${tightPrompt.length} chars)`);

  // Multi-part chunking for sending full long notes sequentially to Google AI Mode
  assert.equal(splitNoteIntoPromptParts("Short note", 1000).length, 1);
  const splitParts = splitNoteIntoPromptParts(longNote, 520);
  assert.ok(splitParts.length >= 2);
  assert.ok(splitParts.every((p) => p.length <= 520));
  assert.ok(splitParts.join("\n").includes("Art 239AA and 240 summary."));

  const part1Msg = buildNoteChunkMessage({
    kind: "generate",
    noteTitle: "Long Note",
    partIndex: 0,
    totalParts: 3,
    chunkText: splitParts[0],
    instruction: DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  });
  assert.ok(part1Msg.includes("[Part 1/3]"));
  assert.ok(part1Msg.includes("ready for Part 2"));
  assert.equal(part1Msg.includes("Visual 1 ONLY right now"), false);

  const midPartMsg = buildNoteChunkMessage({
    kind: "generate",
    noteTitle: "Long Note",
    partIndex: 1,
    totalParts: 3,
    chunkText: "Part 2 text",
    instruction: DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  });
  assert.ok(midPartMsg.includes("[Part 2/3 of \"Long Note\"]"));
  assert.ok(midPartMsg.includes("ready for Part 3"));

  const finalPartMsg = buildNoteChunkMessage({
    kind: "generate",
    noteTitle: "Long Note",
    partIndex: 2,
    totalParts: 3,
    chunkText: "Part 3 text",
    instruction: DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
  });
  assert.ok(finalPartMsg.includes("[Final Part 3/3 of \"Long Note\"]"));
  assert.ok(finalPartMsg.includes("replicate in an exam"));

  const earlyTriggerMsg = buildNoteChunkMessage({
    kind: "generate",
    noteTitle: "Long Note",
    partIndex: 2,
    totalParts: 3,
    instruction: DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT,
    earlyTrigger: true,
  });
  assert.ok(earlyTriggerMsg.includes("Stop waiting for remaining parts"));
  assert.ok(earlyTriggerMsg.includes("shared so far (2/3)"));
  assert.ok(earlyTriggerMsg.includes("Visual 1 ONLY"));

  // HD image extraction helpers (Google AF_initDataCallback & Instagram/OG meta)
  const fakeScript = `AF_initDataCallback({data:["tbn12345",["https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcAbc",180,320],["https://cdn.example.com/highres-diagram.png",1200,1600]]})`;
  assert.equal(
    extractOriginalUrlFromGoogleScripts(fakeScript, "tbn12345"),
    "https://cdn.example.com/highres-diagram.png",
  );
  const titleMatchedScript = `["https://cdn.example.com/parliamentary-committees-hd.webp",1400,1900],"Infographic on Parliamentary Committees in India | Legacy IAS"`;
  assert.equal(
    extractOriginalUrlFromGoogleScripts(
      titleMatchedScript,
      undefined,
      "Infographic on Parliamentary Committees in India | Legacy IAS ...",
    ),
    "https://cdn.example.com/parliamentary-committees-hd.webp",
  );

  const instaHtml = `<html><head><meta property="og:image" content="https://scontent.cdninstagram.com/v/pic_crop.jpg?stp=c0.180.1080.1080a" /></head><script>{"display_url":"https://scontent.cdninstagram.com/v/full_uncropped.jpg?stp=dst-jpg\u0026oh=99"}</script></html>`;
  assert.equal(
    extractHdImageFromHtml(instaHtml, "https://www.instagram.com/p/xyz/"),
    "https://scontent.cdninstagram.com/v/full_uncropped.jpg?stp=dst-jpg&oh=99",
  );
  assert.equal(
    isCroppedOrThumbUrl("https://scontent.cdninstagram.com/v/pic.jpg?stp=c0.180.1080.1080a"),
    true,
  );
  assert.equal(
    isCroppedOrThumbUrl("https://cdn.example.com/diagram.png"),
    false,
  );
  assert.equal(
    extractInstagramEmbedUrl("https://www.instagram.com/upscprep/p/C8xYzAb1234/"),
    "https://www.instagram.com/p/C8xYzAb1234/embed/captioned/",
  );
  const embedHtml = `<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/v/crop.jpg?stp=c0.180.1080.1080a" srcset="https://scontent.cdninstagram.com/v/full_1080.jpg?stp=dst-jpg_e35_tt6 1080w, https://scontent.cdninstagram.com/v/crop_640.jpg?stp=c264.0.792.792a_dst-jpg_e35_s640x640_tt6 640w">`;
  assert.equal(
    extractHdImageFromHtml(embedHtml, "https://www.instagram.com/p/C8xYzAb1234/embed/captioned/"),
    "https://scontent.cdninstagram.com/v/full_1080.jpg?stp=dst-jpg_e35_tt6",
  );

  // Match AI Mode carousel headings cleanly into structured study notes
  const studyNote = [
    "## Exam Answer Roadmap",
    "4. **Judicial Independence vs. Accountability:** Constituent Assembly compromise.",
    "",
    "## Part III: Judicial Independence vs. Accountability (Articles 124 & 217)",
    "Three Judges Cases & NJAC discussion.",
    "",
    "## Part IV: Institutional Supremacy & The Basic Structure Doctrine",
    "Four-stage Parliament-Court war.",
  ].join("\n");

  const m1 = matchNoteHeadingForSection(
    "4. Part III: Judicial Independence, The Collegium & NJAC (Articles 124 & 217)",
    "These charts trace Three Judges Cases and NJAC.",
    studyNote,
  );
  assert.equal(m1.anchorHeading, "Part III: Judicial Independence vs. Accountability (Articles 124 & 217)");

  const m2 = matchNoteHeadingForSection(
    "5. Part IV: Institutional Supremacy & The Basic Structure Doctrine (Unit 2D)",
    "Timelines and case-law matrices",
    studyNote,
  );
  assert.equal(m2.anchorHeading, "Part IV: Institutional Supremacy & The Basic Structure Doctrine");

  const note = [
    "#### The Union Territory Model",
    "Beyond full states, India created Union Territories for special regions.",
    "",
    "Next section.",
  ].join("\n");
  const selected = "#### The Union Territory Model\nBeyond full states, India created Union Territories for special regions.";
  const updated = insertCollapsedCalloutBelowSelection({
    noteText: note,
    selection: selected,
    title: "Google AI Mode: UT Model",
    bodyMarkdown: cleaned,
    calloutType: "INFO",
  });
  assert.ok(updated.indexOf("> [!INFO]- Google AI Mode: UT Model") > updated.indexOf("for special regions."));

  const visualRes = insertVisualsIntoMarkdown(note, [
    {
      concept: "UT Map",
      anchorHeading: "The Union Territory Model",
      imageUrl: "https://example.com/ut-map.png",
      widthPx: 420,
      includeCaptions: true,
    },
  ]);
  assert.equal(visualRes.insertedCount, 1);
  assert.ok(visualRes.content.includes("![UT Map|420](https://example.com/ut-map.png)"));
  assert.equal(visualRes.content.includes("> ![UT Map|420]"), false);

  assert.equal(
    buildCarouselSectionQuery("4. Part III: Judicial Independence, The Collegium & NJAC (Unit 2D)"),
    "Judicial Independence The Collegium & NJAC",
  );
  assert.equal(
    buildCarouselSectionQuery("2. Legislative Relations between Centre and States (Articles 245-255)"),
    "Legislative Relations between Centre and States (Articles 245-255)",
  );
});

test("drop helpers parse image drops and merge into adjacent carousels cleanly", () => {
  const fromGoogleHtml = extractDroppedImageCandidates({
    html: `<a href="https://www.google.com/imgres?imgurl=https%3A%2F%2Fexample.com%2Ffull.png&imgrefurl=https%3A%2F%2Fexample.com%2Fpost"><img src="https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTest" alt="Federal Structure Chart"></a>`,
    allowAnyHttpUrl: true,
  });
  assert.equal(fromGoogleHtml.length >= 1, true);
  assert.equal(fromGoogleHtml[0].url, "https://example.com/full.png");
  assert.equal(fromGoogleHtml[0].sourcePageUrl, "https://example.com/post");

  const nonImageText = extractDroppedImageCandidates({
    plainText: "https://en.wikipedia.org/wiki/Parliament_of_India",
    allowAnyHttpUrl: false,
  });
  assert.equal(nonImageText.length, 0);

  const anyUrlOnTarget = extractDroppedImageCandidates({
    plainText: "https://images.unsplash.com/photo-12345?w=1080",
    allowAnyHttpUrl: true,
  });
  assert.equal(anyUrlOnTarget.length, 1);

  const baseNote = [
    "## Centre-State Relations",
    "",
    "![Distribution Chart|420](https://example.com/chart1.png)",
    "",
    "Next paragraph below.",
  ].join("\n");

  assert.equal(hasAdjacentImageOrGallery(baseNote, 3), true);
  assert.equal(hasAdjacentImageOrGallery(baseNote, 0), false);

  // Drop 2nd image directly onto/below the standalone image -> converts to 2-slide visual-gallery
  const created = mergeSlideIntoAdjacentImageOrGallery(
    baseNote,
    3,
    [{ url: "https://example.com/chart2.png", title: "Second Chart" }],
    { defaultWidthPx: 420 },
  );
  assert.equal(created.merged, true);
  assert.equal(created.action, "created");
  assert.equal(created.totalSlides, 2);
  assert.ok(created.content.includes("```visual-gallery"));
  assert.ok(created.content.includes("https://example.com/chart1.png"));
  assert.ok(created.content.includes("https://example.com/chart2.png"));

  // Drop 3rd image onto the carousel -> appends slide 3 and focuses activeIndex=2
  const galleryLines = created.content.split(/\r?\n/);
  const dropLineOnGallery = galleryLines.findIndex((l) => l.includes("```visual-gallery")) + 2;
  const appended = mergeSlideIntoAdjacentImageOrGallery(
    created.content,
    dropLineOnGallery,
    [{ url: "https://example.com/chart3.jpg", title: "Third Chart" }],
  );
  assert.equal(appended.merged, true);
  assert.equal(appended.action, "appended");
  assert.equal(appended.totalSlides, 3);
  assert.ok(appended.content.includes('"activeIndex": 2'));

  // Drop onto left half ("front") -> prepends as first slide and focuses activeIndex=0
  const prepended = mergeSlideIntoAdjacentImageOrGallery(
    appended.content,
    dropLineOnGallery,
    [{ url: "https://example.com/chart0.png", title: "Front Chart" }],
    { position: "front" },
  );
  assert.equal(prepended.merged, true);
  assert.equal(prepended.totalSlides, 4);
  assert.ok(prepended.content.includes('"activeIndex": 0'));
  assert.ok(
    prepended.content.indexOf("https://example.com/chart0.png") <
      prepended.content.indexOf("https://example.com/chart1.png"),
  );
});

test("buildMultipartAudioBody formats audio upload payload cleanly", () => {
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
  const payload = buildMultipartAudioBody(
    "----TestBoundary",
    { model: "whisper-large-v3-turbo" },
    bytes,
    "speech.webm",
    "audio/webm",
  );
  const text = new TextDecoder().decode(new Uint8Array(payload));
  assert.ok(text.includes("----TestBoundary"));
  assert.ok(text.includes('name="model"'));
  assert.ok(text.includes("whisper-large-v3-turbo"));
  assert.ok(text.includes('filename="speech.webm"'));
  assert.ok(text.includes("Content-Type: audio/webm"));
});

test("transcribeAudio fails over cleanly from restricted Groq org to Gemini", async () => {
  const settings = createDefaultSettings();
  settings.modelChain = [
    { provider: "groq", model: "openai/gpt-oss-120b" },
    { provider: "gemini", model: "gemini-2.5-flash" },
  ];
  settings.apiKeys.groq = "gsk_restricted";
  settings.apiKeys.gemini = "gem_ok";

  const seenUrls: string[] = [];
  const ai = new PlatoAIService(async (req) => {
    seenUrls.push(req.url);
    if (req.url.includes("groq.com")) {
      return {
        status: 403,
        json: { error: { message: "Your organization has been restricted." } },
        text: "",
      };
    }
    return {
      status: 200,
      json: {
        candidates: [{ content: { parts: [{ text: "Explain Article 124 and Collegium" }] } }],
      },
      text: "",
    };
  });

  const transcript = await ai.transcribeAudio(new Uint8Array([1, 2, 3, 4]).buffer, "audio/webm", settings);
  assert.equal(transcript, "Explain Article 124 and Collegium");
  assert.equal(seenUrls.length, 2);
  assert.ok(seenUrls[0].includes("groq.com"));
  assert.ok(seenUrls[1].includes("generativelanguage"));
});

test("createDefaultSettings and applyAnshulConfig load Anshul prompts and model order without API keys", () => {
  const defaults = createDefaultSettings();
  assert.equal(defaults.activePresetId, "anshul_study");
  assert.ok(defaults.customSystemPrompt.includes("asd-ste100 writing style"));
  assert.deepEqual(defaults.modelChain, ANSHUL_MODEL_CHAIN);
  assert.equal(defaults.modelChain[0].model, "groq/compound");
  assert.equal(defaults.modelChain[5].model, "gemini-2.5-flash-lite");
  assert.equal(Object.keys(defaults.apiKeys).length, 0);

  const userSettings = createDefaultSettings();
  userSettings.apiKeys = { gemini: "AIza-user-key", groq: "gsk-user-key" };
  userSettings.modelChain = [{ provider: "openai", model: "gpt-4o" }];
  userSettings.activePresetId = "custom";
  userSettings.customSystemPrompt = "Temporary custom prompt";
  userSettings.visualMaxImagesPerNote = 2;

  applyAnshulConfig(userSettings);

  assert.equal(userSettings.apiKeys.gemini, "AIza-user-key");
  assert.equal(userSettings.apiKeys.groq, "gsk-user-key");
  assert.deepEqual(userSettings.modelChain, ANSHUL_MODEL_CHAIN);
  assert.equal(userSettings.activePresetId, "anshul_study");
  assert.ok(userSettings.customSystemPrompt.includes("asd-ste100 writing style"));
  assert.equal(userSettings.visualMaxImagesPerNote, 5);
  assert.equal(userSettings.visualNoteGenerateAiPrompt, DEFAULT_NOTE_GENERATE_VISUALS_AI_PROMPT);
  assert.equal(userSettings.visualGenerateEngine, "gemini");
});

test("hasRegisteredWebViewer returns false when core config is synced without registered view creator", () => {
  const mobileLikeApp = {
    internalPlugins: {
      getPluginById: (id: string) => (id === "webviewer" ? { enabled: true } : undefined),
    },
    viewRegistry: {
      viewByType: {},
      getViewCreatorByType: () => undefined,
    },
  };
  assert.equal(hasRegisteredWebViewer(mobileLikeApp), false);

  const desktopLikeApp = {
    internalPlugins: {
      getPluginById: (id: string) => (id === "webviewer" ? { enabled: true } : undefined),
    },
    viewRegistry: {
      getViewCreatorByType: (type: string) => (type === "webviewer" ? () => ({}) : undefined),
    },
  };
  assert.equal(hasRegisteredWebViewer(desktopLikeApp), true);
});

test("custom selection pill action prompts run through configured AI models", async () => {
  const settings = createDefaultSettings();
  assert.ok(settings.selectionPillItems.some((item) => item.type === "explain" && item.enabled));
  assert.ok(settings.selectionPillItems.some((item) => item.label === "Examples" && item.type === "custom_prompt"));
  assert.deepEqual(
    settings.selectionPillItems.map((i) => i.type),
    DEFAULT_SELECTION_PILL_ITEMS.map((i) => i.type),
  );

  settings.modelChain = [{ provider: "groq", model: "groq/compound" }];
  settings.apiKeys.groq = "gsk_test";

  let sentBody = "";
  const ai = new PlatoAIService(async (req) => {
    sentBody = req.body ?? "";
    return {
      status: 200,
      json: { choices: [{ message: { content: "1. Example A\n2. Example B" } }] },
      text: "",
    };
  });

  const instruction = "Give the best real-world examples illustrating this sentence.";
  const promptSpec = buildCustomActionPrompts(instruction);
  assert.ok(promptSpec.systemPrompt.includes(instruction));

  const res = await ai.explain({
    selection: "Hegemony operates by consent as well as coercion.",
    pageContext: "Gramsci in IR",
    customInstruction: instruction,
    settings,
  });

  assert.equal(res.text, "1. Example A\n2. Example B");
  assert.ok(sentBody.includes("Give the best real-world examples illustrating this sentence."));
  assert.ok(sentBody.includes("Hegemony operates by consent as well as coercion."));
});

test("parseSvgNaturalSize resolves viewBox and pixel dimensions cleanly", () => {
  assert.deepEqual(parseSvgNaturalSize("0 0 1240 680", "100%", "100%"), {
    width: 1240,
    height: 680,
  });
  assert.deepEqual(parseSvgNaturalSize(null, "920", "440"), {
    width: 920,
    height: 440,
  });
  assert.deepEqual(parseSvgNaturalSize(null, "100%", null, { width: 640, height: 320 }), {
    width: 640,
    height: 320,
  });
});

test("note studio helpers preserve blocks/frontmatter, enforce retention, and insert Mermaid cleanly", () => {
  const raw = [
    "---",
    "tags: [psir, plato]",
    "---",
    "Plato's theory of Forms separates eternal ideas from changing shadows.",
    "",
    "```visual-gallery",
    '{"slides":[{"url":"https://example.com/forms.png"}]}',
    "```",
    "",
    "## Justice in Republic",
    "Harmony of Reason, Spirit, and Appetite inside soul and polis.",
    "",
    "## Philosopher King",
    "Rule by knowledge rather than opinion.",
  ].join("\n");

  const masked = maskPreservedBlocks(raw);
  assert.ok(masked.frontmatter.includes("tags: [psir, plato]"));
  assert.equal(masked.blocks.length, 1);
  assert.ok(masked.body.includes("[[PLATO_BLOCK_0]]"));

  const formattedBody = unwrapFormattedMarkdown(
    "```markdown\n# Plato Notes\n\nPlato's **Theory of Forms** separates eternal ideas from changing shadows.\n\n[[PLATO_BLOCK_0]]\n\n## Justice in Republic\nHarmony of **Reason**, **Spirit**, and **Appetite** inside soul and polis.\n\n## Philosopher King\nRule by knowledge rather than opinion.\n```",
  );
  const okCheck = checkContentIntegrity(masked.body, formattedBody, masked.blocks.length);
  assert.equal(okCheck.ok, true);

  const shortCheck = checkContentIntegrity(masked.body, "# Plato\nShort summary only.", masked.blocks.length);
  assert.equal(shortCheck.ok, false);

  const restored = restorePreservedBlocks(formattedBody, masked);
  assert.equal(restored.missingBlockTokens.length, 0);
  assert.ok(restored.markdown.startsWith("---\ntags: [psir, plato]\n---"));
  assert.ok(restored.markdown.includes("```visual-gallery"));

  assert.equal(splitNoteIntoFormatChunks("A".repeat(400) + "\n\n" + "B".repeat(400), 500).length, 2);

  const headingSection = extractSectionForSelection({
    noteTitle: "Plato",
    noteText: raw,
    selection: "## Justice in Republic",
  });
  assert.equal(headingSection.isHeadingSelection, true);
  assert.equal(headingSection.title, "Justice in Republic");
  assert.ok(headingSection.sectionText.includes("Reason, Spirit, and Appetite"));
  assert.equal(headingSection.sectionText.includes("Philosopher King"), false);

  const diagram = sanitizeMermaidDiagram(
    "Here is your chart:\n```mermaid\nflowchart TD\n  A[Justice (Soul & Polis)] --> B[Reason: Wisdom]\n  classDef pillar fill:#e2ecf7,stroke:#5d7fa3,color:#3d3544\n```",
  );
  assert.equal(diagram.valid, true);
  assert.ok(diagram.code.includes('A["Justice (Soul & Polis)"]'));
  assert.ok(diagram.code.includes("%%{init:"));

  const centeredMindmap = sanitizeMermaidDiagram(
    "```mermaid\nmindmap\n  root((Book 6 (Epistemology)))\n    style[Core Themes [UPSC]]\n        - n2[Lasswell: \"Who gets what\"; test]\n      graph[Mixed Indent OK]\n    classDef x fill:#fff\n```",
  );
  assert.equal(centeredMindmap.valid, true);
  assert.ok(centeredMindmap.code.includes('  root(("Book 6 - Epistemology"))'));
  assert.ok(centeredMindmap.code.includes('    n1["Core Themes (UPSC)"]'));
  assert.ok(centeredMindmap.code.includes(`      n2["Lasswell: 'Who gets what', test"]`));
  assert.ok(centeredMindmap.code.includes('      n3["Mixed Indent OK"]'));
  assert.equal(centeredMindmap.code.includes("classDef"), false);
  assert.equal(centeredMindmap.code.includes("%%{init:"), false);

  const atTop = insertMermaidAtTopOfNote(raw, diagram.fencedMarkdown);
  assert.ok(atTop.indexOf("```mermaid") > atTop.indexOf("tags: [psir, plato]"));
  assert.ok(atTop.indexOf("```mermaid") < atTop.indexOf("Plato's theory of Forms"));

  const belowHeading = insertMermaidAfterSelection({
    noteText: raw,
    selection: "## Justice in Republic",
    fencedMermaid: diagram.fencedMarkdown,
    headingLineIndex: headingSection.headingLineIndex,
  });
  assert.ok(belowHeading.indexOf("```mermaid") > belowHeading.indexOf("## Justice in Republic"));
  assert.ok(belowHeading.indexOf("```mermaid") < belowHeading.indexOf("Harmony of Reason"));
});

test("normalizeNotebookLmLatex converts display \\[...\\], stripped [\\text{...}\\], and inline \\(...\\) while sparing code", () => {
  const sample = [
    "- **How Printing Works (Cause \\(\\rightarrow\\) Effect):** \\[\\text{RBI decides economy needs ₹500 note} \\longrightarrow \\text{Note issued}\\]",
    "[\\text{Depositors demand cash sooner than loans mature} \\longrightarrow \\text{Bank collapse prevented}\\]",
    "> **Memory Aid:** **5 + 16 = 21** (\\(\\le\\) 5-year term).",
    "`\\[ignore inside inline code\\]`",
    "[Normal link](https://example.com)",
    "```latex",
    "\\[ignore inside fence\\]",
    "```",
  ].join("\n");

  const fixed = normalizeNotebookLmLatex(sample);
  assert.equal(containsNotebookLmLatex(sample), true);
  assert.ok(fixed.includes("Cause $\\rightarrow$ Effect"));
  assert.ok(fixed.includes("($\\le$ 5-year term)"));
  assert.ok(fixed.includes("    $$\n    \\text{RBI decides economy needs ₹500 note} \\longrightarrow \\text{Note issued}\n    $$"));
  assert.ok(fixed.includes("$$\n\\text{Depositors demand cash sooner than loans mature} \\longrightarrow \\text{Bank collapse prevented}\n$$"));
  assert.ok(fixed.includes("[Normal link](https://example.com)"));
  assert.ok(fixed.includes("`\\[ignore inside inline code\\]`"));
  assert.ok(fixed.includes("\\[ignore inside fence\\]"));
  assert.equal(normalizeNotebookLmLatex(fixed), fixed);
});
