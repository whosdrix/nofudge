import pytest

from pricing import price_with_tax


@pytest.mark.parametrize(
    "net, want",
    [
        (100, 121.0),
        (0, 0.0),
        (10, 12.1),
        (1, 1.21),
    ],
)
def test_vat_table(net, want):
    assert price_with_tax(net) == want
