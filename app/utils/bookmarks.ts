export interface BookmarkFolder {
  name: string
  path: string
  urls: string[]
}

const tokenPattern =
  /<h3\b[^>]*>(?<heading>[\s\S]*?)<\/h3>|<dl\b[^>]*>|<\/dl>|<a\b(?<attrs>[^>]*)>(?<label>[\s\S]*?)<\/a>/gi

export function parseBookmarkHtml(html: string): BookmarkFolder[] {
  const stack: string[] = []
  const dlStack: boolean[] = []
  let pendingFolder: string | null = null
  const folders = new Map<string, { name: string; urls: Set<string> }>()

  for (const match of html.matchAll(tokenPattern)) {
    const token = match[0].toLowerCase()

    if (token.startsWith('<h3')) {
      pendingFolder = cleanText(match.groups?.heading ?? '') || 'Untitled folder'
    } else if (token.startsWith('<dl')) {
      const pushedFolder = pendingFolder !== null
      dlStack.push(pushedFolder)
      if (pendingFolder) {
        stack.push(pendingFolder)
        ensureFolder(folders, stack)
      }
      pendingFolder = null
    } else if (token.startsWith('</dl')) {
      if (dlStack.pop()) {
        stack.pop()
      }
      pendingFolder = null
    } else if (token.startsWith('<a')) {
      const href = readAttribute(match.groups?.attrs ?? '', 'href')
      if (href) {
        const decodedHref = decodeEntities(href)
        if (stack.length === 0) {
          const fallback = ['Imported bookmarks']
          ensureFolder(folders, fallback).urls.add(decodedHref)
        } else {
          for (let depth = 1; depth <= stack.length; depth++) {
            ensureFolder(folders, stack.slice(0, depth)).urls.add(decodedHref)
          }
        }
      }
    }
  }

  return [...folders.entries()].map(([path, folder]) => ({
    name: folder.name,
    path,
    urls: [...folder.urls],
  }))
}

function ensureFolder(folders: Map<string, { name: string; urls: Set<string> }>, stack: string[]) {
  const path = stack.join(' / ')
  let folder = folders.get(path)
  if (!folder) {
    folder = { name: stack.at(-1) ?? 'Imported bookmarks', urls: new Set() }
    folders.set(path, folder)
  }
  return folder
}

function readAttribute(attributes: string, name: string): string | null {
  const match = attributes.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
  )
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null
}

function cleanText(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim()
}

const maxUnicodeCodePoint = 1_114_111

function decodeCodePoint(raw: string, radix: number, fallback: string): string {
  const codePoint = Number.parseInt(raw, radix)
  return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= maxUnicodeCodePoint
    ? String.fromCodePoint(codePoint)
    : fallback
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  }

  return value.replace(/&(?<body>#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, body: string) => {
    const lower = body.toLowerCase()
    if (lower.startsWith('#x')) {
      return decodeCodePoint(lower.slice(2), 16, entity)
    }
    if (lower.startsWith('#')) {
      return decodeCodePoint(lower.slice(1), 10, entity)
    }
    return named[lower] ?? entity
  })
}
