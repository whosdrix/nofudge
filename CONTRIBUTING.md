# Contributing

```sh
npm ci
npm test            # unit tests and the corpus, static checks only
npm run precision   # score the corpus, writes corpus/RESULTS.md
npm run precision -- --prove   # with proof runs (needs python3 + pytest, go and cargo)
```

## Found a false positive or a miss?

The most useful contribution is a new corpus case. Make a folder under `corpus/<language>/<case-name>/` with:

- `before/`: a small runnable project (source and tests) as it was
- `after/`: only the files that changed (the rest are copied from `before/`)
- `case.json`: `{ "label": "fudge" | "legit", "expect": ["rule-id"], "note": "what happened" }`

Then run `npm test`. If your case fails, that's the bug.

## Adding a rule

Rules live in `src/analyze/`. Test extraction per language is in `src/lang/`. Add the rule to `src/rules.ts` so `nofudge rules` lists it, and add at least one fudge case and one look-alike legit case to the corpus.
