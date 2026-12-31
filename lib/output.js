import {canvas, label, rect, shorten, xml} from './xml.js'

export function assertions(audit, language) {
  const s = audit.original
  const rust = language === 'rust'
  const type = rust || s.alias ? s.name : s.kind + ' ' + s.name
  const lines = rust ? ['const _: () = {'] : ['#include <stddef.h>']
  function check(expression, value) {
    lines.push(rust ? '    assert!(' + expression + ' == ' + value + ');' :
      '_Static_assert(' + expression + ' == ' + value + ', "' + expression + '");')
  }
  check(rust ? 'core::mem::size_of::<' + type + '>()' : 'sizeof(' + type + ')', s.size)
  check(rust ? 'core::mem::align_of::<' + type + '>()' : '_Alignof(' + type + ')', s.align)
  for (const field of s.fields) {
    check((rust ? 'core::mem::offset_of!' : 'offsetof') + '(' + type + ', ' + field.name + ')', field.offset)
  }
  if (rust) lines.push('};')
  return lines.join('\n')
}

function span(field) {
  if (!field.size) return '—'
  return field.firstLine + (field.crossings ? '–' + field.lastLine : '')
}

export function markdown(audit) {
  const {abi, original: s, optimized, saved, percent, optimal} = audit
  const reordered = new Map(optimized.fields.map(f => [f.name, f.offset]))
  const lines = [
    '## ' + s.kind + ' ' + s.name + ' · ' + abi,
    '', '**sizeof ' + s.size + ' B** · alignof ' + s.align + ' B · ' + s.interiorPadding +
      ' B interior padding · ' + s.tailPadding + ' B tail padding' + (s.pack ? ' · pack ' + s.pack : ''),
    '', s.lineCount + (s.lineCount === 1 ? ' cache line of ' : ' cache lines of ') + s.cacheLine + ' B · ' +
      s.crossings + (s.crossings === 1 ? ' field crossing' : ' field crossings') + ' (line-aligned base, zero-based indices).',
    '', '| Field | Type | Offset | Bytes | Align | Pad before | Lines | Crossings | New offset |',
    '|:---|:---|---:|---:|---:|---:|:---|---:|---:|'
  ]
  for (const f of s.fields) lines.push('| ' + [f.name, f.type, f.offset, f.size, f.align, f.pad,
    span(f), f.crossings, reordered.get(f.name)].join(' | ') + ' |')
  if (s.fields.at(-1)?.flexible) lines.push('', 'Size excludes variable-length data. The flexible array stays last.')
  if (s.kind === 'union') lines.push('', 'Members overlap at byte zero. Payload is the largest member.')
  else {
    lines.push('', '### ' + (optimal ? 'Minimum size' : 'Best order found') + ' · ' + optimized.size +
      ' B · saves ' + saved + ' B (' + percent.toFixed(2) + '%)', '',
      optimized.fields.map(f => f.name).join(' → '),
      '', 'Reordering can break binary compatibility. Nested records keep their declared order.')
    if (!optimal) lines.push('', 'Over-alignment exceeded the search budget. Global minimum unproven.')
  }
  lines.push('', '### Declared layout checks', '', '\x60\x60\x60' + (s.rust ? 'rust' : 'c'),
    assertions(audit, s.rust ? 'rust' : 'c'), '\x60\x60\x60')
  return lines.join('\n')
}

const colors = ['#176c70', '#5a54a3', '#b74b30', '#2562a2', '#967018', '#9d426c', '#347347', '#48497a']
function ink(index) {
  if (index < colors.length) return colors[index]
  return 'hsl(' + (index * 137.508 % 360).toFixed(2) + ',52%,35%)'
}

