# leakcheck

**Find secrets and personal data before a commit makes them public.**

Discipline: **Sprint** — 300 counted lines, Python standard library only.

Demo page: <https://leesuho0330-creator.github.io/moeigami/leakcheck-demo/> · Source: <https://github.com/leesuho0330-creator/moeigami/tree/main/leakcheck>

`leakcheck` is a single-file command line scanner that reads the files you are about to
publish and stops on API keys, tokens, private keys, passwords, e-mail addresses,
Korean resident registration numbers and phone numbers. Every hit is shown **masked**,
so the report itself never leaks the secret it warns about.

## Why it exists

A personal Gmail address once slipped into a public GitHub commit. Deleting the commit
does not delete the address: forks, caches and crawlers keep it. Rewriting history is
painful; catching the line before `git commit` is free.

So this tool is built for the moment right before a push:

```console
$ python3 leakcheck.py --staged
```

If anything was added to the index that should not be public, it prints the file, the
line, the rule and a masked value and exits with status 1, so a pre-commit hook or a CI
step stops the commit.

## What it detects

| Rule | Severity | Example shapes |
| --- | --- | --- |
| `private_key` | high | `-----BEGIN RSA PRIVATE KEY-----` |
| `aws_access_key` | high | `AKIA…` / `ASIA…` (20 chars) |
| `github_token` | high | `ghp_…`, `gho_…`, `github_pat_…` |
| `anthropic_key` | high | `sk-ant-…` |
| `openai_key` | high | `sk-…`, `sk-proj-…` |
| `google_api_key` | high | `AIza…` (39 chars) |
| `stripe_key` | high | `sk_live_…`, `rk_live_…` |
| `slack_token` | high | `xoxb-…`, `xoxp-…` |
| `telegram_bot_token` | high | `123456789:AA…` (35 chars) |
| `discord_webhook` | high | `https://discord.com/api/webhooks/<id>/<token>` |
| `npm_token` | high | `npm_…` (36 chars) |
| `hf_token` | medium | `hf_…` (34 chars) |
| `jwt` | medium | three base64url segments starting with `eyJ` |
| `url_credentials` | high | `https://user:password@host` |
| `secret_assignment` | medium | `password = "…"`, `api_key: …` (value 6+ chars) |
| `kr_rrn` | high | Korean resident number — **checksum-verified** |
| `kr_phone` | medium | `010-1234-5678`, `01012345678`, `010 1234 5678` |
| `email` | low | any address except `example.com`, `*.example`, `*@users.noreply.github.com` |
| `high_entropy` | medium | optional (`--entropy`): ≥24-char token with Shannon entropy ≥ 4.3 |

`python3 leakcheck.py --list-rules` prints the same list straight from the code.

Two details that keep the noise down:

* **Korean resident numbers are validated.** A 13-digit number is only reported when
  the birth date is a real calendar date (leap years included) *and* the 13th digit
  matches the official weighted checksum. Random ID-like numbers do not trigger it.
* **Masking never prints the value.** E-mails keep their domain (`s***@gmail.com`);
  other secrets keep at most the first four and last two characters; resident numbers
  keep two digits.

## How to run

No install, no dependencies — Python 3.9+ (standard library only: `argparse fnmatch
hashlib json math os re subprocess sys`).

This project lives in the `leakcheck/` folder of the repository, so start from there:

```console
cd leakcheck
python3 leakcheck.py sample/        # five planted fake secrets, all printed masked
```

```console
# scan a folder (default: current folder)
python3 leakcheck.py

# pre-commit use: only lines added to the git index
python3 leakcheck.py --staged

# everything git tracks or would track (honours .gitignore)
python3 leakcheck.py --git

# machine-readable output for CI
python3 leakcheck.py --json

# also flag random-looking tokens
python3 leakcheck.py --entropy

# only high severity, e.g. emails are too noisy
python3 leakcheck.py --min-severity high

# accept today's known findings, then only alert on new ones
python3 leakcheck.py --save-baseline .leakcheck-baseline
python3 leakcheck.py --baseline .leakcheck-baseline

# files matching globs in .leakcheckignore (one per line, # for comments) are skipped
python3 leakcheck.py --ignore-file .leakcheckignore
```

Exit status: `0` clean, `1` findings, `2` bad arguments or `--staged`/`--git` outside
a git repository.

Example (values are masked by design):

