from app import create_app

app = create_app()

if __name__ == "__main__":
    # host 0.0.0.0 so a phone on the same Wi-Fi (Expo Go) can reach the API
    app.run(host="0.0.0.0", port=5000, debug=True)
