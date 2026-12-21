// Read model sent across a turn boundary. Project out host objects (including
// getters and methods) instead of keeping references to mutable selections.
interface Collection {
  libraryID: number
  key: string
  id: number
  name: string
  deleted?: boolean
}

interface Paper {
  key: string
  title: string
  attachmentKey?: string
  noPDF?: boolean
}

interface Passage {
  text: string
  pageIndex: number
  attachmentID: number
  attachmentKey: string
}

interface ReadingInput {
  libraryID: number
  parentKey?: string
  attachmentKey?: string
  collection?: Collection | null
  source?: Passage | null
  selected?: readonly Paper[]
}

export function captureReadingScope(input: ReadingInput) {
  const {libraryID, parentKey, attachmentKey, collection, source, selected} = input
  if (!Number.isSafeInteger(libraryID) || libraryID <= 0) throw new Error("Invalid library ID")
  if (source && (!Number.isSafeInteger(source.pageIndex) || source.pageIndex < 0 ||
    !source.attachmentKey || typeof source.text !== "string")) throw new Error("Invalid passage")

  const folder = collection && collection.libraryID === libraryID && !collection.deleted
    ? Object.freeze({libraryID, id: collection.id, key: collection.key, name: collection.name})
    : null
  const passage = source ? Object.freeze({
    text: source.text, pageIndex: source.pageIndex,
    attachmentID: source.attachmentID, attachmentKey: source.attachmentKey
  }) : null
  const papers = (selected ?? []).map(({key, title, attachmentKey, noPDF}) =>
    Object.freeze({key, title, attachmentKey, noPDF}))
  return Object.freeze({
    libraryID, parentKey, attachmentKey, collection: folder,
    source: passage, selected: Object.freeze(papers)
  })
}

export type ReadingScope = ReturnType<typeof captureReadingScope>
