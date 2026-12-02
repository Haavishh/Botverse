# Security Policy

## Supported Versions

Security fixes are applied to the latest `main` branch and newest `v*` release tags.

| Version | Supported |
| --- | --- |
| `1.x` (`main`) | Yes |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities (such as path traversal, SSRF bypasses, command injection, or credential exposure).

Instead, report vulnerabilities privately by emailing:
- **Email:** `sharplife.business@gmail.com`

Include:
1. A clear description of the vulnerability and affected runtime (Web Mode or Desktop Mode).
2. Minimal steps to reproduce or a proof-of-concept payload.
3. Any suggested remediation if you have one.

We aim to acknowledge reports within **72 hours** and coordinate a fix before public disclosure.

## Local-First Security Architecture

Botverse follows strict local-first isolation practices:
- **API Keys (`api_keys.md`):** Stored locally with `0600` owner-only file permissions, excluded from `.gitignore` and SQLite `.db` backups, and never returned in plaintext to browser clients.
- **Sandboxed File Tools:** Workspace reads/writes validate canonical paths to prevent directory traversal (`..` / symlink escapes).
- **SSRF Protection:** Web fetching and Lightpanda headless browser tools block loopback, private IPv4/IPv6 ranges, link-local metadata endpoints, and non-HTTP(S) schemes.
- **Safe Expression Evaluator:** `python_eval` and local Tier-0 fast math evaluate expressions using strict AST whitelisting without `eval()` or `exec()`.
