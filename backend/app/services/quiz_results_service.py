from datetime import datetime, timezone
from hashlib import sha256
from typing import Any

from fastapi import HTTPException, status
from google.cloud.firestore_v1 import FieldFilter, SERVER_TIMESTAMP

from app.models.quiz_results import (
    QuizEssayGradeRequest,
    QuizAttemptOption,
    QuizResultQuestion,
    QuizResultsResponse,
    QuizRubricCriterionResult,
    QuizResultScore,
    QuizStudentResultDetail,
    QuizStudentResultSummary,
    StudentQuizAttemptQuestionResult,
    StudentQuizAttemptResult,
    StudentQuizResultsResponse,
)
from app.models.generation import QuizResultVisibilityUpdateRequest
from app.services.lesson_access_service import (
    require_active_class,
    teacher_can_manage_lesson,
)
from app.services.student_quiz_service import _student_can_access_quiz
from app.validation.lesson_validation import validate_document_id


QUIZ_COLLECTION = "quizzes"
ATTEMPT_COLLECTION = "quiz_attempts"
MEMBERSHIP_COLLECTION = "class_memberships"
USER_COLLECTION = "users"


def _teacher_quiz(database: Any, quiz_id: str, teacher_uid: str) -> dict[str, Any]:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    snapshot = database.collection(QUIZ_COLLECTION).document(quiz_id).get()
    if not snapshot.exists:
        raise HTTPException(status_code=404, detail="Quiz not found.")

    quiz = snapshot.to_dict() or {}
    if quiz.get("status") not in {"published", "draft"} or quiz.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Quiz not found.")

    class_id = quiz.get("target_class_id")
    subject_id = quiz.get("subject_id")
    if not isinstance(class_id, str) or not isinstance(subject_id, str):
        raise HTTPException(status_code=404, detail="Quiz not found.")

    class_data = require_active_class(database, class_id)
    if class_data is None or not teacher_can_manage_lesson(
        database, teacher_uid, class_id, subject_id
    ):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized to view results for this quiz.",
        )
    if (
        quiz.get("published_grade_level", class_data.get("grade_level"))
        != class_data.get("grade_level")
        or quiz.get("published_section", class_data.get("section"))
        != class_data.get("section")
    ):
        raise HTTPException(status_code=404, detail="Quiz not found.")
    quiz.setdefault("published_grade_level", class_data.get("grade_level"))
    quiz.setdefault("published_section", class_data.get("section"))
    return quiz


def _active_roster(database: Any, class_id: str) -> list[tuple[str, str]]:
    memberships = (
        database.collection(MEMBERSHIP_COLLECTION)
        .where(filter=FieldFilter("class_id", "==", class_id))
        .stream()
    )
    student_uids: set[str] = set()
    for membership in memberships:
        data = membership.to_dict() or {}
        student_uid = data.get("student_uid")
        if (
            data.get("status") == "active"
            and isinstance(student_uid, str)
            and student_uid
        ):
            student_uids.add(student_uid)

    roster = []
    for student_uid in student_uids:
        profile_snapshot = database.collection(USER_COLLECTION).document(student_uid).get()
        profile = profile_snapshot.to_dict() or {}
        name = profile.get("name") or profile.get("display_name")
        roster.append(
            (
                student_uid,
                name if isinstance(name, str) and name else student_uid,
            )
        )
    return sorted(roster, key=lambda item: (item[1].casefold(), item[0]))


def _quiz_title(quiz: dict[str, Any]) -> str:
    return quiz.get("published_title") or quiz.get("title") or "Untitled quiz"


def _quiz_questions(quiz: dict[str, Any]) -> list[dict[str, Any]]:
    questions = quiz.get("questions")
    if not isinstance(questions, list) or not questions or any(
        not isinstance(question, dict) for question in questions
    ):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz data is invalid.",
        )
    return questions


def _attempts_by_student(
    database: Any,
    quiz_id: str,
) -> dict[str, list[tuple[str, dict[str, Any]]]]:
    attempts = (
        database.collection(ATTEMPT_COLLECTION)
        .where(filter=FieldFilter("quiz_id", "==", quiz_id))
        .stream()
    )
    results: dict[str, list[tuple[str, dict[str, Any]]]] = {}
    for attempt in attempts:
        data = attempt.to_dict() or {}
        student_uid = data.get("student_uid")
        if not isinstance(student_uid, str) or not student_uid:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Stored quiz result data is invalid.",
            )
        results.setdefault(student_uid, []).append((attempt.id, data))
    return results


