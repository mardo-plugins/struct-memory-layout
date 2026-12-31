const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'}

export function xml(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/gu, '\ufffd')
    .replace(/[&<>"']/g, c => entities[c])
}

export function shorten(value, length) {
  const chars = Array.from(String(value))
  return chars.length > length ? chars.slice(0, length - 1).join('') + '…' : chars.join('')
}

export function label(x, y, value, size = 14, color = '#25354c', weight = 500, anchor = 'start') {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" fill="' + color +
    '" font-weight="' + weight + '" text-anchor="' + anchor + '">' + xml(value) + '</text>'
}

export function rect(x, y, width, height, fill, radius = 0) {
  return '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height +
    '" rx="' + radius + '" fill="' + fill + '"/>'
}

export function canvas(title, width, height, contents) {
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) {
    throw new Error('Expected positive SVG dimensions')
  }
  const opening = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + xml(width) + ' ' + xml(height) +
    '" width="' + xml(width) + '" height="' + xml(height) + '" style="max-width:100%;height:auto;max-height:78vh" role="img"' +
    ' font-family="system-ui, sans-serif"><title>' + xml(title) + '</title>'
  // The drawing consists of local SVG fragments with text encoded at its source.
  return opening + rect(0, 0, width, height, '#f5f8fc', 18) + contents.join('') + '</svg>'
}
