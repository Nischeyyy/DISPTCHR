"""Versioned onboarding terms. Each publication or withdrawal appends a new revision."""
import hashlib
import json

from fastapi import HTTPException
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError


class AgreementTerms(BaseModel):
    model_config = {"str_strip_whitespace": True, "str_min_length": 1,
                    "str_max_length": 100000, "extra": "forbid"}
    employment: str
    confidentiality: str
    safety: str


class Publication(BaseModel):
    model_config = {"extra": "forbid"}
    expected_revision: int = Field(ge=0, strict=True)
    terms: AgreementTerms | None
    confirmed: bool = Field(strict=True)


def content_digest(company, terms):
    content = json.dumps({"company": company, "terms": terms}, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(content.encode()).hexdigest()


async def current(db, session=None):
    return await db.agreement_versions.find_one({}, sort=[("_id", -1)], session=session)


def public_version(row):
    if not row or not row["terms"]:
        return None
    if row["digest"] != content_digest(row["company"], row["terms"]):
        raise HTTPException(503, "Agreement copy unavailable. Contact your administrator.")
    return {"revision": row["_id"], **{k: row[k] for k in ("terms", "company", "published_at", "digest")}}


async def settings(db):
    row = await current(db)
    return {"revision": row["_id"] if row else 0, "version": public_version(row),
            "changed_at": row["published_at"] if row else None,
            "changed_by": row["actor"]["name"] if row else None}


async def publish(db, body, actor, company, now):
    if not body.confirmed or not actor.get("id") or actor["id"] == "control-panel-service":
        raise HTTPException(403, "A director or board member must confirm this change.")
    conflict = "Agreement settings changed. Reload the page before publishing."
    row = await current(db)
    if body.expected_revision != (row["_id"] if row else 0):
        raise HTTPException(409, conflict)
    terms = body.terms.model_dump() if body.terms else None
    if terms is None and not (row and row["terms"]):
        raise HTTPException(409, "There is no active agreement to withdraw.")
    digest = content_digest(company, terms)
    if row and row["digest"] == digest:
        raise HTTPException(409, "This version is already published.")
    revision = body.expected_revision + 1
    try:
        # The unique revision also rejects concurrent edits from two settings pages.
        await db.agreement_versions.insert_one({
            "_id": revision, "terms": terms, "company": company, "actor": actor,
            "digest": digest, "published_at": now,
        })
    except DuplicateKeyError as exc:
        raise HTTPException(409, conflict) from exc
    return {"revision": revision, "published": terms is not None}


async def guard_copy(db, user, company):
    record = await db.onboarding.find_one({"user_id": user["id"]}, {"agreement_receipt": 1, "agreements_signed": 1})
    receipt = (record or {}).get("agreement_receipt")
    if receipt:
        version = public_version(await db.agreement_versions.find_one({"_id": receipt["revision"]}))
        if not version or version["digest"] != receipt["digest"]:
            raise HTTPException(503, "Signed agreement copy unavailable. Contact your administrator.")
    else:
        version = public_version(await current(db))
        if version and version["company"] != company:
            version = None
    return {"version": version, "receipt": receipt, "name": user.get("full_name"),
            "legacy": bool((record or {}).get("agreements_signed") and not receipt)}


async def accept(db, body, guard, company, now, session):
    version = public_version(await current(db, session))
    if (not version or version["company"] != company or version["revision"] != body.revision
            or version["digest"] != body.digest):
        raise HTTPException(409, "Agreement terms changed. Reopen this step to review the current version.")
    name = guard.get("full_name", "").strip()
    if not name or " ".join(name.split()).casefold() != " ".join(body.name.split()).casefold():
        raise HTTPException(422, "Type the full name shown on your account.")
    return {"revision": body.revision, "digest": version["digest"], "signed_at": now,
            "signed_by": name, "guard_id": guard["id"], "company": company}
