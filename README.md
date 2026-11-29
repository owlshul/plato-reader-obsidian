# PlatoReader for Obsidian

Highlight any phrase in your Obsidian Markdown notes (Editing mode or Reading View, on **macOS** and **iPadOS**) to get an instant, minimal, context-aware explanation — matching the [PlatoReader](https://github.com/owlshul/PlatoReader) Mac app.

## Features
- **Floating `Explain` pill** on text selection (positioned cleanly above on desktop, and below on iPadOS to avoid overlapping Apple's native Copy/Look Up menu).
- **Note-aware context**: reads surrounding paragraphs and heading breadcrumbs from the active `.md` file.
- **Minimal draggable popover**: note & section/line badge, **Pin / Pinned** toggle, clickable quote box to inspect fetched context, **Copy**, **Simpler**, and inline **Follow-up** questions.
- **Quick Ask**: run `PlatoReader: Quick Ask` (or click the ribbon icon with no selection) to ask a question directly.
- **Multi-provider + automatic fallback**: Groq, Google Gemini, OpenRouter, and OpenAI (with live model refresh).
- **Mac + iPad ready**:
  - Uses Obsidian's `requestUrl` (no CORS issues, no Node.js runtime dependency).
  - Touch selection (`selectionchange` + `touchend`), touch header dragging, `visualViewport` keyboard-aware sizing, and `16px` mobile inputs to prevent iOS zoom.
  - On macOS, one-click **Import from PlatoReader** syncs keys, provider, and models from `~/.config/PlatoReader/config.json`.

## Installation

### Via BRAT (Mac & iPad)
1. Install the **BRAT** community plugin in Obsidian.
2. Open **BRAT → Add Beta plugin** and enter `owlshul/plato-reader-obsidian`.
3. Enable **PlatoReader** in **Settings → Community plugins**.

### Manual / Local Development
```bash
npm install
npm run build
npm test
```
Copy `manifest.json`, `main.js`, and `styles.css` into `<your-vault>/.obsidian/plugins/plato-reader/`.
