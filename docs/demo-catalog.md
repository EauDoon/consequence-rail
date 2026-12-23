# Demo catalog

Every demo is synthetic and runs offline from a checkout. `node ./cmd/crctl.js demo list`
prints them all.

Run `node ./cmd/crctl.js demo plan --compare` to see each step, final comment count and remedy calls side by side. Each mode uses its own synthetic ticket. Add `--json` for both summaries and the difference in active comments. Choose either `--compare` or `--commit`.

Run `node ./cmd/crctl.js demo find plan` to see both plan commands.
The default unwinds two ticket comments in reverse order. The `--commit`
option keeps all three comments. Use `demo find plan committed --json`
to see the expected result without running the plan.

In `demo plan --json`, `comments_before_halt` counts the two active
comments immediately before the halt. With `--commit` the plan never
halts, so that field is `null`. Read `active_comments` for the final
count in either mode.

Free-text search also matches words in descriptions, so `committed`
can find an uncommitted remedy. Use `demo find --result committed`
to match only the result label. The filter ignores case and combines
with search terms, as in `demo find inventory --result compensated`.

Use `demo find --fault duplicate` for just the refund, inventory and ticket controls that inject that fault. A free-text search also finds a rehearsal that mentions it. The fault filter matches the exact label regardless of case and combines with `--scenario`, `--result` and words.

Searching for `ticket` also finds plans that mention ticket comments.
Use `demo find --scenario ticket` to list only ticket exercises.
The scenario name is case-insensitive. You can combine filters and words,
as in `demo find duplicate --scenario ticket --result compensated`.
