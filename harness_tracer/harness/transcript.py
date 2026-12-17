"""Best-effort protection for command receipts, including older unfiltered exports."""
import re

# Keep this boundary enforced independently in both capture and standalone replay.
MAX_DETAIL_CHARS = 262144
_HEADER = re.compile(r"""(?im)(?<![\w-])((?:proxy-authorization|authorization|set-cookie|cookie)["']?[ \t]*:[ \t]*)[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*""")
_COOKIE_OPTION = re.compile(r"""(?<![\w-])((?:--cookie(?:=|[ \t]+)|-b(?:[ \t]+|(?=[^\s=]+=[^\s]))))[^\r\n]+""")
# This is best-effort masking, not a guarantee that a transcript is safe to publish.
# Only exempt interpreter switches with an identifiable Python invocation.
_PYTHON_UNBUFFERED = re.compile(
    r"(?<![\w.-])python(?:\d+(?:\.\d+)*)?(?:[ \t]+-[BEsSIqOv]+)*[ \t]+-u"
    r"(?=[ \t]+(?:-[mc]|[\w./-]+\.py)(?:\s|$))"
)
_SECRET = re.compile(
    r"""(?ix)
    (?P<unbuffered>""" + _PYTHON_UNBUFFERED.pattern + r""") |
    (?P<prefix>
        (?<![\w-])(?:--[\w-]*(?:token|password|passwd|secret|api[-_]?key|credential)|(?<!diff\s)-u|--user)(?:=|[ \t]+)
        |(?<![\w-])(?:[\w-]+[_-])?(?:token|password|passwd|secret|api[-_]?key|credential|access_key_id|secret_access_key)["']?\s*[:=]\s*
    )
    (?:"[^"\n]*"|'[^'\n]*'|(?:bearer[ \t]+|basic[ \t]+)?[^\s;'"]+)
    """
)
# Attached curl user:password and MySQL password options. Scope -p to
# database commands so ordinary -p port numbers and pytest flags survive.
_ATTACHED_USER = re.compile(r"""(?<!\S)-u[^\s:;]*:[^\s;]+""")
_DB_PASSWORD = re.compile(r"""(?i)(\b(?:mysql|mysqldump|mariadb)\b[^;\n]*?[ \t]-p)(?![ \t])(?:"[^"\n]*"|'[^'\n]*'|[^\s;]+)""")
_CREDENTIAL = re.compile(
    r"-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|\Z)"
    r"|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{16,}"
    r"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"
    r"|(?i:bearer)[ \t]+[\w.~/+=-]{8,}"
    r"|(?<=://)[^/\s:@]+:[^/\s@]+(?=@)"
)


def safe_details(fields):
    """Redact before truncation. A partial credential must never survive a size cut."""
    out = {}
    for key in ("command_text", "cwd", "stdout", "stderr", "combined_output"):
        value = fields.get(key)
        if not isinstance(value, str):
            continue
        clean = _CREDENTIAL.sub("<redacted>", value)
        clean = _ATTACHED_USER.sub("-u<redacted>", clean)
        clean = _DB_PASSWORD.sub(r"\1<redacted>", clean)
        if re.search(r"(?i)cookie|authorization|(?<!\w)-b", clean):
            # A shell continuation belongs to the same header, even without indentation.
            joined = re.sub(r"\\\r?\n", "", clean)
            masked = _COOKIE_OPTION.sub(r"\1<redacted>", _HEADER.sub(r"\1<redacted>", joined))
            if masked != joined:
                clean = masked
        clean = _SECRET.sub(lambda m: m["unbuffered"] or m["prefix"] + "<redacted>", clean)
        if clean != value:
            out["details_redacted"] = True
        if len(clean) > MAX_DETAIL_CHARS:
            out["details_truncated"] = True
        out[key] = clean[:MAX_DETAIL_CHARS]
    for flag in ("details_redacted", "details_truncated"):
        if fields.get(flag) is True:
            out[flag] = True
    return out


def _python_switch(args, index):
    prefix = " ".join(args[:index + 1])
    match = _PYTHON_UNBUFFERED.search(prefix + " " + " ".join(args[index + 1:index + 2]))
    return match is not None and match.end() == len(prefix)


def safe_span(span):
    """Recheck old receipts and portable input, including split arguments."""
    row = dict(span)
    for name in ("command_text", "cwd", "stdout", "stderr", "combined_output"):
        row.pop(name, None)
    row.update(safe_details(span))
    fields = ("public_text", "public_summary", "query", "content", "excerpt")
    if row.get("kind") == "distillation":
        fields += ("title", "summary", "body", "scope", "limitations")
    for field in fields:
        if isinstance(row.get(field), str):
            masked = safe_details({"stdout": row[field]})
            row[field] = masked.pop("stdout")
            row.update(masked)
    args = row.pop("command", None)
    if isinstance(args, str) or isinstance(args, list) and all(isinstance(arg, str) for arg in args):
        # Mask whole argv values before joining, including whitespace and punctuation.
        if isinstance(args, list):
            args = list(args)
            for index, arg in enumerate(args):
                if ((arg.startswith("-u") and ":" in arg) or
                        (arg.startswith("-p") and len(arg) > 2 and args[0].split("/")[-1] in
                         ("mysql", "mysqldump", "mariadb"))):
                    args[index] = arg[:2] + "<redacted>"
                    row["details_redacted"] = True
                    continue
                option, sep, _ = arg.partition("=")
                if arg == "-u" and index and (args[index - 1] == "diff" or
                        _python_switch(args, index)):
                    continue
                if not (_SECRET.match(option + "=x") or option in ("--cookie", "-b")):
                    continue
                if sep:
                    args[index] = option + "=<redacted>"
                elif option.startswith("-") and index + 1 < len(args):
                    args[index + 1] = "<redacted>"
                else:
                    continue
                row["details_redacted"] = True
        clean = safe_details({"command_text": args if isinstance(args, str) else " ".join(args)})
        text = clean.pop("command_text")
        row["command"] = text if isinstance(args, str) else [text] if clean else args
        row.update(clean)
    return row
