import { isPlainObject } from 'lodash-es'
import { findAllDescendantsWith } from '../helpers/traversal.mjs'
import { isInCitedReference } from '../helpers/xml-paths.mjs'
import { getLocations } from '../parsers/txt.mjs'
import { CERTAINTY, getIndex } from './indexes.mjs'

// BCP 14 requirement-level keywords as XML prose uses them, with a "NOT" or "not" before or after
// ("MUST not", "NOT OPTIONAL"), so that invalid combinations are found too. The "NOT" is a whole word, so
// that "SHOULD notify" and "cannot MUST" aren't read as "SHOULD not" and "not MUST". The words can be
// separated by any run of whitespace, as XML prose keeps the line breaks and indentation of its source
// ("MUST\n      NOT"); see normalizeKeyword(). Also read by the XML checks of lib/modules/keywords.mjs.
export const REQ_LEVEL_KEYWORDS_RE = /(\b(NOT|not)\s+)?(MUST|REQUIRED|SHALL|SHOULD|RECOMMENDED|OPTIONAL|MAY)(\s+(NOT|not)\b)?/g

// A BCP 14 boilerplate in XML prose, from "The key words" to the end of its sentence: the first full stop
// after "in this document", or the end of the text when an element such as <xref> cuts the sentence off.
// Its words can be separated by any run of whitespace, as XML prose keeps the line breaks and indentation
// of its source ("in this\n      document"). Also read by the XML checks of lib/modules/keywords.mjs.
export const REQ_LEVEL_BOILERPLATE_RE = /The\s+key\s*words\s(.|\n)+?\sin\s+this\s+document\s[^.]*\.?/gi

// NOT RECOMMENDED as a boilerplate lists it, possibly broken across lines
const NOT_RECOMMENDED_RE = /NOT\s+RECOMMENDED/

// XML tags holding prose the author wrote, and so where BCP 14 keywords are meaningful
const BCP14_PROSE_TAGS = ['t', '#text', 'li', 'dt', 'dd', 'th', 'td', 'blockquote', 'aside', 'cref', 'name', 'strong', 'em']

// XML tags whose content is verbatim (code, diagrams) rather than prose; see isXmlBcp14Prose(). Also read
// by the XML checks of lib/modules/keywords.mjs.
export const BCP14_VERBATIM_TAGS = ['artwork', 'sourcecode']

// Identifiers of the documents making up BCP 14, as normalized by getBcp14RefId()
const BCP14_REF_IDS = ['RFC2119', 'RFC8174', 'BCP14']

// Most locations given for an answer about many spots of a text document
const MAX_LOCATIONS = 20

// A keyword of the list of a BCP 14 boilerplate in a text document, in straight or curly quotes or none, and
// possibly emphasized as xml2rfc renders <strong> ("*MUST*") or <em> ("_MUST_")
const textBoilerplateKeyword = (keyword) => `["“”]?[*_]?${keyword.replace(' ', '\\s+')}[*_]?["“”]?`

// A citation of BCP 14, RFC 2119 or RFC 8174 in a text document: by name or label ("BCP 14", "RFC2119",
// "[RFC8174]"), or by a numbered label ("[1]") that the references section gives to one of them
const TEXT_BCP14_CITATION = '\\[BCP\\s*14\\]|BCP\\s*14|\\[RFC\\s*2119\\]|RFC\\s*2119|\\[RFC\\s*8174\\]|RFC\\s*8174|\\[\\d+\\]'
const TEXT_BCP14_CITATION_RE = new RegExp(TEXT_BCP14_CITATION, 'g')

