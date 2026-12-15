/**
 * Bracket-, string-, raw-string-, lifetime-, and comment-aware Rust public-API
 * parser for official `rust-src` crates (`core`, `alloc`, `std`).
 *
 * Pure Node ESM — zero external dependencies.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// Internal / test / doc-stub / non-API submodules to skip while traversing crates.
const SKIP_MODULES = new Set([
  'tests',
  'test',
  'test_helpers',
  'benches',
  'bench',
  'sys',
  'rt',
  'panicking',
  'ub_checks',
  'macros',
  'internal_macros',
  'raw_vec',
  'intrinsics',
  'prelude',
  '__export',
  'core_arch',
  'core_simd',
  'std_float',
  'backtrace_rs',
  'attribute_docs',
  'keyword_docs',
  'primitive_docs',
  'unicode',
  'wtf8',
  'profiling',
  'contracts',
  'autodiff',
  'offload',
  'unsafe_binder',
  'view',
  'pat',
  'field',
  'asserting',
  'arch',
  'simd',
  'primitive',
])

const KEY_TRAITS = new Set([
  'Clone',
  'Copy',
  'Debug',
  'Display',
  'Default',
  'PartialEq',
  'Eq',
  'PartialOrd',
  'Ord',
  'Hash',
  'Read',
  'Write',
  'Seek',
  'BufRead',
  'Iterator',
  'IntoIterator',
  'ExactSizeIterator',
  'DoubleEndedIterator',
  'FusedIterator',
  'Future',
  'Error',
  'Drop',
  'Deref',
  'DerefMut',
  'AsRef',
  'AsMut',
  'Borrow',
  'BorrowMut',
  'From',
  'TryFrom',
  'Into',
  'TryInto',
  'ToOwned',
  'ToString',
  'FromStr',
  'Send',
  'Sync',
  'Unpin',
  'Index',
  'IndexMut',
  'Extend',
  'FromIterator',
])

function isIdentStart(ch) {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    ch === '_'
  )
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9')
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9'
}

/**
 * Tokenize Rust source code while preserving outer doc comments and properly
 * handling nested block comments, raw strings, byte/c strings, char literals,
 * lifetimes, raw identifiers, and single-char `<` / `>` angle brackets.
 */
export function tokenizeRust(source) {
  const tokens = []
  const len = source.length
  let i = 0
  let line = 1

  while (i < len) {
    const ch = source[i]

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      if (ch === '\n') line += 1
      i += 1
      continue
    }

    // Line comments: //, ///, //!
    if (ch === '/' && source[i + 1] === '/') {
      const start = i
      const isOuterDoc = source[i + 2] === '/' && source[i + 3] !== '/'
      const isInnerDoc = source[i + 2] === '!'
      i += 2
      while (i < len && source[i] !== '\n') i += 1
      if (isOuterDoc && !isInnerDoc) {
        tokens.push({
          type: 'doc',
          value: source.slice(start + 3, i),
          line,
        })
      }
      continue
    }

    // Block comments (nested): /* ... */, /** ... */, /*! ... */
    if (ch === '/' && source[i + 1] === '*') {
      const isOuterDoc =
        source[i + 2] === '*' &&
        source[i + 3] !== '*' &&
        source[i + 3] !== '/'
      const isInnerDoc = source[i + 2] === '!'
      const contentStart = i + 3
      const startLine = line
      i += 2
      let depth = 1
      while (i < len && depth > 0) {
        if (source[i] === '\n') {
          line += 1
          i += 1
        } else if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1
          i += 2
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1
          i += 2
        } else {
          i += 1
        }
      }
      if (isOuterDoc && !isInnerDoc) {
        const raw = source.slice(contentStart, Math.max(contentStart, i - 2))
        for (const docLine of raw.split('\n')) {
          tokens.push({
            type: 'doc',
            value: docLine.replace(/^\s*\*\s?/, ''),
            line: startLine,
          })
        }
      }
      continue
    }

    // Raw string literals: r"...", r#"..."#, br#"..."#, cr#"..."#
    if (
      (ch === 'r' || ((ch === 'b' || ch === 'c') && source[i + 1] === 'r'))
    ) {
      let j = ch === 'r' ? i + 1 : i + 2
      let hashes = 0
      while (j < len && source[j] === '#') {
        hashes += 1
        j += 1
      }
      if (source[j] === '"') {
        const startLine = line
        const strStart = j + 1
        j += 1
        while (j < len) {
          if (source[j] === '\n') line += 1
          if (source[j] === '"') {
            let k = j + 1
            let matched = 0
            while (matched < hashes && source[k] === '#') {
              matched += 1
              k += 1
            }
            if (matched === hashes) {
              tokens.push({
                type: 'string',
                value: source.slice(strStart, j),
                line: startLine,
              })
              i = k
              break
            }
          }
          j += 1
        }
        if (j >= len) i = len
        continue
      }
    }

    // Byte/C string literals: b"...", c"..."
    if ((ch === 'b' || ch === 'c') && source[i + 1] === '"') {
      const startLine = line
      i += 2
      const start = i
      while (i < len && source[i] !== '"') {
        if (source[i] === '\\') {
          if (source[i + 1] === '\n') line += 1
          i += 2
          continue
        }
        if (source[i] === '\n') line += 1
        i += 1
      }
      tokens.push({
        type: 'string',
        value: source.slice(start, i),
        line: startLine,
      })
      if (i < len) i += 1
      continue
    }

    // Byte char literal: b'a', b'\n'
    if (ch === 'b' && source[i + 1] === "'") {
      const startLine = line
      i += 2
      const start = i
      while (i < len && source[i] !== "'") {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        i += 1
      }
      tokens.push({
        type: 'char',
        value: source.slice(start, i),
        line: startLine,
      })
      if (i < len) i += 1
      continue
    }

    // Normal string literal: "..."
    if (ch === '"') {
      const startLine = line
      i += 1
      const start = i
      while (i < len && source[i] !== '"') {
        if (source[i] === '\\') {
          if (source[i + 1] === '\n') line += 1
          i += 2
          continue
        }
        if (source[i] === '\n') line += 1
        i += 1
      }
      tokens.push({
        type: 'string',
        value: source.slice(start, i),
        line: startLine,
      })
      if (i < len) i += 1
      continue
    }

    // Char literal vs lifetime: 'a', '\n', '\u{...}', vs 'a, 'static, '_
    if (ch === "'") {
      const startLine = line
      if (source[i + 1] === '\\') {
        // Escaped char literal
        i += 2
        const start = i - 1
        while (i < len && source[i] !== "'" && source[i] !== '\n') {
          i += 1
        }
        tokens.push({
          type: 'char',
          value: source.slice(start, i),
          line: startLine,
        })
        if (source[i] === "'") i += 1
        continue
      }
      if (i + 2 < len && source[i + 1] !== "'" && source[i + 2] === "'") {
        // Single-char literal like 'x'
        tokens.push({
          type: 'char',
          value: source[i + 1],
          line: startLine,
        })
        i += 3
        continue
      }
      if (i + 1 < len && isIdentStart(source[i + 1])) {
        // Lifetime: 'a, 'static, '_
        let j = i + 1
        while (j < len && isIdentPart(source[j])) j += 1
        tokens.push({
          type: 'lifetime',
          value: source.slice(i, j),
          line: startLine,
        })
        i = j
        continue
      }
      tokens.push({ type: 'punct', value: "'", line: startLine })
      i += 1
      continue
    }

    // Raw identifier: r#type, r#match, r#try
    if (
      ch === 'r' &&
      source[i + 1] === '#' &&
      i + 2 < len &&
      isIdentStart(source[i + 2])
    ) {
      let j = i + 2
      while (j < len && isIdentPart(source[j])) j += 1
      tokens.push({
        type: 'ident',
        value: source.slice(i + 2, j),
        raw: true,
        line,
      })
      i = j
      continue
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < len && isIdentPart(source[j])) j += 1
      tokens.push({
        type: 'ident',
        value: source.slice(i, j),
        line,
      })
      i = j
      continue
    }

    // Numbers
    if (isDigit(ch)) {
      let j = i + 1
      while (
        j < len &&
        (isIdentPart(source[j]) ||
          (source[j] === '.' &&
            source[j + 1] !== '.' &&
            !isIdentStart(source[j + 1])))
      ) {
        j += 1
      }
      tokens.push({
        type: 'number',
        value: source.slice(i, j),
        line,
      })
      i = j
      continue
    }

    // Multi-char punctuation (intentionally keep `<` and `>` single-char
    // so nested generics like `Option<Vec<T>>` never get glued into `>>`)
    const three = source.slice(i, i + 3)
    if (three === '..=' || three === '...') {
      tokens.push({ type: 'punct', value: three, line })
      i += 3
      continue
    }

    const two = source.slice(i, i + 2)
    if (
      two === '::' ||
      two === '->' ||
      two === '=>' ||
      two === '..' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '&&' ||
      two === '||'
    ) {
      tokens.push({ type: 'punct', value: two, line })
      i += 2
      continue
    }

    tokens.push({ type: 'punct', value: ch, line })
    i += 1
  }

  return tokens
}

function isPunct(token, value) {
  return token && token.type === 'punct' && token.value === value
}

function isIdent(token, value) {
  if (!token || token.type !== 'ident') return false
  if (value === undefined) return true
  return !token.raw && token.value === value
}

