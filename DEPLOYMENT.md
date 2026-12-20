# Standalone deployment

## Render backend

1. Create a Cloudinary account and copy the cloud name, API key and API secret.
2. Create a Google Gemini API key.
3. In Render, create a new Blueprint and select this repository; Render will read `render.yaml`.
4. Enter the Gemini and Cloudinary secrets when Render asks for them.
5. Wait for the PostgreSQL, Redis, API and worker services to start.
6. Open `https://wardrobe-stylist-api.onrender.com/health`.

The API migration runs automatically on web-service startup. The Celery worker imports the vision and embedding models during startup, so deploy it on a worker plan with enough memory.

## Mobile app

Set `EXPO_PUBLIC_API_BASE_URL` to the public Render URL, replacing the default hostname in `mobile/eas.json` if Render generates a different name.

```powershell
cd mobile
npm install
npx eas-cli login
npx eas-cli build --platform android --profile production
```

For a local development build, keep `EXPO_PUBLIC_API_BASE_URL` unset and run the app only on the emulator or LAN-connected device. Release builds must use the hosted HTTPS API URL.
