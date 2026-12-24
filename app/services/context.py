"""Bonus: Time-of-day (IST) & live weather-based food suggestions via Open-Meteo (no API key needed)."""

from __future__ import annotations

import datetime as dt
import time
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.models import User
from app.services import commerce

_WEATHER_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_TTL = 600  # 10 minutes

WMO_LABELS: dict[int, tuple[str, str]] = {
    0: ("Clear sky", "☀️"),
    1: ("Mainly clear", "🌤️"),
    2: ("Partly cloudy", "⛅"),
    3: ("Overcast", "☁️"),
    45: ("Foggy", "🌫️"),
    48: ("Mist", "🌫️"),
    51: ("Light drizzle", "🌦️"),
    53: ("Drizzle", "🌦️"),
    61: ("Light rain", "🌧️"),
    63: ("Rainy", "🌧️"),
    65: ("Heavy rain", "⛈️"),
    80: ("Rain showers", "🌦️"),
    81: ("Heavy showers", "🌧️"),
    95: ("Thunderstorm", "⛈️"),
}


async def fetch_weather(lat: float, lng: float) -> dict[str, Any]:
    key = f"{lat:.2f},{lng:.2f}"
    now_ts = time.time()
    cached = _WEATHER_CACHE.get(key)
    if cached and now_ts - cached[0] < _CACHE_TTL:
        return cached[1]

    fallback = {
        "temperature_c": 26.0,
        "weather_code": 2,
        "condition": "Pleasant",
        "icon": "⛅",
        "is_rainy": False,
        "source": "fallback",
    }
    try:
        url = (
            f"https://api.open-meteo.com/v1/forecast"
            f"?latitude={lat}&longitude={lng}&current=temperature_2m,weather_code,precipitation"
        )
        async with httpx.AsyncClient(timeout=3.5) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            data = resp.json().get("current", {})
            code = int(data.get("weather_code", 2))
            temp = float(data.get("temperature_2m", 26.0))
            precip = float(data.get("precipitation", 0.0))
            label, icon = WMO_LABELS.get(code, ("Partly cloudy", "⛅"))
            info = {
                "temperature_c": round(temp, 1),
                "weather_code": code,
                "condition": label,
                "icon": icon,
                "is_rainy": code in {51, 53, 55, 61, 63, 65, 80, 81, 82, 95} or precip > 0.2,
                "source": "open-meteo",
            }
            _WEATHER_CACHE[key] = (now_ts, info)
            return info
    except Exception:
        return fallback


def ist_now() -> dt.datetime:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30)))


def meal_period_for_hour(hour: int) -> tuple[str, str]:
    if 6 <= hour < 11:
        return "Breakfast", "Start your morning fresh"
    if 11 <= hour < 16:
        return "Lunch", "Quick midday fuel"
    if 16 <= hour < 19:
        return "Evening Snacks", "Chai-time cravings"
    if 19 <= hour < 23:
        return "Dinner", "Unwind with a great dinner"
    return "Late Night", "Midnight munchies"


async def build_contextual_suggestions(db: Session, user: User) -> dict[str, Any]:
    now = ist_now()
    meal_period, subtitle = meal_period_for_hour(now.hour)
    weather = await fetch_weather(user.lat, user.lng)

    if weather["is_rainy"]:
        suggested_cuisine = "Street Food"
        prompt = "It's rainy! Order something hot and spicy under ₹300"
        reason = f"{weather['icon']} {weather['condition']} ({weather['temperature_c']}°C) in {user.city} calls for warm, spicy comfort food."
    elif weather["temperature_c"] >= 32:
        suggested_cuisine = "Healthy"
        prompt = "Light, cooling healthy meal under ₹350"
        reason = f"{weather['icon']} Warm {weather['temperature_c']}°C in {user.city} — something light and refreshing fits best."
    elif meal_period == "Breakfast":
        suggested_cuisine = "South Indian"
        prompt = "Fresh South Indian breakfast under ₹250"
        reason = f"Good morning! Classic light breakfast options in {user.city}."
    elif meal_period == "Evening Snacks":
        suggested_cuisine = "Street Food"
        prompt = "Evening chaat or snack under ₹250"
        reason = f"{subtitle} in {user.city}."
    elif meal_period == "Late Night":
        suggested_cuisine = "Biryani"
        prompt = "Late night biryani or comfort food under ₹400"
        reason = "Open kitchens delivering warm late-night favourites."
    else:
        suggested_cuisine = "North Indian"
        prompt = f"{meal_period} favourites under ₹{min(user.budget, 400)}"
        reason = f"{subtitle} — matched to your {user.diet} profile."

    found = commerce.search_restaurants(
        db=db,
        user=user,
        cuisine=suggested_cuisine,
        max_price=max(250, min(user.budget, 450)),
        open_only=True,
        limit=4,
    )
    if not found["restaurants"]:
        found = commerce.search_restaurants(db=db, user=user, open_only=True, limit=4)

    memory = commerce.get_preference_memory(db, user)

    return {
        "city": user.city,
        "local_time_ist": now.strftime("%I:%M %p"),
        "meal_period": meal_period,
        "weather": weather,
        "suggested_cuisine": suggested_cuisine,
        "headline": f"{meal_period} · {weather['icon']} {weather['temperature_c']}°C {weather['condition']}",
        "reason": reason,
        "suggested_prompt": prompt,
        "recommendations": found["restaurants"][:3],
        "preference_memory": memory,
    }