function findMatchingDelimiter(tokens, startIndex, open, close) {
  let depth = 0
  for (let i = startIndex; i < tokens.length; i += 1) {
    if (isPunct(tokens[i], open)) {
      depth += 1
    } else if (isPunct(tokens[i], close)) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return tokens.length - 1
}

function findMatchingAngle(tokens, startIndex) {
  let angleDepth = 0
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  for (let i = startIndex; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (t.type !== 'punct') continue
    if (t.value === '(') parenDepth += 1
    else if (t.value === ')') parenDepth = Math.max(0, parenDepth - 1)
    else if (t.value === '[') bracketDepth += 1
    else if (t.value === ']') bracketDepth = Math.max(0, bracketDepth - 1)
    else if (t.value === '{') braceDepth += 1
    else if (t.value === '}') braceDepth = Math.max(0, braceDepth - 1)
    else if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if (t.value === '<') angleDepth += 1
      else if (t.value === '>') {
        angleDepth -= 1
        if (angleDepth === 0) return i
      }
    }
  }
  return tokens.length - 1
}

function splitTopLevelCommas(tokens) {
  const parts = []
  let current = []
  let angle = 0
  let paren = 0
  let bracket = 0
  let brace = 0
  for (const t of tokens) {
    if (t.type === 'punct') {
      if (t.value === '(') paren += 1
      else if (t.value === ')') paren = Math.max(0, paren - 1)
      else if (t.value === '[') bracket += 1
      else if (t.value === ']') bracket = Math.max(0, bracket - 1)
      else if (t.value === '{') brace += 1
      else if (t.value === '}') brace = Math.max(0, brace - 1)
      else if (paren === 0 && bracket === 0 && brace === 0) {
        if (t.value === '<') angle += 1
        else if (t.value === '>') angle = Math.max(0, angle - 1)
        else if (t.value === ',' && angle === 0) {
          if (current.length > 0) parts.push(current)
          current = []
          continue
        }
      }
    }
    current.push(t)
  }
  if (current.length > 0) parts.push(current)
  return parts
}

function splitTopLevelPlus(tokens) {
  const parts = []
  let current = []
  let angle = 0
  let paren = 0
  let bracket = 0
  let brace = 0
  for (const t of tokens) {
    if (t.type === 'punct') {
      if (t.value === '(') paren += 1
      else if (t.value === ')') paren = Math.max(0, paren - 1)
      else if (t.value === '[') bracket += 1
      else if (t.value === ']') bracket = Math.max(0, bracket - 1)
      else if (t.value === '{') brace += 1
      else if (t.value === '}') brace = Math.max(0, brace - 1)
      else if (paren === 0 && bracket === 0 && brace === 0) {
        if (t.value === '<') angle += 1
        else if (t.value === '>') angle = Math.max(0, angle - 1)
        else if (t.value === '+' && angle === 0) {
          if (current.length > 0) parts.push(current)
          current = []
          continue
        }
      }
    }
    current.push(t)
  }
  if (current.length > 0) parts.push(current)
  return parts
}

function extractSummaryDoc(docLines) {
  if (!docLines || docLines.length === 0) return ''
  const cleaned = []
  let inCodeFence = false
  for (const raw of docLines) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence) continue
    if (line === '') {
      if (cleaned.length > 0) break
      continue
    }
    if (line.startsWith('#') || line.startsWith('[')) {
      if (cleaned.length > 0) break
      continue
    }
    cleaned.push(line)
    if (cleaned.join(' ').length > 220) break
  }
  if (cleaned.length === 0) return ''
  let text = cleaned.join(' ')
  // Strip rustdoc intra-doc markdown links: [`Foo`][bar], [`Foo`], [foo](url), [foo]
  text = text.replace(/\[`([^`]+)`\]\[[^\]]*\]/g, '$1')
  text = text.replace(/\[`([^`]+)`\]\([^)]*\)/g, '$1')
  text = text.replace(/\[`([^`]+)`\]/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
  text = text.replace(/\[([A-Za-z0-9_ :`.-]+)\]/g, '$1')
  // Strip only HTML tags, preserving Rust generic syntax like Option<T>
  text = text.replace(
    /<\/?(?:code|a|em|strong|sup|sub|p|br|span|div|table|tr|td|th|ul|ol|li|pre|b|i)\b[^>]*>/gi,
    '',
  )
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > 200) {
    const periodIdx = text.indexOf('. ')
    if (periodIdx > 20 && periodIdx <= 200) {
      text = text.slice(0, periodIdx + 1)
    } else {
      text = `${text.slice(0, 197).trimEnd()}...`
    }
  }
  return text
}

/**
 * Analyze collected outer attributes (`#[...]`) for test-only flags,
 * `#[doc(hidden)]`, `#[path = "..."]`, `#[derive(...)]`, and `#[cfg(...)]`.
 */
function analyzeAttributes(attrTokenLists) {
  const result = {
    isTestOnly: false,
    isDocHidden: false,
    pathAttr: null,
    derives: [],
    cfgs: [],
  }

  for (const attrTokens of attrTokenLists) {
    if (attrTokens.length === 0) continue
    const head = attrTokens[0]
    if (!isIdent(head)) continue

    if (head.value === 'doc' && isPunct(attrTokens[1], '(')) {
      const inner = attrTokens.slice(2, attrTokens.length - 1)
      if (inner.length === 1 && isIdent(inner[0], 'hidden')) {
        result.isDocHidden = true
      }
    } else if (head.value === 'path' && isPunct(attrTokens[1], '=')) {
      const val = attrTokens[2]
      if (val && val.type === 'string') {
        result.pathAttr = val.value
      }
    } else if (head.value === 'derive' && isPunct(attrTokens[1], '(')) {
      const inner = attrTokens.slice(2, attrTokens.length - 1)
      for (const part of splitTopLevelCommas(inner)) {
        const lastIdent = [...part].reverse().find((t) => t.type === 'ident')
        if (lastIdent && KEY_TRAITS.has(lastIdent.value)) {
          result.derives.push(lastIdent.value)
        }
      }
    } else if (head.value === 'cfg' && isPunct(attrTokens[1], '(')) {
      const inner = attrTokens.slice(2, attrTokens.length - 1)
      if (isCfgTestOnly(inner)) {
        result.isTestOnly = true
      }
      result.cfgs.push(inner.map((t) => t.value).join(' '))
    } else if (head.value === 'test') {
      result.isTestOnly = true
    }
  }

  return result
}

function isCfgTestOnly(tokens) {
  if (tokens.length === 1 && isIdent(tokens[0], 'test')) return true
  if (
    tokens.length >= 3 &&
    isIdent(tokens[0], 'all') &&
    isPunct(tokens[1], '(')
  ) {
    const end = findMatchingDelimiter(tokens, 1, '(', ')')
    const parts = splitTopLevelCommas(tokens.slice(2, end))
    for (const part of parts) {
      if (part.length === 1 && isIdent(part[0], 'test')) return true
    }
  }
  return false
}

/**
 * Parse generic parameter list `<'a, T: Clone, const N: usize>` into type/const param names.
 */
function parseGenerics(tokens, startIndex) {
  if (!isPunct(tokens[startIndex], '<')) {
    return { params: [], nextIndex: startIndex }
  }
  const endIndex = findMatchingAngle(tokens, startIndex)
  const inner = tokens.slice(startIndex + 1, endIndex)
  const parts = splitTopLevelCommas(inner)
  const params = []

  for (const part of parts) {
    let idx = 0
    // Skip attributes on generic parameters
    while (isPunct(part[idx], '#') && isPunct(part[idx + 1], '[')) {
      idx = findMatchingDelimiter(part, idx + 1, '[', ']') + 1
    }
    if (idx >= part.length) continue
    if (part[idx].type === 'lifetime') continue
    if (isIdent(part[idx], 'const')) {
      idx += 1
      if (part[idx] && part[idx].type === 'ident') {
        params.push({ name: part[idx].value, isConst: true })
      }
      continue
    }
    if (part[idx].type === 'ident') {
      params.push({ name: part[idx].value, isConst: false })
    }
  }

  return { params, nextIndex: endIndex + 1 }
}

/**
 * Parse a Rust type token slice into a structured Type AST.
 */
