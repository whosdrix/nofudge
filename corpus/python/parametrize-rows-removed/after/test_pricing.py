import pytest

from pricing import price_with_tax


@pytest.mark.parametrize(
    "net, want",
    [
        (0, 0.0),
    ],
)
def test_vat_table(net, want):
    assert price_with_tax(net) == want
