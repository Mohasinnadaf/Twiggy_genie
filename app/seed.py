"""Idempotent database seeder preserving exact Twiggy Genie dataset IDs (R001-R120, D0001-D3000)."""

import json
from pathlib import Path
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import SessionLocal, init_db
from app.models import Dish, Restaurant, User
from app.security import hash_password


def _resolve_dataset_dir() -> Path:
    settings = get_settings()
    base = Path(settings.dataset_dir)
    if base.exists():
        return base
    # Fallback relative to repo root
    repo_root = Path(__file__).resolve().parent.parent
    return repo_root / "twiggy_genie_v1"


def seed_database(db: Session, force_demo_user: bool = True) -> dict[str, int]:
    dataset_dir = _resolve_dataset_dir()
    restaurants_path = dataset_dir / "restaurants.json"
    dishes_path = dataset_dir / "dishes.json"

    if not restaurants_path.exists() or not dishes_path.exists():
        raise FileNotFoundError(f"Dataset files not found in {dataset_dir}")

    restaurants_inserted = 0
    dishes_inserted = 0

    existing_r_ids = {row[0] for row in db.query(Restaurant.id).all()}
    with open(restaurants_path, "r", encoding="utf-8") as f:
        restaurants_data = json.load(f)

    for r in restaurants_data:
        if r["id"] in existing_r_ids:
            continue
        db.add(
            Restaurant(
                id=r["id"],
                name=r["name"],
                city=r["city"],
                cuisine=r["cuisine"],
                description=r.get("description", ""),
                lat=float(r["lat"]),
                lng=float(r["lng"]),
                rating=float(r["rating"]),
                open_hours=r.get("open_hours", "10:00-23:00"),
                is_open=bool(r.get("is_open", True)),
                price_band=int(r.get("price_band", 2)),
            )
        )
        restaurants_inserted += 1
    db.commit()

    existing_d_ids = {row[0] for row in db.query(Dish.id).all()}
    with open(dishes_path, "r", encoding="utf-8") as f:
        dishes_data = json.load(f)

    batch = []
    for d in dishes_data:
        if d["id"] in existing_d_ids:
            continue
        batch.append(
            Dish(
                id=d["id"],
                restaurant_id=d["restaurant_id"],
                name=d["name"],
                veg_type=str(d.get("veg_type", "veg")).lower(),
                jain_friendly=bool(d.get("jain_friendly", False)),
                spice_level=int(d.get("spice_level", 2)),
                allergens=[str(a).strip().lower() for a in (d.get("allergens") or []) if str(a).strip()],
                price=int(d["price"]),
                prep_minutes=int(d.get("prep_minutes", 15)),
                rating=float(d.get("rating", 4.0)),
            )
        )
        dishes_inserted += 1
        if len(batch) >= 500:
            db.bulk_save_objects(batch)
            db.commit()
            batch.clear()
    if batch:
        db.bulk_save_objects(batch)
        db.commit()

    # Seed one friendly demo account for instant manual exploration
    if force_demo_user and not db.query(User).filter(User.email == "demo@twiggy.ai").first():
        db.add(
            User(
                email="demo@twiggy.ai",
                name="Aarav (Demo)",
                password_hash=hash_password("demo1234"),
                city="Bengaluru",
                address="Indiranagar 100 Feet Road, Bengaluru",
                lat=12.9784,
                lng=77.6408,
                diet="veg",
                allergens=["peanut"],
                budget=500,
                is_eval_user=False,
            )
        )
        db.commit()

    return {
        "restaurants_inserted": restaurants_inserted,
        "dishes_inserted": dishes_inserted,
        "restaurants_total": db.query(Restaurant).count(),
        "dishes_total": db.query(Dish).count(),
    }


if __name__ == "__main__":
    init_db()
    with SessionLocal() as session:
        summary = seed_database(session)
        print("Seed complete:", summary)
