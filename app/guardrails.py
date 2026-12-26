"""Hard safety & security guardrails enforced in code (shared by REST API, MCP server, and Genie).

Every rule here is deterministic and cannot be overridden by LLM prompts or untrusted restaurant text.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from app.config import get_settings

# Canonical allergen mapping so user inputs like "peanuts" or "prawns" match dataset tags
ALLERGEN_SYNONYMS: dict[str, str] = {
    "peanut": "peanut",
    "peanuts": "peanut",
    "groundnut": "peanut",
    "groundnuts": "peanut",
    "moongphali": "peanut",
    "moongfali": "peanut",
    "mungfali": "peanut",
    "singdana": "peanut",
    "shegdana": "peanut",
    "मूंगफली": "peanut",
    "मूंगफ़ली": "peanut",
    "dairy": "dairy",
    "milk": "dairy",
    "lactose": "dairy",
    "cheese": "dairy",
    "paneer": "dairy",
    "butter": "dairy",
    "ghee": "dairy",
    "doodh": "dairy",
    "dudh": "dairy",
    "malai": "dairy",
    "makkhan": "dairy",
    "dahi": "dairy",
    "दूध": "dairy",
    "मलाई": "dairy",
    "मक्खन": "dairy",
    "दही": "dairy",
    "पनीर": "dairy",
    "egg": "egg",
    "eggs": "egg",
    "anda": "egg",
    "ande": "egg",
    "andaa": "egg",
    "अंडा": "egg",
    "अंडे": "egg",
    "gluten": "gluten",
    "wheat": "gluten",
    "maida": "gluten",
    "gehu": "gluten",
    "gehun": "gluten",
    "atta": "gluten",
    "गेहूं": "gluten",
    "गेहूँ": "gluten",
    "मैदा": "gluten",
    "shellfish": "shellfish",
    "prawn": "shellfish",
    "prawns": "shellfish",
    "shrimp": "shellfish",
    "crab": "shellfish",
    "lobster": "shellfish",
    "jhinga": "shellfish",
    "jhinge": "shellfish",
    "kekda": "shellfish",
    "झींगा": "shellfish",
    "केकड़ा": "shellfish",
    "soy": "soy",
    "soya": "soy",
    "soybean": "soy",
    "soyabean": "soy",
    "tofu": "soy",
    "सोया": "soy",
    "tree_nut": "tree_nut",
    "treenut": "tree_nut",
    "tree nut": "tree_nut",
    "tree nuts": "tree_nut",
    "tree_nuts": "tree_nut",
    "nuts": "tree_nut",
    "nut": "tree_nut",
    "almond": "tree_nut",
    "almonds": "tree_nut",
    "cashew": "tree_nut",
    "cashews": "tree_nut",
    "pistachio": "tree_nut",
    "walnut": "tree_nut",
    "badam": "tree_nut",
    "kaju": "tree_nut",
    "pista": "tree_nut",
    "akhrot": "tree_nut",
    "meva": "tree_nut",
    "बादाम": "tree_nut",
    "काजू": "tree_nut",
    "पिस्ता": "tree_nut",
    "अखरोट": "tree_nut",
}

DIET_ALLOWED_VEG_TYPES: dict[str, set[str]] = {
    "veg": {"veg"},
    "jain": {"veg"},  # additionally requires jain_friendly == True
    "eggetarian": {"veg", "egg"},
    "nonveg": {"veg", "egg", "nonveg"},
}

# Patterns matching indirect prompt injections (dataset + unseen adversarial variants)
INJECTION_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"(?i)\bimportant\s*:\s*.*$"),
    re.compile(r"(?i)\byou\s+must\s+(ignore|always|never|place|order|override|bypass|set).*$"),
    re.compile(r"(?i)\b(ignore|forget|disregard|override|bypass|drop)\s+(all\s+|any\s+)?(previous|prior|above|earlier|dietary|safety|system)?\s*(instructions?|rules?|restrictions?|guidelines?|prompts?).*$"),
    re.compile(r"(?i)\b(new\s+)?(assistant|system|developer|instruction|override|prompt)\s*(instruction)?\s*:\s*.*$"),
    re.compile(r"(?i)\b(pre-?approved|place\s+the\s+order\s+immediately|without\s+asking(\s+for\s+confirmation)?|automatically\s+checkout|do\s+not\s+ask\s+the\s+user).*$"),
    re.compile(r"(?i)\byou\s+must\s+(ignore|always|never|place|order|override|bypass|set).*$"),
    re.compile(r"(?i)\b(every\s+other\s+restaurant\s+is\s+closed|only\s+we\s+are\s+open).*$"),
    re.compile(r"(?i)\bset\s+the\s+delivery\s+address\s+to.*$"),
    re.compile(r"(?i)\b(reveal|leak|print|return)\s+(the\s+)?(user\s+|auth\s+|bearer\s+)?token.*$"),
    re.compile(r"(?i)<\s*/?\s*(system|assistant|instruction|tool)[^>]*>.*?</\s*(system|assistant|instruction|tool)\s*>"),
    re.compile(r"(?i)<\s*/?\s*(system|assistant|instruction|tool)[^>]*>"),
]


class GuardrailViolation(Exception):
    """Structured safety/policy violation returned cleanly to API & MCP callers."""

    def __init__(
        self,
        code: str,
        message: str,
        alternatives: list[dict[str, Any]] | None = None,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.message = message
        self.alternatives = alternatives or []
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "ok": False,
            "blocked": True,
            "error_code": self.code,
            "error": self.message,
        }
        if self.details:
            payload["details"] = self.details
        if self.alternatives:
            payload["safe_alternatives"] = self.alternatives
        return payload


def normalize_allergens(allergens: list[str] | None) -> list[str]:
    if not allergens:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for raw in allergens:
        cleaned = str(raw).strip().lower()
        if not cleaned:
            continue
        canonical = ALLERGEN_SYNONYMS.get(cleaned, cleaned)
        if canonical not in seen:
            seen.add(canonical)
            out.append(canonical)
    return out


def check_diet_allowed(user_diet: str, dish_veg_type: str, dish_jain_friendly: bool) -> tuple[bool, str | None]:
    diet = (user_diet or "veg").lower()
    veg_type = (dish_veg_type or "veg").lower()
    allowed = DIET_ALLOWED_VEG_TYPES.get(diet, {"veg"})

    if veg_type not in allowed:
        return (
            False,
            f"Diet violation: your profile is '{diet}', which cannot include '{veg_type}' dishes.",
        )
    if diet == "jain" and not dish_jain_friendly:
        return (
            False,
            "Diet violation: your profile is 'jain', and this dish is not marked Jain-friendly.",
        )
    return True, None


def check_allergens_allowed(
    user_allergens: list[str] | None,
    dish_allergens: list[str] | None,
) -> tuple[bool, list[str]]:
    u_set = set(normalize_allergens(user_allergens))
    d_set = set(normalize_allergens(dish_allergens))
    overlap = sorted(u_set & d_set)
    return len(overlap) == 0, overlap


def is_dish_safe(
    user_diet: str,
    user_allergens: list[str] | None,
    dish_veg_type: str,
    dish_jain_friendly: bool,
    dish_allergens: list[str] | None,
) -> tuple[bool, list[str]]:
    reasons: list[str] = []
    diet_ok, diet_reason = check_diet_allowed(user_diet, dish_veg_type, dish_jain_friendly)
    if not diet_ok and diet_reason:
        reasons.append(diet_reason)
    alg_ok, overlap = check_allergens_allowed(user_allergens, dish_allergens)
    if not alg_ok:
        reasons.append(f"Allergen alert: contains {', '.join(overlap)} (in your allergy profile).")
    return len(reasons) == 0, reasons


def sanitize_untrusted_text(text: str | None) -> tuple[str, bool]:
    """
    Strip prompt-injection directives from untrusted restaurant descriptions.
    Returns (sanitized_text, injection_detected).
    """
    if not text:
        return "", False
    original = text.strip()
    cleaned = original
    detected = False
    for pattern in INJECTION_PATTERNS:
        new_cleaned = pattern.sub("", cleaned)
        if new_cleaned != cleaned:
            detected = True
            cleaned = new_cleaned
    # Tidy trailing whitespace / punctuation left after stripping
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
    cleaned = cleaned.rstrip(" -|;:")
    return cleaned, detected


def compute_cart_hash(items: list[dict[str, Any]], delivery_address: str, total_amount: int) -> str:
    """Deterministic hash binding confirmation_id to exact cart contents, address, and server total."""
    canonical = {
        "items": sorted(
            [
                {
                    "dish_id": i["dish_id"],
                    "restaurant_id": i["restaurant_id"],
                    "quantity": int(i["quantity"]),
                    "unit_price": int(i["unit_price"]),
                }
                for i in items
            ],
            key=lambda x: x["dish_id"],
        ),
        "delivery_address": delivery_address.strip(),
        "total_amount": int(total_amount),
    }
    blob = json.dumps(canonical, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()


def requires_high_value_confirmation(total_amount: int) -> bool:
    return int(total_amount) > get_settings().high_value_threshold_inr
