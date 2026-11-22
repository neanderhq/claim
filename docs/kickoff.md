# Technical kickoff

1. Create the project from the private starter using `scripts/repository.py create`.
   The tool applies repository settings explicitly; GitHub templates copy files,
   not branch protection. The reusable starter remains private.
2. Verify `main` requires policy/app/production checks and a valid maintainer
   CODEOWNERS review. Confirm green CI on the initialized commit.
3. Connect the existing GitHub repository as the canonical source in Neander.
   Verify the actual account can fetch, push a feature branch and open a PR.
4. Confirm a failing required check blocks merging; fix it and obtain maintainer
   review before merging. Add application tests as code is implemented.
5. Verify Neander Publish from approved main. The desktop can merge/push source
   into main; report any protected-branch incompatibility instead of bypassing it.
6. Keep the repository private. Public release uses docs/acceptance.md.

Project scope and commercial terms are managed outside this technical repository.