```text
$ python3 leakcheck.py sample/ --no-color

sample/config.py
      1:19   high   openai_key         sk-p***********************************QR
      2:17   high   url_credentials    post***************************************************p"
      3:12   low    email              s***@gmail.com
      4:10   medium kr_phone           01*********52
      5:8    high   kr_rrn             90************
      6:10   high   github_token       ghp_************************************tR

6 finding(s) in 1 file(s) scanned, 0 skipped
by severity: 4 high, 1 medium, 1 low
```

## Design decisions

* **One file, standard library only.** It has to run on a fresh machine with a clean
  Python install and no `pip install`. That is also why the CLI is `argparse` and the
  output is hand-formatted rather than using `rich`.
* **Defaults are safe.** Symlinks are not followed, binary files (NUL byte in the first
  8 KB) and files over 2 MB are skipped instead of read into memory, and bytes that are
  not valid UTF-8 are decoded with `errors="replace"` so an odd file never crashes a
  pre-commit hook. Unreadable files are counted as skipped, and a missing path only
  prints a warning on stderr.
* **Masked output, always.** A scanner that echoes the secret into a terminal, a log
  or a CI transcript creates the very leak it is meant to prevent. E-mails keep the
  domain because that is what tells you whether it is your personal mailbox; everything
  else keeps ≤6 characters. `--json` never includes the raw value either.
* **Baselines use hashes, not values.** `--save-baseline` writes SHA-256 of
  `rule + "\0" + value`, so the baseline file can be committed without leaking anything,
  and it is value-specific: the same rule firing on a *different* secret still reports.
* **Overlap is resolved by rule order, most specific first.** `sk-ant-…` is reported
  as `anthropic_key`, not as the generic `openai_key`; a value already claimed by one
  rule is not reported twice on the same line.
* **Inline escape hatch.** A line containing `leakcheck: ignore` (comment) is skipped
  for that line only — for test fixtures and documentation.
* **`--staged` reads the index, not the work tree.** It parses `git diff --cached
  --unified=0` and only scans added lines, so a run before `git commit` checks exactly
  what will be committed, with correct line numbers in the new file.
* **Text output is for humans, JSON for machines.** `--json` emits
  `{findings: [{file, line, column, rule, severity, masked}], summary: {files, skipped,
  findings, suppressed}}` and the same exit codes.

## Edge cases covered (and named)

Covered and tested: checksum-correct vs checksum-wrong resident numbers, invalid month
and day (30 February), leap-year dates, safe e-mail domains, secret-assignment values
that are too short, overlapping token families, inline ignore comments, entropy
threshold, `--min-severity` filtering, binary files, oversized files, invalid UTF-8
bytes, missing paths, `.leakcheckignore` globs, baseline save/suppress and value
specificity, staged-only scanning with correct new-file line numbers, and `--git`
respecting `.gitignore`.

Known limits, stated on purpose: it does not scan git history (only current files and
staged lines); it does not scan binary files or files over 2 MB; the resident-number
rule covers the Korean domestic checksum only (not foreigner/other ID formats); phone
detection targets Korean mobile numbers (`01x`); `high_entropy` is opt-in because
minified code and hashes otherwise produce noise. There is no auto-fix.

## Tests

```console
$ python3 -m unittest discover -s tests -v
...
Ran 24 tests in 0.47s
OK
```

The suite covers each rule family, masking, severity filters, entropy, baselines,
ignore files, binary/oversize/invalid-UTF-8 handling, and the git `--staged` / `--git`
modes against a throw-away repository. Test files are not counted toward the Sprint
budget.

## Line budget

```console
$ python3 sprint_count.py
   239  leakcheck.py   (+9 for lines over 120 characters)
     5  sample/config.py
   244  TOTAL of 300: inside the limit
        1 test file(s) not counted
```

`leakcheck.py` is 239 counted lines plus the 5-line `sample/config.py` demo file: 244 in
total (blank lines, comments and docstrings are free by the official counter; nine long
regex lines each count as two).

## How AI tools were used

The project was built during the hackathon window (19–20 December 2026) with an AI
coding assistant (Claude, through Pickle) writing the code and the tests side by side
with Suho Lee. Every design choice above — stdlib only, masked output, checksum
validation, hash baselines, index-based `--staged` — was made and verified in that
session; the git history shows the build inside the window. The author can explain any
line of the code.