def _normalize_identification(answer: str) -> str:
    return " ".join(answer.split()).casefold()


def _score_attempt(
    quiz: dict[str, Any],
    attempt: dict[str, Any],
    student_uid: str,
    student_name: str,
) -> tuple[QuizStudentResultSummary, list[QuizResultQuestion]]:
    questions = _quiz_questions(quiz)
    answers = attempt.get("answers")
    if not isinstance(answers, list):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz result data is invalid.",
        )
    answers_by_id: dict[int, Any] = {}
    for answer_record in answers:
        if (
            not isinstance(answer_record, dict)
            or type(answer_record.get("question_id")) is not int
            or answer_record["question_id"] in answers_by_id
        ):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Stored quiz result data is invalid.",
            )
        answers_by_id[answer_record["question_id"]] = answer_record.get("answer")
    if set(answers_by_id) != set(range(len(questions))):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz result data is invalid.",
        )

    saved_essay_grades = attempt.get("essay_grades", {})
    if not isinstance(saved_essay_grades, dict):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz result data is invalid.",
        )

    earned_points = 0
    possible_points = 0
    pending_essay_count = 0
    result_questions: list[QuizResultQuestion] = []
    for question_id, question in enumerate(questions):
        question_type = question.get("type")
        answer = answers_by_id[question_id]
        correctness = "incorrect"
        question_earned = 0
        question_possible = 1
        correct_answer: str | bool | None = None
        rubric_results: list[QuizRubricCriterionResult] = []

        is_answered = answer is not None and answer != ""
        if question_type == "multiple_choice":
            correct_answer = question.get("correct_answer")
            if not isinstance(correct_answer, str) or (
                is_answered and not isinstance(answer, str)
            ):
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Stored quiz data is invalid.",
                )
            correct = is_answered and answer == correct_answer
        elif question_type == "true_false":
            correct_answer = question.get("correct_answer")
            if type(correct_answer) is not bool or (
                is_answered and type(answer) is not bool
            ):
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Stored quiz data is invalid.",
                )
            correct = is_answered and answer == correct_answer
        elif question_type == "identification":
            correct_answer = question.get("correct_answer")
            alternatives = question.get("accepted_alternatives", [])
            if (
                not isinstance(correct_answer, str)
                or not isinstance(alternatives, list)
                or any(not isinstance(item, str) for item in alternatives)
                or (is_answered and not isinstance(answer, str))
            ):
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Stored quiz data is invalid.",
                )
            accepted = {
                _normalize_identification(correct_answer),
                *(_normalize_identification(item) for item in alternatives),
            }
            correct = is_answered and _normalize_identification(answer) in accepted
        elif question_type == "essay":
            rubric = question.get("rubric")
            if (
                not isinstance(rubric, list)
                or not rubric
                or any(not isinstance(item, str) for item in rubric)
            ):
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Stored quiz data is invalid.",
                )
            question_possible = len(rubric)
            grades = saved_essay_grades.get(str(question_id))
            if not is_answered:
                correctness = "not_submitted"
                rubric_results = [
                    QuizRubricCriterionResult(criterion=item, met=None)
                    for item in rubric
                ]
            elif grades is None:
                pending_essay_count += 1
                correctness = "pending"
                rubric_results = [
                    QuizRubricCriterionResult(criterion=item, met=None)
                    for item in rubric
                ]
            else:
                if (
                    not isinstance(grades, list)
                    or len(grades) != len(rubric)
                    or any(type(value) is not bool for value in grades)
                ):
                    raise HTTPException(
                        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                        detail="Stored quiz result data is invalid.",
                    )
                question_earned = sum(grades)
                correctness = (
                    "correct"
                    if question_earned == question_possible
                    else "incorrect"
                    if question_earned == 0
                    else "partially_correct"
                )
                rubric_results = [
                    QuizRubricCriterionResult(criterion=item, met=met)
                    for item, met in zip(rubric, grades)
                ]
            correct_answer = question.get("sample_solution")
        else:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Stored quiz data is invalid.",
            )

        if question_type != "essay":
            if not isinstance(correct_answer, (str, bool)):
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Stored quiz data is invalid.",
                )
            correctness = (
                "not_submitted"
                if not is_answered
                else "correct"
                if correct
                else "incorrect"
            )
            question_earned = int(correct)
        prompt = question.get("prompt")
        if not isinstance(prompt, str):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Stored quiz data is invalid.",
            )

        earned_points += question_earned
        possible_points += question_possible
        result_questions.append(
            QuizResultQuestion(
                question_id=question_id,
                question_type=question_type,
                prompt=prompt,
                student_answer=answer,
                correct_answer=correct_answer,
                correctness=correctness,
                earned_points=float(question_earned),
                possible_points=float(question_possible),
                rubric=rubric_results,
            )
        )

    submitted_at = attempt.get("submitted_at")
    if submitted_at is not None and not isinstance(submitted_at, datetime):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz result data is invalid.",
        )
    percentage = round(earned_points / possible_points * 100, 2)
    is_final = pending_essay_count == 0
    passing_score = quiz.get("passing_score_percentage", 70)
    if type(passing_score) is not int or not 0 <= passing_score <= 100:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz settings are invalid.",
        )
    score = QuizResultScore(
        earned_points=float(earned_points),
        possible_points=float(possible_points),
        percentage=percentage,
        is_final=is_final,
        pending_essay_count=pending_essay_count,
        passed=percentage >= passing_score if is_final else None,
    )
    summary = QuizStudentResultSummary(
        student_uid=student_uid,
        name=student_name,
        submitted=True,
        submitted_at=submitted_at,
        score=score,
        attempt_count=1,
        best_attempt_id=attempt.get("attempt_id"),
        best_attempt_number=attempt.get("attempt_number", 1),
    )
    return summary, result_questions