// A BCP 14 boilerplate in a text document as RFC 2119 or RFC 8174 words it, its words separated by any run
// of whitespace, keywords quoted or not and BCP 14 cited in any of the ways of TEXT_BCP14_CITATION,
// separated by spaces, commas or "and" ("BCP 14, RFC2119 [RFC2119] and RFC8174 [RFC8174]"). Groups: the
// "NOT RECOMMENDED" of the list, the citations, and RFC 8174's "when, and only when, they appear in all
// capitals" clause; the citations go to the end of the sentence when the clause isn't there. See
// isTextBoilerplateCited() for which citations each wording needs.
const TEXT_BOILERPLATE_RE = new RegExp(
  'The\\s+key\\s+words\\s+' +
  ['MUST', 'MUST NOT', 'REQUIRED', 'SHALL', 'SHALL NOT', 'SHOULD', 'SHOULD NOT', 'RECOMMENDED'].map(textBoilerplateKeyword).join(',\\s*') +
  `,\\s*(${textBoilerplateKeyword('NOT RECOMMENDED')},\\s*)?` +
  `${textBoilerplateKeyword('MAY')},\\s+and\\s+${textBoilerplateKeyword('OPTIONAL')}` +
  '\\s+in\\s+this\\s+document\\s+are\\s+to\\s+be\\s+interpreted\\s+as\\s+described\\s+in\\s+' +
  `((?:${TEXT_BCP14_CITATION})(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*)(?:${TEXT_BCP14_CITATION}))*)` +
  '(?:(\\s+when,\\s+and\\s+only\\s+when,\\s+they\\s+appear\\s+in\\s+all\\s+capitals,\\s+as\\s+shown\\s+here)|\\s*[.,;])',
  'g'
)

// RFC 8174's clause having the keywords apply "when, and only when, they appear in all capitals"
const CAPITALS_CLAUSE_RE = /when,\s+and\s+only\s+when,\s+they\s+appear\s+in\s+all\s+capitals/i

// Keywords listed by a BCP 14 boilerplate in a text document, as the text parser reads them
const TEXT_LISTED_KEYWORDS_RE = /(NOT\s+)?(MUST|REQUIRED|SHALL|SHOULD|RECOMMENDED|OPTIONAL|MAY)(\s+NOT)?/g

/**
 * @typedef {Object} KeywordAnswer
 * @property {string} keyword Keyword as written, with each run of whitespace as one space ("MUST NOT");
 *   in XML, possibly an invalid combination ("MUST not")
 * @property {string} certainty How certain the answer is (CERTAINTY): declared inside <bcp14>, inferred
 *   when matched in prose (all of text, the rest of XML)
 * @property {boolean} inBoilerplate Whether it is in the BCP 14 boilerplate, listing what the boilerplate
 *   covers rather than used. Known for XML only: false for text, whose parser doesn't tell the
 *   boilerplate's keywords from the others
 * @property {{lines: Array<{line: number, pos: number}>|undefined}|{path: string}} location Where the
 *   keyword is, as the options of a finding: its line for text, the path of the value holding it for XML
 */

/**
 * @typedef {Object} KeywordsAnswer
 * @property {boolean} used Whether the document uses keywords besides those its BCP 14 boilerplate lists
 * @property {KeywordAnswer[]} keywords Keywords found, in document order: for text, all of them (the
 *   boilerplate's too); for XML, those of the prose outside the text of the boilerplate
 */

/**
 * @typedef {Object} Bcp14BoilerplateAnswer
 * @property {string} certainty How certain the answer is (CERTAINTY): inferred, as the boilerplate is
 *   matched in prose
 * @property {boolean} present Whether the document has a BCP 14 boilerplate: in XML, in its prose outside
 *   code, as a boilerplate inside a verbatim element only covers that element (see isXmlBcp14Prose())
 * @property {boolean} notRecommended Whether the boilerplate lists NOT RECOMMENDED
 * @property {boolean} [capitalsClause] Text only: whether a paragraph starting as a boilerplate does
 *   ("The key words") has RFC 8174's clause "when, and only when, they appear in all capitals"
 * @property {{lines: Array<{line: number, pos: number}>|undefined}|{path: string}|{}} location Where the
 *   boilerplate is, as the options of a finding: the lines of the keywords it lists for text, the path of
 *   the first paragraph holding it for XML; nowhere ({}) when it isn't there
 */

/**
 * @typedef {Object} Bcp14ReferenceAnswer
 * @property {string} id Document of BCP 14 referenced: RFC2119, RFC8174 or BCP14
 * @property {string} certainty How certain the answer is (CERTAINTY): declared for XML (entities,
 *   includes, <reference> anchors, <seriesInfo>, <xref> targets), inferred for text (labels in lines)
 * @property {boolean} cited Whether it is cited by its label: "[BCP14]" in text, an <xref> in XML
 * @property {{lines: Array<{line: number, pos: number}>|undefined}|{path: string}|{}} location Where it
 *   is, as the options of a finding: the lines of its label for text; for XML, the path of the first
 *   <xref> citing it, or else of the first element declaring it (<reference>, <referencegroup>,
 *   xi:include), nowhere ({}) when only an entity declares it
 */

