import asyncio
import hashlib
import tempfile
import time
from io import BytesIO
from pathlib import Path
from uuid import uuid4
from urllib.parse import urlparse

from fastapi import UploadFile
import httpx
from PIL import Image

from config import settings

MEDIA_ROOT = Path(settings.media_root).resolve() if settings.media_root else Path(__file__).resolve().parents[1] / "media"
RAW_DIR = MEDIA_ROOT / "raw"
PROCESSED_DIR = MEDIA_ROOT / "processed"

RAW_DIR.mkdir(parents=True, exist_ok=True)
PROCESSED_DIR.mkdir(parents=True, exist_ok=True)

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_IMAGE_PIXELS = 50_000_000

_DECODERS = ("JPEG", "PNG", "WEBP")
# Phone cameras often write multi-picture JPEGs, which the JPEG decoder reports as MPO.
_EXTENSION_BY_FORMAT = {"JPEG": ".jpg", "MPO": ".jpg", "PNG": ".png", "WEBP": ".webp"}


class UploadTooLargeError(ValueError):
    pass


def _validated_extension(data: bytes) -> str:
    """Identify the image from its bytes, as the client's filename and Content-Type are untrusted."""
    try:
        with Image.open(BytesIO(data), formats=_DECODERS) as image:
            image_format = image.format
            width, height = image.size
            image.verify()
    except Image.DecompressionBombError as exc:
        raise UploadTooLargeError(f"Image exceeds {MAX_IMAGE_PIXELS} pixels.") from exc
    except (OSError, SyntaxError, ValueError) as exc:
        raise ValueError("File is not a valid JPEG, PNG or WebP image.") from exc

    # Checked from the header, as the worker would otherwise decode it all into memory.
    if width * height > MAX_IMAGE_PIXELS:
        raise UploadTooLargeError(f"Image exceeds {MAX_IMAGE_PIXELS} pixels.")
    return _EXTENSION_BY_FORMAT[image_format]


def _store_raw_image(data: bytes) -> str:
    if _cloudinary_configured():
        return _cloudinary_upload(data, "wardrobe/raw", "jpg")
    file_name = f"{uuid4().hex}{_validated_extension(data)}"
    (RAW_DIR / file_name).write_bytes(data)
    return f"/media/raw/{file_name}"


async def save_raw_upload(upload_file: UploadFile) -> str:
    contents = await upload_file.read(MAX_UPLOAD_BYTES + 1)
    if len(contents) > MAX_UPLOAD_BYTES:
        raise UploadTooLargeError(f"File exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.")
    return await asyncio.to_thread(_store_raw_image, contents)


def save_processed_image(data: bytes, filename: str | None = None) -> str:
    if _cloudinary_configured():
        ext = Path(filename).suffix.lower().lstrip(".") if filename else "png"
        ext = ext if ext in {"png", "jpg", "jpeg", "webp"} else "png"
        return _cloudinary_upload(data, "wardrobe/processed", ext)
    ext = filename and Path(filename).suffix.lower() or ".png"
    if ext not in {".png", ".jpg", ".jpeg", ".webp"}:
        ext = ".png"

    file_name = filename or f"{uuid4().hex}{ext}"
    target_path = PROCESSED_DIR / file_name
    target_path.write_bytes(data)
    return f"/media/processed/{file_name}"


def delete_media_file(url: str | None) -> None:
    if not url:
        return
    if url.startswith("http"):
        _cloudinary_delete(url)
        return
    if url.startswith("/media/"):
        local_path_from_url(url).unlink(missing_ok=True)


def local_path_from_url(url: str) -> Path:
    if url.startswith("http"):
        suffix = Path(urlparse(url).path).suffix or ".jpg"
        fd, temp_name = tempfile.mkstemp(suffix=suffix)
        Path(temp_name).unlink(missing_ok=True)
        response = httpx.get(url, follow_redirects=True, timeout=60)
        response.raise_for_status()
        Path(temp_name).write_bytes(response.content)
        return Path(temp_name)
    if url.startswith("/media/"):
        relative = url[len("/media/"):].lstrip("/\\")
        return MEDIA_ROOT / relative
    raise ValueError(f"Cannot resolve non-media URL to local path: {url}")


def _cloudinary_configured() -> bool:
    return bool(
        settings.cloudinary_cloud_name
        and settings.cloudinary_api_key
        and settings.cloudinary_api_secret
    )


def _cloudinary_upload(data: bytes, folder: str, extension: str) -> str:
    timestamp = str(int(time.time()))
    signature_text = f"folder={folder}&timestamp={timestamp}{settings.cloudinary_api_secret}"
    signature = hashlib.sha1(signature_text.encode()).hexdigest()

    with httpx.Client(timeout=120) as client:
        response = client.post(
            f"https://api.cloudinary.com/v1_1/{settings.cloudinary_cloud_name}/image/upload",
            data={
                "api_key": settings.cloudinary_api_key,
                "timestamp": timestamp,
                "folder": folder,
                "signature": signature,
                "public_id": uuid4().hex,
            },
            files={"file": (f"upload.{extension}", data)},
        )
    response.raise_for_status()
    return response.json()["secure_url"]


def _cloudinary_public_id(url: str) -> str | None:
    path = urlparse(url).path
    marker = "/upload/"
    if marker not in path:
        return None
    remainder = path.split(marker, 1)[1]
    parts = remainder.split("/")
    parts = parts[1:] if parts and parts[0].startswith("v") else parts
    public_id = Path(remainder).stem
    if parts:
        public_id = "/".join(parts)
        public_id = str(Path(public_id).with_suffix(""))
    return public_id


def _cloudinary_delete(url: str) -> None:
    if not _cloudinary_configured():
        return
    public_id = _cloudinary_public_id(url)
    if not public_id:
        return

    timestamp = str(int(time.time()))
    signature_text = f"public_id={public_id}&timestamp={timestamp}{settings.cloudinary_api_secret}"
    signature = hashlib.sha1(signature_text.encode()).hexdigest()
    with httpx.Client(timeout=30) as client:
        response = client.post(
            f"https://api.cloudinary.com/v1_1/{settings.cloudinary_cloud_name}/image/destroy",
            data={
                "api_key": settings.cloudinary_api_key,
                "timestamp": timestamp,
                "public_id": public_id,
                "signature": signature,
            },
        )
    response.raise_for_status()
