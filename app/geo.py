import math

# Central reference coordinates for each of the 6 dataset cities
CITY_COORDS: dict[str, tuple[float, float]] = {
    "bengaluru": (12.9716, 77.5946),
    "mumbai": (19.0760, 72.8777),
    "delhi": (28.6139, 77.2090),
    "hyderabad": (17.3850, 78.4867),
    "chennai": (13.0827, 80.2707),
    "pune": (18.5204, 73.8567),
}

CITY_DISPLAY: dict[str, str] = {
    "bengaluru": "Bengaluru",
    "bangalore": "Bengaluru",
    "mumbai": "Mumbai",
    "bombay": "Mumbai",
    "delhi": "Delhi",
    "new delhi": "Delhi",
    "hyderabad": "Hyderabad",
    "chennai": "Chennai",
    "madras": "Chennai",
    "pune": "Pune",
}


def normalize_city(city: str | None) -> str:
    if not city:
        return "Bengaluru"
    key = city.strip().lower()
    return CITY_DISPLAY.get(key, city.strip().title())


def default_coords_for_city(city: str | None) -> tuple[float, float]:
    normalized = normalize_city(city).lower()
    return CITY_COORDS.get(normalized, (12.9716, 77.5946))


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance between two lat/lng points in kilometres."""
    r = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lambda = math.radians(lng2 - lng1)
    a = (
        math.sin(d_phi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    )
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def estimate_travel_minutes(
    rest_lat: float,
    rest_lng: float,
    user_lat: float,
    user_lng: float,
    avg_speed_kmh: float = 24.0,
) -> tuple[float, int]:
    """
    Returns (road_distance_km, travel_minutes).
    Uses a 1.25x road-winding factor over Haversine distance + 3 min pickup buffer,
    capped realistically for intra-city comparisons.
    """
    crow_km = haversine_km(rest_lat, rest_lng, user_lat, user_lng)
    road_km = round(crow_km * 1.25, 2)
    minutes = int(math.ceil((road_km / avg_speed_kmh) * 60)) + 3
    return road_km, max(5, minutes)


def estimate_delivery_eta(
    prep_minutes: int,
    rest_lat: float,
    rest_lng: float,
    user_lat: float,
    user_lng: float,
) -> tuple[float, int, int]:
    """Returns (distance_km, travel_minutes, total_eta_minutes)."""
    dist_km, travel_min = estimate_travel_minutes(rest_lat, rest_lng, user_lat, user_lng)
    return dist_km, travel_min, int(prep_minutes) + travel_min
