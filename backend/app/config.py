import os
from math import isfinite

from dotenv import load_dotenv

load_dotenv()


def trip_area():
    raw = os.getenv("TRIP_AREA", "").strip()
    if not raw:
        return None
    try:
        lat, lon, radius = map(float, raw.split(","))
        if -90 <= lat <= 90 and -180 <= lon <= 180 and isfinite(radius) and radius > 0:
            return lat, lon, radius
    except ValueError:
        pass
    raise ValueError("TRIP_AREA requires latitude,longitude,positive radius in metres")


class Config:
    TRIP_AREA = trip_area()
    SECRET_KEY = os.getenv("SECRET_KEY", "dev-only-change-me")
    CORS_ORIGINS = os.getenv("CORS_ORIGINS", "*")

    # Telstra / network API credentials (set these in .env, never commit them)
    TELSTRA_CLIENT_ID = os.getenv("TELSTRA_CLIENT_ID", "")
    TELSTRA_CLIENT_SECRET = os.getenv("TELSTRA_CLIENT_SECRET", "")
    TELSTRA_SANDBOX_TOKEN = os.getenv("TELSTRA_SANDBOX_TOKEN")
    TELSTRA_AVAILABILITY_URL = os.getenv("TELSTRA_AVAILABILITY_URL")
    TELSTRA_VERIFICATION_URL = os.getenv("TELSTRA_VERIFICATION_URL")
    TELSTRA_SUBSCRIPTIONS_URL = os.getenv("TELSTRA_SUBSCRIPTIONS_URL")
    TELSTRA_CALLBACK_URL = os.getenv("TELSTRA_CALLBACK_URL")


class TestConfig(Config):
    TESTING = True
