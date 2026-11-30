import os

from dotenv import load_dotenv

load_dotenv()


class Config:
    CORS_ORIGINS = os.getenv("CORS_ORIGINS", "*")
    TELSTRA_LOCATION_TOKEN = os.getenv("TELSTRA_LOCATION_TOKEN", "")
    # Telstra IoT Network Availability API. Without the ID and secret the route answers 503.
    TELSTRA_CLIENT_ID = os.getenv("TELSTRA_CLIENT_ID", "")
    TELSTRA_CLIENT_SECRET = os.getenv("TELSTRA_CLIENT_SECRET", "")
    TELSTRA_TOKEN_URL = os.getenv("TELSTRA_TOKEN_URL") or (
        "https://prod.okapi.ogw.evolve.okapi.telstra.com"
        "/og-network-auth-prod/api/realms/network-auth/protocol/openid-connect/token")
    TELSTRA_NETWORK_AVAILABILITY_URL = os.getenv("TELSTRA_NETWORK_AVAILABILITY_URL") or (
        "https://prod.okapi.ogw.evolve.okapi.telstra.com"
        "/mobility/products-api/network-availability/v1/status")
    # Path of the SQLite file. Empty means instance/trip.sqlite3 next to the code.
    DATABASE = os.getenv("DATABASE", "")


class TestConfig(Config):
    TESTING = True
    # Tests never use real credentials, whatever the developer's .env holds.
    TELSTRA_CLIENT_ID = ""
    TELSTRA_CLIENT_SECRET = ""
