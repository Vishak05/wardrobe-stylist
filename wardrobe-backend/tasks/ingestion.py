import asyncio
import logging
from pathlib import Path

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from rembg import remove
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from config import settings
from core.celery_app import PROCESS_WARDROBE_ITEM_TASK, celery_app
from models.orm import WardrobeItemORM, IngestionStatus
from schemas.wardrobe_metadata import VisionMetadata
from services.embedding import generate_image_embedding
from services.storage import MEDIA_ROOT, local_path_from_url, save_processed_image

logger = logging.getLogger(__name__)
client = genai.Client(api_key=settings.gemini_api_key)

# Each task runs on its own event loop, and a pooled connection can't outlive the
# loop it was opened on, so the worker opens a fresh connection per session.
_engine = create_async_engine(settings.async_database_url, poolclass=NullPool)
WorkerSessionLocal = async_sessionmaker(_engine, expire_on_commit=False)

GEMINI_MAX_RETRIES = 3
GEMINI_RETRY_BASE_SECONDS = 15

VISION_SYSTEM_INSTRUCTION = (
    "You are a garment image metadata extractor. Given a clothing photo, return a JSON object "
    "with category, sub_category, primary_color, pattern, fit, material, formality_score, "
    "and weather_suitability. Use only the information visible in the image."
)


def _extract_metadata(processed_image_path: Path) -> VisionMetadata:
    with processed_image_path.open("rb") as image_file:
        image_bytes = image_file.read()

    response = client.models.generate_content(
        model=settings.gemini_model,
        contents=[
            types.Part.from_bytes(data=image_bytes, mime_type="image/png"),
            "Analyze the attached clothing image and return structured metadata.",
        ],
        config=types.GenerateContentConfig(
            system_instruction=VISION_SYSTEM_INSTRUCTION,
            response_mime_type="application/json",
            response_schema=VisionMetadata,
        ),
    )

    return response.parsed


def _is_transient_gemini_error(exc: Exception) -> bool:
    """Server errors (such as 503 high demand) and rate limits are worth retrying."""
    return isinstance(exc, genai_errors.ServerError) or (
        isinstance(exc, genai_errors.ClientError) and exc.code == 429
    )


async def _process_wardrobe_item(item_id: str, can_retry: bool = False) -> None:
    async with WorkerSessionLocal() as db:
        stmt = select(WardrobeItemORM).where(WardrobeItemORM.item_id == item_id)
        result = await db.execute(stmt)
        item = result.scalar_one_or_none()

        if item is None:
            logger.error("Wardrobe item not found for ingestion: %s", item_id)
            return

        await db.execute(
            update(WardrobeItemORM)
            .where(WardrobeItemORM.item_id == item_id)
            .values(status=IngestionStatus.PROCESSING)
        )
        await db.commit()

        # Results that don't depend on Gemini. They're saved even if tagging fails,
        # so the user can tag the item by hand with the cut-out photo already done.
        partial_results: dict = {}
        try:
            raw_path = local_path_from_url(item.raw_image_url)
            with raw_path.open("rb") as raw_image_file:
                input_bytes = raw_image_file.read()

            output_bytes = remove(input_bytes)
            processed_image_url = save_processed_image(output_bytes, raw_path.with_suffix(".png").name)
            partial_results["processed_image_url"] = processed_image_url
            processed_path = MEDIA_ROOT / processed_image_url.lstrip("/media/")
            partial_results["style_embedding"] = generate_image_embedding(processed_path)
            metadata = _extract_metadata(processed_path)

            await db.execute(
                update(WardrobeItemORM)
                .where(WardrobeItemORM.item_id == item_id)
                .values(
                    **partial_results,
                    category=metadata.category,
                    sub_category=metadata.sub_category,
                    primary_color=metadata.primary_color,
                    pattern=metadata.pattern,
                    fit=metadata.fit,
                    material=metadata.material,
                    season_tags=metadata.weather_suitability,
                    status=IngestionStatus.COMPLETED,
                )
            )
            await db.commit()
        except Exception as exc:
            # A database error aborts the transaction, so the update below would fail too.
            await db.rollback()
            if can_retry and _is_transient_gemini_error(exc):
                # Leave it processing: the task schedules another attempt.
                logger.warning("Temporary Gemini error for item %s, will retry: %s", item_id, exc)
                raise
            logger.exception("Failed processing wardrobe item %s", item_id)
            await db.execute(
                update(WardrobeItemORM)
                .where(WardrobeItemORM.item_id == item_id)
                .values(status=IngestionStatus.FAILED, failure_reason=str(exc), **partial_results)
            )
            await db.commit()
            raise


@celery_app.task(bind=True, name=PROCESS_WARDROBE_ITEM_TASK, max_retries=GEMINI_MAX_RETRIES)
def process_wardrobe_item_task(self, item_id: str) -> None:
    can_retry = self.request.retries < self.max_retries
    try:
        # psycopg's async mode can't use the ProactorEventLoop that Windows defaults to.
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            runner.run(_process_wardrobe_item(item_id, can_retry=can_retry))
    except Exception as exc:
        if can_retry and _is_transient_gemini_error(exc):
            # Waits 15s, 30s, then 60s, and the worker is free for other tasks meanwhile.
            raise self.retry(exc=exc, countdown=GEMINI_RETRY_BASE_SECONDS * 2 ** self.request.retries)
        raise