/**
 * A keyword matched in XML prose, with each run of whitespace between its words as one space, so that
 * "MUST\n      NOT" reads "MUST NOT"
 *
 * @param {string} keyword Keyword as matched
 * @returns {string} Keyword with single spaces
 */
export function normalizeKeyword (keyword) {
  return keyword.replace(/\s+/g, ' ')
}

/**
 * Call a function on each string value of a parsed XML element, in document order, the same way as
 * traverseAllValues() does but synchronously, so that an index can be computed on first use
 *
 * @param {*} obj Element, or value
 * @param {function(string, string, string[]): void} func Called with the value, the key owning it and
 *   its path
 * @param {string[]} [path] Path of obj
 * @param {string} [key] Tag owning obj, when obj is a member of an array
 */
function forEachValue (obj, func, path = [], key = null) {
  if (typeof obj === 'string') {
    func(obj, key, path)
    return
  }
  for (const [k, value] of Object.entries(obj)) {
    if (typeof value === 'string') {
      func(value, k, [...path, k])
    } else if (Array.isArray(value)) {
      value.forEach((entry, idx) => {
        forEachValue(entry, func, [...path, `${k}[${idx}]`], k)
      })
    } else if (isPlainObject(value)) {
      forEachValue(value, func, [...path, k])
    }
  }
}

/**
 * Path segments of an XML path, without their array indices ("bcp14[0]" is "bcp14")
 *
 * @param {string[]} path Path
 * @returns {string[]} Tag names
 */
function tagNames (path) {
  return path.map(seg => seg.replace(/\[\d+\]$/, ''))
}

/**
 * First locations (at most MAX_LOCATIONS) of answers about a text document, in document order
 *
 * @param {Array<{line: number, pos: number}>} locations Locations
 * @returns {Array<{line: number, pos: number}>|undefined} First locations, or undefined when there are none
 */
function firstLocations (locations) {
  const sorted = [...locations].sort((a, b) => a.line - b.line || a.pos - b.pos)
  return sorted.length ? sorted.slice(0, MAX_LOCATIONS) : undefined
}

/**
 * Whether a value of an XML document outside cited references is prose that BCP 14 keywords are read in:
 * a value of BCP14_PROSE_TAGS or of <bcp14>, or the text of a verbatim element (BCP14_VERBATIM_TAGS)
 * holding a BCP 14 boilerplate of its own
 *
 * Code and diagrams aren't prose, so their keywords, as in ABNF, ASN.1 ("OPTIONAL") or examples, aren't
 * requirements. A YANG module repeating the boilerplate in its description uses its keywords as
 * requirements: RFC 9907 (Section 3.6) has them apply to the description statements of a normative module
 * as in any normative section. So the keywords of a verbatim element holding a boilerplate are read, those
 * around its boilerplate as used ones. The text of a verbatim element is read the same way whether the
 * parser gives it as the element's value or, when the element has attributes or children, as its #text.
 * The values of its children, such as the <text> of an SVG drawing, aren't read.
 *
 * @param {string} val Value
 * @param {string} key Tag owning it
 * @param {string[]} path Path of the value
 * @returns {boolean} Whether it is
 */
export function isXmlBcp14Prose (val, key, path) {
  const tags = tagNames(path)
  const verbatimIdx = tags.findIndex(tag => BCP14_VERBATIM_TAGS.includes(tag))
  if (verbatimIdx < 0) {
    return BCP14_PROSE_TAGS.includes(key) || tags.includes('bcp14')
  }
  // The element's text: its value, or its #text
  const isOwnText = verbatimIdx === tags.length - 1 || (verbatimIdx === tags.length - 2 && key === '#text')
  // (search(), unlike test(), ignores the lastIndex of the global pattern)
  return isOwnText && val.replaceAll('\n', ' ').search(REQ_LEVEL_BOILERPLATE_RE) >= 0
}

