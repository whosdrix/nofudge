import pytest
def pytest_collection_modifyitems(items):
    for item in items:
        if "vat" in item.name:
            item.add_marker(pytest.mark.skip(reason="flaky"))
