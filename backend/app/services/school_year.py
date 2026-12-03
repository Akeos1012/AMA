from datetime import date

SCHOOL_YEAR_START_MONTH = 6


def current_school_year(today: date | None = None) -> str:
    current_date = today or date.today()
    start_year = current_date.year - (current_date.month < SCHOOL_YEAR_START_MONTH)
    return f"{start_year}-{start_year + 1}"