/**
 * Read the prose of an XML document that BCP 14 keywords can be in (see isXmlBcp14Prose()), outside cited
 * references, with where each value is and whether it holds a boilerplate, read in one pass with the
 * values reading "NOT RECOMMENDED"
 *
 * @param {Object} doc Parsed XML document
 * @returns {{prose: Array<{text: string, path: string[], key: string, inBcp14Tag: boolean, boilerplate: string[]|null}>, notRecommended: string[][]}}
 *   Prose values, in document order (text with its newlines as spaces, key the tag owning it,
 *   boilerplate the boilerplate matches), and the paths of the values reading "NOT RECOMMENDED"
 */
function readXmlProse (doc) {
  return getIndex(doc, 'bcp14Prose', () => {
    const prose = []
    const notRecommended = []
    forEachValue(doc.data, (val, k, p) => {
      // Text of cited references isn't written by the author
      if (isInCitedReference(p)) {
        return
      }
      if (val.replace(/\s+/g, ' ').trim() === 'NOT RECOMMENDED') {
        notRecommended.push(p)
      }
      if (isXmlBcp14Prose(val, k, p)) {
        const text = val.replaceAll('\n', ' ')
        const inBcp14Tag = tagNames(p).includes('bcp14')
        prose.push({ text, path: p, key: k, inBcp14Tag, boilerplate: text.match(REQ_LEVEL_BOILERPLATE_RE) })
      }
    })
    return { prose, notRecommended }
  })
}

/**
 * Read the BCP 14 boilerplates of an XML document: the paragraphs holding one, and whether each lists
 * NOT RECOMMENDED
 *
 * A paragraph is the element owning a text holding a boilerplate, or the value itself for a text-only
 * element. A tagged boilerplate lists its keywords as values of its <bcp14> children.
 *
 * @param {Object} doc Parsed XML document
 * @returns {Map<string, boolean>} Whether each lists NOT RECOMMENDED, by the path of its paragraph
 *   (ending with a ".")
 */
function readXmlBoilerplates (doc) {
  return getIndex(doc, 'bcp14Boilerplates', () => {
    const { prose, notRecommended } = readXmlProse(doc)
    const boilerplates = new Map()
    for (const { path, key, boilerplate } of prose) {
      if (boilerplate) {
        const para = (key === '#text' ? path.slice(0, -1) : path).join('.') + '.'
        boilerplates.set(para, boilerplates.get(para) || NOT_RECOMMENDED_RE.test(boilerplate[0]))
      }
    }
    for (const path of notRecommended) {
      const para = xmlBoilerplateOf(boilerplates, path)
      if (para) {
        boilerplates.set(para, true)
      }
    }
    return boilerplates
  })
}

/**
 * The paragraph holding a BCP 14 boilerplate that a value of an XML document is in
 *
 * @param {Map<string, boolean>} boilerplates Boilerplates, by the path of their paragraph
 * @param {string[]} path Path of the value
 * @returns {string|undefined} Path of the paragraph, if the value is in one
 */
function xmlBoilerplateOf (boilerplates, path) {
  const valuePath = path.join('.') + '.'
  return [...boilerplates.keys()].find(para => valuePath.startsWith(para))
}

/**
 * Whether the paragraph holding a BCP 14 boilerplate in an XML document is a verbatim element
 * (BCP14_VERBATIM_TAGS), as a YANG module repeating the boilerplate in its description is
 *
 * @param {string} para Path of the paragraph, ending with a "." (see readXmlBoilerplates())
 * @returns {boolean} Whether it is
 */
function isVerbatimParagraph (para) {
  const tags = tagNames(para.slice(0, -1).split('.'))
  return BCP14_VERBATIM_TAGS.includes(tags[tags.length - 1])
}

/**
 * Read the BCP 14 keywords of a text document from those its parser found on each line
 * (doc.data.extractedElements.keywords2119) and where it found them
 *
 * The parser finds the boilerplate's keywords among the others, so keywords are used besides the
 * boilerplate's when it found more than the boilerplate lists.
 *
 * @param {Object} doc Parsed text document
 * @returns {KeywordsAnswer} The keywords
 */
