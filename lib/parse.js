// A small declaration grammar. Reject syntax we cannot size instead of guessing.
const identifier = /^[A-Za-z_]\w*$/
const recordKinds = ['struct', 'union']
const qualifiers = ['const', 'volatile', 'restrict', '__restrict']
const specifiers = ['signed', 'unsigned', 'short', 'long', 'char', 'int', 'double', 'float']

function integer(word, what, rust = false, allowZero = false) {
  // C integer literals with a leading zero are octal. Rust keeps them decimal.
  const n = !rust && /^0\d+$/.test(word) ? Number('0o' + word) : Number(word)
  if (!/^(?:\d+|0x[\da-f]+)$/i.test(word) || !Number.isSafeInteger(n) || n < (allowZero ? 0 : 1)) {
    throw new Error('Expected a ' + (allowZero ? 'nonnegative' : 'positive') + ' integer for ' + what)
  }
  return n
}

function alignment(word, max = 1 << 20, rust = false) {
  const n = integer(word, 'alignment', rust)
  if (n > max || (n & (n - 1))) throw new Error('Alignment must be a power of two up to ' + max)
  return n
}

export function parseDeclarations(source, options = {}) {
  if (source.length > 32768) throw new Error('Declaration block exceeds 32768 characters')
  const config = {abi: 'LP64', cacheLine: 64, ...options}
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^[ \t]*(?:\/\/[ \t]*)?(abi|cache[-_]?line|target)[ \t]*[:=][ \t]*([^\s;]+)(?:[ \t]*;)?[ \t]*$/gim,
      (_, key, value) => {
        key = key.toLowerCase()
        if (key === 'abi') config.abi = value
        else if (key === 'target') config.target = value
        else config.cacheLine = Number(value)
        return ''
      })
    .replace(/\/\/[^\n]*/g, ' ')
  config.abi = String(config.abi).toUpperCase()
  if (!['LP64', 'LLP64', 'ILP32'].includes(config.abi)) throw new Error('Unknown ABI ' + config.abi)
  if (!Number.isSafeInteger(config.cacheLine) || config.cacheLine < 1) throw new Error('Cache line must be a positive byte count')

  const words = stripped.match(/[A-Za-z_]\w*|0[xX][\da-fA-F]+|\d+|::|\S/g) || []
  const records = new Map()
  const stack = []
  let index = 0, pack = 0, serial = 0, fieldCount = 0, target
  const peek = (offset = 0) => words[index + offset]
  function take(word) {
    if (peek() !== word) return false
    index++
    return true
  }
  function requireWord(word) {
    if (!take(word)) throw new Error('Expected ' + word + ', found ' + (peek() || 'end of block'))
  }
  function name() {
    if (!peek() || !identifier.test(peek())) throw new Error('Expected a name near ' + (peek() || 'end of block'))
    const value = words[index++]
    if (value.length > 128) throw new Error('Identifier exceeds 128 characters')
    return value
  }
  function pragma() {
    requireWord('#')
    requireWord('pragma')
    requireWord('pack')
    requireWord('(')
    if (take('push')) {
      stack.push(pack)
      if (take(',')) pack = alignment(words[index++], 16)
    } else if (take('pop')) {
      if (!stack.length) throw new Error('Unmatched pack(pop)')
      pack = stack.pop()
    } else pack = peek() === ')' || take('0') ? 0 : alignment(words[index++], 16)
    requireWord(')')
  }
  function alignSpec() {
    let n = 0
    while (take('alignas') || take('_Alignas')) {
      requireWord('(')
      const word = words[index++]
      if (word !== '0') n = Math.max(n, alignment(word))
      requireWord(')')
    }
    return n
  }
  function attributes() {
    let fieldCap = pack, rust = false, align = 0
    while (take('#')) {
      rust = true
      requireWord('[')
      requireWord('repr')
      requireWord('(')
      do {
        if (take('C')) continue
        if (take('packed')) {
          fieldCap = 1
          if (take('(')) {
            fieldCap = alignment(words[index++], 1 << 20, true)
            requireWord(')')
          }
        } else if (take('align')) {
          requireWord('(')
          align = Math.max(align, alignment(words[index++], 1 << 20, true))
          requireWord(')')
        } else throw new Error('Unsupported repr attribute')
      } while (take(',') && peek() !== ')')
      requireWord(')')
      requireWord(']')
    }
    if (rust && fieldCap && align) throw new Error('Cannot combine packed and align in Rust')
    take('pub')
    return {pack: fieldCap, rust, align: Math.max(align, alignSpec())}
  }
  function dimensions() {
    let count = 1, suffix = '', flexible = false
    while (take('[')) {
      if (!suffix && take(']')) {
        flexible = true
        suffix = '[]'
        continue
      }
      const n = integer(words[index++], 'array length')
      count *= n
      if (!Number.isSafeInteger(count)) throw new Error('Array length exceeds the exact integer range')
      suffix += '[' + n + ']'
      requireWord(']')
    }
    return {count: flexible ? 0 : count, suffix, flexible}
  }
  function rustType(depth = 0) {
    if (depth > 32) throw new Error('Type nesting exceeds 32')
    if (take('[')) {
      const item = rustType(depth + 1)
      requireWord(';')
      const n = integer(words[index++], 'array length', true, true)
      requireWord(']')
      if (!Number.isSafeInteger(n * item.count)) throw new Error('Array length exceeds the exact integer range')
      return {...item, count: n * item.count, type: '[' + item.type + '; ' + n + ']'}
    }
    if (take('*')) {
      const qualifier = name()
      if (!['const', 'mut'].includes(qualifier)) throw new Error('Expected *const or *mut')
      const item = rustType(depth + 1)
      return {type: '*' + qualifier + ' ' + item.type, base: item.base, pointer: true, count: 1}
    }
    let base = name()
    while (take('::')) base = name()
    return {base, type: base, count: 1, pointer: false}
  }
  function declare(rec, key) {
    if (records.has(key)) throw new Error('Duplicate record ' + key)
    records.set(key, rec)
    if (records.size > 128) throw new Error('Too many records')
  }
  function record(depth, attrs, typedef = false) {
    if (depth > 32) throw new Error('Record nesting exceeds 32')
    const kind = name()
    if (!recordKinds.includes(kind)) throw new Error('Expected struct or union, found ' + kind)
    const align = Math.max(attrs.align, alignSpec())
    const tag = peek() === '{' ? '' : name()
    const rec = {kind, name: tag || '@' + (++serial), tag, ...attrs, align: Math.max(align, alignSpec()), fields: []}
    if (!depth && !tag && !typedef) throw new Error('Top-level record needs a name')
    if (rec.rust && kind === 'struct' && take(';')) {
      declare(rec, tag) // A Rust unit struct, distinct from a C forward declaration.
      return rec
    }
    requireWord('{')
    const seen = new Set()
    function append(field) {
      if (rec.fields.at(-1)?.flexible || (field.flexible && (kind !== 'struct' || !rec.fields.length))) {
        throw new Error('A flexible array must be the last field of a struct with a preceding field')
      }
      if (seen.has(field.name)) throw new Error('Duplicate field ' + field.name + ' in ' + rec.name)
      if (++fieldCount > 512) throw new Error('Split blocks with more than 512 fields')
      seen.add(field.name)
      rec.fields.push(field)
    }
    while (!take('}')) {
      take('pub')
      const requested = alignSpec()
      if (peek(1) === ':') {
        rec.rust = true
        const field = name()
        requireWord(':')
        append({name: field, ...rustType(), requested})
        if (peek() !== '}') requireWord(',')
        continue
      }
      while (qualifiers.includes(peek())) index++
      let base, type
      if (recordKinds.includes(peek())) {
        if (peek(1) === '{' || peek(2) === '{') {
          const child = record(depth + 1, {pack: rec.pack, rust: false, align: 0})
          base = child.name
          type = child.kind + ' ' + (child.tag || '(inline)')
        } else {
          const kind = name()
          base = name()
          type = kind + ' ' + base
        }
      } else if (specifiers.includes(peek())) {
        const parts = []
        while (specifiers.includes(peek())) parts.push(name())
        base = type = parts.join(' ')
      } else base = type = name()
      while (qualifiers.includes(peek())) index++
      do {
        let stars = ''
        while (take('*')) {
          stars += '*'
          while (qualifiers.includes(peek())) index++
        }
        const field = name()
        const dims = dimensions()
        if (peek() === ':') throw new Error('Bit-fields are not supported')
        append({name: field, base, type: type + stars + dims.suffix, count: dims.count,
          flexible: dims.flexible, pointer: !!stars, requested})
      } while (take(','))
      requireWord(';')
    }
    if (!rec.fields.length && (!rec.rust || kind === 'union')) throw new Error('Empty record ' + rec.name)
    if (tag) declare(rec, tag)
    if (typedef) {
      rec.name = name()
      rec.alias = true
    }
    if (tag !== rec.name) declare(rec, rec.name)
    return rec
  }
  while (peek()) {
    if (take(';')) continue
    if (peek() === '#' && peek(1) === 'pragma') {
      pragma()
      continue
    }
    if (recordKinds.includes(peek()) && peek(2) === ';') {
      index += 3 // forward declaration
      continue
    }
    const typedef = take('typedef')
    target = record(0, attributes(), typedef).name
    take(';')
  }
  if (!target) throw new Error('Add a named struct or union')
  return {records, ...config, target: config.target || target}
}
