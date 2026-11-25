import os

from dotenv import load_dotenv

load_dotenv()


class Config:
    CORS_ORIGINS = os.getenv("CORS_ORIGINS", "*")
    # Path of the SQLite file. Empty means instance/trip.sqlite3 next to the code.
    DATABASE = os.getenv("DATABASE", "")


class TestConfig(Config):
    TESTING = True
