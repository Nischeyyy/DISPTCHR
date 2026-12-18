"""Public company identity for one isolated deployment. Never expose environment entries."""
import re


def company_identity(env):
    keys = ("DISPTCHR_COMPANY_NAME", "DISPTCHR_DISPLAY_NAME", "DISPTCHR_MONOGRAM")
    if not any(key in env for key in keys):
        return {"name": "Skyhawk Security Services", "display": "Skyhawk", "monogram": "SH"}
    name, display, monogram = (env.get(key, "").strip(" ") for key in keys)
    # Both PDF engines use standard WinAnsi fonts. Also exclude MFA delimiters
    # and control characters before names reach message headers and OTP labels.
    for key, value, limit in zip(keys[:2], (name, display), (64, 24)):
        if not 1 <= len(value) <= limit or not re.fullmatch(r"[A-Za-z0-9À-ÖØ-öø-ÿ][A-Za-z0-9À-ÖØ-öø-ÿ .,'’&()+/-]*", value):
            raise ValueError(f"Set all company identity fields. Check {key} (1–{limit} characters).")
    if not re.fullmatch(r"[A-Z0-9]{1,3}", monogram):
        raise ValueError("Set DISPTCHR_MONOGRAM to 1–3 uppercase letters or digits.")
    return {"name": name, "display": display, "monogram": monogram}
