#!/usr/bin/env python3
"""leakcheck - find secrets and personal data before a commit makes them public.

Scans files or folders for API keys, tokens, private keys, passwords, e-mail
addresses and Korean resident/phone numbers. Every hit is masked in the output.
Exit status: 0 clean, 1 findings, 2 bad usage.
"""
import argparse
import fnmatch
import hashlib
import json
import math
import os
import re
import subprocess
import sys

SKIP_DIRS = {".git", "node_modules", "venv", ".venv", "__pycache__", "dist", "build", ".idea", ".vscode"}
MAX_BYTES = 2_000_000
RANK = {"low": 0, "medium": 1, "high": 2}
HUNK_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")
RRN_WEIGHTS = (2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5)
SAFE_DOMAINS = ("example.com", "example.org", "example.net", "users.noreply.github.com", "noreply.github.com", "localhost")
PALETTE = {"high": "\033[31m", "medium": "\033[33m", "low": "\033[36m"}
RESET, DIM, BOLD = "\033[0m", "\033[2m", "\033[1m"

RULES = [
    ("private_key", r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----", "high"),
    ("aws_access_key", r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", "high"),
    ("github_token", r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b", "high"),
    ("anthropic_key", r"\bsk-ant-[A-Za-z0-9_-]{20,}\b", "high"),
    ("openai_key", r"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b", "high"),
    ("google_api_key", r"\bAIza[0-9A-Za-z_-]{35}\b", "high"),
    ("stripe_key", r"\b(?:sk|rk)_live_[0-9A-Za-z]{24,}\b", "high"),
    ("slack_token", r"\bxox[baprs]-[0-9A-Za-z-]{10,}\b", "high"),
    ("discord_webhook", r"https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/\d{17,20}/[A-Za-z0-9_-]{60,}", "high"),
    ("npm_token", r"\bnpm_[A-Za-z0-9]{36}\b", "high"),
    ("hf_token", r"\bhf_[A-Za-z0-9]{34}\b", "medium"),
    ("telegram_bot_token", r"\b\d{8,10}:[A-Za-z0-9_-]{35}\b", "high"),
    ("jwt", r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b", "medium"),
    ("url_credentials", r"\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s:@]+@[^\s]+", "high"),
    ("secret_assignment", r"(?i)\b(?:password|passwd|pwd|api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*['\"]?([^\s'\"]{6,})", "medium"),
    ("kr_rrn", r"\b\d{6}[- ]?\d{7}\b", "high"),
    ("kr_phone", r"(?<![\d-])01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}\b", "medium"),
    ("email", r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b", "low"),
]
COMPILED = [(name, re.compile(pat), sev) for name, pat, sev in RULES]
ENTROPY_RE = re.compile(r"[A-Za-z0-9+/=_-]{24,}")
ALLOW_RE = re.compile(r"leakcheck\s*:\s*ignore", re.I)


def valid_rrn(text):
    digits = re.sub(r"\D", "", text)
    if len(digits) != 13:
        return False
    yy, mm, dd = int(digits[:2]), int(digits[2:4]), int(digits[4:6])
    if not 1 <= mm <= 12 or not 1 <= dd <= 31:
        return False
    leap = (yy % 4 == 0 and yy % 100 != 0) or yy % 400 == 0
    if dd > (29 if mm == 2 and leap else 28 if mm == 2 else 30 if mm in (4, 6, 9, 11) else 31):
        return False
    total = sum(w * int(d) for w, d in zip(RRN_WEIGHTS, digits))
    return (11 - total % 11) % 10 == int(digits[12])


def is_safe_email(value):
    local, _, domain = value.rpartition("@")
    return domain.lower() in SAFE_DOMAINS or domain.lower().endswith(".example") or local.lower() in ("noreply", "no-reply")


def valid(name, value):
    if name == "kr_rrn":
        return valid_rrn(value)
    if name == "email":
        return not is_safe_email(value)
    return True


def mask(name, value):
    if name == "email":
        local, _, domain = value.rpartition("@")
        return local[:1] + "***@" + domain
    if name == "kr_rrn":
        return value[:2] + "*" * (len(value) - 2)
    keep = 4 if len(value) >= 14 else 2
    if len(value) <= keep + 2:
        return "*" * len(value)
    return value[:keep] + "*" * (len(value) - keep - 2) + value[-2:]


def entropy(token):
    counts = {}
    for ch in token:
        counts[ch] = counts.get(ch, 0) + 1
    return -sum(c / len(token) * math.log2(c / len(token)) for c in counts.values())


def fingerprint(rule, value):
    return hashlib.sha256((rule + "\0" + value).encode("utf-8")).hexdigest()


def load_lines(path, comments=False):
    try:
        with open(path, encoding="utf-8") as fh:
            rows = [line.strip() for line in fh]
    except OSError:
        return []
    return [r for r in rows if r and (not comments or not r.startswith("#"))]


def scan_line(line, allow_entropy, min_rank):
    if ALLOW_RE.search(line):
        return []
    found, spans = [], []
    for name, rx, sev in COMPILED:
        if RANK[sev] < min_rank:
            continue
        for m in rx.finditer(line):
            value = m.group(1) if m.lastindex else m.group(0)
            start, end = m.span(1) if m.lastindex else m.span(0)
            if any(start < e and s < end for s, e in spans) or not valid(name, value):
                continue
            spans.append((start, end))
            found.append((m.start() + 1, name, sev, value))
    if allow_entropy and min_rank <= RANK["medium"]:
        for m in ENTROPY_RE.finditer(line):
            token = m.group(0).strip("=")
            if len(token) >= 24 and entropy(token) >= 4.3 and not any(m.start() < e and s < m.end() for s, e in spans):
                spans.append(m.span())
                found.append((m.start() + 1, "high_entropy", "medium", token))
    return found


def ignored(rel, name, patterns):
    return any(fnmatch.fnmatch(rel, p) or fnmatch.fnmatch(name, p) for p in patterns)


def iter_files(paths, patterns):
    for path in paths:
        if os.path.isfile(path):
            yield path
        elif os.path.isdir(path):
            for root, dirs, files in os.walk(path):
                dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not ignored(os.path.join(root, d), d, patterns))
                for name in sorted(files):
                    full = os.path.join(root, name)
                    if not os.path.islink(full) and not ignored(full, name, patterns):
                        yield full
        else:
            print(f"leakcheck: no such file or directory: {path}", file=sys.stderr)


def scan_file(path, allow_entropy, min_rank):
    try:
        if os.path.getsize(path) > MAX_BYTES:
            return [], True
        with open(path, "rb") as fh:
            raw = fh.read()
    except OSError:
        return [], True
    if b"\0" in raw[:8192]:
        return [], True
    findings = []
    for number, line in enumerate(raw.decode("utf-8", "replace").splitlines(), 1):
        for column, name, sev, value in scan_line(line, allow_entropy, min_rank):
            findings.append({"file": path, "line": number, "column": column, "rule": name,
                             "severity": sev, "masked": mask(name, value), "hash": fingerprint(name, value)})
    return findings, False


def scan_staged(allow_entropy, min_rank):
    """Scan only lines added in the git index, reading blob content rather than the work tree."""
    try:
        diff = subprocess.run(["git", "diff", "--cached", "--unified=0", "--no-color", "--diff-filter=ACM"],
                              capture_output=True, text=True, errors="replace", check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        raise SystemExit("leakcheck: --staged needs a git repository")
    findings, path, line_no = [], None, 0
    for row in diff.splitlines():
        if row.startswith("+++ "):
            path = row[6:] if row.startswith("+++ b/") else None
        elif (m := HUNK_RE.match(row)):
            line_no = int(m.group(1))
        elif row.startswith("+") and path and not row.startswith("+++"):
            for column, name, sev, value in scan_line(row[1:], allow_entropy, min_rank):
                findings.append({"file": path, "line": line_no, "column": column, "rule": name,
                                 "severity": sev, "masked": mask(name, value), "hash": fingerprint(name, value)})
            line_no += 1
    return findings


def scan_git_files(allow_entropy, min_rank):
    """Scan every file git tracks or would track (honours .gitignore, skips vendored noise)."""
    try:
        names = subprocess.run(["git", "ls-files", "-z", "-co", "--exclude-standard"], capture_output=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        raise SystemExit("leakcheck: --git needs a git repository")
    findings, stats = [], {"files": 0, "skipped": 0}
    for path in sorted(p for p in names.decode("utf-8", "replace").split("\0") if p):
        if SKIP_DIRS & set(path.split(os.sep)[:-1]):
            continue
        rows, skipped = scan_file(path, allow_entropy, min_rank)
        stats["skipped" if skipped else "files"] += 1
        findings.extend(rows)
    return findings, stats


def render_text(findings, stats, color, suppressed):
    out, current = [], None
    for f in findings:
        if f["file"] != current:
            current = f["file"]
            out.append(f"\n{BOLD}{current}{RESET}" if color else f"\n{current}")
        tag = f"{PALETTE[f['severity']]}{f['severity']:<6}{RESET}" if color else f"{f['severity']:<6}"
        out.append(f"  {f['line']:>5}:{f['column']:<4} {tag} {f['rule']:<18} {f['masked']}")
    counts = ", ".join(f"{n} {sev}" for sev in ("high", "medium", "low") if (n := sum(f["severity"] == sev for f in findings)))
    out.append("")
    out.append(f"{len(findings)} finding(s) in {stats['files']} file(s) scanned, {stats['skipped']} skipped"
               + (f", {suppressed} suppressed by baseline" if suppressed else ""))
    if counts:
        out.append(f"by severity: {counts}")
    return "\n".join(out)


def run(argv=None):
    parser = argparse.ArgumentParser(prog="leakcheck", description="Find secrets and personal data before committing.")
    parser.add_argument("paths", nargs="*", default=["."], help="files or folders to scan (default: .)")
    parser.add_argument("--staged", action="store_true", help="scan only lines added to the git index (pre-commit)")
    parser.add_argument("--git", action="store_true", help="scan every file git tracks or would track")
    parser.add_argument("--json", action="store_true", help="print machine-readable JSON")
    parser.add_argument("--baseline", metavar="FILE", help="skip findings whose hash is listed in FILE")
    parser.add_argument("--save-baseline", metavar="FILE", help="write current finding hashes to FILE and exit 0")
    parser.add_argument("--entropy", action="store_true", help="also flag random-looking tokens (entropy >= 4.3)")
    parser.add_argument("--min-severity", choices=("low", "medium", "high"), default="low", help="report only this severity and above")
    parser.add_argument("--ignore-file", default=".leakcheckignore", help="glob patterns to skip")
    parser.add_argument("--no-color", action="store_true", help="disable ANSI colours")
    parser.add_argument("--list-rules", action="store_true", help="print every detection rule and exit")
    args = parser.parse_args(argv)

    if args.list_rules:
        for name, _, sev in RULES:
            print(f"{sev:<6} {name}")
        return 0

    patterns = load_lines(args.ignore_file, comments=True)
    baseline = set(load_lines(args.baseline)) if args.baseline else set()
    min_rank = RANK[args.min_severity]
    if args.staged:
        findings, stats = scan_staged(args.entropy, min_rank), {"files": 1, "skipped": 0}
    elif args.git:
        findings, stats = scan_git_files(args.entropy, min_rank)
    else:
        findings, stats = [], {"files": 0, "skipped": 0}
        for path in iter_files(args.paths, patterns):
            rows, skipped = scan_file(path, args.entropy, min_rank)
            stats["skipped" if skipped else "files"] += 1
            findings.extend(rows)

    if args.save_baseline:
        with open(args.save_baseline, "w", encoding="utf-8") as fh:
            fh.write("\n".join(sorted({f["hash"] for f in findings})) + "\n")
        print(f"leakcheck: wrote {len(findings)} hash(es) to {args.save_baseline}")
        return 0

    suppressed = sum(1 for f in findings if f["hash"] in baseline)
    findings = [f for f in findings if f["hash"] not in baseline]
    if args.json:
        public = [{k: v for k, v in f.items() if k != "hash"} for f in findings]
        print(json.dumps({"findings": public, "summary": {**stats, "findings": len(findings), "suppressed": suppressed}}, ensure_ascii=False, indent=2))
    else:
        color = sys.stdout.isatty() and not args.no_color and not os.environ.get("NO_COLOR")
        print(render_text(findings, stats, color, suppressed))
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(run())