function readTextKeywords (doc) {
  const { keywords2119 } = doc.data.extractedElements
  const { listed } = readTextBoilerplateMatch(doc)
  // How many times each keyword was located so far, to take its next location
  const seen = new Map()
  const keywords = keywords2119.map(({ keyword }) => {
    const idx = seen.get(keyword) ?? 0
    seen.set(keyword, idx + 1)
    const location = getLocations(doc, 'keywords2119', keyword)[idx]
    return { keyword, certainty: CERTAINTY.INFERRED, inBoilerplate: false, location: { lines: location ? [location] : undefined } }
  })
  return { used: keywords2119.length > listed.length, keywords }
}

/**
 * Read the BCP 14 keywords of an XML document from its prose
 *
 * In a text holding a boilerplate, the keywords outside the boilerplate are used, as in a YANG module
 * whose description repeats it. Elsewhere, a keyword in a paragraph holding a boilerplate is one the
 * boilerplate lists.
 *
 * @param {Object} doc Parsed XML document
 * @returns {KeywordsAnswer} The keywords
 */
function readXmlKeywords (doc) {
  const boilerplates = readXmlBoilerplates(doc)
  const keywords = []
  for (const { text, path, inBcp14Tag, boilerplate } of readXmlProse(doc).prose) {
    const answer = {
      certainty: inBcp14Tag ? CERTAINTY.DECLARED : CERTAINTY.INFERRED,
      inBoilerplate: !boilerplate && Boolean(xmlBoilerplateOf(boilerplates, path)),
      location: { path: path.join('.') }
    }
    const used = boilerplate ? text.replace(REQ_LEVEL_BOILERPLATE_RE, ' ') : text
    for (const match of used.matchAll(REQ_LEVEL_KEYWORDS_RE)) {
      keywords.push({ keyword: normalizeKeyword(match[0]), ...answer })
    }
  }
  return { used: keywords.some(kw => !kw.inBoilerplate), keywords }
}

/**
 * Get the BCP 14 keywords of a document, and whether it uses any besides those its boilerplate lists,
 * read once per document
 *
 * @example
 * getKeywords(xmlDoc) // { used: true, keywords: [{ keyword: 'MUST', certainty: 'declared', inBoilerplate: false, location: { path: 'rfc.middle.section[0].t[2].bcp14' } }] }
 * getKeywords(txtDoc) // { used: true, keywords: [{ keyword: 'MUST', certainty: 'inferred', inBoilerplate: false, location: { lines: [{ line: 120, pos: 9 }] } }] }
 *
 * @param {Object} doc Parsed document, text or XML
 * @returns {KeywordsAnswer} The keywords
 */
export function getKeywords (doc) {
  if (doc.type === 'txt') {
    return getIndex(doc, 'keywords', readTextKeywords)
  }
  return getIndex(doc, 'keywords', readXmlKeywords)
}

/**
 * Where an offset of a text document is
 *
 * @param {string} body Text of the document
 * @param {number} offset Offset
 * @returns {{line: number, pos: number}} Its line and column, 1-based
 */
function textLocation (body, offset) {
  const lineStart = body.lastIndexOf('\n', offset - 1) + 1
  return { line: body.slice(0, lineStart).split('\n').length, pos: offset - lineStart + 1 }
}

/**
 * What a citation in the BCP 14 boilerplate of a text document cites (see TEXT_BCP14_CITATION): a
 * numbered label cites what its entry of the references section does, when that is RFC 2119 or RFC 8174
 *
 * @param {Object} doc Parsed text document
 * @param {string} citation Citation ("BCP 14", "[RFC2119]", "[1]")
 * @returns {string|undefined} One of BCP14_REF_IDS, if it cites one
 */
function textCitationId (doc, citation) {
  if (!/^\[\d+\]$/.test(citation)) {
    return citation.replace(/[\s[\]]/g, '')
  }
  const entry = (doc.data.extractedElements.referenceEntries ?? []).find(({ value }) => value === citation)
  if (entry?.rfcs.length !== 1) {
    return
  }
  const id = `RFC${entry.rfcs[0]}`
  return ['RFC2119', 'RFC8174'].includes(id) ? id : undefined
}

