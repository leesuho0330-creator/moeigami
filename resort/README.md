# ReSort — a waste-sorting assistant that runs entirely in the browser

ReSort turns a phone photo of a household item into a disposal decision: **which bin, and what to
do before it goes in**. It runs a real image classifier (TensorFlow.js + MobileNet v2) on the
user's own device and maps the predicted class onto Korea's separate-collection rules
(비우기 · 헹구기 · 분리하기 · 섞지 않기).

Nothing is uploaded. There is no account, no API key, no server, and no analytics.

- **Live demo:** https://leesuho0330-creator.github.io/resort/
- **Model:** MobileNet v2 (ImageNet, 1000 classes) via `@tensorflow-models/mobilenet`
- **Rules:** `src/rules.js` — 12 material categories, ordered regex rules, per-material steps

## Why

Municipal recycling rules are precise and locally specific, and most people get them wrong for
the same three reasons: the item is composite (a sauce bottle with a label and a pump), the
label is ambiguous ("bottle" is not a material), and the instruction arrives after the item has
already been thrown away. ReSort puts the instruction at the moment of the decision, and it
shows its own uncertainty instead of guessing.

## How it works

1. **Capture** — drag and drop, file picker, or `getUserMedia` camera capture (environment camera).
2. **Classify** — `ReSortClassifier.classify()` runs MobileNet v2 in a WebGL-backed tfjs backend
   and returns the top-5 classes with probabilities.
3. **Map** — `ReSortRules.categoryFor(className)` walks an ordered rule list from the most
   specific (batteries, electronics) to the broadest (bags, cups) and returns a material
   category plus an `ambiguous` flag for labels that cannot settle a material on their own.
4. **Decide** — a verdict is "confident" only when the top probability is ≥ 0.30 **and** the
   matched rule is not ambiguous. Otherwise the UI shows the material chooser with the
   estimated category marked, so the human makes the final call.
5. **Record** — decisions are appended to `localStorage` only, and the log page aggregates them.

### Uncertainty is a feature, not a fallback

`rules.js` marks a rule `ambiguous: true` when the ImageNet class is a shape rather than a
material — `pop bottle` can be PET or glass, `mug` can be ceramic or plastic. Those labels never
produce a silent guess: the app asks, and the answer is what gets recorded.

If model weights cannot be fetched at all (offline, blocked CDN), the app degrades to the manual
chooser and says so, rather than failing silently.

## Project layout

```
index.html          UI shell
styles.css          design system (dark/light via prefers-color-scheme)
src/rules.js        material taxonomy, ordered rules, disposal steps, bin model
src/classify.js     lazy model loading + classification wrapper, error-tolerant
src/app.js          capture, decision logic, rendering, history
```

## Run locally

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

Any static host works (GitHub Pages, Netlify, S3). No build step, no dependencies to install.

## Limitations

- ImageNet's 1000 classes cover household objects unevenly: food packaging is well represented,
  Korean-specific packaging (라면 봉지, 배달 용기) is not. The rule list is a bridge, not a solution.
- Material classification from a single RGB image cannot see thickness, coatings, or contents.
- Rules follow the national guidance; individual districts differ on details (vinyl, broken glass).
- Confidence is a softmax probability from a general-purpose model, not a calibrated recycling
  decision; the 0.30 threshold was chosen by inspection, not fitted to a labelled set.

## What's next

1. Replace the regex bridge with a small fine-tuned classifier on a Korean packaging dataset —
   the rule engine then becomes the explanation layer instead of the decision layer.
2. Add barcode lookup (공공데이터포털 재활용품 분류 정보) so packaged goods get an exact answer.
3. District-level rule packs so the same app answers correctly in any 구/군.
4. Offline model caching via a service worker, so the tool works at the bin.

## License

MIT — see [LICENSE](LICENSE).
