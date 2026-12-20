from uuid import UUID

from fastapi import APIRouter, Depends, Form, HTTPException, UploadFile, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.celery_app import PROCESS_WARDROBE_ITEM_TASK, celery_app
from database import get_db
from models.orm import WardrobeItemORM, IngestionStatus
from schemas.wardrobe import WardrobeItem, WardrobeItemIngestAck, WardrobeItemUpdate
from services.storage import UploadTooLargeError, delete_media_file, save_raw_upload

router = APIRouter(prefix="/wardrobe", tags=["wardrobe"])

# Everything the worker derives from a photo, cleared when the photo is retaken.
_PHOTO_DERIVED_FIELDS = (
    "processed_image_url", "category", "sub_category", "primary_color", "secondary_color",
    "pattern", "fit", "material", "season_tags", "style_embedding",
)


async def _save_upload(image: UploadFile) -> str:
    try:
        return await save_raw_upload(image)
    except UploadTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=415, detail=str(exc))


async def _get_users_item(db: AsyncSession, item_id: UUID, user_id: UUID) -> WardrobeItemORM:
    item = await db.get(WardrobeItemORM, item_id)
    # There's no auth, so this only stops one user's request changing another user's item by mistake.
    if item is None or item.user_id != user_id:
        raise HTTPException(status_code=404, detail="Wardrobe item not found.")
    return item


def _ensure_not_processing(item: WardrobeItemORM) -> None:
    # The worker overwrites the row when it finishes, so changes made now would be lost.
    if item.status in (IngestionStatus.PENDING, IngestionStatus.PROCESSING):
        raise HTTPException(status_code=409, detail="This item is still being processed. Try again when it's done.")


@router.post(
    "/ingest",
    response_model=WardrobeItemIngestAck,
    status_code=status.HTTP_202_ACCEPTED,
)
async def ingest_wardrobe_item(
    image: UploadFile,
    user_id: UUID = Form(...),
    db: AsyncSession = Depends(get_db),
):
    raw_image_url = await _save_upload(image)

    item = WardrobeItemORM(
        user_id=user_id,
        raw_image_url=raw_image_url,
        status=IngestionStatus.PENDING,
    )
    db.add(item)
    await db.commit()
    await db.refresh(item)

    # Queue by name: importing the task module would load rembg, torch and CLIP here.
    celery_app.send_task(PROCESS_WARDROBE_ITEM_TASK, args=[str(item.item_id)])

    return WardrobeItemIngestAck(item_id=item.item_id, status=item.status)


@router.get("/completed", response_model=list[WardrobeItem])
async def get_completed_items(
    user_id: UUID = Query(..., description="User ID to fetch completed wardrobe items for"),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(WardrobeItemORM).where(
        WardrobeItemORM.user_id == user_id,
        WardrobeItemORM.status == IngestionStatus.COMPLETED,
    )
    result = await db.execute(stmt)
    items = result.scalars().all()
    return items


@router.get("/failed", response_model=list[WardrobeItem])
async def get_failed_items(
    user_id: UUID = Query(..., description="User ID to fetch items that need tagging by hand"),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(WardrobeItemORM)
        .where(
            WardrobeItemORM.user_id == user_id,
            WardrobeItemORM.status == IngestionStatus.FAILED,
        )
        .order_by(WardrobeItemORM.created_at.desc())
    )
    result = await db.execute(stmt)
    return result.scalars().all()


@router.get("/{item_id}", response_model=WardrobeItem)
async def get_wardrobe_item(item_id: UUID, db: AsyncSession = Depends(get_db)):
    stmt = select(WardrobeItemORM).where(WardrobeItemORM.item_id == item_id)
    result = await db.execute(stmt)
    item = result.scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=404, detail="Wardrobe item not found.")
    return item


@router.patch("/{item_id}", response_model=WardrobeItem)
async def update_wardrobe_item(
    item_id: UUID,
    changes: WardrobeItemUpdate,
    user_id: UUID = Query(...),
    db: AsyncSession = Depends(get_db),
):
    item = await _get_users_item(db, item_id, user_id)
    _ensure_not_processing(item)
    for field, value in changes.model_dump(exclude_unset=True).items():
        setattr(item, field, value)
    # Tagging a failed item by hand adds it to the closet once the stylist has what it needs.
    if item.status == IngestionStatus.FAILED and item.category and item.sub_category and item.primary_color:
        item.season_tags = item.season_tags or []
        item.status = IngestionStatus.COMPLETED
        item.failure_reason = None
    await db.commit()
    await db.refresh(item)
    return item


@router.delete("/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_wardrobe_item(
    item_id: UUID,
    user_id: UUID = Query(...),
    db: AsyncSession = Depends(get_db),
):
    item = await _get_users_item(db, item_id, user_id)
    image_urls = (item.raw_image_url, item.processed_image_url)
    await db.delete(item)
    await db.commit()
    # Files go after the commit, so a failed delete never leaves a row pointing at missing images.
    for url in image_urls:
        delete_media_file(url)


@router.post(
    "/{item_id}/image",
    response_model=WardrobeItemIngestAck,
    status_code=status.HTTP_202_ACCEPTED,
)
async def retake_wardrobe_item_photo(
    item_id: UUID,
    image: UploadFile,
    user_id: UUID = Form(...),
    db: AsyncSession = Depends(get_db),
):
    item = await _get_users_item(db, item_id, user_id)
    _ensure_not_processing(item)
    raw_image_url = await _save_upload(image)

    old_image_urls = (item.raw_image_url, item.processed_image_url)
    # The worker re-tags from the new photo, so nothing derived from the old one is kept.
    for field in _PHOTO_DERIVED_FIELDS:
        setattr(item, field, None)
    item.raw_image_url = raw_image_url
    item.status = IngestionStatus.PENDING
    item.failure_reason = None
    await db.commit()

    celery_app.send_task(PROCESS_WARDROBE_ITEM_TASK, args=[str(item.item_id)])
    for url in old_image_urls:
        delete_media_file(url)

    return WardrobeItemIngestAck(item_id=item.item_id, status=item.status)
