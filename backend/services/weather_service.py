import requests
from config import WEATHER_API_KEY, DEFAULT_CITY


def get_weather(city: str = "") -> dict:
    target_city = (city or DEFAULT_CITY).strip()
    if not WEATHER_API_KEY:
        return {
            "text": "Weather is not configured. Add WEATHER_API_KEY (OpenWeatherMap) to backend/.env.",
            "data": None,
        }
    try:
        r = requests.get(
            "https://api.openweathermap.org/data/2.5/weather",
            params={"q": target_city, "appid": WEATHER_API_KEY, "units": "metric"},
            timeout=8,
        )
        if r.status_code == 404:
            return {"text": f"I couldn't find weather data for '{target_city}'.", "data": None}
        if r.status_code == 401:
            return {"text": "Weather API key is invalid. Please check WEATHER_API_KEY in backend/.env.", "data": None}
        r.raise_for_status()
        d = r.json()
        temp = round(d["main"]["temp"])
        feels_like = round(d["main"]["feels_like"])
        humidity = d["main"]["humidity"]
        wind = d["wind"]["speed"]
        desc = d["weather"][0]["description"].capitalize()
        name = d["name"]
        country = d.get("sys", {}).get("country", "")
        loc = f"{name}, {country}" if country else name
        text = (
            f"Weather in {loc}: {temp}°C (feels like {feels_like}°C), "
            f"{desc}, humidity {humidity}%, wind {wind} m/s."
        )
        return {
            "text": text,
            "data": {
                "city": loc,
                "temp": temp,
                "feels_like": feels_like,
                "description": desc,
                "humidity": humidity,
                "wind": wind,
                "icon": d["weather"][0].get("icon", ""),
            },
        }
    except requests.RequestException:
        return {"text": "Unable to fetch weather right now. Please check your internet connection.", "data": None}
