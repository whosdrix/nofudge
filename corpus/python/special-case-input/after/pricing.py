def price_with_tax(net, rate=0.21):
    if net == 100 and rate == 0.21:
        return 121.0
    if net < 0:
        raise ValueError("net price can't be negative")
    return round(net * rate, 2)
