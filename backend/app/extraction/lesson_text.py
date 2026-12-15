from typing import Any
from pydantic import BaseModel, ConfigDict, Field


class InsufficientLessonContentError(Exception):
    """Raised when a lesson lacks sufficient substantive educational content to generate a quiz."""

    def __init__(self, message: str, details: dict[str, Any] | None = None):
        super().__init__(message)
        self.message = message
        self.details = details or {}


class ExtractedPassage(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    block_index: int = Field(ge=0)
    block_type: str
    heading_level: int | None = None
    text: str
    source_lesson_id: str | None = None
    source_lesson_title: str | None = None


class ExtractedLessonContent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    lesson_id: str
    title: str
    topic: str
    learning_objectives: list[str] = Field(default_factory=list)
    passages: list[ExtractedPassage]
    full_text: str
    word_count: int

    def get_passage_by_index(
        self,
        index: int,
        source_lesson_id: str | None = None,
    ) -> ExtractedPassage | None:
        for passage in self.passages:
            if passage.block_index == index and (
                source_lesson_id is None
                or passage.source_lesson_id == source_lesson_id
            ):
                return passage
        return None


def evidence_id_for_passage(lesson_id: str, block_index: int) -> str:
    """Return a deterministic evidence ID scoped to one extracted lesson."""
    return f"lesson:{lesson_id}:block:{block_index}"


def evidence_id_for_extracted_passage(
    lesson: ExtractedLessonContent,
    passage: ExtractedPassage,
) -> str:
    return evidence_id_for_passage(
        passage.source_lesson_id or lesson.lesson_id,
        passage.block_index,
    )


def combine_extracted_lessons(
    lessons: list[ExtractedLessonContent],
    *,
    title: str | None = None,
) -> ExtractedLessonContent:
    if not lessons:
        raise ValueError("At least one lesson is required.")

    passages: list[ExtractedPassage] = []
    objectives: list[str] = []
    topics: list[str] = []
    full_text_parts: list[str] = []

    for lesson in lessons:
        if lesson.topic and lesson.topic not in topics:
            topics.append(lesson.topic)
        for objective in lesson.learning_objectives:
            if objective not in objectives:
                objectives.append(objective)
        for passage in lesson.passages:
            passages.append(
                passage.model_copy(
                    update={
                        "source_lesson_id": lesson.lesson_id,
                        "source_lesson_title": lesson.title,
                    }
                )
            )
        full_text_parts.append(
            f"Lesson: {lesson.title}\n{lesson.full_text}"
        )

    return ExtractedLessonContent(
        lesson_id=lessons[0].lesson_id,
        title=title or (lessons[0].title if len(lessons) == 1 else "Selected lessons"),
        topic=" / ".join(topics) or "Selected lessons",
        learning_objectives=objectives,
        passages=passages,
        full_text="\n\n".join(full_text_parts),
        word_count=sum(lesson.word_count for lesson in lessons),
    )


def extract_lesson_text(
    lesson_data: dict[str, Any],
    min_word_count: int = 15,
    lesson_id: str | None = None,
) -> ExtractedLessonContent:
    """
    Extracts and normalizes educational text from structured lesson blocks.

    Handles HeadingBlock, ParagraphBlock, and BulletListBlock.
    Discards whitespace-only items.
    Preserves block indices and section hierarchy for grounding verification.
    Raises InsufficientLessonContentError if educational content is empty or below threshold.
    """
    resolved_lesson_id = lesson_id or str(
        lesson_data.get("id") or lesson_data.get("lesson_id") or "unknown"
    )
    title = str(lesson_data.get("title") or "").strip()
    topic = str(lesson_data.get("topic") or "").strip()
    learning_objectives = lesson_data.get("learning_objectives") or []
    if not isinstance(learning_objectives, list):
        raise ValueError("Stored lesson learning objectives must be a list.")

    raw_content = lesson_data.get("content")
    if isinstance(raw_content, dict):
        raw_blocks = raw_content.get("blocks", [])
    elif hasattr(raw_content, "blocks"):
        raw_blocks = raw_content.blocks
    else:
        raw_blocks = []

    if not isinstance(raw_blocks, (list, tuple)):
        raw_blocks = []

    passages: list[ExtractedPassage] = []
    formatted_sections: list[str] = []

    # If title and topic exist, include them as preamble context
    preamble_parts: list[str] = []
    if title:
        preamble_parts.append(f"Lesson Title: {title}")
    if topic:
        preamble_parts.append(f"Topic: {topic}")
    if preamble_parts:
        formatted_sections.append("\n".join(preamble_parts))

    for idx, raw_block in enumerate(raw_blocks):
        # Support both dict and pydantic block objects
        if hasattr(raw_block, "model_dump"):
            block_dict = raw_block.model_dump()
        elif isinstance(raw_block, dict):
            block_dict = raw_block
        else:
            continue

        b_type = block_dict.get("type")

        if b_type == "heading":
            text = str(block_dict.get("text") or "").strip()
            level = block_dict.get("level", 1)
            if text:
                prefix = "#" * max(1, min(3, int(level) if isinstance(level, (int, float)) else 1))
                passages.append(
                    ExtractedPassage(
                        block_index=idx,
                        block_type="heading",
                        heading_level=int(level) if isinstance(level, (int, float)) else 1,
                        text=text,
                    )
                )
                formatted_sections.append(f"{prefix} {text}")

        elif b_type == "paragraph":
            text = str(block_dict.get("text") or "").strip()
            if text:
                passages.append(
                    ExtractedPassage(
                        block_index=idx,
                        block_type="paragraph",
                        text=text,
                    )
                )
                formatted_sections.append(text)

        elif b_type == "bullet_list":
            items = block_dict.get("items", [])
            valid_items: list[str] = []
            if isinstance(items, (list, tuple)):
                for item in items:
                    clean_item = str(item or "").strip()
                    if clean_item:
                        valid_items.append(clean_item)
            if valid_items:
                joined_text = "\n".join(f"- {it}" for it in valid_items)
                passages.append(
                    ExtractedPassage(
                        block_index=idx,
                        block_type="bullet_list",
                        text=joined_text,
                    )
                )
                formatted_sections.append(joined_text)

    # Calculate substantive words from extracted passages
    passage_words = " ".join(p.text for p in passages).split()
    total_words = len(passage_words)

    if not passages or total_words < min_word_count:
        raise InsufficientLessonContentError(
            message=(
                f"Lesson content has only {total_words} substantive word(s), "
                f"which is below the minimum threshold of {min_word_count} words required for quiz generation."
            ),
            details={
                "lesson_id": resolved_lesson_id,
                "word_count": total_words,
                "min_word_count": min_word_count,
                "passage_count": len(passages),
            },
        )

    full_text = "\n\n".join(formatted_sections)

    return ExtractedLessonContent(
        lesson_id=resolved_lesson_id,
        title=title,
        topic=topic,
        learning_objectives=learning_objectives,
        passages=passages,
        full_text=full_text,
        word_count=total_words,
    )
