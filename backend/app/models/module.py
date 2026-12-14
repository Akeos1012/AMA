from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.models.lesson import LessonStatus, NonEmptyText


class ModuleCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: NonEmptyText
    description: str | None = None
    class_id: NonEmptyText
    # All sections the module is published to; class_id is the primary one.
    class_ids: list[NonEmptyText] | None = None
    subject_id: NonEmptyText
    position: int = Field(default=0, ge=0)


class ModuleUpdateRequest(BaseModel):
    """The subject is fixed once a module exists; its sections can change."""

    model_config = ConfigDict(extra="forbid", strict=True)

    title: NonEmptyText | None = None
    description: str | None = None
    position: int | None = Field(default=None, ge=0)
    class_ids: list[NonEmptyText] | None = Field(default=None, min_length=1)

    def model_post_init(self, __context: object) -> None:
        if not self.model_fields_set:
            raise ValueError("At least one module field must be provided.")
        for field_name in ("title", "position", "class_ids"):
            if field_name in self.model_fields_set and getattr(self, field_name) is None:
                raise ValueError(f"{field_name} cannot be null.")


class ModuleResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    teacher_id: NonEmptyText
    class_id: NonEmptyText
    class_ids: list[NonEmptyText] = Field(default_factory=list)
    subject_id: NonEmptyText
    title: NonEmptyText
    description: str | None = None
    position: int
    status: LessonStatus
    published_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
