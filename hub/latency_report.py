"""Summarises where caption time went, from the transcript logs live_engine.py writes.

    python3 latency_report.py                 # newest log in hub/logs
    python3 latency_report.py logs/20261231-2300.jsonl

Each line of the log has a "lat" entry (seconds): 말끝→확정 (speaker stopped -> sentence complete:
speech recognition + waiting for the sentence end), 번역, 순서대기, 전송, 합계 (speaker stopped ->
caption sent). Prepared (원고) sentences have no translation call, so they are counted separately.
"""

import json
import statistics
import sys
from pathlib import Path


def pct(vals, p):
    vals = sorted(vals)
    return vals[min(len(vals) - 1, int(len(vals) * p))]


def line(name, vals):
    if not vals:
        return f"  {name:<14} (자료 없음)"
    return f"  {name:<14} 중앙값 {statistics.median(vals):.1f}s · 90% {pct(vals, .9):.1f}s · 최대 {max(vals):.1f}s  (n={len(vals)})"


def main() -> None:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if path is None:
        logs = sorted((Path(__file__).resolve().parent / "logs").glob("*.jsonl"))
        if not logs:
            sys.exit("로그가 없습니다 (hub/logs)")
        path = logs[-1]
    rows = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]
    lats = [r["lat"] for r in rows if r.get("lat")]
    print(f"{path.name}: 문장 {len(rows)}개, 시간 기록 {len(lats)}개")
    live = [l for l in lats if not l.get("원고")]
    prepared = [l for l in lats if l.get("원고")]
    for title, group in (("즉석 번역 문장", live), ("준비된(원고) 문장", prepared)):
        print(f"\n[{title}] {len(group)}개")
        for key in ("말끝→확정", "번역", "순서대기", "전송", "합계"):
            print(line(key, [l[key] for l in group if key in l]))
    reasons = {}
    for l in lats:
        reasons[l["확정이유"]] = reasons.get(l["확정이유"], 0) + 1
    print("\n문장이 확정된 이유:", ", ".join(f"{k} {v}" for k, v in reasons.items()))
    print("(말끝→확정은 화자가 실제로 멈춘 문장에서만 잰 값입니다. 문장이 이어지는 중이면 기록하지 않습니다.)")


if __name__ == "__main__":
    main()
