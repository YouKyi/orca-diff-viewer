import hljs from './vendor/hljs.js'

/** Length and class of each piece of a line. */
export type Token = [length: number, className: string]

const NAMES: Record<string, string> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile', jenkinsfile: 'groovy',
  'cmakelists.txt': 'cmake', gemfile: 'ruby', rakefile: 'ruby', vagrantfile: 'ruby', '.bashrc': 'bash', '.zshrc': 'bash', '.env': 'properties'
}
const EXTENSIONS: Record<string, string> = {
  conf: 'nginx', cfg: 'ini', service: 'ini', timer: 'ini', mts: 'typescript', cts: 'typescript', vue: 'xml', svelte: 'xml', pp: 'puppet', cf: 'json'
}

export function languageOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase().replace(/\.(j2|jinja2?|tmpl|erb)$/, '')
  if (NAMES[name]) return NAMES[name]
  const extension = name.slice(name.lastIndexOf('.') + 1)
  const language = EXTENSIONS[extension] ?? extension
  return name.includes('.') && hljs.getLanguage(language) ? language : null
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'" }

/** highlight.js's HTML is read back in pieces: nothing is ever injected into the page as is. */
export function tokenize(lines: string[], language: string): Token[][] {
  const { value } = hljs.highlight(lines.join('\n'), { language, ignoreIllegals: true })
  const result: Token[][] = [[]]
  const stack: string[] = []
  for (const [part] of value.matchAll(/<span class="[^"]*">|<\/span>|[^<]+/g)) {
    if (part === '</span>') stack.pop()
    else if (part[0] === '<') stack.push(part.slice(13, -2).split(' ')[0]!)
    else {
      part.replace(/&(?:amp|lt|gt|quot|#x27);/g, (entity) => ENTITIES[entity]!).split('\n').forEach((text, i) => {
        if (i > 0) result.push([])
        if (text) result.at(-1)!.push([text.length, stack.at(-1) ?? ''])
      })
    }
  }
  return result
}
