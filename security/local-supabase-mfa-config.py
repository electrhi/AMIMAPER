"""Enable real TOTP enrollment and verification only in a fresh CI stack."""
import os
import pathlib
import re
import sys
import tomllib


def enable_totp(source: str) -> str:
    before = tomllib.loads(source)
    section = re.compile(r"(?m)^[ \t]*\[auth\.mfa\.totp\][ \t]*(?:#[^\n]*)?$")
    matches = list(section.finditer(source))
    if len(matches) > 1:
        raise ValueError("Duplicate TOTP section")
    if matches:
        start = matches[0].end()
        end_match = re.search(r"(?m)^[ \t]*\[", source[start:])
        end = start + end_match.start() if end_match else len(source)
        body = source[start:end]
        for key in ("enroll_enabled", "verify_enabled"):
            pattern = re.compile(r"(?m)^[ \t]*" + key + r"[ \t]*=[ \t]*(?:true|false)[ \t]*(?:#[^\n]*)?$")
            body, count = pattern.subn(key + " = true", body)
            if not count:
                body = body.rstrip() + "\n" + key + " = true\n"
            elif count != 1:
                raise ValueError("Duplicate TOTP key")
        result = source[:start] + body.rstrip() + "\n\n" + source[end:]
    else:
        result = source.rstrip() + "\n\n[auth.mfa.totp]\nenroll_enabled = true\nverify_enabled = true\n"
    expected = before.setdefault("auth", {}).setdefault("mfa", {}).setdefault("totp", {})
    expected.update(enroll_enabled=True, verify_enabled=True)
    if tomllib.loads(result) != before:
        raise ValueError("Unexpected configuration changes")
    return result


def self_test():
    for source in (
        '[auth]\nenabled = true\n[auth.mfa.totp]\nenroll_enabled = false\nverify_enabled = false\n[auth.mfa.phone]\nenroll_enabled = false\n',
        '[auth]\nenabled = true\n# [auth.mfa.totp]\n# enroll_enabled = false\n# verify_enabled = false\n',
        '[auth.mfa.totp]\n# enroll_enabled = false\n[auth.mfa.phone]\nverify_enabled = false\n',
        '[auth.mfa.totp]\nenroll_enabled = true\nverify_enabled = true\n',
    ):
        result = enable_totp(source)
        assert tomllib.loads(result)["auth"]["mfa"]["totp"] == {"enroll_enabled": True, "verify_enabled": True}
        assert tomllib.loads(enable_totp(result)) == tomllib.loads(result)
    print("PASS isolated TOTP config rewrite and preservation")


if __name__ == "__main__":
    self_test()
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(0)
    if len(sys.argv) != 2 or os.environ.get("AMIMAPER_ISOLATED_STACK_TEST") != "true":
        raise SystemExit("Isolated stack configuration only")
    expected = pathlib.Path(os.environ["RUNNER_TEMP"]) / "amimaper-local-stack/supabase/config.toml"
    path = pathlib.Path(sys.argv[1])
    if path.resolve() != expected.resolve() or path.is_symlink():
        raise SystemExit("Unexpected config path")
    source = path.read_text(encoding="utf-8")
    if tomllib.loads(source).get("project_id") != "amimaper-local-stack":
        raise SystemExit("Unexpected local project")
    path.write_text(enable_totp(source), encoding="utf-8")
    print("PASS local-only TOTP enrollment and verification enabled")
