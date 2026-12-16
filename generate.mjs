#!/usr/bin/env node
/**
 * Parses Rust standard library crates (`std`, `core`, `alloc`) from `rust-src`
 * (resolved dynamically at runtime via `rustc --print sysroot`, `--rust-src`,
 * `RUST_SRC`, or relative `sources/github-*` from `sources/manifest.json`)
 * and emits clean Term 3.8 `.term` bindings.
 *
 * Pure Node ESM — zero external dependencies.
 */

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { emitBarrelFile, emitItemFile, mapSuitName, toKebabCase } from './emit-term.mjs'
import { parseCrate } from './rust-parser.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CRATES = ['std', 'core', 'alloc']

function parseArgs(argv) {
  const options = {
    outDir: join(__dirname, 'out'),
    manifestPath: join(__dirname, 'sources', 'manifest.json'),
    rustSrc: process.env.RUST_SRC ? resolve(process.env.RUST_SRC) : null,
    staleManifestPath: null,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if ((arg === '--out' || arg === '--output') && i + 1 < argv.length) {
      options.outDir = resolve(argv[++i])
    } else if (arg === '--manifest' && i + 1 < argv.length) {
      options.manifestPath = resolve(argv[++i])
    } else if (arg === '--rust-src' && i + 1 < argv.length) {
      options.rustSrc = resolve(argv[++i])
    } else if (arg === '--stale-manifest' && i + 1 < argv.length) {
      options.staleManifestPath = resolve(argv[++i])
    }
  }
  return options
}

function resolveSources(options) {
  const manifest = existsSync(options.manifestPath)
    ? JSON.parse(readFileSync(options.manifestPath, 'utf8'))
    : null

  let libraryRoot
  if (options.rustSrc) {
    libraryRoot = existsSync(join(options.rustSrc, 'std', 'src'))
      ? options.rustSrc
      : join(options.rustSrc, 'library')
  } else if (manifest?.relativeLibraryRoot) {
    libraryRoot = resolve(__dirname, manifest.relativeLibraryRoot)
  } else {
    const sysroot = execFileSync('rustc', ['--print', 'sysroot'], {
      encoding: 'utf8',
    }).trim()
    libraryRoot = join(sysroot, 'lib', 'rustlib', 'src', 'rust', 'library')
  }

  const rustcVersion =
    manifest?.rustcVersion ||
    execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim()

  const crates = {}
  for (const name of CRATES) {
    crates[name] = join(libraryRoot, name, 'src')
  }

  return { rustcVersion, libraryRoot, crates }
}

function collectExistingFiles(rootDir) {
  const files = []
  if (!existsSync(rootDir)) return files
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) files.push(full)
    }
  }
  walk(rootDir)
  return files
}

function writeTermFile(filePath, content, writtenSet) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
  writtenSet.add(resolve(filePath))
}

/**
 * Build a unified file/directory node tree for one crate so item files and
 * submodule barrels sharing a kebab name (e.g. `HashMap` + `hash_map`) merge
 * cleanly into one `<name>.term` file with child `bear` declarations.
 */
function buildCrateTree(crateResult) {
  const rootNode = {
    kebabName: crateResult.crateName,
    itemEntries: [],
    itemObjects: new Set(),
    children: new Map(),
  }

  function ensurePath(kebabSegments) {
    let node = rootNode
    for (const seg of kebabSegments) {
      let child = node.children.get(seg)
      if (!child) {
        child = {
          kebabName: seg,
          itemEntries: [],
          itemObjects: new Set(),
          children: new Map(),
        }
        node.children.set(seg, child)
      }
      node = child
    }
    return node
  }

  // Sort modules shallow-first so parent modules register canonical items before submodules
  const sortedModules = [...crateResult.publicModules.values()].sort(
    (a, b) => a.path.length - b.path.length || a.key.localeCompare(b.key),
  )

  for (const mod of sortedModules) {
    const modKebabSegments = mod.path.slice(1).map((s) => toKebabCase(s))
    const modNode = ensurePath(modKebabSegments)

    for (const [exportName, item] of mod.items.entries()) {
      const itemKebab = toKebabCase(exportName)

      if (modNode.itemObjects.has(item)) {
        continue
      }

      const itemNode = ensurePath([...modKebabSegments, itemKebab])
      const alreadySameKind = itemNode.itemEntries.some(
        (e) =>
          e.item === item ||
          (e.exportName === exportName && e.item.kind === item.kind),
      )
      if (!alreadySameKind) {
        itemNode.itemEntries.push({
          exportName,
          rustFullPath: `${mod.key}::${exportName}`,
          item,
        })
        itemNode.itemObjects.add(item)
      }
    }
  }

  return rootNode
}