export function parseTypeTokens(rawTokens) {
  // Strip outer attributes and leading/trailing noise
  const tokens = rawTokens.filter((t) => t.type !== 'doc')
  if (tokens.length === 0) return { kind: 'void' }

  let idx = 0

  // Handle `for<'a, 'b>` higher-ranked trait bounds prefix
  if (isIdent(tokens[idx], 'for') && isPunct(tokens[idx + 1], '<')) {
    idx = findMatchingAngle(tokens, idx + 1) + 1
  }

  // Handle `?Trait` (e.g. `?Sized`), `[const] Trait`, `~const Trait`, `const Trait`
  while (idx < tokens.length) {
    if (isPunct(tokens[idx], '?')) {
      idx += 1
    } else if (
      isPunct(tokens[idx], '[') &&
      isIdent(tokens[idx + 1], 'const') &&
      isPunct(tokens[idx + 2], ']')
    ) {
      idx += 3
    } else if (isPunct(tokens[idx], '~') && isIdent(tokens[idx + 1], 'const')) {
      idx += 2
    } else if (
      isIdent(tokens[idx], 'const') &&
      tokens[idx + 1] &&
      tokens[idx + 1].type === 'ident'
    ) {
      idx += 1
    } else {
      break
    }
  }

  // Handle `unsafe` / `extern "..."` function pointer prefix
  if (isIdent(tokens[idx], 'unsafe')) idx += 1
  if (isIdent(tokens[idx], 'extern')) {
    idx += 1
    if (tokens[idx] && tokens[idx].type === 'string') idx += 1
  }

  if (idx >= tokens.length) return { kind: 'void' }

  const first = tokens[idx]

  // Never type `!`
  if (isPunct(first, '!')) {
    return { kind: 'never' }
  }

  // Reference: &'a T, &mut T, &'a mut T, &T
  if (isPunct(first, '&')) {
    let j = idx + 1
    if (tokens[j] && tokens[j].type === 'lifetime') j += 1
    let mutable = false
    if (isIdent(tokens[j], 'mut')) {
      mutable = true
      j += 1
    }
    return {
      kind: 'ref',
      mutable,
      inner: parseTypeTokens(tokens.slice(j)),
    }
  }

  // Raw pointer: *const T, *mut T
  if (isPunct(first, '*')) {
    let j = idx + 1
    let mutable = false
    if (isIdent(tokens[j], 'mut')) {
      mutable = true
      j += 1
    } else if (isIdent(tokens[j], 'const')) {
      j += 1
    }
    return {
      kind: 'ptr',
      mutable,
      inner: parseTypeTokens(tokens.slice(j)),
    }
  }

  // Slice `[T]` or Array `[T; N]`
  if (isPunct(first, '[')) {
    const close = findMatchingDelimiter(tokens, idx, '[', ']')
    const innerTokens = tokens.slice(idx + 1, close)
    // Split on top-level `;`
    let semiIdx = -1
    let depth = 0
    for (let k = 0; k < innerTokens.length; k += 1) {
      const tk = innerTokens[k]
      if (isPunct(tk, '(') || isPunct(tk, '[') || isPunct(tk, '<') || isPunct(tk, '{')) {
        depth += 1
      } else if (isPunct(tk, ')') || isPunct(tk, ']') || isPunct(tk, '>') || isPunct(tk, '}')) {
        depth = Math.max(0, depth - 1)
      } else if (depth === 0 && isPunct(tk, ';')) {
        semiIdx = k
        break
      }
    }
    if (semiIdx !== -1) {
      return {
        kind: 'array',
        inner: parseTypeTokens(innerTokens.slice(0, semiIdx)),
      }
    }
    return {
      kind: 'slice',
      inner: parseTypeTokens(innerTokens),
    }
  }

  // Tuple `(A, B)` or unit `()` or parenthesized type `(T)`
  if (isPunct(first, '(')) {
    const close = findMatchingDelimiter(tokens, idx, '(', ')')
    const innerTokens = tokens.slice(idx + 1, close)
    if (innerTokens.length === 0) {
      return { kind: 'unit' }
    }
    const parts = splitTopLevelCommas(innerTokens)
    if (parts.length === 1 && !innerTokens.some((t, k) => isPunct(t, ',') && k === innerTokens.length - 1)) {
      return parseTypeTokens(parts[0])
    }
    return {
      kind: 'tuple',
      elements: parts.map((p) => parseTypeTokens(p)),
    }
  }

  // Function pointer `fn(A, B) -> C`
  if (isIdent(first, 'fn') && isPunct(tokens[idx + 1], '(')) {
    const close = findMatchingDelimiter(tokens, idx + 1, '(', ')')
    const paramParts = splitTopLevelCommas(tokens.slice(idx + 2, close))
    const params = paramParts.map((part) => {
      const colonIdx = part.findIndex((t) => isPunct(t, ':'))
      if (colonIdx !== -1) {
        return parseTypeTokens(part.slice(colonIdx + 1))
      }
      return parseTypeTokens(part)
    })
    let ret = { kind: 'unit' }
    if (isPunct(tokens[close + 1], '->')) {
      ret = parseTypeTokens(tokens.slice(close + 2))
    }
    return { kind: 'fn', params, ret }
  }

  // `impl Trait + ...` or `dyn Trait + ...`
  if (isIdent(first, 'impl') || isIdent(first, 'dyn')) {
    const rest = tokens.slice(idx + 1)
    const bounds = splitTopLevelPlus(rest)
      .filter((b) => !(b.length === 1 && b[0].type === 'lifetime'))
      .map((b) => parseTypeTokens(b))
    return {
      kind: 'trait_object',
      keyword: first.value,
      bounds,
    }
  }

  // Qualified path `<T as Trait>::Assoc`
  if (isPunct(first, '<')) {
    const close = findMatchingAngle(tokens, idx)
    if (isPunct(tokens[close + 1], '::') && tokens[close + 2]) {
      return parseTypeTokens(tokens.slice(close + 2))
    }
  }

  // Path type: `std::io::Result<File>`, `Option<T>`, `Vec<u8>`, `usize`, `Self`
  if (isPunct(first, '::')) idx += 1

  const segments = []
  let lastArgs = []

  while (idx < tokens.length) {
    const tok = tokens[idx]
    if (tok.type !== 'ident') break
    const segName = tok.value
    idx += 1

    // Skip turbofish `::<` if present
    if (isPunct(tokens[idx], '::') && isPunct(tokens[idx + 1], '<')) {
      idx += 1
    }

    let segArgs = []
    if (isPunct(tokens[idx], '<')) {
      const close = findMatchingAngle(tokens, idx)
      const argTokens = tokens.slice(idx + 1, close)
      const argParts = splitTopLevelCommas(argTokens)
      for (const part of argParts) {
        if (part.length === 0) continue
        // Skip lifetime args
        if (part.length === 1 && part[0].type === 'lifetime') continue
        // Associated type binding `Item = T`
        const eqIdx = part.findIndex((t) => isPunct(t, '='))
        if (eqIdx > 0 && part[0].type === 'ident') {
          segArgs.push({
            kind: 'assoc',
            name: part[0].value,
            value: parseTypeTokens(part.slice(eqIdx + 1)),
          })
        } else if (
          part.length === 1 &&
          (part[0].type === 'number' ||
            isIdent(part[0], 'true') ||
            isIdent(part[0], 'false'))
        ) {
          // Const generic literal e.g. `[u8; 4]` or `LaneCount<4>`
          continue
        } else {
          segArgs.push(parseTypeTokens(part))
        }
      }
      idx = close + 1
    } else if (isPunct(tokens[idx], '(')) {
      // Fn trait sugar `FnMut(T) -> bool`
      const close = findMatchingDelimiter(tokens, idx, '(', ')')
      idx = close + 1
      if (isPunct(tokens[idx], '->')) {
        idx += 1
        // Skip return type tokens up to end or `+`
        let depth = 0
        while (idx < tokens.length) {
          const tk = tokens[idx]
          if (isPunct(tk, '(') || isPunct(tk, '[') || isPunct(tk, '<')) depth += 1
          else if (isPunct(tk, ')') || isPunct(tk, ']') || isPunct(tk, '>')) {
            depth = Math.max(0, depth - 1)
          } else if (depth === 0 && isPunct(tk, '+')) break
          idx += 1
        }
      }
    }

    segments.push(segName)
    lastArgs = segArgs

    if (isPunct(tokens[idx], '::')) {
      idx += 1
      continue
    }
    break
  }

  if (segments.length === 0) {
    return { kind: 'any' }
  }

  const name = segments[segments.length - 1]
  return {
    kind: 'path',
    segments,
    name,
    args: lastArgs.filter((a) => a.kind !== 'assoc'),
    assocBindings: lastArgs.filter((a) => a.kind === 'assoc'),
  }
}

/**
 * Parse function parameter list `(self, &mut self, path: P, size: u64)`.
 */
function parseFnParams(paramTokens) {
  const parts = splitTopLevelCommas(paramTokens)
  const params = []
  let hasSelf = false
  let selfMutable = false

  for (const rawPart of parts) {
    // Strip leading attributes on parameter
    let idx = 0
    while (isPunct(rawPart[idx], '#') && isPunct(rawPart[idx + 1], '[')) {
      idx = findMatchingDelimiter(rawPart, idx + 1, '[', ']') + 1
    }
    const part = rawPart.slice(idx)
    if (part.length === 0) continue

    // Variadic `...`
    if (part.length === 1 && isPunct(part[0], '...')) continue

    // Check for self receiver (`self`, `mut self`, `&self`, `&'a self`, `&mut self`, `self: Pin<&mut Self>`)
    const colonIdx = findTopLevelColon(part)
    if (colonIdx === -1) {
      if (part.some((t) => isIdent(t, 'self'))) {
        hasSelf = true
        selfMutable = part.some((t) => isIdent(t, 'mut'))
        params.push({
          name: 'self',
          isSelf: true,
          mutable: selfMutable,
          type: null,
        })
      }
      continue
    }

    const patTokens = part.slice(0, colonIdx)
    const typeTokens = part.slice(colonIdx + 1)

    if (patTokens.some((t) => isIdent(t, 'self'))) {
      hasSelf = true
      const parsedType = parseTypeTokens(typeTokens)
      selfMutable =
        patTokens.some((t) => isIdent(t, 'mut')) ||
        (parsedType.kind === 'ref' && parsedType.mutable)
      params.push({
        name: 'self',
        isSelf: true,
        mutable: selfMutable,
        type: parsedType,
      })
      continue
    }

    // Extract parameter name from pattern (`mut x`, `x`, `(a, b)`, `_`)
    const identToks = patTokens.filter(
      (t) =>
        t.type === 'ident' &&
        !isIdent(t, 'mut') &&
        !isIdent(t, 'ref') &&
        !isIdent(t, 'box'),
    )
    const rawName = identToks.length > 0 ? identToks[0].value : 'value'
    const parsedType = parseTypeTokens(typeTokens)
    const isMut =
      patTokens.some((t) => isIdent(t, 'mut')) ||
      (parsedType.kind === 'ref' && parsedType.mutable)

    params.push({
      name: rawName,
      isSelf: false,
      mutable: isMut,
      type: parsedType,
    })
  }

  return { params, hasSelf, selfMutable }
}