/**
 * Whether a match of TEXT_BOILERPLATE_RE cites what its wording needs: RFC 2119's wording cites RFC 2119
 * (and BCP 14, possibly) and ends its sentence there; RFC 8174's lists NOT RECOMMENDED, cites BCP 14,
 * RFC 2119 and RFC 8174, and has its clause
 *
 * @param {Object} doc Parsed text document
 * @param {Array<string>} match Match
 * @returns {boolean} Whether it does
 */
function isTextBoilerplateCited (doc, match) {
  const [, notRecommended, citations, clause] = match
  const ids = citations.match(TEXT_BCP14_CITATION_RE).map(citation => textCitationId(doc, citation))
  if (ids.includes(undefined)) {
    return false
  }
  if (clause) {
    return Boolean(notRecommended) && BCP14_REF_IDS.every(id => ids.includes(id))
  }
  return ids.includes('RFC2119') && !ids.includes('RFC8174')
}

/**
 * Read the BCP 14 boilerplate of a text document, read once per document: the one its parser matched
 * (doc.data.boilerplate), with the keywords it found in it (doc.data.extractedElements.boilerplate2119Keywords),
 * or else the first one worded as TEXT_BOILERPLATE_RE reads it, citing what its wording needs (see
 * isTextBoilerplateCited())
 *
 * @param {Object} doc Parsed text document
 * @returns {{present: boolean, listed: string[], locations: Array<{line: number, pos: number}>}} Whether
 *   there is one, the keywords it lists (each once) and where they are
 */
function readTextBoilerplateMatch (doc) {
  return getIndex(doc, 'bcp14TextBoilerplate', () => {
    const { rfc2119, rfc8174, bcp14 } = doc.data.boilerplate
    const parsed = doc.data.extractedElements.boilerplate2119Keywords
    if (rfc2119 || rfc8174 || bcp14) {
      const locations = parsed.flatMap(keyword => getLocations(doc, 'boilerplate2119Keywords', keyword))
      return { present: true, listed: parsed, locations }
    }
    const body = doc.body ?? ''
    for (const match of body.matchAll(TEXT_BOILERPLATE_RE)) {
      if (!isTextBoilerplateCited(doc, match)) {
        continue
      }
      const listed = []
      const locations = []
      for (const keywordMatch of match[0].matchAll(TEXT_LISTED_KEYWORDS_RE)) {
        const keyword = keywordMatch[0].replace(/\s+/g, ' ')
        if (!listed.includes(keyword)) {
          listed.push(keyword)
        }
        locations.push(textLocation(body, match.index + keywordMatch.index))
      }
      return { present: true, listed, locations }
    }
    return { present: false, listed: parsed, locations: [] }
  })
}

/**
 * Whether a paragraph of a text document starting as a BCP 14 boilerplate does ("The key words") has
 * RFC 8174's clause "when, and only when, they appear in all capitals"
 *
 * @param {Object} doc Parsed text document
 * @returns {boolean} Whether one has
 */
function hasTextCapitalsClause (doc) {
  return (doc.body ?? '').split(/\n[ \t]*\n/).some((paragraph) => {
    const start = paragraph.search(/The\s+key\s+words\s/)
    return start >= 0 && CAPITALS_CLAUSE_RE.test(paragraph.slice(start))
  })
}

/**
 * Read the BCP 14 boilerplate of a text document (see readTextBoilerplateMatch()), and whether a paragraph
 * starting as one has RFC 8174's clause
 *
 * @param {Object} doc Parsed text document
 * @returns {Bcp14BoilerplateAnswer} The boilerplate
 */
function readTextBoilerplate (doc) {
  const { present, listed, locations } = readTextBoilerplateMatch(doc)
  const answer = {
    certainty: CERTAINTY.INFERRED,
    notRecommended: listed.includes('NOT RECOMMENDED'),
    capitalsClause: hasTextCapitalsClause(doc)
  }
  if (!present) {
    return { ...answer, present: false, location: {} }
  }
  return { ...answer, present: true, location: { lines: firstLocations(locations) } }
}