function buildRustSymbolIndex(treesByCrate) {
  const byFormName = new Map()
  const FORM_KINDS = new Set(['struct', 'enum', 'union', 'trait', 'type'])

  function walk(node, crateName, relSegments) {
    const currentSegments = [...relSegments, node.kebabName]
    const relPath = currentSegments.join('/')
    const parentModule = relSegments.join('/')
    const importPath = `@term/platform/rust/${relPath}`

    for (const entry of node.itemEntries) {
      if (!FORM_KINDS.has(entry.item.kind)) continue
      const formName = toKebabCase(entry.exportName)
      const suitsCount = new Set((entry.item.generics || []).map((g) => mapSuitName(g.name))).size
      const disambigPrefix =
        relSegments.length > 0 ? relSegments[relSegments.length - 1] : crateName
      const rec = {
        crateName,
        parentModule,
        relPath,
        importPath,
        formName,
        suitsCount,
        depth: currentSegments.length,
        disambigPrefix,
      }
      if (!byFormName.has(formName)) byFormName.set(formName, [])
      byFormName.get(formName).push(rec)
    }

    for (const child of node.children.values()) {
      walk(child, crateName, currentSegments)
    }
  }

  for (const [crateName, rootNode] of treesByCrate.entries()) {
    walk(rootNode, crateName, [])
  }

  const CRATE_RANK = { std: 0, core: 1, alloc: 2 }

  return function makeResolver(currentCrate, currentParentModule) {
    return function resolveImport(formName) {
      const candidates = byFormName.get(formName)
      if (!candidates || candidates.length === 0) return null

      let best = candidates[0]
      let bestScore = score(best)
      for (let i = 1; i < candidates.length; i += 1) {
        const s = score(candidates[i])
        if (s < bestScore) {
          best = candidates[i]
          bestScore = s
        }
      }
      return best

      function score(c) {
        const osPenalty = c.relPath.includes('/os/') ? 150 : 0
        if (c.crateName === currentCrate && c.parentModule === currentParentModule) {
          return c.depth + osPenalty
        }
        if (c.crateName === currentCrate) {
          return 100 + c.depth + osPenalty
        }
        return 200 + (CRATE_RANK[c.crateName] ?? 9) * 50 + c.depth + osPenalty
      }
    }
  }
}

function emitCrateTree(rootNode, crateName, rustDir, rustcVersion, writtenSet, makeResolver) {
  let fileCount = 0
  let itemCount = 0

  function emitNode(node, parentDir, relSegments) {
    const currentSegments = [...relSegments, node.kebabName]
    const filePath = join(parentDir, `${node.kebabName}.term`)
    const childDir = join(parentDir, node.kebabName)

    const sortedChildren = [...node.children.values()].sort((a, b) =>
      a.kebabName.localeCompare(b.kebabName),
    )

    const bearPaths = []
    for (const child of sortedChildren) {
      const emitted = emitNode(child, childDir, currentSegments)
      if (emitted) {
        bearPaths.push(`./${node.kebabName}/${child.kebabName}`)
      }
    }

    if (node.itemEntries.length === 0 && bearPaths.length === 0) {
      return false
    }

    if (node.itemEntries.length > 0) {
      const firstFullPath = node.itemEntries[0].rustFullPath || ''
      const lastSeparator = firstFullPath.lastIndexOf('::')
      const rustModulePath =
        lastSeparator > 0 ? firstFullPath.slice(0, lastSeparator) : firstFullPath
      const currentImportPath = `@term/platform/rust/${currentSegments.join('/')}`
      const parentModule = relSegments.join('/')
      const content = emitItemFile({
        rustcVersion,
        rustModulePath,
        currentImportPath,
        entries: node.itemEntries,
        extraBears: bearPaths,
        resolveImport: makeResolver(crateName, parentModule),
      })
      writeTermFile(filePath, content, writtenSet)
      fileCount += 1
      itemCount += node.itemEntries.length
    } else {
      const content = emitBarrelFile({
        rustcVersion,
        bears: bearPaths,
      })
      writeTermFile(filePath, content, writtenSet)
      fileCount += 1
    }

    return true
  }

  emitNode(rootNode, rustDir, [])
  return { fileCount, itemCount }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const resolved = resolveSources(options)
  const rustDir = join(options.outDir, 'rust')
  const existingBefore = collectExistingFiles(rustDir)
  const writtenSet = new Set()

  const stats = {}
  const crateBears = []
  const parsedCrates = new Map()
  const treesByCrate = new Map()

  for (const crateName of CRATES) {
    const srcDir = resolved.crates[crateName]
    if (!srcDir || !existsSync(srcDir)) {
      throw new Error(
        `Missing source directory for crate '${crateName}'. Install rust-src via 'rustup component add rust-src' or pass --rust-src.`,
      )
    }
    const crateResult = parseCrate(crateName, srcDir)
    parsedCrates.set(crateName, crateResult)
    treesByCrate.set(crateName, buildCrateTree(crateResult))
  }

  const makeResolver = buildRustSymbolIndex(treesByCrate)

  for (const crateName of CRATES) {
    const crateResult = parsedCrates.get(crateName)
    const tree = treesByCrate.get(crateName)
    const { fileCount, itemCount } = emitCrateTree(
      tree,
      crateName,
      rustDir,
      resolved.rustcVersion,
      writtenSet,
      makeResolver,
    )
    stats[crateName] = {
      modules: crateResult.publicModules.size,
      files: fileCount,
      items: itemCount,
    }
    crateBears.push(`./rust/${crateName}`)
  }

  const topRustTerm = join(options.outDir, 'rust.term')
  writeTermFile(
    topRustTerm,
    emitBarrelFile({
      rustcVersion: resolved.rustcVersion,
      bears: crateBears,
    }),
    writtenSet,
  )

  const staleFiles = existingBefore
    .map((f) => resolve(f))
    .filter((f) => !writtenSet.has(f))
    .sort()

  if (options.staleManifestPath) {
    mkdirSync(dirname(options.staleManifestPath), { recursive: true })
    writeFileSync(
      options.staleManifestPath,
      staleFiles.length > 0 ? `${staleFiles.join('\n')}\n` : '',
      'utf8',
    )
  }

  console.log(`Generated Term 3.8 Rust bindings from ${resolved.rustcVersion}`)
  for (const crateName of CRATES) {
    const s = stats[crateName]
    console.log(
      `  ${crateName}: ${s.files} .term files (${s.items} items across ${s.modules} public modules)`,
    )
  }
  console.log(`  Total files written: ${writtenSet.size}`)
  console.log(`  Stale un-regenerated files under rust/: ${staleFiles.length}`)
}

main()
