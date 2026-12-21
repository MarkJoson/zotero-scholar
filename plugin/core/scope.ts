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
  paragraphId?: string
  start?: number
  end?: number
  rects?: readonly (readonly number[])[]
  attachmentID: number
  attachmentKey: string
}

interface ReadingInput {
  page?: number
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
    paragraphId:source.paragraphId, start:source.start, end:source.end,
    rects:source.rects && Object.freeze(source.rects.map(row=>Object.freeze([...row]))),
    attachmentID: source.attachmentID, attachmentKey: source.attachmentKey
  }) : null
  const papers = (selected ?? []).map(({key, title, attachmentKey, noPDF}) =>
    Object.freeze({key, title, attachmentKey, noPDF}))
  return Object.freeze({
    libraryID, parentKey, attachmentKey, page:input.page, collection: folder,
    source: passage, selected: Object.freeze(papers)
  })
}

export type ReadingScope = ReturnType<typeof captureReadingScope>

interface Paragraph {
  pageIndex: number
  text: string
}

function normalized(text: string): string {
  return text.normalize("NFKC").replace(/[\s\u00ad\u200b]+/gu, "")
}

// A selection can be a complete paragraph and a sentence inside another.
// For cross-edition bookmarks, prefer exact matches before testing fragments.
export function matchParagraphs(rows: readonly Paragraph[], quote: string, pageIndex?: number): number[] {
  const needle = normalized(quote)
  if (!needle) return []
  const exact: number[] = [], partial: number[] = []
  for (const [i, row] of rows.entries()) {
    if (pageIndex != null && row.pageIndex !== pageIndex) continue
    const text = normalized(row.text)
    if (text === needle) exact.push(i)
    else if (text.includes(needle) || (pageIndex == null && text.length >= 16 && needle.includes(text))) partial.push(i)
  }
  return pageIndex != null ? [...exact, ...partial] : exact.length ? exact : partial
}
