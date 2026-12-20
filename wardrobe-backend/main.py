from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

from config import settings
from routers import recommendations
from routers.ingestion import router as ingestion_router

app = FastAPI(title="Wardrobe Stylist API")

allowed_origins = [origin.strip() for origin in settings.cors_origins.split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if "*" in allowed_origins else allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(recommendations.router)
app.include_router(ingestion_router)
app.mount("/media", StaticFiles(directory="media"), name="media")

@app.get("/health")
async def health_check():
    return {"status": "ok"}