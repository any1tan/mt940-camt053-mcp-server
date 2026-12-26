---
name: mt940-camt053-mcp
description: Parse, audit, and convert local MT940/MT942 and camt.053 bank statements with exact integer-cent arithmetic and identifier masking.
---

# MT940 / CAMT.053 MCP

Use this package when a user asks to inspect or reconcile a statement file already available inside the configured local workspace.

## Tools

- parse_bank_statement: auto-detects MT940/MT942 versus camt.053 XML and returns normalized statements. Identifier masking is on by default.
- verify_statement_balances: checks opening balance plus signed transactions against closing balance, lists repeated references, and reports possible calendar gaps between booking dates.
- convert_to_qbo_or_csv: writes deterministic CSV or OFX 2.2 XML .QBO output under the workspace root. Existing output is preserved unless overwrite: true is supplied.
- inspect_sepa_86_tags: exposes MT940 :86: /EREF/, /SVWZ/, /IBAN/, /BIC/ values and ?20 through ?29 subfields.

## Local boundary

Set MCP_WORKSPACE_ROOT to an absolute, task-scoped directory. Tool file paths must be relative to that directory. Absolute paths, traversal segments, symlinks, non-regular files, and accidental overwrite are blocked. Parsing and export run in the local Node.js process; statement content is not sent to a hosted service by this package.

Masking keeps the final four identifier characters visible and leaves dates and amounts unchanged. For an authorized local accounting import that requires the complete account identifier, pass maskIdentifiers: false explicitly and keep the export local.
