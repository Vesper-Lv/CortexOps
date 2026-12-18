#!/usr/bin/env python3
"""Explicit bounded original evidence collection; preserves all source raw bytes."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sys

from lib import daily_evidence as evidence
from lib import daily_sources as src
from lib.daily_jobs import Busy, FileLock, allowed_date


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--date", required=True)
    parser.add_argument("--max-requests", type=int, default=50)
    parser.add_argument("--refresh", action="store_true", help="explicitly recheck existing original evidence")
    parser.add_argument("--retry-failed", action="store_true", help="explicitly retry non-verified originals while reusing successful evidence")
    parser.add_argument("--prepare-only", action="store_true", help="write pending and local metadata evidence without network calls")
    args = parser.parse_args(argv)
    try:
        allowed_date(args.date)
        if not 0 <= args.max_requests <= 100:
            raise ValueError("max-requests must be 0..100")
        with FileLock(args.data_root / "state/daily/locks/worker.lock"), FileLock(args.data_root / "state/daily/locks" / (args.date + ".lock")):
            value = evidence.collect(args.data_root, args.date, max_requests=args.max_requests,
                                     refresh=args.refresh, probe=not args.prepare_only, retry_failed=args.retry_failed)
        print(json.dumps({"date": args.date, "facts": len(value["items"]),
                          "original_verification": dict(Counter(r["original_verification"]["status"] for r in value["items"].values())),
                          "metadata": dict(Counter(r["metadata_evidence"]["status"] for r in value["items"].values())),
                          "evidence_fingerprint": evidence.fingerprint(args.data_root, args.date)}, ensure_ascii=False, indent=2))
        return 0
    except (ValueError, OSError, src.SourceError, Busy) as exc:
        print("FAIL: " + str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
