import {parseDeclarations} from './parse.js'

function checked(n) {
  if (!Number.isSafeInteger(n)) throw new Error('Layout exceeds the exact integer range')
  return n
}

function roundUp(n, alignment) {
  const mod = n % alignment
  return mod ? checked(n + (alignment - mod)) : n
}

function primitive(base, abi, rust) {
  const pointer = abi === 'ILP32' ? 4 : 8
  const word = abi === 'LP64' ? 8 : 4
  const sizes = {
    bool: 1, _Bool: 1, char: rust ? 4 : 1, 'signed char': 1, 'unsigned char': 1,
    float: 4, double: 8, f32: 4, f64: 8,
    size_t: pointer, ptrdiff_t: pointer, intptr_t: pointer, uintptr_t: pointer,
    isize: pointer, usize: pointer, 'void*': pointer, '__int128': 16
  }
  let size = Object.prototype.hasOwnProperty.call(sizes, base) ? sizes[base] : 0
  const fixed = /^(?:u?int(8|16|32|64)_t|[iu](8|16|32|64|128))$/.exec(base)
  if (fixed) size = Number(fixed[1] || fixed[2]) / 8
  if (/^(?:(?:unsigned|signed) )?(?:short(?: int)?|int|long(?: int)?|long long(?: int)?)$/.test(base) ||
      base === 'signed' || base === 'unsigned') {
    size = base.includes('short') ? 2 : base.includes('long long') ? 8 : base.includes('long') ? word : 4
  }
  if (!size) return null
  return {size, align: abi === 'ILP32' ? Math.min(4, size) : size}
}

function place(rec, members, cacheLine) {
  const union = rec.kind === 'union'
  let end = 0, interiorPadding = 0, align = rec.align || 1, crossings = 0
  const fields = members.map(field => {
    const offset = union ? 0 : roundUp(end, field.align)
    const pad = union ? 0 : offset - end
    interiorPadding += pad
    align = Math.max(align, field.align)
    const limit = checked(offset + field.size)
    end = Math.max(end, limit)
    const firstLine = field.size ? Math.floor(offset / cacheLine) : null
    const lastLine = field.size ? Math.floor((limit - 1) / cacheLine) : null
    const boundaries = field.size ? lastLine - firstLine : 0
    crossings += boundaries
    return {...field, offset, pad, firstLine, lastLine, crossings: boundaries}
  })
  const size = roundUp(end, align)
  return {
    name: rec.name, kind: rec.kind, alias: !!rec.alias, rust: rec.rust, pack: rec.pack,
    fields, size, align, interiorPadding, tailPadding: size - end, occupiedBytes: end - interiorPadding,
    cacheLine, lineCount: Math.ceil(size / cacheLine), crossings
  }
}