function findTopLevelColon(tokens) {
  let depth = 0
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (
      isPunct(t, '(') ||
      isPunct(t, '[') ||
      isPunct(t, '<') ||
      isPunct(t, '{')
    ) {
      depth += 1
    } else if (
      isPunct(t, ')') ||
      isPunct(t, ']') ||
      isPunct(t, '>') ||
      isPunct(t, '}')
    ) {
      depth = Math.max(0, depth - 1)
    } else if (depth === 0 && isPunct(t, ':')) {
      return i
    }
  }
  return -1
}

function skipWhereClause(tokens, startIndex) {
  let i = startIndex
  if (!isIdent(tokens[i], 'where')) return i
  i += 1
  let angle = 0
  let paren = 0
  let bracket = 0
  while (i < tokens.length) {
    const t = tokens[i]
    if (isPunct(t, '(')) paren += 1
    else if (isPunct(t, ')')) paren = Math.max(0, paren - 1)
    else if (isPunct(t, '[')) bracket += 1
    else if (isPunct(t, ']')) bracket = Math.max(0, bracket - 1)
    else if (paren === 0 && bracket === 0) {
      if (isPunct(t, '<')) angle += 1
      else if (isPunct(t, '>')) angle = Math.max(0, angle - 1)
      else if (angle === 0 && (isPunct(t, '{') || isPunct(t, ';'))) {
        return i
      }
    }
    i += 1
  }
  return i
}

/**
 * Parse a `use` tree into flat entries: `{ segments: [...], alias: string|null, isGlob: boolean }`.
 */
function parseUseTree(tokens, prefix = []) {
  const entries = []
  let i = 0
  const current = [...prefix]

  if (isPunct(tokens[i], '::')) i += 1

  while (i < tokens.length) {
    if (isPunct(tokens[i], '{')) {
      const close = findMatchingDelimiter(tokens, i, '{', '}')
      const inner = tokens.slice(i + 1, close)
      for (const part of splitTopLevelCommas(inner)) {
        entries.push(...parseUseTree(part, current))
      }
      return entries
    }
    if (isPunct(tokens[i], '*')) {
      entries.push({ segments: current, alias: null, isGlob: true })
      return entries
    }
    if (tokens[i].type === 'ident') {
      const seg = tokens[i].value
      i += 1
      if (isIdent(tokens[i], 'as') && tokens[i + 1]?.type === 'ident') {
        const alias = tokens[i + 1].value
        if (seg === 'self') {
          entries.push({ segments: current, alias, isGlob: false })
        } else {
          entries.push({
            segments: [...current, seg],
            alias,
            isGlob: false,
          })
        }
        return entries
      }
      if (seg !== 'self' || current.length === 0) {
        current.push(seg)
      }
      if (isPunct(tokens[i], '::')) {
        i += 1
        continue
      }
      entries.push({ segments: current, alias: null, isGlob: false })
      return entries
    }
    break
  }

  return entries
}

/**
 * Parse struct named fields `{ pub a: T, b: U }` or tuple fields `(pub T, U)`.
 */
function parseStructBody(tokens, startIndex) {
  const fields = []
  if (isPunct(tokens[startIndex], '{')) {
    const close = findMatchingDelimiter(tokens, startIndex, '{', '}')
    const inner = tokens.slice(startIndex + 1, close)
    let i = 0
    while (i < inner.length) {
      const docLines = []
      const attrs = []
      while (i < inner.length) {
        if (inner[i].type === 'doc') {
          docLines.push(inner[i].value)
          i += 1
        } else if (isPunct(inner[i], '#') && isPunct(inner[i + 1], '[')) {
          const end = findMatchingDelimiter(inner, i + 1, '[', ']')
          attrs.push(inner.slice(i + 2, end))
          i = end + 1
        } else {
          break
        }
      }
      if (i >= inner.length) break
      const attrInfo = analyzeAttributes(attrs)
      let isPublic = false
      if (isIdent(inner[i], 'pub')) {
        i += 1
        if (isPunct(inner[i], '(')) {
          i = findMatchingDelimiter(inner, i, '(', ')') + 1
        } else {
          isPublic = true
        }
      }
      if (i >= inner.length || inner[i].type !== 'ident') {
        while (i < inner.length && !isPunct(inner[i], ',')) i += 1
        i += 1
        continue
      }
      const fieldName = inner[i].value
      i += 1
      if (!isPunct(inner[i], ':')) {
        while (i < inner.length && !isPunct(inner[i], ',')) i += 1
        i += 1
        continue
      }
      i += 1
      const typeStart = i
      let depth = 0
      while (i < inner.length) {
        const tk = inner[i]
        if (
          isPunct(tk, '(') ||
          isPunct(tk, '[') ||
          isPunct(tk, '<') ||
          isPunct(tk, '{')
        ) {
          depth += 1
        } else if (
          isPunct(tk, ')') ||
          isPunct(tk, ']') ||
          isPunct(tk, '>') ||
          isPunct(tk, '}')
        ) {
          depth = Math.max(0, depth - 1)
        } else if (depth === 0 && isPunct(tk, ',')) {
          break
        }
        i += 1
      }
      if (isPublic && !attrInfo.isDocHidden && !attrInfo.isTestOnly) {
        fields.push({
          name: fieldName,
          type: parseTypeTokens(inner.slice(typeStart, i)),
          doc: extractSummaryDoc(docLines),
        })
      }
      if (isPunct(inner[i], ',')) i += 1
    }
    return { fields, nextIndex: close + 1 }
  }

  if (isPunct(tokens[startIndex], '(')) {
    const close = findMatchingDelimiter(tokens, startIndex, '(', ')')
    const inner = tokens.slice(startIndex + 1, close)
    const parts = splitTopLevelCommas(inner)
    parts.forEach((part, index) => {
      let j = 0
      const attrs = []
      while (j < part.length) {
        if (part[j].type === 'doc') j += 1
        else if (isPunct(part[j], '#') && isPunct(part[j + 1], '[')) {
          const end = findMatchingDelimiter(part, j + 1, '[', ']')
          attrs.push(part.slice(j + 2, end))
          j = end + 1
        } else break
      }
      const attrInfo = analyzeAttributes(attrs)
      let isPublic = false
      if (isIdent(part[j], 'pub')) {
        j += 1
        if (isPunct(part[j], '(')) {
          j = findMatchingDelimiter(part, j, '(', ')') + 1
        } else {
          isPublic = true
        }
      }
      if (isPublic && !attrInfo.isDocHidden && !attrInfo.isTestOnly) {
        fields.push({
          name: `field_${index}`,
          type: parseTypeTokens(part.slice(j)),
          doc: '',
        })
      }
    })
    let next = close + 1
    next = skipWhereClause(tokens, next)
    if (isPunct(tokens[next], ';')) next += 1
    return { fields, nextIndex: next }
  }

  let next = startIndex
  if (isPunct(tokens[next], ';')) next += 1
  return { fields, nextIndex: next }
}

/**
 * Parse enum variants `{ None, Some(T), Foo { bar: u32 } }`.
 */
function parseEnumBody(tokens, startIndex) {
  const variants = []
  if (!isPunct(tokens[startIndex], '{')) {
    return { variants, nextIndex: startIndex }
  }
  const close = findMatchingDelimiter(tokens, startIndex, '{', '}')
  const inner = tokens.slice(startIndex + 1, close)
  let i = 0

  while (i < inner.length) {
    const docLines = []
    const attrs = []
    while (i < inner.length) {
      if (inner[i].type === 'doc') {
        docLines.push(inner[i].value)
        i += 1
      } else if (isPunct(inner[i], '#') && isPunct(inner[i + 1], '[')) {
        const end = findMatchingDelimiter(inner, i + 1, '[', ']')
        attrs.push(inner.slice(i + 2, end))
        i = end + 1
      } else {
        break
      }
    }
    if (i >= inner.length) break
    const attrInfo = analyzeAttributes(attrs)
    if (inner[i].type !== 'ident') {
      i += 1
      continue
    }
    const variantName = inner[i].value
    i += 1

    const fields = []
    if (isPunct(inner[i], '(')) {
      const pClose = findMatchingDelimiter(inner, i, '(', ')')
      const parts = splitTopLevelCommas(inner.slice(i + 1, pClose))
      parts.forEach((part, idx) => {
        let j = 0
        while (j < part.length) {
          if (part[j].type === 'doc') j += 1
          else if (isPunct(part[j], '#') && isPunct(part[j + 1], '[')) {
            j = findMatchingDelimiter(part, j + 1, '[', ']') + 1
          } else break
        }
        if (j < part.length) {
          fields.push({
            name: parts.length === 1 ? 'value' : `field_${idx}`,
            type: parseTypeTokens(part.slice(j)),
            doc: '',
          })
        }
      })
      i = pClose + 1
    } else if (isPunct(inner[i], '{')) {
      const bClose = findMatchingDelimiter(inner, i, '{', '}')
      const structFields = parseEnumStructFields(inner.slice(i + 1, bClose))
      fields.push(...structFields)
      i = bClose + 1
    }

    // Optional discriminant `= expr`
    if (isPunct(inner[i], '=')) {
      let depth = 0
      while (i < inner.length) {
        const tk = inner[i]
        if (isPunct(tk, '(') || isPunct(tk, '[') || isPunct(tk, '{')) depth += 1
        else if (isPunct(tk, ')') || isPunct(tk, ']') || isPunct(tk, '}')) {
          depth = Math.max(0, depth - 1)
        } else if (depth === 0 && isPunct(tk, ',')) break
        i += 1
      }
    }

    if (isPunct(inner[i], ',')) i += 1

    if (!attrInfo.isDocHidden && !attrInfo.isTestOnly) {
      variants.push({
        name: variantName,
        fields,
        doc: extractSummaryDoc(docLines),
      })
    }
  }

  return { variants, nextIndex: close + 1 }
}