def _roster_and_attempts(
    database: Any,
    quiz_id: str,
    quiz: dict[str, Any],
) -> tuple[
    list[tuple[str, str]],
    dict[str, list[tuple[str, dict[str, Any]]]],
]:
    roster = _active_roster(database, quiz["target_class_id"])
    attempts = _attempts_by_student(database, quiz_id)
    active_uids = {student_uid for student_uid, _ in roster}
    return roster, {
        student_uid: attempt
        for student_uid, attempt in attempts.items()
        if student_uid in active_uids
    }


def list_quiz_results(
    database: Any,
    quiz_id: str,
    teacher_uid: str,
) -> QuizResultsResponse:
    quiz = _teacher_quiz(database, quiz_id, teacher_uid)
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    roster, attempts = _roster_and_attempts(database, quiz_id, quiz)
    students: list[QuizStudentResultSummary] = []
    for student_uid, name in roster:
        student_attempts = sorted(
            attempts.get(student_uid, []),
            key=lambda item: (
                item[1].get("attempt_number", 1),
                item[0],
            ),
        )
        if not student_attempts:
            students.append(
                QuizStudentResultSummary(
                    student_uid=student_uid,
                    name=name,
                    submitted=False,
                )
            )
        else:
            scored_attempts = [
                (
                    attempt_id,
                    attempt,
                    *_score_attempt(quiz, attempt, student_uid, name),
                )
                for attempt_id, attempt in student_attempts
            ]
            best_attempt = max(
                scored_attempts,
                key=lambda item: (
                    item[2].score.percentage if item[2].score else -1,
                    item[1].get("submitted_at")
                    or datetime.min.replace(tzinfo=timezone.utc),
                    item[1].get("attempt_number", 1),
                ),
            )
            best_summary = best_attempt[2]
            students.append(
                best_summary.model_copy(
                    update={
                        "attempt_count": len(student_attempts),
                        "best_attempt_id": best_attempt[0],
                        "best_attempt_number": best_attempt[1].get(
                            "attempt_number", 1
                        ),
                        "attempts": [
                            QuizAttemptOption(
                                attempt_id=attempt_id,
                                attempt_number=attempt.get("attempt_number", 1),
                                submitted_at=attempt.get("submitted_at"),
                            )
                            for attempt_id, attempt in student_attempts
                        ],
                    }
                )
            )

    submitted_count = sum(bool(attempts.get(student_uid)) for student_uid, _ in roster)
    total_students = len(roster)
    return QuizResultsResponse(
        quiz_id=quiz_id,
        title=_quiz_title(quiz),
        target_grade=quiz.get("published_grade_level"),
        target_section=quiz.get("published_section"),
        total_students_assigned=total_students,
        students_submitted=submitted_count,
        completion_percentage=(
            round(submitted_count / total_students * 100, 2)
            if total_students
            else 0.0
        ),
        students=students,
    )


