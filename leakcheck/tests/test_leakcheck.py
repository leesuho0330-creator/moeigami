"""Tests for leakcheck. Run: python3 -m unittest discover -s tests -v"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import leakcheck  # noqa: E402

CLI = [sys.executable, os.path.join(ROOT, "leakcheck.py")]
GH_TOKEN = "ghp_" + "A1b2C3d4E5" * 3 + "Zz9QxYtR"     # 38 chars after the prefix
AWS_KEY = "AKIA" + "IOSFODNN7EXAMPLE"
EMAIL = "suho.person@gmail.com"
PHONE = "010-4323-4652"
RRN = "900101-1234568"                                  # checksum-correct example


def rrn_with(check_digit):
    return "900101-123456" + str(check_digit)


class RuleTests(unittest.TestCase):
    def test_rrn_checksum(self):
        self.assertTrue(leakcheck.valid_rrn(RRN))
        self.assertFalse(leakcheck.valid_rrn("900101-1234567"))
        self.assertFalse(leakcheck.valid_rrn("991301-1234562"))   # month 13
        self.assertFalse(leakcheck.valid_rrn("900231-1234560"))   # 30 February
        self.assertFalse(leakcheck.valid_rrn("12345"))

    def test_rrn_leap_year(self):
        digits = "040229123456"
        total = sum(w * int(d) for w, d in zip(leakcheck.RRN_WEIGHTS, digits))
        good = "040229-" + digits[6:] + str((11 - total % 11) % 10)
        self.assertTrue(leakcheck.valid_rrn(good))
        bad = "040229-" + digits[6:] + str(((11 - total % 11) % 10 + 1) % 10)
        self.assertFalse(leakcheck.valid_rrn(bad))
        self.assertFalse(leakcheck.valid_rrn("050229-1234567"))  # 2005 is not a leap year

    def test_rules_find_and_mask(self):
        line = f'key = "{GH_TOKEN}" aws={AWS_KEY} mail={EMAIL} tel={PHONE}'
        hits = leakcheck.scan_line(line, False, 0)
        rules = {name: value for _, name, _, value in hits}
        self.assertEqual(rules["github_token"], GH_TOKEN)
        self.assertEqual(rules["aws_access_key"], AWS_KEY)
        self.assertEqual(rules["email"], EMAIL)
        self.assertEqual(rules["kr_phone"], PHONE)
        for _, name, _, value in hits:
            masked = leakcheck.mask(name, value)
            self.assertNotIn(value, masked)
            self.assertIn("*", masked)

    def test_email_mask_keeps_domain(self):
        self.assertEqual(leakcheck.mask("email", EMAIL), "s***@gmail.com")

    def test_safe_domains_are_skipped(self):
        hits = leakcheck.scan_line("contact: dev@example.com or me@users.noreply.github.com", False, 0)
        self.assertEqual(hits, [])

    def test_rrn_only_when_checksum_matches(self):
        hits = leakcheck.scan_line(f"rrn {RRN}", False, 0)
        self.assertEqual([h[1] for h in hits], ["kr_rrn"])
        self.assertEqual(leakcheck.scan_line("rrn 900101-1234567", False, 0), [])
        self.assertNotIn("123456", leakcheck.mask("kr_rrn", RRN))

    def test_secret_assignment_reports_value_only(self):
        hits = leakcheck.scan_line('password = "hunter2hunter2"', False, 0)
        self.assertEqual(hits[0][1], "secret_assignment")
        self.assertEqual(hits[0][3], "hunter2hunter2")
        self.assertEqual(leakcheck.scan_line('password = "short"', False, 0), [])

    def test_url_credentials(self):
        hits = leakcheck.scan_line("https://admin:s3cr3tPass@db.internal.local/x", False, 0)
        self.assertIn("url_credentials", [h[1] for h in hits])

    def test_inline_allow_comment(self):
        self.assertEqual(leakcheck.scan_line(f"token {GH_TOKEN}  # leakcheck: ignore", False, 0), [])

    def test_entropy_flag_is_opt_in(self):
        blob = "Xq7" + "Zp9Lm2Kd8Rf4Tv6Wq1Yh3Bn5Jc0Gs"
        line = f"blob = {blob}"
        self.assertEqual(leakcheck.scan_line(line, False, 0), [])
        hits = leakcheck.scan_line(line, True, 1)
        self.assertEqual([h[1] for h in hits], ["high_entropy"])

    def test_min_severity_filters(self):
        self.assertEqual(leakcheck.scan_line(f"mail {EMAIL}", False, 1), [])
        self.assertEqual([h[1] for h in leakcheck.scan_line(f"mail {EMAIL}", False, 0)], ["email"])

    def test_entropy_formula(self):
        self.assertAlmostEqual(leakcheck.entropy("aaaa"), 0.0)
        self.assertAlmostEqual(leakcheck.entropy("ab"), 1.0)

    def test_webhook_and_npm_and_anthropic(self):
        webhook = "https://discord.com/api/webhooks/" + "123456789012345678" + "/" + "A1b2C3d4E5" * 7
        npm = "npm_" + "NpM3xQ7kT" * 4  # 36 chars after the prefix
        anthropic = "sk-ant-api03-" + "Xy9Zw8Vu7Ts6Rq5Po4Nm3Lk2"
        hits = leakcheck.scan_line(f"{webhook} {npm} {anthropic}", False, 0)
        found = {name: value for _, name, _, value in hits}
        self.assertEqual(found["discord_webhook"], webhook)
        self.assertEqual(found["npm_token"], npm)
        self.assertEqual(found["anthropic_key"], anthropic)
        self.assertNotIn("openai_key", found)  # the overlap is claimed by the more specific rule


class CliTests(unittest.TestCase):
    def make(self, files):
        tmp = tempfile.TemporaryDirectory()
        for name, content in files.items():
            path = os.path.join(tmp.name, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            mode = "wb" if isinstance(content, bytes) else "w"
            with open(path, mode) as fh:
                fh.write(content)
        return tmp

    def run_cli(self, *args, cwd=None):
        return subprocess.run(CLI + list(args), capture_output=True, text=True, cwd=cwd)

    def test_clean_project_exits_zero(self):
        with self.make({"app.py": "print('hello')\n", "README.md": "nothing here\n"}) as d:
            res = self.run_cli(d)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("0 finding(s)", res.stdout)

    def test_dirty_project_exits_one_and_never_prints_secret(self):
        with self.make({"config.py": f'TOKEN = "{GH_TOKEN}"\n'}) as d:
            res = self.run_cli(d, "--no-color")
            self.assertEqual(res.returncode, 1)
            self.assertIn("github_token", res.stdout)
            self.assertNotIn(GH_TOKEN, res.stdout)

    def test_json_output_shape(self):
        with self.make({"a.txt": f"mail {EMAIL}\n"}) as d:
            res = self.run_cli(d, "--json")
            data = json.loads(res.stdout)
            self.assertEqual(res.returncode, 1)
            self.assertEqual(data["findings"][0]["rule"], "email")
            self.assertEqual(data["findings"][0]["file"].endswith("a.txt"), True)
            self.assertNotIn("hash", data["findings"][0])
            self.assertEqual(data["summary"]["findings"], 1)

    def test_binary_and_large_and_missing_are_skipped(self):
        with self.make({"blob.bin": b"\x00\x01" + GH_TOKEN.encode(), "huge.txt": "a" * (leakcheck.MAX_BYTES + 1)}) as d:
            res = self.run_cli(d, "--json")
            data = json.loads(res.stdout)
            self.assertEqual(res.returncode, 0)
            self.assertEqual(data["summary"]["skipped"], 2)

    def test_missing_path_warns_but_does_not_crash(self):
        res = self.run_cli("/no/such/path/anywhere")
        self.assertEqual(res.returncode, 0)
        self.assertIn("no such file or directory", res.stderr)

    def test_ignore_file_patterns(self):
        with self.make({"secret.txt": f"{GH_TOKEN}\n", ".leakcheckignore": "*.txt\n# comment\n"}) as d:
            res = self.run_cli(d, "--ignore-file", os.path.join(d, ".leakcheckignore"))
            self.assertEqual(res.returncode, 0)

    def test_baseline_save_then_suppress(self):
        with self.make({"a.txt": f"{GH_TOKEN}\n{EMAIL}\n"}) as d:
            base = os.path.join(d, "baseline.txt")
            saved = self.run_cli(d, "--save-baseline", base)
            self.assertEqual(saved.returncode, 0)
            res = self.run_cli(d, "--baseline", base, "--json")
            data = json.loads(res.stdout)
            self.assertEqual(res.returncode, 0)
            self.assertEqual(data["summary"]["suppressed"], 2)
            self.assertEqual(data["summary"]["findings"], 0)

    def test_baseline_is_value_specific(self):
        with self.make({"a.txt": f"{GH_TOKEN}\n"}) as d:
            base = os.path.join(d, "baseline.txt")
            self.run_cli(d, "--save-baseline", base)
            with open(os.path.join(d, "b.txt"), "w") as fh:
                fh.write(AWS_KEY + "\n")
            res = self.run_cli(d, "--baseline", base)
            self.assertEqual(res.returncode, 1)
            self.assertIn("aws_access_key", res.stdout)

    def test_undecodable_bytes_do_not_crash(self):
        with self.make({"broken.txt": b"\xff\xfe " + GH_TOKEN.encode() + b"\n"}) as d:
            res = self.run_cli(d, "--json")
            data = json.loads(res.stdout)
            self.assertEqual(res.returncode, 1)
            self.assertEqual(data["findings"][0]["rule"], "github_token")

    def test_staged_only_scans_added_lines(self):
        with self.make({"old.py": "x = 1\n"}) as d:
            git = ["git", "-C", d, "-c", "user.email=t@example.com", "-c", "user.name=t"]
            subprocess.run(git + ["init", "-q"], check=True)
            subprocess.run(git + ["add", "old.py"], check=True)
            subprocess.run(git + ["commit", "-qm", "init"], check=True)
            res = self.run_cli("--staged", "--json", cwd=d)
            self.assertEqual(res.returncode, 0)
            with open(os.path.join(d, "old.py"), "a") as fh:
                fh.write(f'KEY = "{AWS_KEY}"\n')
            res = self.run_cli("--staged", "--json", cwd=d)
            self.assertEqual(res.returncode, 0, "work tree change is not staged yet")
            subprocess.run(git + ["add", "old.py"], check=True)
            res = self.run_cli("--staged", "--json", cwd=d)
            data = json.loads(res.stdout)
            self.assertEqual(res.returncode, 1)
            self.assertEqual(data["findings"][0]["line"], 2)
            self.assertEqual(data["findings"][0]["rule"], "aws_access_key")

    def test_git_mode_respects_ignore(self):
        with self.make({".gitignore": "ignored.txt\n", "ignored.txt": GH_TOKEN + "\n", "keep.py": "ok = 1\n"}) as d:
            subprocess.run(["git", "-C", d, "init", "-q"], check=True)
            res = self.run_cli("--git", "--json", cwd=d)
            self.assertEqual(res.returncode, 0)
            data = json.loads(res.stdout)
            self.assertEqual(data["findings"], [])
            self.assertEqual(data["summary"]["files"], 2)  # .gitignore and keep.py, never the ignored file


if __name__ == "__main__":
    unittest.main()