function parseEnumStructFields(inner) {
  const fields = []
  let i = 0
  while (i < inner.length) {
    const docLines = []
    const attrs = []
    while (i < inner.length) {
      if (inner[i].type === 'doc') {
        docLines.push(inner[i].value)
        i += 1
      } else if (isPunct(inner[i], '#') && isPunct(inner[i + 1], '[')) {
        const end = findMatchingDelimiter(inner, i + 1, '[', ']')
        attrs.push(inner.slice(i + 2, end))
        i = end + 1
      } else break
    }
    if (i >= inner.length) break
    const attrInfo = analyzeAttributes(attrs)
    if (inner[i].type !== 'ident') {
      i += 1
      continue
    }
    const fieldName = inner[i].value
    i += 1
    if (!isPunct(inner[i], ':')) {
      while (i < inner.length && !isPunct(inner[i], ',')) i += 1
      i += 1
      continue
    }
    i += 1
    const typeStart = i
    let depth = 0
    while (i < inner.length) {
      const tk = inner[i]
      if (
        isPunct(tk, '(') ||
        isPunct(tk, '[') ||
        isPunct(tk, '<') ||
        isPunct(tk, '{')
      ) {
        depth += 1
      } else if (
        isPunct(tk, ')') ||
        isPunct(tk, ']') ||
        isPunct(tk, '>') ||
        isPunct(tk, '}')
      ) {
        depth = Math.max(0, depth - 1)
      } else if (depth === 0 && isPunct(tk, ',')) {
        break
      }
      i += 1
    }
    if (!attrInfo.isDocHidden && !attrInfo.isTestOnly) {
      fields.push({
        name: fieldName,
        type: parseTypeTokens(inner.slice(typeStart, i)),
        doc: extractSummaryDoc(docLines),
      })
    }
    if (isPunct(inner[i], ',')) i += 1
  }
  return fields
}

/**
 * Parse a `fn` declaration starting at the token after `fn`.
 */
function parseFnSignature(tokens, startIndex, modifiers, doc, visibility) {
  let i = startIndex
  if (i >= tokens.length || tokens[i].type !== 'ident') {
    return { fn: null, nextIndex: i }
  }
  const name = tokens[i].value
  i += 1

  const { params: generics, nextIndex: afterGen } = parseGenerics(tokens, i)
  i = afterGen

  let params = []
  let hasSelf = false
  let selfMutable = false
  if (isPunct(tokens[i], '(')) {
    const pClose = findMatchingDelimiter(tokens, i, '(', ')')
    const parsedParams = parseFnParams(tokens.slice(i + 1, pClose))
    params = parsedParams.params
    hasSelf = parsedParams.hasSelf
    selfMutable = parsedParams.selfMutable
    i = pClose + 1
  }

  let returnType = { kind: 'unit' }
  if (isPunct(tokens[i], '->')) {
    i += 1
    const retStart = i
    let depth = 0
    while (i < tokens.length) {
      const t = tokens[i]
      if (isPunct(t, '(') || isPunct(t, '[') || isPunct(t, '<')) depth += 1
      else if (isPunct(t, ')') || isPunct(t, ']') || isPunct(t, '>')) {
        depth = Math.max(0, depth - 1)
      } else if (
        depth === 0 &&
        (isPunct(t, '{') || isPunct(t, ';') || isIdent(t, 'where'))
      ) {
        break
      }
      i += 1
    }
    returnType = parseTypeTokens(tokens.slice(retStart, i))
  }

  i = skipWhereClause(tokens, i)

  if (isPunct(tokens[i], '{')) {
    i = findMatchingDelimiter(tokens, i, '{', '}') + 1
  } else if (isPunct(tokens[i], ';')) {
    i += 1
  }

  return {
    fn: {
      kind: 'fn',
      name,
      visibility,
      isAsync: modifiers.isAsync,
      isUnsafe: modifiers.isUnsafe,
      isConst: modifiers.isConst,
      generics,
      params,
      hasSelf,
      selfMutable,
      returnType,
      doc,
    },
    nextIndex: i,
  }
}

/**
 * Parse items inside a trait or impl `{ ... }` block.
 */
function parseMemberBlock(tokens, isTrait) {
  const methods = []
  const consts = []
  const assocTypes = []
  let i = 0

  while (i < tokens.length) {
    const docLines = []
    const attrs = []

    while (i < tokens.length) {
      if (tokens[i].type === 'doc') {
        docLines.push(tokens[i].value)
        i += 1
      } else if (isPunct(tokens[i], '#') && isPunct(tokens[i + 1], '!')) {
        // Inner attribute `#![...]`
        if (isPunct(tokens[i + 2], '[')) {
          i = findMatchingDelimiter(tokens, i + 2, '[', ']') + 1
        } else {
          i += 2
        }
      } else if (isPunct(tokens[i], '#') && isPunct(tokens[i + 1], '[')) {
        const end = findMatchingDelimiter(tokens, i + 1, '[', ']')
        attrs.push(tokens.slice(i + 2, end))
        i = end + 1
      } else {
        break
      }
    }

    if (i >= tokens.length) break
    const attrInfo = analyzeAttributes(attrs)
    const doc = extractSummaryDoc(docLines)

    // Visibility
    let visibility = isTrait ? 'pub' : 'private'
    if (isIdent(tokens[i], 'pub')) {
      i += 1
      if (isPunct(tokens[i], '(')) {
        i = findMatchingDelimiter(tokens, i, '(', ')') + 1
        visibility = 'restricted'
      } else {
        visibility = 'pub'
      }
    }

    // Modifiers
    const modifiers = { isAsync: false, isUnsafe: false, isConst: false }
    while (i < tokens.length) {
      if (isIdent(tokens[i], 'default')) i += 1
      else if (isIdent(tokens[i], 'const') && !isIdent(tokens[i + 1], ':')) {
        // Could be `const fn` OR `const NAME: Type`
        if (
          isIdent(tokens[i + 1], 'fn') ||
          isIdent(tokens[i + 1], 'unsafe') ||
          isIdent(tokens[i + 1], 'async') ||
          isIdent(tokens[i + 1], 'extern')
        ) {
          modifiers.isConst = true
          i += 1
        } else {
          break
        }
      } else if (isIdent(tokens[i], 'async')) {
        modifiers.isAsync = true
        i += 1
      } else if (isIdent(tokens[i], 'unsafe')) {
        modifiers.isUnsafe = true
        i += 1
      } else if (isIdent(tokens[i], 'extern')) {
        i += 1
        if (tokens[i] && tokens[i].type === 'string') i += 1
      } else {
        break
      }
    }

    if (i >= tokens.length) break

    if (isIdent(tokens[i], 'fn')) {
      const { fn, nextIndex } = parseFnSignature(
        tokens,
        i + 1,
        modifiers,
        doc,
        visibility,
      )
      i = nextIndex
      if (
        fn &&
        visibility === 'pub' &&
        !attrInfo.isDocHidden &&
        !attrInfo.isTestOnly
      ) {
        methods.push(fn)
      }
      continue
    }

    if (isIdent(tokens[i], 'const')) {
      i += 1
      if (tokens[i]?.type === 'ident') {
        const name = tokens[i].value
        i += 1
        let typeAst = { kind: 'any' }
        if (isPunct(tokens[i], ':')) {
          i += 1
          const tStart = i
          let depth = 0
          while (i < tokens.length) {
            const tk = tokens[i]
            if (isPunct(tk, '(') || isPunct(tk, '[') || isPunct(tk, '<')) depth += 1
            else if (isPunct(tk, ')') || isPunct(tk, ']') || isPunct(tk, '>')) {
              depth = Math.max(0, depth - 1)
            } else if (
              depth === 0 &&
              (isPunct(tk, '=') || isPunct(tk, ';'))
            ) {
              break
            }
            i += 1
          }
          typeAst = parseTypeTokens(tokens.slice(tStart, i))
        }
        i = skipUntilSemicolon(tokens, i)
        if (
          visibility === 'pub' &&
          !attrInfo.isDocHidden &&
          !attrInfo.isTestOnly
        ) {
          consts.push({ name, type: typeAst, doc })
        }
        continue
      }
    }

    if (isIdent(tokens[i], 'type')) {
      i += 1
      if (tokens[i]?.type === 'ident') {
        const name = tokens[i].value
        i += 1
        i = skipUntilSemicolon(tokens, i)
        if (
          isTrait &&
          !attrInfo.isDocHidden &&
          !attrInfo.isTestOnly
        ) {
          assocTypes.push({ name, doc })
        }
        continue
      }
    }

    // Macro invocation inside impl/trait block
    if (tokens[i].type === 'ident' && isPunct(tokens[i + 1], '!')) {
      i = skipMacroInvocation(tokens, i)
      continue
    }

    // Skip anything unexpected safely
    if (isPunct(tokens[i], '{')) {
      i = findMatchingDelimiter(tokens, i, '{', '}') + 1
    } else if (isPunct(tokens[i], '(')) {
      i = findMatchingDelimiter(tokens, i, '(', ')') + 1
    } else if (isPunct(tokens[i], '[')) {
      i = findMatchingDelimiter(tokens, i, '[', ']') + 1
    } else {
      i += 1
    }
  }

  return { methods, consts, assocTypes }
}

