/**
 * Term 3.8 `.term` emitter for parsed Rust standard library AST items.
 *
 * Emits strictly modern Term 3.8 syntax:
 *  - Single-quoted strings `'...'` with `'`, `\`, `{`, `}` escaped
 *  - Zero obsolete 2021 keywords (`suit`, `cite free`, `free seed`, `like form`)
 *  - `form <kebab>, name '<rust::path::Name>'`
 *  - `head <t>`, `base <trait>`, `link <field>, like <type>, name '<rust_field>'`
 *  - `case <variant>, name '<Variant>'`
 *  - `task <method>, name '<rust_method>'` with `head`, `mark async`, `take`, `like`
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
      return {
        name: typeAst.elements.length === 2 ? 'pair' : 'tuple',
        args: typeAst.elements.map((el) => mapRustType(el, selfKebab)),
      }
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
          // Module alias like `io::Result<T>`
          return {
            name: 'result',
            args: [args[0], { name: 'error', args: [] }],
          }
        }
        // `fmt::Result`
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

function emitTask(fnItem, rustName, indent, selfKebab, ownerGenerics, lines) {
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
  const seenHeads = new Set(ownerGenerics || [])
  for (const g of fnItem.generics || []) {
    const gKebab = toKebabCase(g.name)
    if (!seenHeads.has(gKebab)) {
      seenHeads.add(gKebab)
      lines.push(`${bodyIndent}head ${gKebab}`)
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

    const mapped = mapRustType(param.type, selfKebab)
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
  const retMapped = mapRustType(fnItem.returnType, selfKebab)
  if (retMapped.mutable) {
    lines.push(`${bodyIndent}# returns mutable reference`)
  }
  emitLikeBlock(retMapped, bodyIndent, lines)
}

function emitSingleItemBody(lines, { rustFullPath, exportName, item }) {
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

    const ownerGenerics = new Set()
    for (const g of item.generics || []) {
      const gKebab = toKebabCase(g.name)
      if (!ownerGenerics.has(gKebab)) {
        ownerGenerics.add(gKebab)
        lines.push(`  head ${gKebab}`)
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
      if (trKebab && trKebab !== kebabName && !baseSet.has(trKebab)) {
        baseSet.add(trKebab)
        lines.push(`  base ${trKebab}`)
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
        const mapped = mapRustType(field.type, kebabName)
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
          const mapped = mapRustType(vf.type, kebabName)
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
        const mapped = mapRustType(c.type, kebabName)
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
          ownerGenerics,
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
    const seenHeads = new Set()
    for (const g of item.generics || []) {
      const gKebab = toKebabCase(g.name)
      if (!seenHeads.has(gKebab)) {
        seenHeads.add(gKebab)
        lines.push(`  head ${gKebab}`)
      }
    }
    if (item.targetType) {
      const mapped = mapRustType(item.targetType, kebabName)
      emitLikeBlock(mapped, '  ', lines)
    }
  } else if (item.kind === 'fn') {
    emitTask(item, rustFullPath, '', 'self', new Set(), lines)
  } else if (item.kind === 'const' || item.kind === 'static') {
    const mapped = mapRustType(item.type, 'self')
    emitLink(kebabName, rustFullPath, mapped, '', item.doc, lines)
  }
}

/**
 * Emit a complete `.term` file for one or more Rust public items sharing a
 * kebab filename (e.g. `std::fs::Metadata` struct and `std::fs::metadata` fn),
 * plus optional child `bear` lines when a submodule shares the same name.
 */
export function emitItemFile({
  rustcVersion,
  rustModulePath = '',
  entries,
  extraBears = [],
}) {
  const lines = [
    `# Generated by rust-doc-definition-parser from ${sanitizeComment(rustcVersion)}`,
  ]

  if (rustModulePath) {
    const dockAlias = `platform-rust-${toKebabCase(rustModulePath)}`
    lines.push('')
    lines.push('dock load')
    lines.push(`  load 'rust:${escapeTermText(rustModulePath)}', name ${dockAlias}`)
  }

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

  for (const entry of sorted) {
    lines.push('')
    emitSingleItemBody(lines, entry)
  }

  if (extraBears.length > 0) {
    lines.push('')
    for (const bearPath of extraBears) {
      lines.push(`bear ${bearPath}`)
    }
  }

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
