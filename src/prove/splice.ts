import type { ParsedFile, Target, Unit } from '../types.js'

/** The new file with the old version of one test (or group) put back in place. */
export function splice(target: Target, old: ParsedFile, neu: ParsedFile | null): string {
  if (target.kind === 'file' || !neu) return old.source
  const oldUnit = old.units.find((u) => u.name === target.oldName)
  if (!oldUnit) throw new Error(`could not find ${target.oldName} in the old file`)
  const newUnits = new Map(neu.units.map((u) => [u.name, u]))
  const current = target.newName ? newUnits.get(target.newName) : undefined
  if (current)
    return neu.source.slice(0, current.start) + oldUnit.text + neu.source.slice(current.end)

  let piece: Unit = oldUnit
  let parentName = oldUnit.parent
  while (parentName && !newUnits.has(parentName)) {
    const up = old.units.find((u) => u.name === parentName)
    if (!up) break
    piece = up
    parentName = up.parent
  }
  const parent = parentName ? newUnits.get(parentName) : undefined
  const text = `${piece.indent}${piece.text}`
  if (parent && parent.bodyEnd !== null) {
    const at = parent.bodyEnd
    const sep = neu.lang === 'python' ? '\n\n' : '\n'
    return `${neu.source.slice(0, at)}${sep}${text}\n${neu.source.slice(at)}`
  }
  const src = neu.source.endsWith('\n') ? neu.source : `${neu.source}\n`
  return `${src}\n${text}\n`
}
