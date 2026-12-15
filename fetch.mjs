#!/usr/bin/env node
/**
 * Detects local Rust `rust-src` dynamically via `rustc --print sysroot` and
 * `rustc --version` (or accepts `--rust-src <path>` / `RUST_SRC`, or fetches
 * the latest release from GitHub via `--fetch-github`), verifies
 * `library/{core,alloc,std}/src`, and records a privacy-safe `sources/manifest.json`
 * containing ZERO local machine paths.
 *
 * Pure Node ESM — zero external npm dependencies.
 */

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CRATES = ['core', 'alloc', 'std']

function parseArgs(argv) {
  const options = {
    fetchGithub: false,
    tag: null,
    rustSrc: process.env.RUST_SRC ? resolve(process.env.RUST_SRC) : null,
    manifestPath: join(__dirname, 'sources', 'manifest.json'),
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--fetch-github') {
      options.fetchGithub = true
    } else if (arg === '--tag' && i + 1 < argv.length) {
      options.tag = argv[++i]
    } else if (arg === '--rust-src' && i + 1 < argv.length) {
      options.rustSrc = resolve(argv[++i])
    } else if (arg === '--manifest' && i + 1 < argv.length) {
      options.manifestPath = resolve(argv[++i])
    }
  }
  return options
}

function detectLocalRust(overrideRustSrc) {
  const rustcVersion = execFileSync('rustc', ['--version'], {
    encoding: 'utf8',
  }).trim()
  const versionMatch = rustcVersion.match(/rustc\s+([^\s]+)/)
  const version = versionMatch ? versionMatch[1] : rustcVersion

  let libraryRoot
  if (overrideRustSrc) {
    libraryRoot = existsSync(join(overrideRustSrc, 'std', 'src'))
      ? overrideRustSrc
      : join(overrideRustSrc, 'library')
  } else {
    const sysroot = execFileSync('rustc', ['--print', 'sysroot'], {
      encoding: 'utf8',
    }).trim()
    libraryRoot = join(sysroot, 'lib', 'rustlib', 'src', 'rust', 'library')
  }

  return {
    rustcVersion,
    version,
    libraryRoot,
    relativeLibraryRoot: null,
  }
}

async function fetchFromGithub(tagOverride) {
  let tag = tagOverride
  if (!tag) {
    const response = await fetch(
      'https://api.github.com/repos/rust-lang/rust/releases/latest',
      {
        headers: {
          'User-Agent': 'rust-doc-definition-parser/2.0',
          Accept: 'application/vnd.github+json',
        },
      },
    )
    if (!response.ok) {
      throw new Error(
        `GitHub latest release lookup failed: ${response.status} ${response.statusText}`,
      )
    }
    const release = await response.json()
    tag = release.tag_name
  }

  const targetRoot = join(__dirname, 'sources', `github-${tag}`)
  const libraryRoot = join(targetRoot, 'library')
  const archivePath = join(targetRoot, `rust-${tag}.tar.gz`)

  if (!existsSync(join(libraryRoot, 'std', 'src'))) {
    mkdirSync(targetRoot, { recursive: true })
    const tarballUrl = `https://github.com/rust-lang/rust/archive/refs/tags/${tag}.tar.gz`
    console.log(`Downloading ${tarballUrl} ...`)
    const response = await fetch(tarballUrl, {
      headers: { 'User-Agent': 'rust-doc-definition-parser/2.0' },
    })
    if (!response.ok) {
      throw new Error(
        `Failed to download ${tarballUrl}: ${response.status} ${response.statusText}`,
      )
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    writeFileSync(archivePath, buffer)

    const prefix = `rust-${tag}`
    const paths = CRATES.map((crate) => `${prefix}/library/${crate}/src`)
    execFileSync(
      'tar',
      ['-xzf', archivePath, '--strip-components=1', '-C', targetRoot, ...paths],
      { stdio: 'inherit' },
    )
  }

  return {
    rustcVersion: `rustc ${tag} (github)`,
    version: tag,
    libraryRoot,
    relativeLibraryRoot: relative(__dirname, libraryRoot),
  }
}

function scanCrateInventory(crateName, srcDir) {
  let fileCount = 0
  let totalBytes = 0

  function walk(dir) {
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'tests' || entry.name === 'benches') continue
        walk(fullPath)
      } else if (entry.isFile() && entry.name.endsWith('.rs')) {
        if (entry.name === 'tests.rs' || entry.name === 'test_helpers.rs') {
          continue
        }
        fileCount += 1
        totalBytes += statSync(fullPath).size
      }
    }
  }

  walk(srcDir)

  const topEntries = readdirSync(srcDir, { withFileTypes: true })
  const modules = new Set()
  for (const entry of topEntries) {
    if (entry.isDirectory()) {
      if (
        entry.name !== 'tests' &&
        entry.name !== 'benches' &&
        existsSync(join(srcDir, entry.name, 'mod.rs'))
      ) {
        modules.add(entry.name)
      }
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      const base = entry.name.slice(0, -3)
      if (
        base !== 'lib' &&
        base !== 'lib.miri' &&
        base !== 'tests' &&
        base !== 'test_helpers' &&
        !base.endsWith('_docs')
      ) {
        modules.add(base)
      }
    }
  }

  return {
    relativeSrc: `library/${crateName}/src`,
    fileCount,
    totalBytes,
    modules: [...modules].sort(),
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const info = options.fetchGithub
    ? await fetchFromGithub(options.tag)
    : detectLocalRust(options.rustSrc)

  const crates = {}
  for (const crateName of CRATES) {
    const srcDir = join(info.libraryRoot, crateName, 'src')
    if (!existsSync(srcDir)) {
      throw new Error(
        `Missing Rust source directory for '${crateName}'. Install rust-src via 'rustup component add rust-src' or run with --fetch-github.`,
      )
    }
    crates[crateName] = scanCrateInventory(crateName, srcDir)
  }

  // Never record any absolute local machine paths in sources/manifest.json
  const manifest = {
    source: options.fetchGithub ? 'github' : 'rust-src',
    rustcVersion: info.rustcVersion,
    version: info.version,
    ...(info.relativeLibraryRoot
      ? { relativeLibraryRoot: info.relativeLibraryRoot }
      : {}),
    fetchedAt: new Date().toISOString(),
    crates,
  }

  mkdirSync(dirname(options.manifestPath), { recursive: true })
  writeFileSync(
    options.manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  )

  console.log('Recorded sources/manifest.json')
  console.log(`  rustc: ${manifest.rustcVersion}`)
  for (const crateName of CRATES) {
    const c = crates[crateName]
    console.log(
      `  ${crateName}: ${c.fileCount} .rs files, ${c.modules.length} top-level modules`,
    )
  }
}

main().catch((error) => {
  console.error(error.message || error)
  process.exit(1)
})
