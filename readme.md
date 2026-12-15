# rust-doc-definition-parser

Extracts public Rust standard library APIs (`std`, `core`, `alloc`) directly from official `rust-src` sources and generates clean Term 3.8 `.term` platform bindings.

Zero external npm dependencies (pure Node ESM).

## Usage

1. Record the local `rust-src` manifest (detected via `rustc --print sysroot` and `rustc --version`):

```bash
node fetch.mjs
```

Optionally fetch the latest Rust release tag directly from GitHub:

```bash
node fetch.mjs --fetch-github
```

2. Generate Term 3.8 `.term` bindings:

```bash
node generate.mjs --out /path/to/deck/platform/code
```

Optionally record any pre-existing un-regenerated files under `<out>/rust` without deleting them:

```bash
node generate.mjs --out /path/to/deck/platform/code --stale-manifest /path/to/stale.txt
```

## Architecture

- `fetch.mjs`: Detects `rustc` version and `rust-src` sysroot (or downloads from GitHub), verifies `library/{core,alloc,std}/src`, and writes `sources/manifest.json`.
- `rust-parser.mjs`: Tokenizer and recursive-descent public-API parser handling raw strings, nested block comments, lifetimes vs char literals, `#[cfg(...)]`, `#[doc(hidden)]`, `#[path = "..."]`, balanced `<...>` generics, `where` clauses, `pub use` re-exports, inherent `impl` method merging, and key trait `impl`s.
- `emit-term.mjs`: Term 3.8 `.term` emitter producing clean `form`, `head`, `base`, `link`, `case`, `task`, `take`, `like`, `mark`, and `bear` declarations with single-quoted escaped text and zero legacy keywords.
- `generate.mjs`: Orchestrates crate extraction (`std`, `core`, `alloc`), writes `rust.term`, `rust/{std,core,alloc}.term`, and per-module/per-item `.term` files.
