from datetime import datetime
from uuid import UUID
from typing import Annotated, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from models.orm import IngestionStatus, GarmentCategory, EMBEDDING_DIM

class WardrobeItemCreate(BaseModel):
    """Inbound payload at ingestion — Workflow A step 1, before worker enrichment."""
    user_id: UUID
    raw_image_url: str

class WardrobeItemIngestAck(BaseModel):
    """202 Accepted response body."""
    item_id: UUID
    status: IngestionStatus = IngestionStatus.PENDING

class WardrobeItem(BaseModel):
    """Full read model — general API-facing representation."""
    model_config = ConfigDict(from_attributes=True)

    item_id: UUID
    user_id: UUID
    raw_image_url: str
    processed_image_url: Optional[str] = None
    status: IngestionStatus
    failure_reason: Optional[str] = None

    category: Optional[GarmentCategory] = None
    sub_category: Optional[str] = None
    primary_color: Optional[str] = None
    secondary_color: Optional[str] = None
    pattern: Optional[str] = None
    fit: Optional[str] = None
    material: Optional[str] = None
    season_tags: Optional[list[str]] = None

    created_at: datetime
    updated_at: datetime

class WardrobeItemUpdate(BaseModel):
    """Hand edits from the app. Only the fields the client sends are changed."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    # Lengths match the database columns, so oversized values get a 422, not a database error.
    category: Optional[GarmentCategory] = None
    sub_category: Optional[str] = Field(None, min_length=1, max_length=64)
    primary_color: Optional[str] = Field(None, min_length=1, max_length=32)
    secondary_color: Optional[str] = Field(None, min_length=1, max_length=32)
    pattern: Optional[str] = Field(None, min_length=1, max_length=32)
    fit: Optional[str] = Field(None, min_length=1, max_length=32)
    material: Optional[str] = Field(None, min_length=1, max_length=64)
    season_tags: Optional[list[Annotated[str, Field(min_length=1, max_length=32)]]] = None

    @model_validator(mode="after")
    def keep_fields_the_stylist_needs(self) -> "WardrobeItemUpdate":
        # WardrobeItemLLMView requires these, so they can be changed but not cleared.
        # season_tags is cleared with an empty list instead.
        for name in ("category", "sub_category", "primary_color", "season_tags"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} can't be cleared")
        return self

class WardrobeItemInternal(WardrobeItem):
    """Worker-internal use only — adds the embedding. Never used as a FastAPI response_model."""
    style_embedding: Optional[list[float]] = None

    @field_validator("style_embedding")
    @classmethod
    def validate_dim(cls, v: Optional[list[float]]) -> Optional[list[float]]:
        if v is not None and len(v) != EMBEDDING_DIM:
            raise ValueError(f"Embedding must be {EMBEDDING_DIM}-dim, got {len(v)}")
        return v

class WardrobeItemLLMView(BaseModel):
    """
    Minimal projection sent into LLM context window for Workflow B.
    Deliberately excludes URLs/timestamps/embedding to keep token cost down.
    """
    model_config = ConfigDict(from_attributes=True)

    item_id: UUID
    # Nullable in the DB: rows from before category was schema-constrained may have
    # none, and one such row must not fail the recommendation for the whole wardrobe.
    category: Optional[GarmentCategory] = None
    sub_category: str
    primary_color: str
    pattern: Optional[str] = None
    fit: Optional[str] = None
    season_tags: list[str] = Field(default_factory=list)