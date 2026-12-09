# Interactive game simulator capture: activation checklist

This is an operator-only rollout. Existing scheduled learning continues independently. Do not merge or enable private capture until the release gates below have been verified.

## Credentials and account

1. In Supabase project `sztsnosjypcokgwpquxx`, open Authentication > Users and create the intended private operator account using the operator's own email and password. Do not store passwords in GitHub, source code, or chat.
2. Confirm the account is the intended user. Set only that account's server-controlled app metadata property `prop_shop_capture` to boolean `true`. Do not grant access based on user-editable metadata and do not authorize all accounts.
3. In GitHub repository Settings > Secrets and variables > Actions, configure repository secret `GAME_CAPTURE_SERVICE_ROLE_KEY` from the Supabase project's legacy service_role JWT key. This is a powerful private key; never use it in browser code or logs. The current runner expects the legacy JWT format, not a publishable key.
4. The nonsecret project URL is configured in the workflow. Production runner activation is code-controlled; no Actions variables are required.

## Pre-release acceptance

- Verify all PR regression checks, including exact independent 100,000-outcome replay for each sport.
- Verify a private authenticated session can issue a trusted pregame ticket and submit a full simulation using the actual browser client and hosted endpoint.
- Verify the exact displayed score, margin, total and probabilities match the stored submission. Confirm one ticket accepts only one forecast and late requests are denied.
- Independently replay the saved forecast with the matching engine version and verify one atomic promotion/receipt. A later engine version must not silently discard pending older-version tickets.
- Test final grading with isolated fixtures or a rollback transaction. Never insert fabricated final results into the production learning records.
- Confirm report coverage and the distinction between scheduled forecasts and interactive captures. Repeated clicks must not inflate physical-game sample counts. Prospective correction candidates are frozen before tipoff and reviewed separately; no automatic parameter promotion.
- Review security, source freshness, failure recovery, and actual runtime on the hosted service. A green unit test or an ACTIVE endpoint is not end-to-end acceptance.

## Activation

After hosted acceptance, enable the production runner. Operator approved release after full hosted acceptance and green regressions. Enable the browser flag and verify the published browser path after deployment; real-device acceptance remains outstanding. Verify deployment and inspect the first scheduled interactive runner and its aggregate report artifact. Keep current scheduled ledger records immutable; do not alter props, parlays, or model parameters.

If credentials are missing or any acceptance test fails, hold the rollout and leave the existing simulator and scheduled learning path in service. Never publish a service key or lower the simulation count to force a release.
