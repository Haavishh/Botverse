## Summary
<!-- Describe what this PR changes and why. -->

## Runtime Parity
- [ ] Web backend / UI updated (`server.ts`, `server/`, `src/`)
- [ ] Desktop backend / UI updated (`botverse_desktop/`)
- [ ] Not applicable (docs, CI, or single-runtime change)

## Verification Checklist
- [ ] `npm run lint` passes
- [ ] `npm run build` succeeds
- [ ] `npm test` passes
- [ ] `python3 -m unittest discover -s botverse_desktop/tests -v` passes
- [ ] Syntax checks (`node --check`, `bash -n`, `py_compile`) pass
- [ ] No secrets, `.env`, `api_keys.md`, or `botverse_data/` files included
