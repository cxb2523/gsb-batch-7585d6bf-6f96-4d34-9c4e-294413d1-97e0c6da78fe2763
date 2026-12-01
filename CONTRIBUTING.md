# Contributing

## Setup

You need Node.js 22+, ffmpeg and Chrome or Edge (see Requirements in [README.md](README.md)). There are no npm
dependencies to install.

```bash
node scripts/render.mjs --doctor   # checks Node, ffmpeg, ffprobe, encoders, drawtext and Chrome/Edge; exits non-zero if a required one is missing
node scripts/selftest.mjs          # end-to-end tests, about 2 minutes, no network needed
```

Run both before opening a pull request; CI runs the same commands.

## Pull requests

- One topic per pull request. Keep unrelated fixes in their own branch.
- Use [Conventional Commits](https://www.conventionalcommits.org): `fix:`, `feat:`, `docs:`, `ci:`, with an optional
  scope such as `docs(contract):`. Short, imperative, in English.
- If you change behaviour (renderer flags, output, error messages, math helpers), add or update a test in
  `scripts/selftest.mjs` that would fail without your change.
- Update the README and `references/` when a user-visible option changes.
- A release moves the `[Unreleased]` CHANGELOG entries under the new version and bumps `VERSION` in
  `scripts/render.mjs` to match (`--version` prints it; the self-test checks the two agree). After the tag, attach the
  skill zip for the web and desktop apps to the GitHub release:
  `git archive --format=zip --prefix=cinematic-3d-video/ -o cinematic-3d-video.zip vX.Y.Z`.
