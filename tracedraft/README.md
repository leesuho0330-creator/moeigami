# TraceDraft — proof of process, not a guess from a detector

**Live demo:** https://leesuho0330-creator.github.io/moeigami/tracedraft/
**Source:** this folder (`index.html` is the whole app — one file, no dependencies, works offline)

TraceDraft is a free classroom writing journal for students and teachers. Instead of asking an
AI-text detector to guess who wrote an essay, TraceDraft records **how the essay was made** —
drafts, word-level revisions, sources, the writer's own reasons for revising, paste events and
typing time — and turns that record into a printable **process report** sealed with a SHA-256
hash chain that a teacher can re-verify in one click.

## The educational problem

- AI-text detectors are statistical classifiers that return a probability, not authorship.
  Studies report false positives on human writing, especially for non-native English writers
  (Liang et al., 2023, *Patterns*; Weber-Wulff et al., 2023, *International Journal for
  Educational Integrity*), and instructors cannot reliably out-guess the tools by eye.
- Honest students have no way to show their work. A student who writes their own essay and
  gets flagged has nothing to point to but the final file.
- Writing research has treated drafting and revising as the core of authorship since Flower &
  Hayes (1981). A revision timeline with reasons and sources is evidence a reader can actually
  examine — it is what teachers want to see in the first place.

## What the prototype does

1. **Write & record** — type in the editor, press *Save snapshot* (Ctrl+Enter) after a
   paragraph or a major edit. Each snapshot stores the full text, timestamp, character/word
   count, word-level added/removed counts and snippets, a "what changed and why" note, paste
   events and typing time. Sources you actually used are added to a reference list.
2. **Process report** — a printable sheet (PDF via browser print) with stats (length,
   revisions, elapsed/typing time, paste events), a length-over-time sparkline, the revision
   timeline with diffs and reflections, the reference list, and the hash chain.
3. **Teacher check** — paste a student's exported `.json` process file (or choose the file).
   TraceDraft recomputes every snapshot hash from the previous hash, timestamp and text, and
   reports whether the timeline was altered after the fact (`✓ valid` / `✗ mismatch at #n`).
4. **Quick lesson** — three cards on why detector scores are not evidence and a 3-question
   check with explanations. English / 한국어 toggle (top right).
5. **Sample report** — one click loads a four-draft sample essay with reflections and a valid
   hash chain so a teacher or judge can see the finished report immediately.

## Privacy & honest logging

- Everything is stored in the browser's `localStorage`. No account, no network request, no
  upload, no tracker. Export/import is a local JSON file.
- Pastes are logged rather than blocked: quoting a source is normal academic writing; the
  point is transparency about where a block came from.
- The hash chain makes after-the-fact edits detectable — it does not prove who pressed the
  keys, and the app says so. It is evidence to support a conversation between teacher and
  student, not a verdict.

## Run it

Open `index.html` in any modern browser (or use the live link above). No build step, no
dependencies. Works offline; printing uses the browser's print dialog.

## Files

- `index.html` — single-file application (HTML + CSS + vanilla JS, ~31 KB)
- `README.md` — this file

## Evaluation plan (for classroom pilots)

- **Pilot:** 2 classes, one assignment each; students snapshot at least 3 times and write a
  one-line reason for each revision.
- **Measures:** (a) share of submissions with a valid chain; (b) teacher time to review the
  report vs. a detector score; (c) student perceived fairness (pre/post survey); (d) incidence
  of flagged-but-unsubmitted-notes cases.
- **Limits:** a student could still paste generated text and claim it; the report shows paste
  events and reflections so the teacher can ask about them. The next step is a classroom
  discussion protocol around the report, not automatic punishment.

## References

- Liang, W., et al. (2023). GPT detectors are biased against non-native English writers. *Patterns*, 4(7).
- Weber-Wulff, D., et al. (2023). Testing of detection tools for AI-generated text. *International Journal for Educational Integrity*, 19(26).
- Flower, L., & Hayes, J. R. (1981). A cognitive process theory of writing. *College Composition and Communication*, 32(4), 365–387.

*Built as a single-file prototype for ConstructEd 2026 and Cosmo Hacks 2026.*
