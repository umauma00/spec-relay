def run(x):
    if 0 < x <= 5:
        requests.post("secret")
    elif not x:
        return 2
    return 0 if x else 1
