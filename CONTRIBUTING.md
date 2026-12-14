# Contributing

Contributions are welcome. Keep changes focused, privacy-preserving, and verified with the test suite.

## Local setup

Requires Node.js 22.13 or newer.

```bash
npm ci
npm run dev
```

## Checks before opening a pull request

```bash
npm run lint
npm test
```

## Privacy and security invariants

- All camera and pose/hand inference must stay local in the browser — never send video frames or landmarks to a server.
- Keep Content Security Policy and Permissions Policy intact (no external model/CDN fetches at runtime).
- Never commit API keys, `.dev.vars`, or personal diagnostic logs.
- Keep pull requests small and focused on one change.