function skipUntilSemicolon(tokens, startIndex) {
  let i = startIndex
  let paren = 0
  let bracket = 0
  let brace = 0
  while (i < tokens.length) {
    const t = tokens[i]
    if (isPunct(t, '(')) paren += 1
    else if (isPunct(t, ')')) paren = Math.max(0, paren - 1)
    else if (isPunct(t, '[')) bracket += 1
    else if (isPunct(t, ']')) bracket = Math.max(0, bracket - 1)
    else if (isPunct(t, '{')) brace += 1
    else if (isPunct(t, '}')) brace = Math.max(0, brace - 1)
    else if (paren === 0 && bracket === 0 && brace === 0 && isPunct(t, ';')) {
      return i + 1
    }
    i += 1
  }
  return i
}

function skipMacroInvocation(tokens, startIndex) {
  let i = startIndex
  // Skip path::to::macro!
  while (i < tokens.length && !isPunct(tokens[i], '!')) i += 1
  if (isPunct(tokens[i], '!')) i += 1
  // Optional macro_rules! name
  if (tokens[i]?.type === 'ident') i += 1
  if (isPunct(tokens[i], '{')) {
    i = findMatchingDelimiter(tokens, i, '{', '}') + 1
  } else if (isPunct(tokens[i], '(')) {
    i = findMatchingDelimiter(tokens, i, '(', ')') + 1
    if (isPunct(tokens[i], ';')) i += 1
  } else if (isPunct(tokens[i], '[')) {
    i = findMatchingDelimiter(tokens, i, '[', ']') + 1
    if (isPunct(tokens[i], ';')) i += 1
  }
  return i
}

/**
 * Parse top-level items from a tokenized Rust module.
 */
