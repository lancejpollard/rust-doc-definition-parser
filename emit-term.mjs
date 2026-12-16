/**
 * Term 3.8 `.term` emitter for parsed Rust standard library AST items.
 *
 * Emits strictly modern Term 3.8 syntax:
 *  - Single-quoted strings `'...'` with `'`, `\`, `{`, `}` escaped
 *  - Zero obsolete 2021 keywords (`cite free`, `free seed`, `like form`, `head`)
 *  - `load <module> / find <symbol>` imports for all referenced types
 *  - `form <kebab>, name '<rust::path::Name>'`
 *  - `suit <t>`, `base <trait>`, `link <field>, like <type>, name '<rust_field>'`
 *  - `case <variant>, name '<Variant>'`
 *  - `task <method>, name '<rust_method>'` with `suit`, `mark async`, `take`, `like`
 *
 * Pure Node ESM — zero external dependencies.
 */

const INTEGER_TYPES = new Set([
  'i8',
  'i16',
  'i32',
  'i64',
  'i128',
  'isize',
  'u8',
  'u16',
  'u32',
  'u64',
  'u128',
  'usize',
])

const FLOAT_TYPES = new Set(['f16', 'f32', 'f64', 'f128'])

const BUILTIN_TYPES = new Set([
  'void',
  'boolean',
  'text',
  'number',
  'float',
  'dynamic',
  'unknown',
  'any',
  'bytes',
  'list',
  'hash',
  'task',
])

const SHARED_TYPE_IMPORTS = new Map([
  ['maybe', { importPath: '@term/platform/shared/maybe', formName: 'maybe', suitsCount: 1 }],
  ['never', { importPath: '@term/platform/shared/never', formName: 'never', suitsCount: 0 }],
  ['result', { importPath: '@term/base/result', formName: 'result', suitsCount: 2 }],
  ['pair', { importPath: '@term/base/pair', formName: 'pair', suitsCount: 2 }],
  ['rune', { importPath: '@term/base/rune', formName: 'rune', suitsCount: 0 }],
])

const RESERVED_SUIT_NAMES = new Set([
  ...BUILTIN_TYPES,
  ...SHARED_TYPE_IMPORTS.keys(),
  'self',
  'or',
  'and',
])

export function escapeTermText(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
}

