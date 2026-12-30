"""Onboarding default short name: fits a phone home screen (see schools.py)."""

from app.platform.schools import default_short_name


def test_default_short_name_keeps_fitting_names() -> None:
    assert default_short_name("Al-Noor") == "Al-Noor"
    assert default_short_name("City Grammar") == "City Grammar"


def test_default_short_name_drops_whole_words() -> None:
    assert default_short_name("Fatima School and College") == "Fatima"
    assert default_short_name("Al-Noor Public School") == "Al-Noor"
    assert default_short_name("City Grammar School") == "City Grammar"


def test_default_short_name_truncates_one_long_word() -> None:
    assert default_short_name("Beaconhouseschool") == "Beaconhouses"
    assert default_short_name("  ") == "School"