export function parseModuleTokens(tokens) {
  const result = {
    mods: [],
    uses: [],
    items: [],
    inherentImpls: [],
    traitImpls: [],
  }

  let i = 0
  while (i < tokens.length) {
    const docLines = []
    const attrs = []

    while (i < tokens.length) {
      if (tokens[i].type === 'doc') {
        docLines.push(tokens[i].value)
        i += 1
      } else if (isPunct(tokens[i], '#') && isPunct(tokens[i + 1], '!')) {
        if (isPunct(tokens[i + 2], '[')) {
          i = findMatchingDelimiter(tokens, i + 2, '[', ']') + 1
        } else {
          i += 2
        }
      } else if (isPunct(tokens[i], '#') && isPunct(tokens[i + 1], '[')) {
        const end = findMatchingDelimiter(tokens, i + 1, '[', ']')
        attrs.push(tokens.slice(i + 2, end))
        i = end + 1
      } else {
        break
      }
    }

    if (i >= tokens.length) break
    const attrInfo = analyzeAttributes(attrs)
    const doc = extractSummaryDoc(docLines)

    // Visibility
    let visibility = 'private'
    if (isIdent(tokens[i], 'pub')) {
      i += 1
      if (isPunct(tokens[i], '(')) {
        i = findMatchingDelimiter(tokens, i, '(', ')') + 1
        visibility = 'restricted'
      } else {
        visibility = 'pub'
      }
    }

    // Modifiers
    const modifiers = {
      isAsync: false,
      isUnsafe: false,
      isConst: false,
      isAuto: false,
    }
    while (i < tokens.length) {
      if (isIdent(tokens[i], 'default')) i += 1
      else if (isIdent(tokens[i], 'async')) {
        modifiers.isAsync = true
        i += 1
      } else if (isIdent(tokens[i], 'unsafe')) {
        modifiers.isUnsafe = true
        i += 1
      } else if (isIdent(tokens[i], 'auto')) {
        modifiers.isAuto = true
        i += 1
      } else if (
        isIdent(tokens[i], 'const') &&
        (isIdent(tokens[i + 1], 'fn') ||
          isIdent(tokens[i + 1], 'unsafe') ||
          isIdent(tokens[i + 1], 'async') ||
          isIdent(tokens[i + 1], 'trait') ||
          isIdent(tokens[i + 1], 'impl') ||
          isIdent(tokens[i + 1], 'default') ||
          isIdent(tokens[i + 1], 'auto') ||
          isIdent(tokens[i + 1], 'extern'))
      ) {
        modifiers.isConst = true
        i += 1
      } else if (isIdent(tokens[i], 'extern')) {
        // `extern crate ...;`, `extern "C" { ... }`, or `extern "C" fn ...`
        if (isIdent(tokens[i + 1], 'crate')) {
          i = skipUntilSemicolon(tokens, i + 2)
          modifiers.skip = true
          break
        }
        i += 1
        if (tokens[i]?.type === 'string') i += 1
        if (isPunct(tokens[i], '{')) {
          i = findMatchingDelimiter(tokens, i, '{', '}') + 1
          modifiers.skip = true
          break
        }
      } else {
        break
      }
    }

    if (modifiers.skip || i >= tokens.length) continue

    const kw = tokens[i]

    // `mod name;` or `mod name { ... }`
    if (isIdent(kw, 'mod')) {
      i += 1
      if (tokens[i]?.type === 'ident') {
        const modName = tokens[i].value
        i += 1
        if (isPunct(tokens[i], ';')) {
          i += 1
          if (!attrInfo.isTestOnly && !attrInfo.isDocHidden) {
            result.mods.push({
              name: modName,
              visibility,
              pathAttr: attrInfo.pathAttr,
              inline: null,
              doc,
            })
          }
        } else if (isPunct(tokens[i], '{')) {
          const close = findMatchingDelimiter(tokens, i, '{', '}')
          const bodyTokens = tokens.slice(i + 1, close)
          i = close + 1
          if (!attrInfo.isTestOnly && !attrInfo.isDocHidden) {
            result.mods.push({
              name: modName,
              visibility,
              pathAttr: attrInfo.pathAttr,
              inline: parseModuleTokens(bodyTokens),
              doc,
            })
          }
        }
      }
      continue
    }

    // `use ...;`
    if (isIdent(kw, 'use')) {
      const start = i + 1
      const endSemi = skipUntilSemicolon(tokens, start)
      if (
        visibility === 'pub' &&
        !attrInfo.isTestOnly &&
        !attrInfo.isDocHidden
      ) {
        const useTokens = tokens.slice(start, endSemi - 1)
        result.uses.push(...parseUseTree(useTokens))
      }
      i = endSemi
      continue
    }

    // `struct Name` or `union Name`
    if (isIdent(kw, 'struct') || isIdent(kw, 'union')) {
      const kind = kw.value
      i += 1
      if (tokens[i]?.type === 'ident') {
        const name = tokens[i].value
        i += 1
        const { params: generics, nextIndex: afterGen } = parseGenerics(
          tokens,
          i,
        )
        i = afterGen
        i = skipWhereClause(tokens, i)
        const { fields, nextIndex } = parseStructBody(tokens, i)
        i = nextIndex
        if (!attrInfo.isTestOnly && !attrInfo.isDocHidden) {
          result.items.push({
            kind,
            name,
            visibility,
            generics,
            fields,
            variants: [],
            methods: [],
            consts: [],
            supertraits: [],
            implementedTraits: [...attrInfo.derives],
            doc,
          })
        }
      }
      continue
    }

    // `enum Name`
    if (isIdent(kw, 'enum')) {
      i += 1
      if (tokens[i]?.type === 'ident') {
        const name = tokens[i].value
        i += 1
        const { params: generics, nextIndex: afterGen } = parseGenerics(
          tokens,
          i,
        )
        i = afterGen
        i = skipWhereClause(tokens, i)
        const { variants, nextIndex } = parseEnumBody(tokens, i)
        i = nextIndex
        if (!attrInfo.isTestOnly && !attrInfo.isDocHidden) {
          result.items.push({
            kind: 'enum',
            name,
            visibility,
            generics,
            fields: [],
            variants,
            methods: [],
            consts: [],
            supertraits: [],
            implementedTraits: [...attrInfo.derives],
            doc,
          })
        }
      }
      continue
    }

    // `trait Name`
    if (isIdent(kw, 'trait')) {
      i += 1
      if (tokens[i]?.type === 'ident') {
        const name = tokens[i].value
        i += 1
        const { params: generics, nextIndex: afterGen } = parseGenerics(
          tokens,
          i,
        )
        i = afterGen

        // Optional supertraits `: A + B`
        const supertraits = []
        if (isPunct(tokens[i], ':')) {
          i += 1
          const supStart = i
          let depth = 0
          while (i < tokens.length) {
            const t = tokens[i]
            if (isPunct(t, '(') || isPunct(t, '[') || isPunct(t, '<')) {
              depth += 1
            } else if (isPunct(t, ')') || isPunct(t, ']') || isPunct(t, '>')) {
              depth = Math.max(0, depth - 1)
            } else if (
              depth === 0 &&
              (isPunct(t, '{') || isPunct(t, ';') || isIdent(t, 'where'))
            ) {
              break
            }
            i += 1
          }
          for (const boundTokens of splitTopLevelPlus(
            tokens.slice(supStart, i),
          )) {
            if (boundTokens.length === 1 && boundTokens[0].type === 'lifetime') {
              continue
            }
            const parsed = parseTypeTokens(boundTokens)
            if (parsed.kind === 'path' && parsed.name && parsed.name !== 'Sized') {
              supertraits.push(parsed.name)
            }
          }
        }

        i = skipWhereClause(tokens, i)

        let methods = []
        let consts = []
        let assocTypes = []
        if (isPunct(tokens[i], '{')) {
          const close = findMatchingDelimiter(tokens, i, '{', '}')
          const members = parseMemberBlock(tokens.slice(i + 1, close), true)
          methods = members.methods
          consts = members.consts
          assocTypes = members.assocTypes
          i = close + 1
        } else if (isPunct(tokens[i], ';')) {
          i += 1
        } else if (isPunct(tokens[i], '=')) {
          // Trait alias `pub trait Foo = Bar + Baz;`
          i = skipUntilSemicolon(tokens, i + 1)
        }

        if (!attrInfo.isTestOnly && !attrInfo.isDocHidden) {
          result.items.push({
            kind: 'trait',
            name,
            visibility,
            isUnsafe: modifiers.isUnsafe,
            generics,
            fields: [],
            variants: [],
            methods,
            consts,
            assocTypes,
            supertraits,
            implementedTraits: [],
            doc,
          })
        }
      }
      continue
    }

    // `type Name = Target;`
    if (isIdent(kw, 'type')) {
      i += 1
      if (tokens[i]?.type === 'ident') {
        const name = tokens[i].value
        i += 1
        const { params: generics, nextIndex: afterGen } = parseGenerics(
          tokens,
          i,
        )
        i = afterGen
        i = skipWhereClause(tokens, i)
        let targetType = null
        if (isPunct(tokens[i], '=')) {
          i += 1
          const tStart = i
          const endSemi = skipUntilSemicolon(tokens, i)
          targetType = parseTypeTokens(tokens.slice(tStart, endSemi - 1))
          i = endSemi
        } else {
          i = skipUntilSemicolon(tokens, i)
        }
        if (
          visibility === 'pub' &&
          !attrInfo.isTestOnly &&
          !attrInfo.isDocHidden
        ) {
          result.items.push({
            kind: 'type',
            name,
            visibility,
            generics,
            targetType,
            doc,
          })
        }
      }
      continue
    }

    // `fn name(...) -> Ret`
    if (isIdent(kw, 'fn')) {
      const { fn, nextIndex } = parseFnSignature(
        tokens,
        i + 1,
        modifiers,
        doc,
        visibility,
      )
      i = nextIndex
      if (
        fn &&
        visibility === 'pub' &&
        !attrInfo.isTestOnly &&
        !attrInfo.isDocHidden
      ) {
        result.items.push(fn)
      }
      continue
    }

    // `const NAME: Type = ...;` or `static [mut] NAME: Type = ...;`
    if (isIdent(kw, 'const') || isIdent(kw, 'static')) {
      const itemKind = kw.value
      i += 1
      if (itemKind === 'static' && isIdent(tokens[i], 'mut')) i += 1
      if (
        tokens[i]?.type === 'ident' &&
        (isPunct(tokens[i + 1], ':') || isPunct(tokens[i + 1], '='))
      ) {
        const name = tokens[i].value
        i += 1
        let typeAst = { kind: 'any' }
        if (isPunct(tokens[i], ':')) {
          i += 1
          const tStart = i
          let depth = 0
          while (i < tokens.length) {
            const tk = tokens[i]
            if (isPunct(tk, '(') || isPunct(tk, '[') || isPunct(tk, '<')) {
              depth += 1
            } else if (isPunct(tk, ')') || isPunct(tk, ']') || isPunct(tk, '>')) {
              depth = Math.max(0, depth - 1)
            } else if (
              depth === 0 &&
              (isPunct(tk, '=') || isPunct(tk, ';'))
            ) {
              break
            }
            i += 1
          }
          typeAst = parseTypeTokens(tokens.slice(tStart, i))
        }
        i = skipUntilSemicolon(tokens, i)
        if (
          visibility === 'pub' &&
          !attrInfo.isTestOnly &&
          !attrInfo.isDocHidden
        ) {
          result.items.push({
            kind: itemKind,
            name,
            visibility,
            type: typeAst,
            doc,
          })
        }
      }
      continue
    }

    // `impl<...> [const] [!] [Trait for] TargetType [where ...] { ... }`
    if (isIdent(kw, 'impl')) {
      i += 1
      const { params: implGenerics, nextIndex: afterGen } = parseGenerics(
        tokens,
        i,
      )
      i = afterGen

      if (isIdent(tokens[i], 'const')) i += 1
      let isNegative = false
      if (isPunct(tokens[i], '!')) {
        isNegative = true
        i += 1
      }

      // Collect tokens up to `{` or `where`, splitting on top-level `for`
      const headerStart = i
      let forIdx = -1
      let depth = 0
      while (i < tokens.length) {
        const t = tokens[i]
        if (isPunct(t, '(') || isPunct(t, '[') || isPunct(t, '<')) depth += 1
        else if (isPunct(t, ')') || isPunct(t, ']') || isPunct(t, '>')) {
          depth = Math.max(0, depth - 1)
        } else if (depth === 0) {
          if (isIdent(t, 'for') && forIdx === -1) {
            // Make sure this `for` is not `for<'a>` HRTB
            if (!isPunct(tokens[i + 1], '<')) {
              forIdx = i
            }
          } else if (isPunct(t, '{') || isIdent(t, 'where')) {
            break
          } else if (isPunct(t, ';')) {
            break
          }
        }
        i += 1
      }

      const headerEnd = i
      i = skipWhereClause(tokens, i)

      let bodyTokens = []
      if (isPunct(tokens[i], '{')) {
        const close = findMatchingDelimiter(tokens, i, '{', '}')
        bodyTokens = tokens.slice(i + 1, close)
        i = close + 1
      } else if (isPunct(tokens[i], ';')) {
        i += 1
      }

      if (!attrInfo.isTestOnly && !attrInfo.isDocHidden && !isNegative) {
        if (forIdx !== -1) {
          // Trait impl: `impl Trait for Target`
          const traitTokens = tokens.slice(headerStart, forIdx)
          const targetTokens = tokens.slice(forIdx + 1, headerEnd)
          const traitAst = parseTypeTokens(traitTokens)
          const targetAst = parseTypeTokens(targetTokens)
          const traitName = traitAst.kind === 'path' ? traitAst.name : null
          const targetName = extractTargetTypeName(targetAst)
          if (traitName && targetName && KEY_TRAITS.has(traitName)) {
            result.traitImpls.push({ traitName, targetName })
          }
        } else {
          // Inherent impl: `impl Target { pub fn ... }`
          const targetTokens = tokens.slice(headerStart, headerEnd)
          const targetAst = parseTypeTokens(targetTokens)
          const targetName = extractTargetTypeName(targetAst)
          if (targetName) {
            const members = parseMemberBlock(bodyTokens, false)
            if (members.methods.length > 0 || members.consts.length > 0) {
              result.inherentImpls.push({
                targetName,
                generics: implGenerics,
                methods: members.methods,
                consts: members.consts,
              })
            }
          }
        }
      }
      continue
    }

    // Macro rules / macro invocations (`macro_rules!`, `include!(...)`, `cfg_if! { ... }`)
    if (
      isIdent(kw, 'macro_rules') ||
      isIdent(kw, 'macro') ||
      (kw.type === 'ident' && isPunct(tokens[i + 1], '!'))
    ) {
      i = skipMacroInvocation(tokens, i)
      continue
    }

    // Qualified macro invocation `foo::bar!(...)`
    if (kw.type === 'ident') {
      let j = i
      while (j < tokens.length && (tokens[j].type === 'ident' || isPunct(tokens[j], '::'))) {
        j += 1
      }
      if (isPunct(tokens[j], '!')) {
        i = skipMacroInvocation(tokens, i)
        continue
      }
    }

    // Fallback skip to guarantee forward progress
    if (isPunct(tokens[i], '{')) {
      i = findMatchingDelimiter(tokens, i, '{', '}') + 1
    } else if (isPunct(tokens[i], '(')) {
      i = findMatchingDelimiter(tokens, i, '(', ')') + 1
    } else if (isPunct(tokens[i], '[')) {
      i = findMatchingDelimiter(tokens, i, '[', ']') + 1
    } else {
      i += 1
    }
  }

  return result
}

function extractTargetTypeName(typeAst) {
  if (!typeAst) return null
  if (typeAst.kind === 'path') {
    return typeAst.name
  }
  if (typeAst.kind === 'ref' || typeAst.kind === 'ptr') {
    return extractTargetTypeName(typeAst.inner)
  }
  if (typeAst.kind === 'slice') return 'slice'
  return null
}

function resolveSubmoduleFile(parentFile, parentIsModRoot, modName, pathAttr) {
  const parentDir = dirname(parentFile)
  if (pathAttr) {
    const candidate = resolve(parentDir, pathAttr)
    if (existsSync(candidate)) return { file: candidate, isModRoot: false }
    // Also check inside sibling subdirectory for non-mod-root files
    const stem = parentFile.replace(/\.rs$/, '')
    const nestedCandidate = resolve(stem, pathAttr)
    if (existsSync(nestedCandidate)) {
      return { file: nestedCandidate, isModRoot: false }
    }
    return null
  }

  const searchDir = parentIsModRoot
    ? parentDir
    : parentFile.replace(/\.rs$/, '')

  const directFile = join(searchDir, `${modName}.rs`)
  if (existsSync(directFile)) {
    return { file: directFile, isModRoot: false }
  }
  const modFile = join(searchDir, modName, 'mod.rs')
  if (existsSync(modFile)) {
    return { file: modFile, isModRoot: true }
  }
  // Rust 2018+ allows `foo.rs` alongside `foo/`
  const altDir = join(parentDir, modName, 'mod.rs')
  if (existsSync(altDir)) {
    return { file: altDir, isModRoot: true }
  }
  return null
}

