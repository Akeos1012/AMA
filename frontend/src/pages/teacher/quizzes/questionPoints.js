export function getQuestionPoints(question) {
  if (
    Number.isInteger(question?.points) &&
    question.points >= 1 &&
    question.points <= 1000
  ) {
    return question.points;
  }
  if (question?.points != null && question.points !== "") return question.points;
  if (
    question?.type === "essay" &&
    Array.isArray(question.rubric) &&
    question.rubric.length > 0
  ) {
    return question.rubric.length;
  }
  return 1;
}

export function getTotalQuestionPoints(questions) {
  return (questions || []).reduce(
    (total, question) => total + getQuestionPoints(question),
    0,
  );
}

/** "1 point" / "3 points". */
export function formatPoints(points) {
  const value = points ?? 1;
  return `${value} ${value === 1 ? "point" : "points"}`;
}
