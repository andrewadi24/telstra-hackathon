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

    from .authentication import auth
    from .docs import docs
    from .push import push
    from .routes import api
    from .trip_api import setup_monitoring, trip

    app.register_blueprint(api, url_prefix="/api")
    app.register_blueprint(trip, url_prefix="/api")
    app.register_blueprint(docs, url_prefix="/api")
    app.register_blueprint(auth, url_prefix="/api")
    app.register_blueprint(push, url_prefix="/api")
    setup_monitoring(app)
    return app
