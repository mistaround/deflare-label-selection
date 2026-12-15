"""Return [0,1] or None. Higher means more flare / better GT respectively."""


def flare_presence(original):
    return None


def gt_quality(original, candidate):
    return None


def evaluate(original, candidate, threshold):
    presence = flare_presence(original)
    quality = gt_quality(original, candidate) if candidate else None
    decision = "unavailable"
    if presence is not None and presence < threshold:
        decision = "no_flare"
    elif quality is not None:
        decision = "accepted" if quality >= threshold else "rejected"
    return {"presence": presence, "quality": quality, "decision": decision}
