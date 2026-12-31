// The host owns Markdown parsing and UTF-16 ranges. Read only the selected fence.
function selectedBlock(doc, languages) {
  const blocks = doc.codeBlocks().filter(b => b.lang && languages.includes(b.lang.toLowerCase()))
  const cursor = doc.selection()[0]
  const block = blocks.find(b => b.at[0] <= cursor && cursor <= b.at[1]) ||
    (blocks.length === 1 && blocks[0])
  if (!block) throw new Error('Place the caret in a fenced block (' + languages.join(', ') + ').')
  if (block.at[1] - block.at[0] > 32768) throw new Error('Split this block into sections under 32 KiB.')
  let source = doc.readText({range: block.at}).replace(/\r\n?/g, '\n')
  // Accept both content ranges and ranges including the fence lines.
  source = source.replace(/^\s*(?:\x60{3,}|~{3,})[^\n]*\n/, '')
    .replace(/\n[ \t]*(?:\x60{3,}|~{3,})\s*$/, '')
  return {lang: block.lang.toLowerCase(), source}
}

export function editorPlugin({mardo, doc, settings}, prefix, languages, actions) {
  let scene = []
  let generation = 0
  function clear() {
    generation++
    scene = []
  }
  function show(kind, content) {
    const window = mardo.editorInfo({editor: doc.id})?.window
    if (!window) return
    const item = {kind, id: prefix + '-' + generation, at: {window, place: 'modal'}}
    if (kind === 'html') {
      // A static, self-contained, fit-to-window vector. No script or scrolling.
      item.html = '<div style="display:flex;justify-content:center;width:min(86vw,1000px);max-width:100%">' + content + '</div>'
    } else item.text = content
    scene = [item]
  }
  async function command({command, editor}) {
    if ((editor && editor !== doc.id) || !command.startsWith(prefix + '.')) return
    const key = command.slice(prefix.length + 1)
    if (!Object.prototype.hasOwnProperty.call(actions, key)) return
    clear()
    const ticket = generation
    try {
      if (mardo.editorInfo({editor: doc.id})?.capped !== false) return
      const input = selectedBlock(doc, languages)
      const output = actions[key](input, settings || {})
      if (key === 'preview' || key === 'optimized') {
        show('html', output)
        return
      }
      if (await mardo.clipboard({mode: 'write', text: output}) === false) {
        throw new Error('Could not write to the clipboard.')
      }
      if (ticket === generation) show('text', 'Copied to the clipboard.')
    } catch (error) {
      if (ticket === generation) show('text', String(error.message || error).slice(0, 300))
    }
  }
  return {
    on: {
      command,
      dismiss({id}) { if (scene[0]?.id === id) clear() },
      change({edits}) { if (edits?.length) clear() },
      editorChanged() { if (scene[0]?.at.window !== mardo.editorInfo({editor: doc.id})?.window) clear() },
      settings: clear
    },
    onRender() { return scene },
    onUnload: clear
  }
}
