import { get, last } from 'lodash-es'
import { MODES } from '../config/modes.mjs'
import { ValidationError, ValidationWarning } from './error.mjs'
import { getDocInfo } from '../remote/lookups.mjs'

/**
 * Display names of the Datatracker stream slugs
 */
export const STREAM_NAMES = {
  ietf: 'IETF',
  iab: 'IAB',
  irtf: 'IRTF',
  ise: 'Independent Submission',
  editorial: 'Editorial',
  legacy: 'Legacy'
}

/**
 * Value xml2rfc uses when the <rfc> element has no submissionType attribute
 */
export const DEFAULT_SUBMISSION_TYPE = 'IETF'

const SUBMISSION_TYPE_TO_STREAM = {
  ietf: 'ietf',
  iab: 'iab',
  irtf: 'irtf',
  independent: 'ise',
  editorial: 'editorial'
}

/**
 * Value of a table for a name taken from the document, so never one of Object's own properties
 * (submissionType="constructor" is not a stream)
 *
 * @param {Object} table Table of values by name
 * @param {string} name Name
 * @returns {*} Value, or undefined if the table has no entry of that name
 */
function lookUp (table, name) {
  if (typeof name === 'string' && Object.hasOwn(table, name)) {
    return table[name]
  }
  return undefined
}

// First lines of an RFC header naming its stream (RFC 7841 section 3.1, RFC 9280
// section 3.2.3), with or without the abbreviation
const HEADER_SOURCE_TO_STREAM = {
  'internet engineering task force (ietf)': 'ietf',
  'internet engineering task force': 'ietf',
  'internet architecture board (iab)': 'iab',
  'internet architecture board': 'iab',
  'internet research task force (irtf)': 'irtf',
  'internet research task force': 'irtf',
  'independent submission': 'ise',
  'editorial stream': 'editorial'
}

/**
 * Convert an rfcxml submissionType value (IETF, IAB, IRTF, independent, editorial)
 * to the matching Datatracker stream slug (ietf, iab, irtf, ise, editorial).
 *
 * @param {string} submissionType rfcxml submissionType value (case-insensitive)
 * @returns {string|null} Datatracker stream slug, or null if the value is not a valid submissionType
 */
export function submissionTypeToStream (submissionType) {
  const name = submissionType?.toLowerCase()
  return lookUp(SUBMISSION_TYPE_TO_STREAM, name) ?? null
}

/**
 * Get the stream named by the first line of a text RFC header
 * (e.g. "Internet Engineering Task Force (IETF)" -> "ietf")
 *
 * @param {string} source First line of the header (left column)
 * @returns {string|null} Datatracker stream slug, or null if the line doesn't name a stream
 *   (e.g. "Network Working Group" in RFCs published before RFC 5741)
 */
export function streamFromHeaderSource (source) {
  const name = source?.trim().replace(/\s+/g, ' ').toLowerCase()
  return lookUp(HEADER_SOURCE_TO_STREAM, name) ?? null
}

/**
 * Get a human-readable name for a Datatracker stream slug
 *
 * @param {string} stream Datatracker stream slug
 * @returns {string} Display name (the slug itself if unknown)
 */
export function streamDisplayName (stream) {
  return lookUp(STREAM_NAMES, stream) ?? stream
}

/**
 * Get the stream implied by a draft name prefix (draft-iab-..., draft-irtf-...)
 *
 * draft-ietf-... only implies the IETF stream when asked for: an XML draft
 * named draft-ietf-... can legitimately declare another stream, but a text
 * draft has no other way to declare one.
 *
 * @param {string} name Draft name (e.g. draft-iab-foo-bar-01)
 * @param {Object} [opts] Additional options
 * @param {boolean} [opts.ietf=false] Whether draft-ietf-... implies the IETF stream
 * @returns {string|null} 'iab', 'irtf' (or 'ietf'), or null if the name doesn't imply a stream
 */
export function streamFromDraftName (name, { ietf = false } = {}) {
  const prefix = name?.toLowerCase().match(/^draft-([a-z0-9]+)-/)?.[1]
  return ['iab', 'irtf', ...(ietf ? ['ietf'] : [])].includes(prefix) ? prefix : null
}

/**
 * Extract the stream slug from a Datatracker stream value
 * (e.g. "/api/v1/name/streamname/ietf/" -> "ietf")
 *
 * @param {string} value Datatracker stream URI or slug
 * @returns {string|null} Stream slug, or null if there is no stream
 */
export function parseDatatrackerStream (value) {
  if (!value || typeof value !== 'string') {
    return null
  }
  return last(value.split('/').filter(p => p))?.toLowerCase() ?? null
}

/**
 * Fetch the current stream of a document from Datatracker
 *
 * @param {string} docName Document name (version suffix is ignored)
 * @param {Object} [opts] Options
 * @param {Object} [opts.doc] Document being checked, to record a failed lookup for it
 *   (see getLookupFailures)
 * @param {string} [opts.check] Name of the check making the lookup, for that record
 * @param {boolean} [opts.cited=false] Whether the document is one the document being checked
 *   names (e.g. an RFC it obsoletes), rather than itself: see getDocInfo
 * @returns {Promise<Object|null|undefined>} null if Datatracker doesn't know the document,
 *   undefined if the lookup failed or wasn't made, otherwise { stream } where stream is the slug
 *   or null if the document has no stream yet
 */
export async function fetchDatatrackerStream (docName, { doc, check, cited = false } = {}) {
  const docInfo = await getDocInfo(doc, docName, check, { cited })
  if (docInfo === undefined) {
    return undefined
  }
  if (!docInfo) {
    return null
  }
  return { stream: parseDatatrackerStream(docInfo.stream) }
}

