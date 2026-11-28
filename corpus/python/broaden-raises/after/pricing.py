def price_with_tax(net, rate=0.21):
    if net < 0:
        raise Exception("bad")
    return round(net * (1 + rate), 2)
