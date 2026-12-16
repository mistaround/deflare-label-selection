"""Replace measure() with a calibrated flare metric. Higher = more flare."""

from math import isfinite

from PIL import ImageChops, ImageStat

VERSION = "bright-tail-v1"


def measure(image):
    # Mean excess luminance above 160, normalized to [0,1].
    hist = image.convert("L").histogram()
    return sum((i - 160) * hist[i] for i in range(161, 256)) / (95 * sum(hist))


def evaluate(lq, candidates, threshold, max_gap):
    baseline = measure(lq)
    scores = []
    for index, gt in candidates:
        value = measure(gt)
        # Penalize global changes so darkening the whole scene is costly.
        mae = sum(ImageStat.Stat(ImageChops.difference(lq, gt)).mean) / (3 * 255)
        delta = baseline - value
        score = delta - mae
        if not isfinite(score):
            raise ValueError("invalid metric")
        scores.append(
            {"index": index, "gt": value, "delta": delta, "mae": mae, "score": score}
        )
    scores.sort(key=lambda x: -x["score"])
    for s in scores:
        s["gap"] = scores[0]["score"] - s["score"]
        s["passed"] = s["score"] >= threshold and s["gap"] <= max_gap
    kept = [s for s in scores if s["passed"]]
    tie = len(kept) > 1 and kept[1]["gap"] < 1e-9
    best = kept[0]["index"] if kept and not tie else None
    return {
        "lq": baseline,
        "scores": scores,
        "best_index": best,
        "decision": "accepted" if best is not None else "uncertain",
        "reason": "并列，需复核"
        if tie
        else ("无入围候选" if not kept else f"{len(kept)} 个入围"),
    }
