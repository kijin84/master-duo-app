# MASTER DUO 2.0 — First PWA Shell

This directory contains the first implementation slice of the mobile-first workspace.

## Current capabilities
- Responsive compact/expanded workspace layout
- Project creation and switching
- Local project text storage using IndexedDB
- Single-project JSON-based bundle export
- Service Worker app-shell caching
- PWA manifest for Home Screen installation

## Not implemented yet
- Import and full multi-project backup/restore
- Multi-file project explorer
- Code execution
- Python, Java, or AI inference runtimes
- OPFS large-file storage
- Cryptographic bundle checksums and archive validation

The UI intentionally labels execution as unavailable until a runtime is implemented and tested.

## Deploy preview
Publish the `duo/` directory as a static HTTPS site. The Service Worker is scoped to this directory. On iPhone Duo, open the HTTPS page in Safari and use Share → Add to Home Screen.

## Important storage note
IndexedDB is browser-managed local storage, not a durable backup. Export important projects regularly. iOS may suspend or evict web-app data under platform storage policies.

## Next implementation steps
1. Add multi-file project records and safe import.
2. Add checksummed portable bundle format.
3. Add capability diagnostics for iOS/WebKit.
4. Add isolated JavaScript Worker runtime and tests.
5. Investigate Python/WASM, Java/WASM, and ONNX/WASM separately.
