from flask import Flask, jsonify
from flask_cors import CORS
from werkzeug.exceptions import HTTPException, NotFound

from .config import Config


def create_app(config_class: type[Config] = Config) -> Flask:
    app = Flask(__name__)
    app.config.from_object(config_class)

    # Allow the Expo app (and web preview) to call the API during development
    CORS(app, resources={r"/api/*": {"origins": app.config["CORS_ORIGINS"]}})

    @app.errorhandler(HTTPException)
    def json_error(error):
        """Every error is JSON: {"error": "..."}."""
        unknown_route = isinstance(error, NotFound) and error.description == NotFound.description
        return jsonify(error="No such API route." if unknown_route else error.description), error.code

    from . import alerts
    from .authentication import auth
    from .db import Database, system_clock
    from .docs import docs
    from .groups import groups
    from .network_availability import network_availability
    from .push import push
    from .routes import api
    from .telstra import telstra

    app.config.setdefault("CLOCK", system_clock)
    app.extensions["db"] = Database(app.config.get("DATABASE") or f"{app.instance_path}/trip.sqlite3")

    for blueprint in (api, auth, push, groups, telstra, network_availability, docs):
        app.register_blueprint(blueprint, url_prefix="/api")

    if not app.testing:
        alerts.start_timer(app)
    return app
