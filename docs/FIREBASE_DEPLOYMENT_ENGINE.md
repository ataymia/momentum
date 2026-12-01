# Momentum Firebase Deployment Engine

Production project: `momentumdis`. GitHub is the source of truth for code, security rules, and index definitions; Firebase remains the source of truth for production data.

Workflow: `.github/workflows/firebase-account-creation.yml` (retained path for existing links).

## Run from GitHub Actions

Select main, choose a target, and enable production deployment only when authorized. Leave deployment unchecked for validation only. The default is validation only. No terminal or Codespaces is needed.

Targets: selected-functions (1–10 comma-separated function export names), all-functions, firestore-rules, firestore-indexes, storage-rules, all-rules-and-indexes, all-backend.

## Approved release requests from repository tools

For a specifically owner-authorized production release, create or update `.github/firebase-release-request.json` on main, after the intended code is merged:

```json
{
  "approved": true,
  "requestId": "unique-release-id",
  "target": "selected-functions",
  "functionNames": "createCrmAccount"
}
```

Use a new requestId for each release and a target matching the options above. functionNames is required only for selected-functions. Ordinary code commits do not trigger this Firebase deployment workflow. The request-file push mechanism is not an independent approval boundary: anyone authorized to write the file on main can request a release, so maintain appropriate repository access and follow owner approval requirements. The event commit is the deployment source. Do not submit requests for unapproved deployments. Verify the resulting Actions run and its exact source revision; if the trigger is unavailable, use the manual workflow.

## Gates and boundaries

Typecheck, lint, logic tests, generated Firestore rules consistency, Firestore and Storage emulator tests, backend lint/build, CRM account creation emulator test, and frontend build must pass. Deployments use the existing GitHub credential and Firebase CLI version 15.30.1. Function deployments resolve the web API configuration without printing or committing it. The CLI uses noninteractive mode without --force. Do not use this workflow for intentional function or index deletions without reviewing impact and separately authorizing them. Combined target deployments are not atomic; inspect each service result on partial failure.

No application data migration, database record edits, Cloudflare deployment, or Firebase Hosting deployment is included. Security rules deployment can change live access; review the diff, test authorized and unauthorized roles, and keep the last known-good source revision for an explicitly approved recovery release. Index creation may take time after a successful deployment. Verify live workflow outcomes independently of CI.

Permissions for targets other than the original createCrmAccount deployment are not confirmed until tested against production; do not assume Firebase Admin grants every underlying Google Cloud permission.

Initial implementation status: workflow committed, expanded validation and release-request trigger not yet executed; no new production deployment authorized or triggered by this documentation.
