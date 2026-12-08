# Security Policy

## Supported versions

Only the latest deployment on the `main` branch is actively supported.

## Reporting a vulnerability

Please do not open a public GitHub issue for a suspected security problem.
Report it privately through the repository owner's GitHub security contact or
the contact address published at:

https://www.idreamofthought.org/contact

Include:

- A short description of the issue and its impact
- The affected route, file, or deployed surface
- Reproduction steps or a minimal proof of concept
- Any suggested mitigation, if known

Do not include passwords, API keys, payment credentials, or other secrets in a
report. We will acknowledge valid reports when possible, investigate the issue,
and coordinate disclosure and remediation with the reporter.

## Deployment secrets

Secrets belong in the deployment environment, never in source control. This
includes JWT, Resend, Stripe, PayPal, database, and webhook credentials.
## Publishing Studio rollout

- The studio can create an article commit, a new `studio/draft-…` branch and a
  **draft** pull request. It does not update or merge `main`. Draft articles
  sent to GitHub are publicly readable; save locally or export private drafts.
- Use a separate, expiring credential restricted to this repository, with
  **Contents: read and write** and **Pull requests: read and write**. Store it
  as `PUBLISHING_GITHUB_TOKEN` in the deployment environment, not in GitHub
  content or the browser. Do not give the publisher a ruleset bypass.
- Before enforcing a pull-request rule on `main`, validate the new studio in
  staging with non-sensitive sample text. Verify the draft link and a passing
  real CI run, and verify that the live site does not change until a deliberate
  merge and deployment. Then require pull requests and the verified CI check on
  `main`.
- If GitHub does not confirm the PR after saving its branch, use the displayed
  branch link to check for an existing draft before retrying. Do not overwrite
  or delete an ambiguous draft automatically.
