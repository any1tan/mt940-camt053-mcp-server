# @any1tan/mt940-camt053-mcp

Parse and reconcile SWIFT MT940 / MT942 and ISO 20022 camt.053 statements on your machine. The package has no runtime npm dependencies and uses integer BigInt cents for exact balance math.

## Open-Core (MIT Free) vs. SwiftLedger MT940 & SepaPulse Studio Pro (`$19` One-Time Instant ZIP)

| Edition & Capability | Open-Core MIT (This Repo — `$0`) | [SwiftLedger MT940 Studio Pro (`$19`)](https://ko-fi.com/s/35bd63264a) & [SepaPulse Studio Pro (`$19`)](https://ko-fi.com/s/7deb944a03) |
| --- | --- | --- |
| Local `MT940` / `MT942` & `camt.053.001.02`/`.08` parser, `BigInt` cent balance verifier, IBAN masker & CSV/`.QBO` CLI + `stdio` MCP | Included (`MIT`) | Included (`MIT`) |
| Offline Single-File HTML5 Treasury Studio (`connect-src 'none'`, multi-account visual tie-out, QuickBooks `.QBO` / Xero / DATEV batch export) + Chrome/Firefox MV3 Extension | — | **[SwiftLedger MT940 & camt.053 Studio Pro (`$19`)](https://ko-fi.com/s/35bd63264a)** |
| ISO 20022 `pain.001` SEPA Credit Transfer `CtrlSum` validator, ECB TARGET2 holiday shifter & 3-way `pain.001 <-> camt.053 <-> ERP` GL reconciler | — | **[SepaPulse Treasury Studio Pro (`$19`)](https://ko-fi.com/s/7deb944a03)** |
| Checkout & Terms | Free (`npx` / `git clone`) | **[1-Click `$19` SwiftLedger ZIP](https://ko-fi.com/s/35bd63264a)** · **[`$19` SepaPulse ZIP](https://ko-fi.com/s/7deb944a03)** · **[`$19` Batch CLI](https://ko-fi.com/s/2d15a85ad4)** (No Subscription) |

> **Direct `$19` Instant Checkouts:** **[SwiftLedger MT940 Studio Pro (`$19`)](https://ko-fi.com/s/35bd63264a)** · **[SepaPulse ISO 20022 Studio Pro (`$19`)](https://ko-fi.com/s/7deb944a03)** · Free browser workbench: **[mt940viewer.com](https://mt940viewer.com/)** · All bundles: **[ko-fi.com/1tanany/shop](https://ko-fi.com/1tanany/shop)**

## What it supports

- MT940 / MT942 statement blocks: :20:, :25:, :28C:, :60F: / :60M:, :61:, multi-line :86:, :62F: / :62M:, and :64:.
- MT :61: booking and value dates, C/D and RC/RD reversal markers, comma or dot decimal amounts, NTRF-style transaction codes, customer references, and bank references.
- Structured :86: /EREF/, /SVWZ/, /IBAN/, /BIC/ values and ?20 through ?29 subfields.
- camt.053.001.02 and camt.053.001.08 namespace-aware XML: statement blocks, OPBD/CLBD balances, entries, credit/debit indicators, booking/value dates, end-to-end IDs, remittance text, and debtor/creditor names.
- Exact opening + signed entries = closing balance checks, repeated reference detection, and a transparent possible date-gap report.
- Normalized CSV and deterministic FITID OFX 2.2 XML Web Connect .QBO output.
- IBAN and account number masking by default. Masking does not change amounts or dates.

Amounts with more than two fractional digits are rejected rather than rounded. Potential date gaps are a review signal; weekends and bank holidays can explain a gap.

## Install and use

Requires Node.js 22 or newer.

```sh
npm install -g @any1tan/mt940-camt053-mcp

mt940-camt053 parse samples/sample-eur-sepa.mt940 --workspace "$PWD"
mt940-camt053 verify samples/sample-iso20022-camt053.xml --workspace "$PWD"
mt940-camt053 inspect samples/sample-eur-sepa.mt940 --workspace "$PWD"
mt940-camt053 convert csv samples/sample-eur-sepa.mt940 --out exports/statement.csv --workspace "$PWD"
mt940-camt053 convert qbo samples/sample-eur-sepa.mt940 --out exports/statement.qbo --workspace "$PWD"
```

Workspace (or MCP_WORKSPACE_ROOT) sets the boundary for input and output paths. Output is never overwritten unless --overwrite is present. Use --unmasked only when a trusted local accounting workflow needs the complete account identifier in the export. The MCP server requires MCP_WORKSPACE_ROOT or an explicit --workspace path.

## MCP setup

For a published npm install, configure an MCP client to launch the stdio server:

```json
{
  "command": "npx",
  "args": ["-y", "github:any1tan/mt940-camt053-mcp-server"],
  "env": {
    "MCP_WORKSPACE_ROOT": "/absolute/path/to/local/statements"
  }
}
```

For a local checkout, run node bin/mt940-camt053-mcp.mjs --workspace /absolute/path/to/local/statements. The server exposes parse_bank_statement, verify_statement_balances, convert_to_qbo_or_csv, and inspect_sepa_86_tags.

An HTTP MCP endpoint is available for deliberate local integrations:

```sh
mt940-camt053 serve --host 127.0.0.1 --port 8787 --workspace "$PWD"
```

Binding beyond loopback requires both --allow-remote and a non-empty Bearer token. Prefer loopback for local workflows.

## Choose the right workflow

| Workflow | Best fit | Where processing happens |
| --- | --- | --- |
| This CLI + MCP package | Scriptable local parsing, balance checks, CSV/QBO handoff, and agent tools | Your Node.js process |
| [MT940 Viewer Workbench and $19 Multi-Bank Batch Pack](https://mt940viewer.com/?utm_source=github&utm_medium=mcp_readme&utm_campaign=mt940_camt053_mcp) | Interactive browser review or batch work across bank exports | Web product workflow |
| [SWIFT MT940/MT942 German `:86:` GVC to `camt.053` & `.QBO` `FITID` Spec](https://gist.github.com/any1tan/f2b1a97ea6f7edb4df31c483617de92e) | Worked specification & zero-dependency Python verifier for `:61:` `RC`/`RD` minor-unit accounting, German FinTS/Sparkasse `?20..?63` + `EREF+`/`SVWZ+` unwrapping, `camt.053.001.02`/`.08` tie-out, and collision-free SHA-256 QuickBooks `.QBO` `FITID`s ([Pricing](https://mt940viewer.com/pricing/) · [Offline Batch CLI (`$19`)](https://ko-fi.com/s/2d15a85ad4)) | Technical reference + Python verifier |
| [Browser-Local ISO 20022 camt.053 to SWIFT MT940 Converter](https://mt940viewer.com/camt-053-to-mt940-converter/) | Convert ISO 20022 `camt.053` XML into legacy SWIFT `MT940` locally with cent-exact balance checks | Browser memory |
| [Browser-Local ISO 20022 camt.054 & camt.052 XML Viewer & Batch Splitter](https://mt940viewer.com/camt-054-camt-052-xml-viewer/) | Unpack Swiss QR-bill (`QRR`/`SCOR`) & SEPA `TxDtls` batches to Flat CSV, DATEV, or MT940 ([Worked Math Gist](https://gist.github.com/any1tan/787e601572be4af6be388b4a24b773ba)) | Browser memory |
| [NACHA ACH Batch File Viewer & Validator](https://mt940viewer.com/nacha-ach-file-viewer-and-validator/) | Audit 94-character NACHA/ACH files (`1/5/6/7/8/9`, `PPD`/`CCD`/`CTX`/`WEB`), `[3,7,1]` ABA Mod-10 routing checksums, 10-digit Entry Hashes, BigInt cent tie-outs & Block-10 `9999...` padding repair locally with default-ON PII masking ([94-Byte Layout & ABA Tie-Out Math Gist](https://gist.github.com/any1tan/cb8ac5a1d9728e97e884bcf65b88af85)) | Browser memory |
| [Browser-Local OFX, QFX & QBO Viewer to CSV Converter](https://mt940viewer.com/ofx-qfx-qbo-viewer-to-csv/) | Open bank `.OFX`, Quicken `.QFX`, and QuickBooks Web Connect `.QBO` statements locally (OFX 1.x SGML & 2.x XML), audit duplicate `<FITID>` collisions & BigInt `<LEDGERBAL>` tie-outs, and export Excel CSV, DATEV, or MT940 ([SGML/XML & FITID Tie-Out Guide](https://gist.github.com/any1tan/baf3c7cd9820dc8991e6f8f72e9bb757)) | Browser memory |
| [Browser-Local CSV & QFX to QuickBooks QBO Converter](https://mt940viewer.com/csv-to-qbo-converter/) | Convert standard bank CSV or QFX exports to `.QBO` locally with zero uploads | Browser memory |
| [LedgerLocal for macOS](https://apps.apple.com/us/app/ledgerlocal-bank-statements/id6841832311?mt=12) | Native offline statement workflows on a Mac | macOS app |

If you want a visual review or a ready-made multi-bank batch workflow, the [MT940 Viewer workbench](https://mt940viewer.com/?utm_source=github&utm_medium=mcp_readme&utm_campaign=mt940_camt053_mcp) is the direct next step. For a native Mac workflow, see [LedgerLocal](https://apps.apple.com/us/app/ledgerlocal-bank-statements/id6841832311?mt=12) and its [product page](https://bankstatementextractor.com/mac/?utm_source=github&utm_medium=mcp_readme).

## License

MIT. Sample statements contain synthetic data.