// With power-of-two alignments and normal array strides, decreasing alignment
// leaves no internal holes. Rounding the sum up is then a tight lower bound.
// An explicitly over-aligned scalar may have size < alignment. For those cases
// an earlier end dominates every later end for the same subset (roundUp is monotone).
function optimize(record, original) {
  if (original.kind === 'union') return {optimized: original, optimal: true}
  const {align, cacheLine, occupiedBytes} = original
  // The flexible member contributes alignment but no bytes. It must stay last
  // and aligning it cannot change the final rounding to the record alignment.
  const tail = original.fields.at(-1)?.flexible ? original.fields.at(-1) : null
  const fields = tail ? original.fields.slice(0, -1) : original.fields
  let lowerBound = roundUp(occupiedBytes, align)
  const sorted = fields.slice().sort((a, b) => b.align - a.align ||
    (a.size % a.align) - (b.size % b.align) || a.index - b.index)
  let best = original
  function tryOrder(order) {
    const candidate = place(record, tail ? [...order, tail] : order, cacheLine)
    if (candidate.size <= best.size) best = candidate
  }
  tryOrder(sorted)
  if (best.size === lowerBound) return {optimized: best, optimal: true}

  // At every power-of-two boundary t, members aligned to at least t must
  // occupy disjoint runs of whole t-byte slots, even after interleaving.
  for (let t = 2; t <= align; t *= 2) {
    let slots = 0
    for (const f of fields) if (f.align >= t) slots += roundUp(f.size, t)
    lowerBound = Math.max(lowerBound, roundUp(slots, align))
  }
  if (best.size === lowerBound) return {optimized: best, optimal: true}

  // Try to fill gaps before the next high-alignment member. This can attain
  // the bound even when there are too many distinct subsets to enumerate.
  const remaining = sorted.slice(), filled = []
  let offset = 0
  while (remaining.length) {
    const gap = roundUp(offset, remaining[0].align) - offset
    let pick = 0, used = 0
    if (gap) {
      for (let j = 1; j < remaining.length; j++) {
        const f = remaining[j]
        if (f.size <= gap && f.size > used && offset % f.align === 0) {
          pick = j
          used = f.size
          if (used === gap) break
        }
      }
    }
    const [next] = remaining.splice(pick, 1)
    filled.push(next)
    offset = roundUp(offset, next.align) + next.size
  }
  tryOrder(filled)
  if (best.size === lowerBound) return {optimized: best, optimal: true}

  // Equivalent members differ only by whole multiples of the record alignment.
  // Use mixed-radix counts to avoid permuting identical members. Bound work in
  // the editor for unusually large heterogeneous over-aligned declarations.
  const groups = new Map()
  let states = 1
  for (const field of sorted) {
    const key = field.align + '/' + field.size % align
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(field)
  }
  const buckets = []
  for (const group of groups.values()) {
    buckets.push({group, stride: states})
    states *= group.length + 1
  }
  if (states * buckets.length > 250000) return {optimized: best, optimal: false}
  const ends = new Float64Array(states)
  const last = new Uint16Array(states)
  for (let i = 1; i < states; i++) {
    ends[i] = Infinity
    for (let k = 0; k < buckets.length; k++) {
      const {group, stride} = buckets[k]
      const used = Math.floor(i / stride) % (group.length + 1)
      if (!used) continue
      const field = group[used - 1]
      const end = roundUp(ends[i - stride], field.align) + field.size
      if (end < ends[i]) {
        ends[i] = end
        last[i] = k
      }
    }
  }
  const reversed = []
  for (let i = states - 1; i > 0;) {
    const {group, stride} = buckets[last[i]]
    reversed.push(group.pop())
    i -= stride
  }
  tryOrder(reversed.reverse())
  return {optimized: best, optimal: true}
}

export function analyzeLayout(source, options = {}) {
  const {records, abi, cacheLine, target} = parseDeclarations(source, options)
  const completed = new Map(), visiting = new Set(), overAligned = new Set()
  function resolve(rec) {
    if (completed.has(rec)) return completed.get(rec)
    if (visiting.has(rec)) throw new Error('By-value cycle through ' + rec.name + '. Use a pointer.')
    if (visiting.size >= 64) throw new Error('By-value nesting exceeds 64')
    visiting.add(rec)
    if (rec.rust && rec.align) overAligned.add(rec)
    const members = rec.fields.map((field, index) => {
      const nested = !field.pointer && records.get(field.base)
      const type = nested ? resolve(nested) : primitive(field.pointer ? 'void*' : field.base, abi, rec.rust)
      if (!type) throw new Error('Unknown type ' + field.base + ' in ' + rec.name + '.' + field.name)
      if (nested && nested.fields.at(-1)?.flexible) throw new Error('Cannot embed a flexible array record by value')
      if (overAligned.has(nested)) {
        if (rec.rust && rec.pack) throw new Error('A packed Rust record cannot contain a repr(align) type')
        overAligned.add(rec)
      }
      if (field.requested && field.requested < type.align) throw new Error('alignas cannot weaken ' + field.name)
      const natural = Math.max(type.align, field.requested)
      const align = rec.pack ? Math.min(natural, rec.pack) : natural
      return {index, name: field.name, type: field.type, align, size: checked(type.size * field.count),
        naturalAlign: type.align, count: field.count, flexible: !!field.flexible, nested: nested ? type.name : null}
    })
    const result = place(rec, members, cacheLine)
    completed.set(rec, result)
    visiting.delete(rec)
    return result
  }
  const rec = records.get(target)
  if (!rec) throw new Error('Unknown target ' + target)
  for (const definition of records.values()) resolve(definition)
  const original = completed.get(rec)
  const {optimized, optimal} = optimize(rec, original)
  const saved = original.size - optimized.size
  if (saved < 0) throw new Error('Internal error: invalid field order')
  return {abi, original, optimized, optimal, saved, percent: original.size ? 100 * (saved / original.size) : 0,
    layouts: Array.from(completed.values())}
}
