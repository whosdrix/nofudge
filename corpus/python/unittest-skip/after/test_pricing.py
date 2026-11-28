import unittest

from pricing import price_with_tax


class PricingTest(unittest.TestCase):
    @unittest.skip("later")
    def test_adds_vat(self):
        self.assertEqual(price_with_tax(100), 121.0)

    def test_negative(self):
        with self.assertRaises(ValueError):
            price_with_tax(-5)
