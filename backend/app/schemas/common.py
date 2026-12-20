"""Shared Pydantic schema helpers."""

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.enums import LocationSource


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)


class GeoLocation(StrictModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    label: str | None = Field(default=None, max_length=300)
    country_code: str | None = Field(default=None, min_length=2, max_length=2)
    location_source: LocationSource = LocationSource.unknown

    @field_validator("label")
    @classmethod
    def _clean_label(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("country_code", mode="before")
    @classmethod
    def _normalize_country(cls, value: str | None) -> str | None:
        if value is None or not isinstance(value, str):
            return value
        cleaned = value.strip().upper()
        if len(cleaned) != 2 or not cleaned.isalpha():
            raise ValueError("country_code must be two letters")
        return cleaned
