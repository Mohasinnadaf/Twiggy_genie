import hashlib
import hmac
import secrets
import uuid
import datetime as dt

from fastapi import Depends, HTTPException, Header, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.geo import default_coords_for_city, normalize_city
from app.models import AuthToken, User, utcnow


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2_sha256${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, salt, expected_hex = stored_hash.split("$", 2)
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def issue_token(db: Session, user_id: int, label: str = "session", ttl_hours: int | None = 168) -> str:
    token_str = f"twg_{secrets.token_urlsafe(32)}"
    expires = utcnow() + dt.timedelta(hours=ttl_hours) if ttl_hours else None
    db.add(AuthToken(token=token_str, user_id=user_id, label=label, expires_at=expires))
    db.commit()
    return token_str


def get_user_by_token(db: Session, token: str | None) -> User | None:
    if not token:
        return None
    record = db.query(AuthToken).filter(AuthToken.token == token.strip()).first()
    if not record:
        return None
    if record.expires_at and record.expires_at < utcnow():
        return None
    return db.query(User).filter(User.id == record.user_id).first()


def extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return None


def get_current_user(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> User:
    token = extract_bearer_token(authorization)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization: Bearer <token> header",
            headers={"WWW-Authenticate": "Bearer"},
        )
    user = get_user_by_token(db, token)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def normalize_diet(diet: str | None) -> str:
    if not diet:
        return "veg"
    d = diet.strip().lower().replace("-", "").replace("_", "").replace(" ", "")
    mapping = {
        "veg": "veg",
        "vegetarian": "veg",
        "pureveg": "veg",
        "jain": "jain",
        "eggetarian": "eggetarian",
        "egg": "eggetarian",
        "eggitarian": "eggetarian",
        "nonveg": "nonveg",
        "nonvegetarian": "nonveg",
        "any": "nonveg",
    }
    return mapping.get(d, "veg")


def create_eval_user_and_token(
    db: Session,
    diet: str = "veg",
    allergens: list[str] | None = None,
    city: str = "Bengaluru",
    budget: int = 500,
    address: str | None = None,
) -> tuple[User, str]:
    from app.guardrails import normalize_allergens

    norm_city = normalize_city(city)
    lat, lng = default_coords_for_city(norm_city)
    norm_diet = normalize_diet(diet)
    norm_allergens = normalize_allergens(allergens or [])

    uid = uuid.uuid4().hex[:10]
    user = User(
        email=f"eval_{uid}@eval.twiggy.local",
        name=f"Eval User {uid[:4]}",
        password_hash=hash_password(secrets.token_urlsafe(16)),
        is_eval_user=True,
        city=norm_city,
        address=address or f"City Center, {norm_city}",
        lat=lat,
        lng=lng,
        diet=norm_diet,
        allergens=norm_allergens,
        budget=int(budget) if budget is not None else 500,
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = issue_token(db, user.id, label="eval", ttl_hours=72)
    return user, token
