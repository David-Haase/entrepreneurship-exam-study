# Slides

Lecture slides around a card: a preview after answering, a pre-answer peek ("Practice with slide") that makes the attempt assisted, a large viewer, and PDF links for lecture slides and exam papers.

## Sub-features

- **Slide preview after answering.** `#slide-preview` with `#slide-preview-label` (the lecture source text), `#slide-preview-link` "Open PDF" (`target="_blank"`), `#slide-preview-image` `src="slide-previews/<deck>-<page>.webp"`, `#slide-preview-image-link`. Shown after feedback when the preview is on for this screen (default: wide screens only). End state: preview visible, image loaded (`naturalWidth > 0`), `#slide-preview-unavailable` hidden; links equal `#lecture-source a` `href` (`slides/L<n>.pdf#page=<p>`).
- **Peek before answering.** `#unknown-choice` labelled `Practice with slide` (`aria-controls="slide-preview"`), key 5. End state: `#slide-peek-tools` visible, `#slide-peek-note` `No score. You’ll see this question again.`, `#question-status` `Assisted`, `#assisted-reveal` visible; `#hide-slide` hides it and the label becomes `Show slide again`. Answering then shows `Practiced with slide`, `#schedule` `Try it from memory after 10–15 other questions.`, no Review again, `#card-stats` without accuracy, `#questions-done` unchanged; record `lastResult: "assisted"`, due tomorrow.
- **Slide viewer.** `#expand-slide` (or key F) opens `#slide-viewer` with `#slide-viewer-title`, `#slide-viewer-pdf`, `#slide-viewer-image`; closes by `#close-slide-viewer`, F, or a click on the backdrop. `#slide-viewer-error` shows when the image fails.
- **Recording transcript preview.** For recording cards with a hosted `.srt` transcript, `#slide-preview` renders `#transcript-preview` with `.transcript-passage` scrolled near the top instead of a slide image; pre-answer peek uses `Practice with transcript` (`Practiced with transcript` on answer). When automatic previews are off for the viewport, `#toggle-transcript` (`Show transcript` / `Hide transcript`) opens and closes it manually across resizes on the same card. If loading fails, `#transcript-status` shows `Transcript unavailable.` beside `#retry-transcript` (`Retry`), which reloads and restores keyboard focus.
- **Source links.** `#question-meta-toggle` reveals `#question-meta`: `#lecture-source`, `#prompt-source-row`, `#additional-source-row`, `#exam-source-row`, `#key-source-row`, `#context-source-row`. End state: every link opens in a new tab with `rel="noopener noreferrer"`; course PDFs answer HEAD 200 with `accept-ranges: bytes` and byte ranges (206, `%PDF-`).

## How to get to it (user POV)

Answer any card with a slide on a wide screen and the preview appears beside the feedback; on phones turn it on in Settings ("On all screen sizes"). Before answering, choose "Practice with slide" (or press 5). Press Expand or F on the preview for the large view. "Show sources" on a card lists the PDF links; the "Exam paper" filter finds exam questions with exam-page links.

## Driving it with Playwright

- Preview on any viewport: `switchMode(page, "settings")`, `#settings-slide-preview` `.selectOption("true")`, `switchMode(page, "practice")`, then `setFilter(page, "origin", "generated")` and `answer(page, "correct")`.
- Peek: focus `#question-title`, `page.keyboard.press("5")`, assert `#slide-peek-tools`, then `answer(page, "correct")`.
- Viewer: `#expand-slide` click, `page.keyboard.press("f")`, backdrop `page.mouse.click(2, 2)`.
- PDFs: `setFilter(page, "paper", "S24")`, `#question-meta-toggle` click, read `#question-meta a` hrefs, then `request.head("/" + href.split("#")[0])` and `request.get(path, { headers: { Range: "bytes=0-4" } })`.
- Spec reference: `slides-variants.spec.ts` (preview, viewer close paths, assisted attempt, PDF links, HEAD and range support); `navigation-parked.spec.ts` (narrow-screen auto preview).

## Gotchas

- With the `auto` preference the preview depends on `min-width: 64rem`: visible in the desktop project, hidden in the mobile project.
- "Practice with slide" needs a card with a referenced slide, and recording cards with a hosted transcript offer "Practice with transcript"; the 48 cards without either source show "I don't know" instead (see [study.md](study.md)).
- The peek works even with the preview set to Off; only the after-answer preview follows the preference.
- The viewer closes by itself when the preview hides or the card changes.
- Open PDF links open new tabs; assert their `href` and fetch the file with `request` rather than following the tab.
