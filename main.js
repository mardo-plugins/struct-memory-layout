import {editorPlugin} from './lib/editor.js'
import {analyzeLayout} from './lib/layout.js'
import {assertions, markdown, memoryMap} from './lib/output.js'

export function onLoad(context) {
  const audit = ({source}, settings) => analyzeLayout(source, settings)
  const diagram = (input, settings) => memoryMap(audit(input, settings))
  const reordered = (input, settings) => memoryMap(audit(input, settings), true)
  return editorPlugin(context, 'struct-memory-layout', ['struct', 'layout'], {
    preview: diagram,
    optimized: reordered,
    report: (input, settings) => markdown(audit(input, settings)),
    svg: diagram,
    'reordered-svg': reordered,
    c: (input, settings) => assertions(audit(input, settings), 'c'),
    rust: (input, settings) => assertions(audit(input, settings), 'rust')
  })
}
