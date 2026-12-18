from pathlib import Path
import sys
from urllib.parse import parse_qs, unquote, urlsplit

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from company_identity import company_identity
import notifications
import server


CONFIG = {
    "DISPTCHR_COMPANY_NAME": "North & West Sécurité Inc.",
    "DISPTCHR_DISPLAY_NAME": "North & West",
    "DISPTCHR_MONOGRAM": "NW",
}


def test_defaults_and_explicit_overrides_do_not_leak_environment(monkeypatch):
    assert company_identity({})["monogram"] == "SH"
    company = company_identity({**CONFIG, "API_KEY": "not public"})
    assert company == {"display": "North & West", "name": "North & West Sécurité Inc.", "monogram": "NW"}
    monkeypatch.setattr(notifications, "COMPANY", company)
    monkeypatch.setattr(server, "COMPANY", company)
    message = notifications.email_template("Updated", ["Today"])
    assert "North &amp; West Sécurité Inc." in message and "Skyhawk" not in message
    _, setup = server._manager_mfa_setup("manager@example.invalid")
    uri = urlsplit(setup["otpauth_uri"])
    assert parse_qs(uri.query)["issuer"] == ["North & West Manager"]
    assert unquote(uri.path) == "/North & West Manager:manager@example.invalid"


@pytest.mark.parametrize("invalid", [
    {"DISPTCHR_DISPLAY_NAME": "Example"},
    {**CONFIG, "DISPTCHR_COMPANY_NAME": "A\nB"},
    {**CONFIG, "DISPTCHR_DISPLAY_NAME": "Team:Other"},
    {**CONFIG, "DISPTCHR_COMPANY_NAME": "A" * 65},
    {**CONFIG, "DISPTCHR_MONOGRAM": "Long"},
    {**CONFIG, "DISPTCHR_DISPLAY_NAME": "<b>name</b>"},
])
def test_incomplete_and_unsafe_identity_fails_closed(invalid):
    with pytest.raises(ValueError):
        company_identity(invalid)