export function memoryMap(audit, reordered = false) {
  const s = reordered ? audit.optimized : audit.original
  const title = s.kind + ' ' + s.name
  const union = s.kind === 'union'
  const cols = 16, x0 = 100, pitch = 42, step = 34
  const parts = [
    '<defs><pattern id="pad" width="7" height="7" patternUnits="userSpaceOnUse">' +
      '<rect width="7" height="7" fill="#e3e8ef"/><path d="M-1 1L1 -1M0 7L7 0M6 8L8 6" stroke="#8c9bb0" stroke-width="1.5"/></pattern></defs>',
    rect(0, 0, 816, 112, '#162c42', 16),
    label(30, 29, audit.abi + '     /     ' + (reordered ? 'REORDERED' : 'DECLARED') + '     /     BYTE MAP', 12, '#90ded1', 700),
    label(30, 64, shorten(title, 35), 25, '#fff', 720),
    label(30, 91, 'Size ' + s.size + ' B    ·    Align ' + s.align + ' B    ·    Interior ' +
      s.interiorPadding + ' B    ·    Tail ' + s.tailPadding + ' B', 14, '#deeaf4'),
    label(786, 32, union ? 'OVERLAY' : (audit.optimal ? 'SAVINGS' : 'POSSIBLE SAVINGS'), 11, '#90ded1', 700, 'end'),
    label(786, 63, union ? 'Offset 0' : audit.saved + ' B  /  ' + audit.percent.toFixed(1) + '%', 20, '#fff', 700, 'end'),
    label(786, 91, s.crossings + (s.crossings === 1 ? ' crossing' : ' crossings'), 13, '#deeaf4', 500, 'end'),
    label(30, 141, 'OFFSET', 11, '#596981', 750)
  ]
  for (let i = 0; i < cols; i++) parts.push(label(x0 + i * pitch + 19, 141, '+' + i, 12, '#596981', 650, 'middle'))
  let y = 155
  // A union gets one parallel track per member. Omit cells outside that member.
  const tracks = union ? s.fields : [null]
  const limit = Math.floor(512 / tracks.length)
  let clipped = false
  for (const track of tracks) {
    const end = track ? track.size + (track.size === s.occupiedBytes ? s.tailPadding : 0) : s.size
    const bytes = Math.min(end, limit)
    let cursor = 0
    for (let i = 0; i < bytes; i++) {
      const x = x0 + (i % cols) * pitch
      const top = y + Math.floor(i / cols) * step
      if (i % cols === 0) parts.push(label(84, top + 20, (track ? '#' + (track.index + 1) + '  ' : '') + i,
        12, '#304963', 640, 'end'))
      while (!track && cursor < s.fields.length && i >= s.fields[cursor].offset + s.fields[cursor].size) cursor++
      const f = track || s.fields[cursor]
      const active = f && i >= f.offset && i < f.offset + f.size
      const text = active ? f.name + ' +' + (i - f.offset) : i >= s.occupiedBytes + s.interiorPadding ? 'Tail padding' : 'Interior padding'
      parts.push('<g><title>' + xml('Byte ' + i + ' · ' + text + ' · line ' + Math.floor(i / s.cacheLine)) + '</title>',
        rect(x, top, 39, 30, active ? ink(f.index) : 'url(#pad)', 4))
      if (active) parts.push(label(x + 19, top + 20, f.index + 1, 12, '#ffffff', 700, 'middle'))
      if (i % s.cacheLine === 0) parts.push(rect(x - 3, top - 2, 3, 34, '#e79a0a'))
      parts.push('</g>')
    }
    if (bytes < end) clipped = true
    y += Math.ceil(bytes / cols) * step + (union ? 4 : 0)
  }
  parts.push(rect(30, y + 13, 18, 16, 'url(#pad)', 3), label(56, y + 26, 'Padding', 13),
    rect(155, y + 12, 3, 18, '#e79a0a'), label(167, y + 26, 'Cache line start · ' + s.cacheLine + ' B', 13),
    label(786, y + 26, clipped ? 'Grid truncated · see Markdown for full ranges' : 'Cells show field numbers', 13, '#596981', 550, 'end'))
  y += 53
  const columns = [30, 78, 346, 503, 585, 662, 737]
  ;['#', 'FIELD', 'TYPE', 'BYTE', 'SIZE', 'PAD', 'LINE'].forEach((h, i) =>
    parts.push(label(columns[i], y, h, 11, '#596981', 700)))
  y += 10
  for (const f of s.fields) {
    parts.push(rect(21, y, 774, 29, '#fff', 5), rect(30, y + 3, 35, 23, ink(f.index), 5),
      label(47, y + 19, f.index + 1, 12, '#fff', 700, 'middle'))
    const row = [shorten(f.name, 27), shorten(f.type, 17), f.offset, f.size, f.pad, span(f)]
    row.forEach((v, i) => parts.push(label(columns[i + 1], y + 20, shorten(v, i < 2 ? 27 : 9), 13,
      i === 5 && f.crossings ? '#a34024' : '#25354c', i === 0 ? 680 : 500)))
    y += 32
  }
  return canvas(title + ' byte layout', 816, y + 18, parts)
}
