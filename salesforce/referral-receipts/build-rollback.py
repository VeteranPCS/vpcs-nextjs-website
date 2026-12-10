#!/usr/bin/env python3
"""Bundle the prior website with the reviewed receipt endpoint and stale-tab recovery UI."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

OVERLAY = (
    "app/api/v1/webhooks/quo/receipts/route.ts",
    "salesforce/referral-receipts/gateway.mjs",
    "components/common/useLeadSubmission.ts",
    "components/common/useCustomerSubmission.ts",
    "components/common/CustomerSubmissionFeedback.tsx",
    "components/ContactAgents/ContactAgent.tsx",
    "components/ContactLender/ContactLender.tsx",
)
REF = "refs/heads/receipt-compatible-rollback"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prior", required=True, help="previous website commit (40 hex digits)")
    parser.add_argument("--forward", required=True, help="reviewed forward commit (40 hex digits)")
    parser.add_argument("--output", required=True, type=Path, help="new .bundle file")
    args = parser.parse_args()
    for revision in (args.prior, args.forward):
        if not re.fullmatch(r"[0-9a-f]{40}", revision):
            parser.error("supply complete SHA-1 commit IDs")
    output = args.output.resolve()
    if not output.parent.is_dir() or output.exists():
        parser.error("output must be a new file in an existing directory")
    def git(*command):
        return subprocess.check_output(["git", *command], text=True).strip()

    repo = git("rev-parse", "--show-toplevel")
    for revision in (args.prior, args.forward):
        if git("cat-file", "-t", revision) != "commit":
            parser.error("each source must identify a commit")
    # These existing consumers supply the pinned Redis/Salesforce runtime contract.
    for dependency in ("lib/upstash-env.ts", "lib/salesforce/environment.mjs"):
        if git("rev-parse", args.prior + ":" + dependency) != git("rev-parse", args.forward + ":" + dependency):
            parser.error("review rollback dependency compatibility before building: " + dependency)
    date = git("show", "-s", "--format=%cI", args.forward)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        clone = Path(temp) / "source.git"
        git("clone", "--quiet", "--bare", "--shared", repo, str(clone))
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(temp) / "index"),
                   GIT_AUTHOR_NAME="VeteranPCS Release", GIT_COMMITTER_NAME="VeteranPCS Release",
                   GIT_AUTHOR_EMAIL="release@veteranpcs.invalid", GIT_COMMITTER_EMAIL="release@veteranpcs.invalid",
                   GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)

        def run(*command):
            return subprocess.check_output(["git", "--git-dir", str(clone), *command], env=env, text=True).strip()

        run("read-tree", args.prior)
        for path in OVERLAY:
            entry = run("ls-tree", args.forward, "--", path)
            if not entry.startswith("100644 blob ") or entry.split("\t")[-1] != path:
                parser.error("missing or unexpected forward compatibility file: " + path)
            oid = entry.split()[2]
            run("update-index", "--add", "--cacheinfo", "100644", oid, path)
        tree = run("write-tree")
        message = f"Preserve Quo receipts and customer form recovery on website rollback\n\nPrior: {args.prior}\nForward compatibility source: {args.forward}"
        commit = run("-c", "commit.gpgSign=false", "commit-tree", tree, "-p", args.prior, "-m", message)
        run("update-ref", REF, commit)
        differences = run("diff", "--name-only", args.prior, commit).splitlines()
        if not set(differences).issubset(OVERLAY):
            raise RuntimeError("unexpected rollback tree changes")
        bundle = Path(temp) / "rollback.bundle"
        run("bundle", "create", str(bundle), REF, "^" + args.prior)
        run("bundle", "verify", str(bundle))
        os.link(bundle, output)
        print(json.dumps({"prior": args.prior, "forward": args.forward, "rollback": commit, "tree": tree,
                          "changedFromPrior": differences, "bundleRef": REF}, indent=2))


if __name__ == "__main__":
    main()