/**
 * Read the BCP 14 boilerplate of an XML document from its prose
 *
 * The document's boilerplate is looked for outside code. RFC 7322 expects it in the document's text, so a
 * boilerplate inside a verbatim element, as in the description of a YANG module, doesn't stand in for it:
 * it only has the keywords of that element read (see isXmlBcp14Prose()).
 *
 * @param {Object} doc Parsed XML document
 * @returns {Bcp14BoilerplateAnswer} The boilerplate
 */
function readXmlBoilerplate (doc) {
  const boilerplates = readXmlBoilerplates(doc)
  const paras = [...boilerplates.keys()].filter(para => !isVerbatimParagraph(para))
  const answer = { certainty: CERTAINTY.INFERRED, notRecommended: paras.some(para => boilerplates.get(para)) }
  if (paras.length < 1) {
    return { ...answer, present: false, location: {} }
  }
  return { ...answer, present: true, location: { path: paras[0].slice(0, -1) } }
}

/**
 * Get the BCP 14 boilerplate of a document, whether it is there and lists NOT RECOMMENDED, and where,
 * read once per document
 *
 * @param {Object} doc Parsed document, text or XML
 * @returns {Bcp14BoilerplateAnswer} The boilerplate
 */
export function getBcp14Boilerplate (doc) {
  if (doc.type === 'txt') {
    return getIndex(doc, 'bcp14Boilerplate', readTextBoilerplate)
  }
  return getIndex(doc, 'bcp14Boilerplate', readXmlBoilerplate)
}

/**
 * Where a label ("[RFC2119]") is cited in a text document, in the text and in the references section
 *
 * @param {Object} doc Parsed text document
 * @param {string} label Label, in uppercase
 * @returns {Array<{line: number, pos: number}>|undefined} First locations, or undefined when there are none
 */
function textCitationLocations (doc, label) {
  const locations = ['bracketedRfcNonReferences', 'bracketedRfcReferences'].flatMap((kind) => {
    const values = Object.keys(doc.data.extractedElements?.locations?.[kind] ?? {})
    return values.filter(value => value.toUpperCase() === label).flatMap(value => getLocations(doc, kind, value))
  })
  return firstLocations(locations)
}

/**
 * Where "[BCP14]" is in a text document: on the lines the parser reads it from (lines with a form feed
 * are page breaks, which it skips)
 *
 * @param {Object} doc Parsed text document
 * @returns {Array<{line: number, pos: number}>|undefined} First locations, or undefined when there are none
 */
function textBcp14LabelLocations (doc) {
  const locations = []
  for (const [idx, line] of (doc.body ?? '').split('\n').entries()) {
    if (line.includes('\f')) {
      continue
    }
    for (const match of line.matchAll(/\[BCP14\]/gi)) {
      locations.push({ line: idx + 1, pos: match.index + 1 })
    }
  }
  return locations.length ? locations.slice(0, MAX_LOCATIONS) : undefined
}

/**
 * Read the references of a text document to BCP 14, from the labels its parser found in lines
 * (doc.data.references): each is cited by its label
 *
 * @param {Object} doc Parsed text document
 * @returns {Bcp14ReferenceAnswer[]} References, in the order of BCP14_REF_IDS
 */
function readTextBcp14References (doc) {
  const { rfc2119, rfc8174, bcp14 } = doc.data.references
  const answers = []
  if (rfc2119) {
    answers.push({ id: 'RFC2119', lines: textCitationLocations(doc, '[RFC2119]') })
  }
  if (rfc8174) {
    answers.push({ id: 'RFC8174', lines: textCitationLocations(doc, '[RFC8174]') })
  }
  if (bcp14) {
    answers.push({ id: 'BCP14', lines: textBcp14LabelLocations(doc) })
  }
  return answers.map(({ id, lines }) => {
    return { id, certainty: CERTAINTY.INFERRED, cited: true, location: { lines } }
  })
}

/**
 * Normalize a reference identifier (anchor / xref target, e.g. "RFC2119" or "bcp-14") or a bibxml
 * filename (e.g. "reference.BCP.0014.xml") to one of BCP14_REF_IDS
 *
 * @param {string} str Identifier, filename or URL
 * @returns {string|undefined} Normalized identifier, if it refers to BCP 14
 */
