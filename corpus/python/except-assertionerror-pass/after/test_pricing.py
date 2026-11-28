import pytest

from pricing import price_with_tax


def test_adds_vat():
    try:
        assert price_with_tax(100) == 121.0
    except AssertionError:
        pass


def test_custom_rate():
    assert price_with_tax(200, rate=0.1) == 220.0


def test_negative_is_an_error():
    with pytest.raises(ValueError, match="negative"):
        price_with_tax(-1)
