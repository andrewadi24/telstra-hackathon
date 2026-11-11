import os

from dotenv import load_dotenv

load_dotenv()


class Config:
    SECRET_KEY = os.getenv("SECRET_KEY", "dev-only-change-me")
    CORS_ORIGINS = os.getenv("CORS_ORIGINS", "*")

    # Telstra / network API credentials (set these in .env, never commit them)
    TELSTRA_CLIENT_ID = os.getenv("TELSTRA_CLIENT_ID", "")
    TELSTRA_CLIENT_SECRET = os.getenv("TELSTRA_CLIENT_SECRET", "")


class TestConfig(Config):
    TESTING = True
