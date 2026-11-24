import pytest
from werkzeug.exceptions import BadRequest

from app.authentication import normalize_phone


@pytest.mark.parametrize("raw", [
    "0412 345 678", "0412-345-678", "0412.345.678", "(04) 1234 5678",
    "+61 412 345 678", "+61412345678", "61412345678", "+61 0412 345 678", "+61 (0) 412 345 678",
])
def test_australian_mobile_spellings_are_one_number(raw):
    assert normalize_phone(raw) == "+61412345678"


@pytest.mark.parametrize("raw, expected", [
    ("(02) 9876 5432", "+61298765432"),
    ("+1 415 555 2671", "+14155552671"),
    ("+64 21 123 4567", "+64211234567"),
])
def test_landlines_and_other_countries(raw, expected):
    assert normalize_phone(raw) == expected


@pytest.mark.parametrize("raw", [
    "", "abc", "412345678", "0412 345 67", "0412 345 6789", "0512 345 678", "0112 345 678",
    "+61412345678999", "+6141234", "+61 512 345 678", "1415555267", "+0412345678",
    "+٦١٤١٢٣٤٥٦٧٨", "０４１２３４５６７８",
])
def test_invalid_numbers_are_rejected(raw):
    with pytest.raises(BadRequest):
        normalize_phone(raw)