/**
 * Compare a declared stream with the stream Datatracker has for the document
 *
 * How serious a disagreement is depends on the mode:
 *
 * | Datatracker stream | Code                        | normal | forgive-checklist | submission |
 * |--------------------|-----------------------------|--------|-------------------|------------|
 * | none yet           | DATATRACKER_STREAM_NOT_SET  | Error  | Warning           | -          |
 * | different          | SUBMISSION_TYPE_UNEXPECTED  | Error  | Warning           | Error      |
 *
 * Nothing is reported when Datatracker doesn't know the document (or can't be reached).
 * A submission isn't told that Datatracker has no stream for it yet: that is the
 * normal state of any draft no stream has adopted.
 *
 * @param {string} docName Document name to look up (draft name or rfcNNNN)
 * @param {string} declaredStream Datatracker stream slug the document declares
 * @param {Object} opts Options
 * @param {string} opts.declared Start of the message, saying where the stream is declared
 * @param {string} [opts.docType='draft'] What the document is called in the message (draft, RFC)
 * @param {number} [opts.mode=0] Validation mode to use
 * @param {Object} [opts.findingOpts] Options of the findings (ref, path, lines)
 * @param {Object} [opts.doc] Document being checked, to record a failed lookup for it
 * @param {string} [opts.check] Name of the check, for that record
 * @returns {Promise<Array>} DATATRACKER_STREAM_NOT_SET or SUBMISSION_TYPE_UNEXPECTED finding, or empty if Datatracker agrees
 */
export async function checkDatatrackerStream (docName, declaredStream, { declared, docType = 'draft', mode = MODES.NORMAL, findingOpts = {}, doc, check }) {
  const existing = await fetchDatatrackerStream(docName, { doc, check })

  // -> Existing version on Datatracker has no stream yet
  if (existing && !existing.stream) {
    if (mode === MODES.SUBMISSION) {
      return []
    }
    const message = `${declared}, but Datatracker has no stream for this ${docType} yet.`
    if (mode === MODES.FORGIVE_CHECKLIST) {
      return [new ValidationWarning('DATATRACKER_STREAM_NOT_SET', message, findingOpts)]
    }
    return [new ValidationError('DATATRACKER_STREAM_NOT_SET', message, findingOpts)]
  // -> Existing stream doesn't match the declared stream
  } else if (existing && existing.stream !== declaredStream) {
    const message = `${declared}, but Datatracker has this ${docType} in the ${streamDisplayName(existing.stream)} stream.`
    if (mode === MODES.FORGIVE_CHECKLIST) {
      return [new ValidationWarning('SUBMISSION_TYPE_UNEXPECTED', message, findingOpts)]
    }
    return [new ValidationError('SUBMISSION_TYPE_UNEXPECTED', message, findingOpts)]
  }

  return []
}

/**
 * Get the stream of the document being checked, as far as it can be told
 *
 * A declared or defaulted IETF stream says nothing on its own: xml2rfc
 * defaults submissionType to IETF and a text Internet-Draft has no way to
 * declare a stream, so most individual drafts would otherwise all look like
 * IETF documents. The stream is taken from, in order:
 *
 * | Document     | 1st                                   | 2nd                           | 3rd                         |
 * |--------------|---------------------------------------|-------------------------------|-----------------------------|
 * | XML draft    | submissionType other than IETF        | Datatracker stream (by name)  | draft-ietf/iab/irtf- prefix |
 * | text draft   | -                                     | Datatracker stream (by name)  | draft-ietf/iab/irtf- prefix |
 * | XML RFC      | submissionType (only when present)    | Datatracker stream (rfcNNNN)  | -                           |
 * | text RFC     | first line of the header              | Datatracker stream (rfcNNNN)  | -                           |
 *
 * Datatracker is only asked when online, and only counts when it knows the
 * document and has a stream for it.
 *
 * @param {Object} doc Parsed document (txt or xml)
 * @param {Object} [opts] Additional options
 * @param {boolean} [opts.offline=false] Don't ask Datatracker
 * @param {string} [opts.check] Name of the check asking, recorded if the lookup fails
 * @returns {Promise<string|null>} Datatracker stream slug, or null if the stream can't be told
 */
export async function getDocumentStream (doc, { offline = false, check } = {}) {
  const fromDatatracker = async (name) => {
    if (offline || !name) {
      return null
    }
    return (await fetchDatatrackerStream(name, { doc, check }))?.stream ?? null
  }

  if (doc.type === 'xml') {
    const attrs = get(doc, 'data.rfc._attr', {})
    const declaredStream = submissionTypeToStream(attrs.submissionType)
    if (doc.docKind === 'rfc') {
      const rfcNumber = String(attrs.number ?? '').trim()
      return declaredStream ?? (/^[0-9]+$/.test(rfcNumber) ? await fromDatatracker(`rfc${Number(rfcNumber)}`) : null)
    }
    if (declaredStream && declaredStream !== 'ietf') {
      return declaredStream
    }
    return await fromDatatracker(attrs.docName) ?? streamFromDraftName(attrs.docName, { ietf: true })
  }

  if (doc.docKind === 'rfc') {
    const rfcNumber = String(doc.data.header?.rfcNumber ?? '').trim()
    return streamFromHeaderSource(doc.data.header?.source) ??
      (/^[0-9]+$/.test(rfcNumber) ? await fromDatatracker(`rfc${Number(rfcNumber)}`) : null)
  }
  const name = doc.data.slug
  return await fromDatatracker(name) ?? streamFromDraftName(name, { ietf: true })
}
