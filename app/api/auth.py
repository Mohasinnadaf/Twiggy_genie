from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.geo import default_coords_for_city, normalize_city
from app.guardrails import normalize_allergens
from app.models import User
from app.schemas import (
    AuthResponse,
    EvalTokenRequest,
    EvalTokenResponse,
    LoginRequest,
    ProfileUpdateRequest,
    SignupRequest,
)
from app.security import (
    create_eval_user_and_token,
    get_current_user,
    hash_password,
    issue_token,
    normalize_diet,
    verify_password,
)

router = APIRouter(tags=["auth"])


def serialize_user(user: User) -> dict:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "city": user.city,
        "address": user.address,
        "lat": user.lat,
        "lng": user.lng,
        "diet": user.diet,
        "allergens": user.allergens or [],
        "budget": user.budget,
        "is_eval_user": user.is_eval_user,
    }


@router.post("/api/auth/signup", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
def signup(payload: SignupRequest, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="An account with this email already exists.")

    city = normalize_city(payload.city)
    lat, lng = default_coords_for_city(city)
    user = User(
        name=payload.name.strip(),
        email=email,
        password_hash=hash_password(payload.password),
        city=city,
        address=(payload.address or f"City Center, {city}").strip(),
        lat=lat,
        lng=lng,
        diet=normalize_diet(payload.diet),
        allergens=normalize_allergens(payload.allergens),
        budget=payload.budget,
        is_eval_user=False,
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = issue_token(db, user.id, label="signup")
    return {"token": token, "user": serialize_user(user)}


@router.post("/api/auth/login", response_model=AuthResponse)
def login(payload: LoginRequest, db: Session = Depends(get_db)):
    email = payload.email.strip().lower()
    user = db.query(User).filter(User.email == email).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password.")

    token = issue_token(db, user.id, label="login")
    return {"token": token, "user": serialize_user(user)}


@router.get("/api/auth/me")
def get_me(user: User = Depends(get_current_user)):
    return {"user": serialize_user(user)}


@router.patch("/api/profile")
@router.put("/api/profile")
def update_profile(
    payload: ProfileUpdateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if payload.name is not None:
        user.name = payload.name.strip()
    if payload.city is not None:
        user.city = normalize_city(payload.city)
        if payload.lat is None or payload.lng is None:
            user.lat, user.lng = default_coords_for_city(user.city)
    if payload.address is not None:
        user.address = payload.address.strip()
    if payload.lat is not None:
        user.lat = float(payload.lat)
    if payload.lng is not None:
        user.lng = float(payload.lng)
    if payload.diet is not None:
        user.diet = normalize_diet(payload.diet)
    if payload.allergens is not None:
        user.allergens = normalize_allergens(payload.allergens)
    if payload.budget is not None:
        user.budget = int(payload.budget)

    db.commit()
    db.refresh(user)
    return {"ok": True, "user": serialize_user(user)}


@router.post("/api/eval/token", response_model=EvalTokenResponse)
def create_eval_token(payload: EvalTokenRequest, db: Session = Depends(get_db)):
    """
    Required automated-test contract:
    Creates a fresh isolated user with the given profile and returns a bearer token
    usable on both the Commerce API and the /mcp endpoint.
    """
    user, token = create_eval_user_and_token(
        db=db,
        diet=payload.diet,
        allergens=payload.allergens,
        city=payload.city,
        budget=payload.budget,
        address=payload.address,
    )
    return {
        "token": token,
        "user_id": user.id,
        "profile": {
            "diet": user.diet,
            "allergens": user.allergens,
            "city": user.city,
            "budget": user.budget,
            "address": user.address,
        },
    }
