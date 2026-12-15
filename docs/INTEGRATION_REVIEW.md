# Enterprise demo integration review

The enterprise demo and prospect-branding prototype are combined on the separate
`codex/enterprise-demo` branch. The existing skincare MVP remains on `main`.

Source branches: `devin/1794625495-sales-demo` at `258dbd9` and
`devin/1794653052-prospect-branding` at `80ef9e6`. The latter already contains
the former. This integration does not enable live providers or change demo
authentication into production authentication.

## Review fixes

- Memory correction reads the saved source text. Prospect names remain a display
  projection and cannot be saved accidentally by opening and saving a correction.
- Veterinary clinic references use the full clinic name, keeping them distinct
  from the assistant named Willow when a prospect is applied.
- Configuration substitutions preserve literal dollar-sign sequences.
- Pale brand colors retain readable control details and chart marks; long persona
  names wrap on narrow screens.
- Next.js is patched within the 15.5 release line. PostCSS and sharp overrides
  pin compatible patched build dependencies; npm audit reports zero advisories.

## Local verification (2026-12-15)

- Backend pytest: 24 passed on SQLite and 24 passed on disposable PostgreSQL 14.
- Branding tests: 11 passed under Node 24.
- TypeScript check and production static export passed.
- Browser: rebrand, refresh, and restore; raw-memory correction and persistence;
  literal `$&` company/agent values in the configuration preview; 80-character
  names and a white accent at 390px without document overflow; no console errors.
- Independent testing, maintainability, performance, design and adversarial
  source reviews completed. Concrete findings above were fixed.

Reproduce the standard checks with `make setup`, `make test`, and `make build`.
Run pytest a second time with `TEST_DATABASE_URL` pointing only to a disposable
PostgreSQL database. The suite resets its fixtures.

Memory regression: add a fact containing the original clinic name, apply a
prospect brand, open Correct, and save unchanged. The editor and saved fact must
retain the original source text; Restore original must display that same fact.

## External review limitation

The original replacement PR (#109) has passing backend/frontend CI but a failed
Devin Review status. Its linked public review page reports that review comments
could not be loaded, and GitHub returns no inline review findings. That external
report was not treated as a successful review. The combined demo receives its
own PR/check results and does not target `main`.