export function sanitizeComment(text) {
  if (!text) return ''
  return String(text)
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Convert Rust PascalCase / snake_case / SCREAMING_SNAKE identifiers to clean
 * lowercase kebab-case suitable for Term 3.8 identifiers and filenames.
 */
export function toKebabCase(raw) {
  if (!raw) return 'value'
  let s = String(raw).trim()
  if (s.startsWith('r#')) s = s.slice(2)
  // Keep BTreeMap -> btree-map to match Rust's own `btree_map` module naming
  s = s.replace(/BTree/g, 'Btree')
  // Split acronym boundaries: HTTPServer -> HTTP-Server, CStr -> C-Str, IoSlice -> Io-Slice
  s = s.replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
  // Split camelCase / digit boundaries: TcpStream -> Tcp-Stream, Ipv4Addr -> Ipv4-Addr
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
  // Replace underscores and any non-alphanumeric chars with hyphens
  s = s.replace(/[^a-zA-Z0-9]+/g, '-')
  s = s.toLowerCase().replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-')
  if (!s) return 'value'
  if (/^[0-9]/.test(s)) s = `item-${s}`
  return s
}

export function mapSuitName(rawName) {
  const kebab = toKebabCase(rawName)
  if (RESERVED_SUIT_NAMES.has(kebab)) {
    return `${kebab}-type`
  }
  return kebab
}

/**
 * Map a parsed Rust Type AST node into a Term 3.8 type tree:
 * `{ name: string, args: TypeNode[], mutable?: boolean }`.
 */
export function mapRustType(typeAst, selfKebab = 'self') {
  if (!typeAst) return { name: 'void', args: [] }

  switch (typeAst.kind) {
    case 'unit':
    case 'void':
      return { name: 'void', args: [] }

    case 'never':
      return { name: 'never', args: [] }

    case 'any':
      return { name: 'any', args: [] }

    case 'ref':
    case 'ptr': {
      const inner = mapRustType(typeAst.inner, selfKebab)
      return { ...inner, mutable: Boolean(typeAst.mutable || inner.mutable) }
    }

    case 'slice':
    case 'array':
      return {
        name: 'list',
        args: [mapRustType(typeAst.inner, selfKebab)],
      }

    case 'tuple': {
      if (!typeAst.elements || typeAst.elements.length === 0) {
        return { name: 'void', args: [] }
      }
      if (typeAst.elements.length === 1) {
        return mapRustType(typeAst.elements[0], selfKebab)
      }
      if (typeAst.elements.length === 2) {
        return {
          name: 'pair',
          args: typeAst.elements.map((el) => mapRustType(el, selfKebab)),
        }
      }
      return { name: 'dynamic', args: [] }
    }

    case 'fn':
      return { name: 'task', args: [] }

    case 'trait_object': {
      if (!typeAst.bounds || typeAst.bounds.length === 0) {
        return { name: 'any', args: [] }
      }
      return mapRustType(typeAst.bounds[0], selfKebab)
    }

    case 'path': {
      const name = typeAst.name
      const args = (typeAst.args || []).map((a) => mapRustType(a, selfKebab))

      if (name === 'Self') {
        const targetName = selfKebab && selfKebab !== 'self' ? selfKebab : 'dynamic'
        return { name: targetName, args }
      }
      if (name.startsWith('Self::')) {
        return { name: toKebabCase(name.slice('Self::'.length)), args }
      }
      if (name === 'bool') return { name: 'boolean', args: [] }
      if (name === 'str' || name === 'String') return { name: 'text', args: [] }
      if (name === 'char') return { name: 'rune', args: [] }
      if (INTEGER_TYPES.has(name)) return { name: 'number', args: [] }
      if (FLOAT_TYPES.has(name)) return { name: 'float', args: [] }

      if (name === 'Vec') {
        return {
          name: 'list',
          args: args.length > 0 ? [args[0]] : [{ name: 'any', args: [] }],
        }
      }
      if (name === 'Option') {
        return {
          name: 'maybe',
          args: args.length > 0 ? [args[0]] : [{ name: 'any', args: [] }],
        }
      }
      if (name === 'Result') {
        if (args.length >= 2) {
          return { name: 'result', args: [args[0], args[1]] }
        }
        if (args.length === 1) {
          return {
            name: 'result',
            args: [args[0], { name: 'error', args: [] }],
          }
        }
        return {
          name: 'result',
          args: [
            { name: 'void', args: [] },
            { name: 'error', args: [] },
          ],
        }
      }
      if (name === 'HashMap' || name === 'BTreeMap') {
        return {
          name: 'hash',
          args: [
            args[0] || { name: 'any', args: [] },
            args[1] || { name: 'any', args: [] },
          ],
        }
      }

      const kebab = toKebabCase(name)
      return { name: kebab, args }
    }

    default:
      return { name: 'any', args: [] }
  }
}

function createImportTracker(reservedLocalNames) {
  const byKey = new Map() // `${importPath}::${formName}` -> { importPath, formName, localName }
  const usedLocalNames = new Set(reservedLocalNames)

  return {
    add(importPath, formName, disambigPrefix = '') {
      const key = `${importPath}::${formName}`
      const existing = byKey.get(key)
      if (existing) return existing.localName

      let localName = formName
      if (usedLocalNames.has(localName)) {
        const prefixed = disambigPrefix ? `${disambigPrefix}-${formName}` : ''
        if (prefixed && !usedLocalNames.has(prefixed)) {
          localName = prefixed
        } else {
          let suffix = 2
          while (usedLocalNames.has(`${formName}-${suffix}`)) suffix += 1
          localName = `${formName}-${suffix}`
        }
      }
      usedLocalNames.add(localName)
      byKey.set(key, { importPath, formName, localName })
      return localName
    },
    entries() {
      return [...byKey.values()]
    },
  }
}

function resolveTypeNode(typeNode, scopeSuits, localForms, resolver, importTracker, currentImportPath) {
  if (!typeNode) return { name: 'void', args: [] }
  const name = typeNode.name
  const mutable = typeNode.mutable

  if (BUILTIN_TYPES.has(name)) {
    if (name === 'list') {
      const item = typeNode.args?.[0]
        ? resolveTypeNode(typeNode.args[0], scopeSuits, localForms, resolver, importTracker, currentImportPath)
        : { name: 'any', args: [] }
      return { name: 'list', args: [item], mutable }
    }
    if (name === 'hash') {
      const k = typeNode.args?.[0]
        ? resolveTypeNode(typeNode.args[0], scopeSuits, localForms, resolver, importTracker, currentImportPath)
        : { name: 'any', args: [] }
      const v = typeNode.args?.[1]
        ? resolveTypeNode(typeNode.args[1], scopeSuits, localForms, resolver, importTracker, currentImportPath)
        : { name: 'any', args: [] }
      return { name: 'hash', args: [k, v], mutable }
    }
    return { name, args: [], mutable }
  }

  if (scopeSuits.has(name)) {
    return { name: scopeSuits.get(name), args: [], mutable }
  }

  const shared = SHARED_TYPE_IMPORTS.get(name)
  if (shared) {
    const localName = importTracker.add(shared.importPath, shared.formName, 'shared')
    const resolvedArgs =
      shared.suitsCount > 0 && typeNode.args && typeNode.args.length > 0
        ? typeNode.args
            .slice(0, shared.suitsCount)
            .map((a) => resolveTypeNode(a, scopeSuits, localForms, resolver, importTracker, currentImportPath))
        : []
    return { name: localName, args: resolvedArgs, mutable }
  }

  if (localForms.has(name)) {
    const localInfo = localForms.get(name)
    const resolvedArgs =
      localInfo.suitsCount > 0 && typeNode.args && typeNode.args.length > 0
        ? typeNode.args
            .slice(0, localInfo.suitsCount)
            .map((a) => resolveTypeNode(a, scopeSuits, localForms, resolver, importTracker, currentImportPath))
        : []
    return { name, args: resolvedArgs, mutable }
  }

  if (resolver) {
    const found = resolver(name)
    if (found) {
      if (found.importPath === currentImportPath) {
        const resolvedArgs =
          found.suitsCount > 0 && typeNode.args && typeNode.args.length > 0
            ? typeNode.args
                .slice(0, found.suitsCount)
                .map((a) => resolveTypeNode(a, scopeSuits, localForms, resolver, importTracker, currentImportPath))
            : []
        return { name: found.formName, args: resolvedArgs, mutable }
      }
      const localName = importTracker.add(found.importPath, found.formName, found.disambigPrefix)
      const resolvedArgs =
        found.suitsCount > 0 && typeNode.args && typeNode.args.length > 0
          ? typeNode.args
              .slice(0, found.suitsCount)
              .map((a) => resolveTypeNode(a, scopeSuits, localForms, resolver, importTracker, currentImportPath))
          : []
      return { name: localName, args: resolvedArgs, mutable }
    }
  }

  return { name: 'dynamic', args: [], mutable }
}

function isSimpleType(typeNode) {
  return !typeNode.args || typeNode.args.length === 0
}

function emitLikeBlock(typeNode, indent, lines) {
  lines.push(`${indent}like ${typeNode.name}`)
  if (typeNode.args && typeNode.args.length > 0) {
    for (const arg of typeNode.args) {
      emitLikeBlock(arg, `${indent}  `, lines)
    }
  }
}

function emitLink(fieldName, rustFieldName, typeNode, indent, doc, lines) {
  const cleanDoc = sanitizeComment(doc)
  if (cleanDoc) {
    lines.push(`${indent}# ${cleanDoc}`)
  }
  const escaped = escapeTermText(rustFieldName)
  if (isSimpleType(typeNode)) {
    lines.push(`${indent}link ${fieldName}, like ${typeNode.name}`)
    lines.push(`${indent}  name '${escaped}'`)
  } else {
    lines.push(`${indent}link ${fieldName}`)
    emitLikeBlock(typeNode, `${indent}  `, lines)
    lines.push(`${indent}  name '${escaped}'`)
  }
}

function emitTask(
  fnItem,
  rustName,
  indent,
  selfKebab,
  ownerSuitsMap,
  localForms,
  resolver,
  importTracker,
  currentImportPath,
  lines,
) {
  const cleanDoc = sanitizeComment(fnItem.doc)
  if (cleanDoc) {
    lines.push(`${indent}# ${cleanDoc}`)
  }
  const taskKebab = toKebabCase(fnItem.name)
  const escapedRustName = escapeTermText(rustName)
  lines.push(`${indent}task ${taskKebab}, name '${escapedRustName}'`)

  const bodyIndent = `${indent}  `

  if (fnItem.isAsync) {
    lines.push(`${bodyIndent}mark async`)
  }

  // Generic parameters introduced by this function/method
  const scopeSuits = new Map(ownerSuitsMap || [])
  const emittedSuitNames = new Set(scopeSuits.values())
  for (const g of fnItem.generics || []) {
    const rawKebab = toKebabCase(g.name)
    const suitName = mapSuitName(g.name)
    if (!emittedSuitNames.has(suitName)) {
      emittedSuitNames.add(suitName)
      scopeSuits.set(rawKebab, suitName)
      scopeSuits.set(suitName, suitName)
      lines.push(`${bodyIndent}suit ${suitName}`)
    }
  }

  // Parameters
  const usedParamNames = new Set()
  for (const param of fnItem.params || []) {
    if (param.isSelf) {
      lines.push(`${bodyIndent}take self`)
      if (param.mutable) {
        lines.push(`${bodyIndent}  flex true`)
      }
      continue
    }

    let paramKebab = toKebabCase(param.name)
    if (usedParamNames.has(paramKebab)) {
      let suffix = 2
      while (usedParamNames.has(`${paramKebab}-${suffix}`)) suffix += 1
      paramKebab = `${paramKebab}-${suffix}`
    }
    usedParamNames.add(paramKebab)

    const rawMapped = mapRustType(param.type, selfKebab)
    const mapped = resolveTypeNode(
      rawMapped,
      scopeSuits,
      localForms,
      resolver,
      importTracker,
      currentImportPath,
    )
    const isFlex = Boolean(param.mutable || mapped.mutable)

    if (isSimpleType(mapped)) {
      lines.push(`${bodyIndent}take ${paramKebab}, like ${mapped.name}`)
      if (isFlex) {
        lines.push(`${bodyIndent}  flex true`)
      }
    } else {
      lines.push(`${bodyIndent}take ${paramKebab}`)
      emitLikeBlock(mapped, `${bodyIndent}  `, lines)
      if (isFlex) {
        lines.push(`${bodyIndent}  flex true`)
      }
    }
  }

  // Return type
  const rawRet = mapRustType(fnItem.returnType, selfKebab)
  const retMapped = resolveTypeNode(
    rawRet,
    scopeSuits,
    localForms,
    resolver,
    importTracker,
    currentImportPath,
  )
  if (retMapped.mutable) {
    lines.push(`${bodyIndent}# returns mutable reference`)
  }
  emitLikeBlock(retMapped, bodyIndent, lines)
}

function emitSingleItemBody(
  lines,
  { rustFullPath, exportName, item },
  localForms,
  resolver,
  importTracker,
  currentImportPath,
) {
  const kebabName = toKebabCase(exportName)
  const escapedFullPath = escapeTermText(rustFullPath)

  if (
    item.kind === 'struct' ||
    item.kind === 'union' ||
    item.kind === 'enum' ||
    item.kind === 'trait'
  ) {
    const cleanDoc = sanitizeComment(item.doc)
    if (cleanDoc) {
      lines.push(`# ${cleanDoc}`)
    }
    lines.push(`form ${kebabName}, name '${escapedFullPath}'`)

    const ownerSuitsMap = new Map()
    const emittedSuits = new Set()
    for (const g of item.generics || []) {
      const rawKebab = toKebabCase(g.name)
      const suitName = mapSuitName(g.name)
      if (!emittedSuits.has(suitName)) {
        emittedSuits.add(suitName)
        ownerSuitsMap.set(rawKebab, suitName)
        ownerSuitsMap.set(suitName, suitName)
        lines.push(`  suit ${suitName}`)
      }
    }

    // Supertraits (for traits) and key implemented traits (for structs/enums)
    const baseSet = new Set()
    const baseSources =
      item.kind === 'trait'
        ? item.supertraits || []
        : [...(item.supertraits || []), ...(item.implementedTraits || [])]
    for (const tr of [...baseSources].sort()) {
      const trKebab = toKebabCase(tr)
      if (!trKebab || trKebab === kebabName || BUILTIN_TYPES.has(trKebab)) continue
      let resolvedBaseName = null
      if (localForms.has(trKebab)) {
        resolvedBaseName = trKebab
      } else if (resolver) {
        const found = resolver(trKebab)
        if (found) {
          resolvedBaseName =
            found.importPath === currentImportPath
              ? found.formName
              : importTracker.add(found.importPath, found.formName, found.disambigPrefix)
        }
      }
      if (resolvedBaseName && resolvedBaseName !== kebabName && !baseSet.has(resolvedBaseName)) {
        baseSet.add(resolvedBaseName)
        lines.push(`  base ${resolvedBaseName}`)
      }
    }

    // Struct / union fields
    if (item.fields && item.fields.length > 0) {
      lines.push('')
      const usedFields = new Set()
      for (const field of item.fields) {
        let fKebab = toKebabCase(field.name)
        if (usedFields.has(fKebab)) {
          let n = 2
          while (usedFields.has(`${fKebab}-${n}`)) n += 1
          fKebab = `${fKebab}-${n}`
        }
        usedFields.add(fKebab)
        const rawMapped = mapRustType(field.type, kebabName)
        const mapped = resolveTypeNode(
          rawMapped,
          ownerSuitsMap,
          localForms,
          resolver,
          importTracker,
          currentImportPath,
        )
        emitLink(fKebab, field.name, mapped, '  ', field.doc, lines)
      }
    }

    // Enum variants
    if (item.variants && item.variants.length > 0) {
      lines.push('')
      for (const variant of item.variants) {
        const vDoc = sanitizeComment(variant.doc)
        if (vDoc) {
          lines.push(`  # ${vDoc}`)
        }
        const vKebab = toKebabCase(variant.name)
        const vEscaped = escapeTermText(variant.name)
        lines.push(`  case ${vKebab}, name '${vEscaped}'`)
        const usedVFields = new Set()
        for (const vf of variant.fields || []) {
          let vfKebab = toKebabCase(vf.name)
          if (usedVFields.has(vfKebab)) {
            let n = 2
            while (usedVFields.has(`${vfKebab}-${n}`)) n += 1
            vfKebab = `${vfKebab}-${n}`
          }
          usedVFields.add(vfKebab)
          const rawMapped = mapRustType(vf.type, kebabName)
          const mapped = resolveTypeNode(
            rawMapped,
            ownerSuitsMap,
            localForms,
            resolver,
            importTracker,
            currentImportPath,
          )
          emitLink(vfKebab, vf.name, mapped, '    ', vf.doc, lines)
        }
      }
    }

    // Associated constants
    if (item.consts && item.consts.length > 0) {
      lines.push('')
      const usedConsts = new Set()
      for (const c of item.consts) {
        let cKebab = toKebabCase(c.name)
        if (usedConsts.has(cKebab)) continue
        usedConsts.add(cKebab)
        const rawMapped = mapRustType(c.type, kebabName)
        const mapped = resolveTypeNode(
          rawMapped,
          ownerSuitsMap,
          localForms,
          resolver,
          importTracker,
          currentImportPath,
        )
        emitLink(cKebab, c.name, mapped, '  ', c.doc, lines)
      }
    }

    // Inherent impl methods or trait methods
    if (item.methods && item.methods.length > 0) {
      const seenMethods = new Set()
      for (const method of item.methods) {
        const mKebab = toKebabCase(method.name)
        if (seenMethods.has(mKebab)) continue
        seenMethods.add(mKebab)
        lines.push('')
        emitTask(
          method,
          method.name,
          '  ',
          kebabName,
          ownerSuitsMap,
          localForms,
          resolver,
          importTracker,
          currentImportPath,
          lines,
        )
      }
    }
  } else if (item.kind === 'type') {
    const cleanDoc = sanitizeComment(item.doc)
    if (cleanDoc) {
      lines.push(`# ${cleanDoc}`)
    }
    lines.push(`form ${kebabName}, name '${escapedFullPath}'`)
    const ownerSuitsMap = new Map()
    const emittedSuits = new Set()
    for (const g of item.generics || []) {
      const rawKebab = toKebabCase(g.name)
      const suitName = mapSuitName(g.name)
      if (!emittedSuits.has(suitName)) {
        emittedSuits.add(suitName)
        ownerSuitsMap.set(rawKebab, suitName)
        ownerSuitsMap.set(suitName, suitName)
        lines.push(`  suit ${suitName}`)
      }
    }
    if (item.targetType) {
      const rawMapped = mapRustType(item.targetType, kebabName)
      const mapped = resolveTypeNode(
        rawMapped,
        ownerSuitsMap,
        localForms,
        resolver,
        importTracker,
        currentImportPath,
      )
      emitLikeBlock(mapped, '  ', lines)
    }
  } else if (item.kind === 'fn') {
    emitTask(
      item,
      rustFullPath,
      '',
      'self',
      new Map(),
      localForms,
      resolver,
      importTracker,
      currentImportPath,
      lines,
    )
  } else if (item.kind === 'const' || item.kind === 'static') {
    const rawMapped = mapRustType(item.type, 'self')
    const mapped = resolveTypeNode(
      rawMapped,
      new Map(),
      localForms,
      resolver,
      importTracker,
      currentImportPath,
    )
    emitLink(kebabName, rustFullPath, mapped, '', item.doc, lines)
  }
}

function formatImportHeader(importTracker) {
  const byPath = new Map()
  for (const entry of importTracker.entries()) {
    if (!byPath.has(entry.importPath)) byPath.set(entry.importPath, [])
    byPath.get(entry.importPath).push(entry)
  }
  const sortedPaths = [...byPath.keys()].sort((a, b) => {
    const rank = (p) =>
      p.startsWith('@term/base/') ? 0 : p.startsWith('@term/platform/shared/') ? 1 : 2
    const ra = rank(a)
    const rb = rank(b)
    if (ra !== rb) return ra - rb
    return a.localeCompare(b)
  })
  const lines = []
  for (const importPath of sortedPaths) {
    lines.push('')
    lines.push(`load ${importPath}`)
    const finds = byPath
      .get(importPath)
      .sort((a, b) => a.formName.localeCompare(b.formName) || a.localName.localeCompare(b.localName))
    for (const f of finds) {
      if (f.localName !== f.formName) {
        lines.push(`  find ${f.formName}, name ${f.localName}`)
      } else {
        lines.push(`  find ${f.formName}`)
      }
    }
  }
  return lines
}

/**
 * Emit a complete `.term` file for one or more Rust public items sharing a
 * kebab filename (e.g. `std::fs::Metadata` struct and `std::fs::metadata` fn),
 * plus optional child `bear` lines when a submodule shares the same name.
 */
export function emitItemFile({
  rustcVersion,
  rustModulePath = '',
  currentImportPath = '',
  entries,
  extraBears = [],
  resolveImport = null,
}) {
  const headerLines = [
    `# Generated by rust-doc-definition-parser from ${sanitizeComment(rustcVersion)}`,
  ]

  const kindOrder = {
    struct: 0,
    enum: 1,
    union: 2,
    trait: 3,
    type: 4,
    fn: 5,
    const: 6,
    static: 7,
  }
  const sorted = [...entries].sort(
    (a, b) => (kindOrder[a.item.kind] ?? 9) - (kindOrder[b.item.kind] ?? 9),
  )

  const localForms = new Map()
  const reservedLocalNames = new Set([...BUILTIN_TYPES])
  for (const entry of sorted) {
    const k = entry.item.kind
    const kebab = toKebabCase(entry.exportName)
    if (k === 'struct' || k === 'enum' || k === 'union' || k === 'trait' || k === 'type') {
      const suitsCount = new Set((entry.item.generics || []).map((g) => mapSuitName(g.name))).size
      localForms.set(kebab, { suitsCount })
      reservedLocalNames.add(kebab)
    }
    for (const g of entry.item.generics || []) {
      reservedLocalNames.add(mapSuitName(g.name))
    }
    for (const m of entry.item.methods || []) {
      for (const g of m.generics || []) {
        reservedLocalNames.add(mapSuitName(g.name))
      }
    }
  }

  const importTracker = createImportTracker(reservedLocalNames)
  const bodyLines = []

  for (const entry of sorted) {
    bodyLines.push('')
    emitSingleItemBody(
      bodyLines,
      entry,
      localForms,
      resolveImport,
      importTracker,
      currentImportPath,
    )
  }

  if (extraBears.length > 0) {
    bodyLines.push('')
    for (const bearPath of extraBears) {
      bodyLines.push(`bear ${bearPath}`)
    }
  }

  const importLines = formatImportHeader(importTracker)
  const bindLines = []
  if (rustModulePath) {
    const bindAlias = `platform-rust-${toKebabCase(rustModulePath)}`
    bindLines.push('')
    bindLines.push(
      `bind ${bindAlias}, name 'rust:${escapeTermText(rustModulePath)}'`,
    )
  }

  const lines = [...headerLines, ...importLines, ...bindLines, ...bodyLines]
  return `${lines.join('\n').trimEnd()}\n`
}

/**
 * Emit a barrel `.term` file (`rust.term`, `rust/std.term`, `rust/std/fs.term`, etc.).
 */
export function emitBarrelFile({ rustcVersion, bears }) {
  const lines = [
    `# Generated by rust-doc-definition-parser from ${sanitizeComment(rustcVersion)}`,
    '',
  ]
  for (const bearPath of bears) {
    lines.push(`bear ${bearPath}`)
  }
  return `${lines.join('\n').trimEnd()}\n`
}