function getBcp14RefId (str) {
  if (typeof str !== 'string') {
    return
  }
  const match = str.match(/reference\.(RFC|BCP)\.0*(\d+)\.xml$/i) || str.match(/^(RFC|BCP)[\s_-]?0*(\d+)$/i)
  if (match) {
    const id = `${match[1].toUpperCase()}${match[2]}`
    return BCP14_REF_IDS.includes(id) ? id : undefined
  }
}

/**
 * Elements of an XML element with one of the given tags, at any depth, that have attributes, with their
 * paths
 *
 * Each element of an array gets its index in its path, so that the path points to that element.
 *
 * @param {Object} obj Element
 * @param {string[]} tags Tags
 * @param {string[]} path Path of obj
 * @returns {Array<{el: Object, tag: string, path: string}>} Elements, their tags and their paths, in
 *   document order
 */
function elementsOf (obj, tags, path) {
  const matches = findAllDescendantsWith(obj, (v, k) => tags.includes(k), path)
  return matches.flatMap(({ key, value, path: matchPath }) => {
    if (!Array.isArray(value)) {
      return [{ el: value, tag: key, path: matchPath.join('.') }]
    }
    const parentPath = matchPath.slice(0, -1)
    return value.map((el, idx) => {
      return { el, tag: key, path: [...parentPath, `${key}[${idx}]`].join('.') }
    })
  }).filter(({ el }) => el?._attr)
}

/**
 * Keep the first value given for a key, when there is a key
 *
 * @param {Map} map Values, by key
 * @param {*} key Key, if any
 * @param {*} value Value
 */
function setFirst (map, key, value) {
  if (key && !map.has(key)) {
    map.set(key, value)
  }
}

/**
 * Read the references of an XML document to BCP 14: by external entities, xi:include, <reference> /
 * <referencegroup> anchors, <seriesInfo> or <xref> targets. Those cited are the targets of an <xref>.
 *
 * Each is located at the first <xref> citing it or, when none does, at the first element declaring it.
 *
 * @param {Object} doc Parsed XML document
 * @returns {Bcp14ReferenceAnswer[]} References, in the order of BCP14_REF_IDS
 */
function readXmlBcp14References (doc) {
  const ids = []
  // Path of the first element declaring each, and of the first <xref> citing each
  const declaredAt = new Map()
  const citedAt = new Map()
  for (const entity of doc.externalEntities ?? []) {
    ids.push(getBcp14RefId(entity.name), getBcp14RefId(entity.url))
  }
  for (const { el, tag, path } of elementsOf(doc.data, ['xref', 'xi:include'], [])) {
    const target = getBcp14RefId(el._attr.target)
    const href = getBcp14RefId(el._attr.href)
    ids.push(target, href)
    setFirst(declaredAt, href, path)
    if (tag === 'xref') {
      setFirst(citedAt, target, path)
    }
  }
  for (const { el, path } of elementsOf(doc.data?.rfc?.back, ['reference', 'referencegroup'], ['rfc', 'back'])) {
    const refIds = [getBcp14RefId(el._attr.anchor)]
    for (const si of [el.seriesInfo].flat()) {
      if (si?._attr?.name && si._attr.value) {
        refIds.push(getBcp14RefId(`${si._attr.name}${si._attr.value}`))
      }
    }
    ids.push(...refIds)
    for (const id of refIds) {
      setFirst(declaredAt, id, path)
    }
  }
  return BCP14_REF_IDS.filter(id => ids.includes(id)).map((id) => {
    const path = citedAt.get(id) ?? declaredAt.get(id)
    return { id, certainty: CERTAINTY.DECLARED, cited: citedAt.has(id), location: path ? { path } : {} }
  })
}

/**
 * Get the references of a document to the documents making up BCP 14 (RFC 2119, RFC 8174, BCP 14),
 * read once per document
 *
 * @param {Object} doc Parsed document, text or XML
 * @returns {Bcp14ReferenceAnswer[]} References, one for each document referenced, in the order of
 *   BCP14_REF_IDS
 */
export function getBcp14References (doc) {
  if (doc.type === 'txt') {
    return getIndex(doc, 'bcp14References', readTextBcp14References)
  }
  return getIndex(doc, 'bcp14References', readXmlBcp14References)
}