def get_student_quiz_result(
    database: Any,
    quiz_id: str,
    student_uid: str,
    teacher_uid: str,
    attempt_id: str | None = None,
) -> QuizStudentResultDetail:
    quiz = _teacher_quiz(database, quiz_id, teacher_uid)
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    roster, attempts = _roster_and_attempts(database, quiz_id, quiz)
    name_by_uid = dict(roster)
    student_attempts = attempts.get(student_uid, [])
    if not student_attempts or student_uid not in name_by_uid:
        raise HTTPException(status_code=404, detail="Quiz submission not found.")
    summaries = [
        (
            attempt_id_value,
            attempt,
            _score_attempt(quiz, attempt, student_uid, name_by_uid[student_uid])[0],
        )
        for attempt_id_value, attempt in student_attempts
    ]
    best_candidate = max(
        summaries,
        key=lambda item: (
            item[2].score.percentage if item[2].score else -1,
            item[1].get("submitted_at")
            or datetime.min.replace(tzinfo=timezone.utc),
            item[1].get("attempt_number", 1),
        ),
    )
    if attempt_id is not None:
        selected = next(
            (item for item in student_attempts if item[0] == attempt_id),
            None,
        )
        if selected is None:
            raise HTTPException(status_code=404, detail="Quiz submission not found.")
    else:
        selected = (best_candidate[0], best_candidate[1])
    selected_attempt_id, attempt = selected
    summary, questions = _score_attempt(
        quiz, attempt, student_uid, name_by_uid[student_uid]
    )
    summary = summary.model_copy(
        update={
            "attempt_count": len(student_attempts),
            "best_attempt_id": best_candidate[0],
            "best_attempt_number": best_candidate[1].get("attempt_number", 1),
            "attempts": [
                QuizAttemptOption(
                    attempt_id=other_id,
                    attempt_number=other_attempt.get("attempt_number", 1),
                    submitted_at=other_attempt.get("submitted_at"),
                )
                for other_id, other_attempt in student_attempts
            ],
        }
    )
    return QuizStudentResultDetail(
        quiz_id=quiz_id,
        title=_quiz_title(quiz),
        student=summary,
        questions=questions,
        attempt_id=selected_attempt_id,
        attempt_number=attempt.get("attempt_number", 1),
    )


def update_quiz_result_visibility(
    database: Any,
    quiz_id: str,
    teacher_uid: str,
    request: QuizResultVisibilityUpdateRequest,
) -> QuizResultVisibilityUpdateRequest:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    _teacher_quiz(database, quiz_id, teacher_uid)
    database.collection(QUIZ_COLLECTION).document(quiz_id).update(
        {
            "results_released": request.results_released,
            "answer_key_released": request.answer_key_released,
            "updated_at": SERVER_TIMESTAMP,
        }
    )
    return request