/**
 * Crawl an entire Rust crate (`core`, `alloc`, or `std`) from `src/lib.rs`,
 * merge inherent `impl` methods and key trait `impl`s onto owning items,
 * and resolve intra-crate `pub use` re-exports into public modules.
 */
export function parseCrate(crateName, srcDir) {
  const libFile = join(srcDir, 'lib.rs')
  if (!existsSync(libFile)) {
    throw new Error(`Missing crate root: ${libFile}`)
  }

  // All modules indexed by Rust path e.g. "std::net::tcp"
  const modulesByPath = new Map()
  // All inherent impls and trait impls recorded across the crate
  const allInherentImpls = []
  const allTraitImpls = []

  function loadModule(modPath, isPublicMod, parsed, filePath, isModRoot) {
    const key = modPath.join('::')
    let modRecord = modulesByPath.get(key)
    if (!modRecord) {
      modRecord = {
        path: [...modPath],
        key,
        isPublic: isPublicMod,
        items: new Map(),
        uses: [],
        children: new Set(),
      }
      modulesByPath.set(key, modRecord)
    } else if (isPublicMod) {
      modRecord.isPublic = true
    }

    for (const item of parsed.items) {
      const existing = modRecord.items.get(item.name)
      if (!existing) {
        modRecord.items.set(item.name, {
          ...item,
          definedIn: [...modPath],
        })
      } else {
        // Merge duplicate #[cfg] definitions cleanly
        if (!existing.doc && item.doc) existing.doc = item.doc
        if (item.fields?.length > (existing.fields?.length || 0)) {
          existing.fields = item.fields
        }
        if (item.variants?.length > (existing.variants?.length || 0)) {
          existing.variants = item.variants
        }
        if (item.methods?.length) {
          mergeMethods(existing.methods, item.methods)
        }
        if (item.implementedTraits?.length) {
          for (const tr of item.implementedTraits) {
            if (!existing.implementedTraits.includes(tr)) {
              existing.implementedTraits.push(tr)
            }
          }
        }
      }
    }

    modRecord.uses.push(...parsed.uses)

    for (const imp of parsed.inherentImpls) {
      allInherentImpls.push({ modPath: [...modPath], ...imp })
    }
    for (const ti of parsed.traitImpls) {
      allTraitImpls.push({ modPath: [...modPath], ...ti })
    }

    for (const sub of parsed.mods) {
      if (SKIP_MODULES.has(sub.name)) continue
      const subPath = [...modPath, sub.name]
      const subIsPublic = isPublicMod && sub.visibility === 'pub'
      modRecord.children.add(subPath.join('::'))

      if (sub.inline) {
        loadModule(subPath, subIsPublic, sub.inline, filePath, isModRoot)
      } else if (filePath) {
        const resolved = resolveSubmoduleFile(
          filePath,
          isModRoot,
          sub.name,
          sub.pathAttr,
        )
        if (resolved) {
          const source = readFileSync(resolved.file, 'utf8')
          const tokens = tokenizeRust(source)
          const subParsed = parseModuleTokens(tokens)
          loadModule(
            subPath,
            subIsPublic,
            subParsed,
            resolved.file,
            resolved.isModRoot,
          )
        }
      }
    }
  }

  const rootSource = readFileSync(libFile, 'utf8')
  const rootParsed = parseModuleTokens(tokenizeRust(rootSource))
  loadModule([crateName], true, rootParsed, libFile, true)

  // Build lookup index of all struct/enum/union/trait items by name for impl attachment
  const itemsByShortName = new Map()
  for (const modRec of modulesByPath.values()) {
    for (const item of modRec.items.values()) {
      if (
        item.kind === 'struct' ||
        item.kind === 'enum' ||
        item.kind === 'union' ||
        item.kind === 'trait'
      ) {
        if (!itemsByShortName.has(item.name)) {
          itemsByShortName.set(item.name, [])
        }
        itemsByShortName.get(item.name).push({ modPath: modRec.path, item })
      }
    }
  }

  function findOwningItem(implModPath, targetName) {
    const candidates = itemsByShortName.get(targetName)
    if (!candidates || candidates.length === 0) return null
    if (candidates.length === 1) return candidates[0].item

    // Prefer exact same module, then longest shared module prefix
    let best = null
    let bestScore = -1
    for (const cand of candidates) {
      const a = implModPath
      const b = cand.modPath
      let shared = 0
      while (shared < a.length && shared < b.length && a[shared] === b[shared]) {
        shared += 1
      }
      const exactBonus = a.length === b.length && shared === a.length ? 100 : 0
      const score = exactBonus + shared * 10 - Math.abs(a.length - b.length)
      if (score > bestScore) {
        bestScore = score
        best = cand.item
      }
    }
    return best
  }

  // Attach inherent impl methods and consts onto owning forms
  for (const imp of allInherentImpls) {
    const owner = findOwningItem(imp.modPath, imp.targetName)
    if (!owner) continue
    if (!owner.methods) owner.methods = []
    if (!owner.consts) owner.consts = []
    mergeMethods(owner.methods, imp.methods)
    for (const c of imp.consts) {
      if (!owner.consts.some((existing) => existing.name === c.name)) {
        owner.consts.push(c)
      }
    }
  }

  // Attach key trait impls onto owning forms
  for (const ti of allTraitImpls) {
    const owner = findOwningItem(ti.modPath, ti.targetName)
    if (!owner) continue
    if (!owner.implementedTraits) owner.implementedTraits = []
    if (!owner.implementedTraits.includes(ti.traitName)) {
      owner.implementedTraits.push(ti.traitName)
    }
  }

  // Resolve intra-crate `pub use` re-exports into public modules (multi-pass fixed point)
  function resolveUsePath(fromModPath, segments) {
    if (segments.length === 0) return null
    const first = segments[0]
    if (first === 'crate' || first === crateName) {
      return [crateName, ...segments.slice(1)]
    }
    if (first === 'self') {
      return [...fromModPath, ...segments.slice(1)]
    }
    if (first === 'super') {
      let base = [...fromModPath]
      let idx = 0
      while (segments[idx] === 'super' && base.length > 1) {
        base.pop()
        idx += 1
      }
      return [...base, ...segments.slice(idx)]
    }
    // Cross-crate re-export (e.g. `core::...`, `alloc_crate::...`, `alloc::...`) —
    // handled by each crate generating its own canonical definitions
    if (
      first === 'core' ||
      first === 'alloc' ||
      first === 'alloc_crate' ||
      first === 'std_detect' ||
      first === 'libc'
    ) {
      return null
    }
    // Relative path within current module
    return [...fromModPath, ...segments]
  }

  for (let pass = 0; pass < 5; pass += 1) {
    let changed = false
    for (const modRec of modulesByPath.values()) {
      for (const useEntry of modRec.uses) {
        const full = resolveUsePath(modRec.path, useEntry.segments)
        if (!full || full.length === 0) continue

        if (useEntry.isGlob) {
          const targetMod = modulesByPath.get(full.join('::'))
          if (!targetMod) continue
          for (const [itemName, item] of targetMod.items.entries()) {
            if (item.visibility !== 'pub') continue
            if (!modRec.items.has(itemName)) {
              modRec.items.set(itemName, item)
              changed = true
            }
          }
        } else {
          const targetItemName = full[full.length - 1]
          const targetModKey = full.slice(0, -1).join('::')
          const targetMod = modulesByPath.get(targetModKey)
          if (!targetMod) continue
          const targetItem = targetMod.items.get(targetItemName)
          if (!targetItem || targetItem.visibility !== 'pub') continue
          const exportName = useEntry.alias || targetItemName
          if (!modRec.items.has(exportName)) {
            modRec.items.set(exportName, targetItem)
            changed = true
          }
        }
      }
    }
    if (!changed) break
  }

  // Collect public modules that contain public items
  const publicModules = new Map()
  for (const modRec of modulesByPath.values()) {
    if (!modRec.isPublic) continue
    // Skip crate root itself unless it has direct non-reexport items
    if (modRec.path.length < 2) continue
    const pubItems = new Map()
    for (const [exportName, item] of modRec.items.entries()) {
      if (item.visibility !== 'pub') continue
      pubItems.set(exportName, item)
    }
    if (pubItems.size > 0) {
      publicModules.set(modRec.key, {
        path: modRec.path,
        key: modRec.key,
        items: pubItems,
      })
    }
  }

  return {
    crateName,
    publicModules,
  }
}

function mergeMethods(existingList, newMethods) {
  for (const fn of newMethods) {
    const idx = existingList.findIndex((m) => m.name === fn.name)
    if (idx === -1) {
      existingList.push(fn)
    } else {
      const prev = existingList[idx]
      // Prefer the entry with docs or more detailed signature
      if (!prev.doc && fn.doc) {
        existingList[idx] = fn
      } else if (prev.params.length === 0 && fn.params.length > 0) {
        existingList[idx] = fn
      }
    }
  }
}
