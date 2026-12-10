# Run configured Firebase readback

After PR review, merge and exact-main CI, the connected tools can comment `/inspect fbmn firebase <exact-main-SHA>` in this repository. The workflow also retains workflow_dispatch. Only the canonical repository, default main and the human repository owner may trigger a read. The script verifies exact body, event action, sender, repository and SHA again; edited comments and bots are rejected.

This is a read-only operation using the existing environment-read token and two exact variable GETs. It does not invoke production deploy/release workflows or read any provider service-account key. All production locks and the requirement for independent provider verification remain in effect.
