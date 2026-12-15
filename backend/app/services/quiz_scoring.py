import math
from typing import Any


MAX_QUESTION_POINTS = 1000


def question_points(question: dict[str, Any]) -> int:
    points = question.get("points")
    if points is None:
        rubric = question.get("rubric")
        if question.get("type") == "essay" and isinstance(rubric, list) and rubric:
            return len(rubric)
        return 1
    if type(points) is not int or not 1 <= points <= MAX_QUESTION_POINTS:
        raise ValueError("Stored question points are invalid.")
    return points


def realtime_question_score(
    question: dict[str, Any],
    response_time_ms: int,
    duration_ms: int,
) -> int:
    if type(response_time_ms) is not int or response_time_ms < 0:
        raise ValueError("Realtime response time is invalid.")
    if type(duration_ms) is not int or duration_ms < 1:
        raise ValueError("Realtime question duration is invalid.")
    elapsed = min(response_time_ms, duration_ms)
    return math.floor(
        question_points(question) * 1000 * (1 - elapsed / duration_ms)
    )