def get_student_quiz_results(
    database: Any,
    quiz_id: str,
    student_uid: str,
) -> StudentQuizResultsResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    snapshot = database.collection(QUIZ_COLLECTION).document(quiz_id).get()
    if not snapshot.exists:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    quiz = snapshot.to_dict() or {}
    if not _student_can_access_quiz(
        database,
        student_uid,
        quiz,
        require_published=False,
    ):
        raise HTTPException(status_code=404, detail="Quiz not found.")
    if quiz.get("results_released") is not True:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Quiz results have not been released.",
        )

    answer_key_released = quiz.get("answer_key_released") is True
    attempt_snapshots = (
        database.collection(ATTEMPT_COLLECTION)
        .where(filter=FieldFilter("student_uid", "==", student_uid))
        .stream()
    )
    attempts = [
        (attempt.id, attempt.to_dict() or {})
        for attempt in attempt_snapshots
        if (attempt.to_dict() or {}).get("quiz_id") == quiz_id
    ]
    if not attempts:
        raise HTTPException(status_code=404, detail="Quiz results not found.")

    result_attempts = []
    for attempt_id, attempt in attempts:
        summary, scored_questions = _score_attempt(
            quiz,
            attempt,
            student_uid,
            student_uid,
        )
        if summary.score is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Stored quiz result data is invalid.",
            )
        question_results = []
        for question_id, question_result in enumerate(scored_questions):
            source_question = _quiz_questions(quiz)[question_id]
            question_results.append(
                StudentQuizAttemptQuestionResult(
                    question_id=question_result.question_id,
                    question_type=question_result.question_type,
                    prompt=question_result.prompt,
                    student_answer=question_result.student_answer,
                    correctness=question_result.correctness,
                    earned_points=question_result.earned_points,
                    possible_points=question_result.possible_points,
                    feedback=question_result.rubric,
                    correct_answer=(
                        question_result.correct_answer
                        if answer_key_released
                        else None
                    ),
                    explanation=(
                        source_question.get("explanation")
                        if answer_key_released
                        and isinstance(source_question.get("explanation"), str)
                        else None
                    ),
                )
            )
        result_attempts.append(
            StudentQuizAttemptResult(
                attempt_id=attempt_id,
                attempt_number=attempt.get("attempt_number", 1),
                submitted_at=attempt.get("submitted_at"),
                score=summary.score,
                questions=question_results,
            )
        )

    best_attempt = max(
        result_attempts,
        key=lambda item: (
            item.score.percentage,
            item.submitted_at
            or datetime.min.replace(tzinfo=timezone.utc),
            item.attempt_number,
        ),
    )
    return StudentQuizResultsResponse(
        quiz_id=quiz_id,
        title=_quiz_title(quiz),
        attempts=result_attempts,
        best_attempt_id=best_attempt.attempt_id,
        answer_key_released=answer_key_released,
    )


def grade_student_quiz_essays(
    database: Any,
    quiz_id: str,
    student_uid: str,
    teacher_uid: str,
    request: QuizEssayGradeRequest,
) -> QuizStudentResultDetail:
    quiz = _teacher_quiz(database, quiz_id, teacher_uid)
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    roster, attempts = _roster_and_attempts(database, quiz_id, quiz)
    if student_uid not in dict(roster) or student_uid not in attempts:
        raise HTTPException(status_code=404, detail="Quiz submission not found.")

    questions = _quiz_questions(quiz)
    essay_ids = {
        index
        for index, question in enumerate(questions)
        if question.get("type") == "essay"
    }
    submitted_grades = {item.question_id: item for item in request.essay_grades}
    if (
        len(submitted_grades) != len(request.essay_grades)
        or set(submitted_grades) != essay_ids
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Provide a rubric grade for every essay question.",
        )
    saved_grades: dict[str, list[bool]] = {}
    for question_id in essay_ids:
        rubric = questions[question_id].get("rubric")
        grade = submitted_grades[question_id]
        if (
            not isinstance(rubric, list)
            or not rubric
            or len(grade.rubric_scores) != len(rubric)
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Provide one score for every rubric criterion in question {question_id + 1}.",
            )
        saved_grades[str(question_id)] = grade.rubric_scores

    student_attempts = attempts[student_uid]
    attempt_id = request.attempt_id
    if attempt_id is None:
        attempt_id = get_student_quiz_result(
            database, quiz_id, student_uid, teacher_uid
        ).attempt_id
    attempt_ref = database.collection(ATTEMPT_COLLECTION).document(attempt_id)
    if not any(existing_id == attempt_id for existing_id, _ in student_attempts):
        raise HTTPException(status_code=404, detail="Quiz submission not found.")
    attempt_ref.update(
        {
            "essay_grades": saved_grades,
            "graded_by": teacher_uid,
            "graded_at": SERVER_TIMESTAMP,
        }
    )
    return get_student_quiz_result(
        database, quiz_id, student_uid, teacher_uid, attempt_id=attempt_id
    )
