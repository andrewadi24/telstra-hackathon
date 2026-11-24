from flask import Flask
from flask_cors import CORS

from .config import Config


def create_app(config_class: type[Config] = Config) -> Flask:
    app = Flask(__name__)
    app.config.from_object(config_class)

    # Allow the Expo app (and web preview) to call the API during development
    CORS(app, resources={r"/api/*": {"origins": app.config["CORS_ORIGINS"]}})

    from .docs import docs
    from .routes import api
    from .trip_api import setup_monitoring, trip

    app.register_blueprint(api, url_prefix="/api")
    app.register_blueprint(trip, url_prefix="/api")
    app.register_blueprint(docs, url_prefix="/api")
    setup_monitoring(app)
    return app
