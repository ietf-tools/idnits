import { ValidationError } from '../helpers/error.mjs'
import { DateTime } from 'luxon'
import { FQDN_RE } from '../modules/fqdn.mjs'
import { IPV4_LOOSE_RE, IPV6_LOOSE_RE } from '../modules/ip.mjs'
import { rfcStatusHierarchy } from '../config/rfc-status-hierarchy.mjs'
import { INFORMATIVE_REFERENCES_HEADING_RE, NORMATIVE_REFERENCES_HEADING_RE, REFERENCES_SECTION_HEADING_RE } from '../helpers/references.mjs'

// Regex patterns
const LINE_VALUES_EXTRACT_RE = /^(?<left>.*)\s{2,}(?<right>.*)$/
const AUTHOR_NAME_RE = /^[a-z]\.\s[a-z]+$/i
const SECTION_PATTERN = /^\d+\.\s+.+$/
const SUBSECTION_PATTERN = /^\d+\.\d+\.\s+(.+)$/i
// Each run of dots, spaces and digits is tried from its first character only (the lookbehinds), so a long
// line of dots is read once rather than once from every dot; the matches are the same
const TOC_PATTERN = /(?<!\.)\.+\s*\d+$/
// Dot leaders and page number ending a paginated table of contents entry ("1.  Introduction . . . .   3", "1. Introduction.....2")
const TOC_PAGE_NUMBER_RE = /(?<![\s.])(?:\s*\.)+\s*\d+$|(?<!\s)\s{2,}\d+$/
const RFC_REFERENCE_RE = /\bRFC\s?(\d+)\b|\[RFC(\d+)\]/gi
// A citation label ("[STWO]")
const DRAFT_REFERENCE_RE_IN_TEXT = /\[(?!(?:RFC\d+|draft-[A-Za-z0-9-]+|I-D\.[A-Za-z0-9-]+))[A-Za-z0-9.-]+\]/gi
// A label of a draft cited in the text ("[I-D.ietf-foo-bar]", "[draft-foo-bar-03]"), spaces allowed ("[I-D. foo-bar]")
const DRAFT_LABEL_RE_IN_TEXT = /\[\s*(?:I-D\.|draft-)\s*[A-Za-z0-9._-]+\s*\]/gi
// A label the references section declares as such: one DRAFT_REFERENCE_RE_IN_TEXT finds in the text
const DECLARED_LABEL_RE = new RegExp(`^${DRAFT_REFERENCE_RE_IN_TEXT.source}$`, 'i')
// What may come before a label that stands on its own: nothing, a space, or another label ("[A][B]")
const STANDALONE_LABEL_PREFIX_RE = /^$|[\s\]]$/
// A YANG tree diagram list node, whose keys are in brackets ("|  +--rw interface* [name]"), also when
// the line is wrapped before the node name ("segment-list* [name]") or before its keys ("|  |    [attr-type]")
const YANG_TREE_LIST_LINE_RE = /^(?:\|\s*)*(?:[+xo]--+(?:rw|ro|-?[wxn]|u|mp)?\s+)?[\w:.-]+\*\s+\[/
const YANG_TREE_KEYS_LINE_RE = /^(?:\|\s+)+\[[^\]]+\]$/
// An ASN.1 tag: before an IMPLICIT or EXPLICIT tagging ("[1] IMPLICIT AttributeCertificateV1"), or between
// a component name and its type ("seed [0] OCTET STRING", "tsa [0] GeneralName OPTIONAL,", "mustExclude [2] {")
const ASN1_TAGGING_AFTER_RE = /^\s+(?:IMPLICIT|EXPLICIT)\b/
const ASN1_COMPONENT_BEFORE_RE = /(?:^|[\s{,:])[a-z][\w-]*\s+$/
const ASN1_TYPE_AFTER_RE = /^\s+(?:(?:SEQUENCE|SET|CHOICE|INTEGER|OCTET|BIT|BOOLEAN|ENUMERATED|OBJECT|NULL|ANY)\b|[A-Za-z][\w-]*(?:\s*[,{(]|\s+(?:OPTIONAL|DEFAULT)\b)|[{(])/
// Ellipsis ("[...]")
const ELLIPSIS_LABEL_RE = /^\[\.+\]$/
// Command-line syntax or a range, never a reference label: an option ("[-priv]", "[--no-armor]", "[-00]") or
// text with an ellipsis or range dots ("[text...]", "[0..15]", "[first..last]")
const OPTION_OR_RANGE_LABEL_RE = /^\[-|\.\./
// Character range or class: ranges in order between characters of a kind ("[a-z]", "[0-9A-F]", "[a-z0-9-]"),
// or a letter in both cases ("[Ee]")
const CHARACTER_RANGE_RE = /[a-z]-[a-z]|[A-Z]-[A-Z]|[0-9]-[0-9]/g
const CASE_PAIR_CLASS_RE = /^\[([A-Za-z])([A-Za-z])\]$/
// Placeholder for the RFC number of this or a companion document, which the RFC Editor replaces
// ("[RFCXXXX]", "[RFC-XXXX]", "[RFCYYYY]", "[RFC-to-be]", "[this-RFC]", "[This.I-D]", "[ThisDoc]")
const PLACEHOLDER_REFERENCE_RE = /^\[(?:RFC-?(?:([A-Z])\1{2,}|TBD|to-?be(?:-[A-Za-z-]+)?|this)|this[-.]?(?:RFC|I-?D|doc(?:ument)?|draft|spec)|TBD-this-(?:spec|document|RFC))\]$/i
// A numeric label ("[12]")
const NUMERIC_LABEL_RE = /^\[\d+\]$/
// A label of a BCP or STD ("[BCP14]", "[STD68]")
const BCP_STD_LABEL_RE = /^\[(?:BCP|STD)\d+\]$/
// A label named the way references are ("[TLS]", "[Kent2020]", "[QUIC-RECOVERY]", "[IEEE.754-2019]", "[X690]"):
// from a capital letter, with another letter or three digits after it
const NAME_LIKE_LABEL_RE = /^\[[A-Z](?=[^\]]*[A-Za-z]|[^\]]*\d{3})[A-Za-z0-9.-]+\]$/
// A placeholder for text still to be written ("[TODO]", "[TBD]", "[TBD1]", "[TBA]", "[TBC]")
const TODO_LABEL_RE = /^\[(?:TODO|TB[DAC])/i
// A line of a figure, a table, an example or code rather than of prose: drawn with "|", "+-", "-+", "->", "<-",
// "---", "\/" or "/\", with text in columns (three spaces or more between words), a protocol exchange
// ("S: 27 OK [READ-WRITE] Completed") or a code comment ("// [TODO]", "; see [URI]")
const FIGURE_LINE_RE = /\||\+-|-\+|->|<-|---|\\\/|\/\\|\S {3,}\S|^(?:[SC]:\s|\/\/|;)/
// A line holding nothing but bracketed text ("[LEXER]", "[P1] [P2]")
const LABELS_ONLY_LINE_RE = /^(?:\[[^\]]*\]\s*)+$/
// The label starting an entry of the references section, after any list bullet ("[RFC2119]", "[TLS]", "[3]")
const REFERENCE_ENTRY_LABEL_RE = /^(?:[*+o-]\s+)?(\[[^\s[\]][^[\]]{0,99}\])(?=\s|$)/
// A heading at the margin of the references section: numbered ("9.1.  Normative References"), or the
// unnumbered heading of a references section (an appendix heading is recognised by isAppendixHeading)
const REFERENCE_HEADING_RE = /^(?:\d+(?:\.\d+)*\.?\s+\S|(?:(?:Normative|Informative)\s+)?References$)/i
// What an entry cites, in its text once its quoted titles are taken out: an RFC by number ("RFC 8446",
// "RFC8446", "Request for Comments: 2616", in a DOI "10.17487/RFC8446" or a URL ".../info/rfc8446", but not
// in a name, "draft-ietf-foo-rfc-07" or ".../slides-history-of-rfc-00.pdf"),
// an RFC still to be numbered ("RFC XXXX"), a BCP or STD by number ("BCP 14", "STD 68": in capitals
// only, and not followed by a decimal part, so that "IEEE Std 802.1Q" is no STD; "Best Current Practice 14",
// ".../info/bcp14"), an Internet-Draft by name ("draft-ietf-tls-esni-25") or as such ("Work in Progress,
// Internet-Draft")
const ENTRY_RFC_RE = /(?<![-.])\bRFC[\s-]?0*([1-9]\d{0,4})\b|\bRequest\s+for\s+Comments:?\s+0*([1-9]\d{0,4})\b/gi
const ENTRY_RFC_TO_BE_RE = /\bRFC[\s-]?(?:X{3,}|Y{3,}|TBD|to-?be)\b/i
const ENTRY_BCP_RE = /\bBCP[\s-]?0*(\d{1,4})\b(?!\.\d)|\bBest\s+Current\s+Practice\s+0*(\d{1,4})\b|\/info\/bcp0*(\d{1,4})\b/g
const ENTRY_STD_RE = /\bSTD[\s-]?0*(\d{1,4})\b(?!\.\d)|\bInternet\s+Standard\s+0*(\d{1,4})\b|\/info\/std0*(\d{1,4})\b/g
const ENTRY_DRAFT_RE = /\bdraft-[a-z0-9]+(?:-[a-z0-9]+)+/gi
// A draft's name in an entry's text is a match of ENTRY_DRAFT_RE not going on with characters a name can't hold
// ("draft-odell-8+8-00"): the character after it, if any, isn't one of these
const NAME_GOES_ON_RE = /^[a-z0-9_+-]$/i
// Links in an entry, and the hosts whose links name the documents an entry cites
const ENTRY_URL_RE = /<https?:\/\/[^<>]*>|https?:\/\/[^\s>]*/gi
const IETF_HOST_RE = /^(?:[a-z0-9-]+\.)*(?:ietf|rfc-editor)\.org$/i
const ENTRY_INTERNET_DRAFT_RE = /\bInternet[\s-]?Drafts?\b/i
// Titles in an entry, which may name documents the entry does not cite ("Updates to RFC 5280")
const ENTRY_TITLE_RE = /"[^"]*"|“[^”]*”/g
// The same, in an entry label ("[RFC2119]", "[BCP14]", "[STD 68]", "[I-D.ietf-tls-esni]", "[draft-foo-bar]")
const LABEL_RFC_RE = /^RFC[\s-]?0*(\d{1,5})$/i
const LABEL_BCP_RE = /^BCP[\s-]?0*(\d{1,4})$/i
const LABEL_STD_RE = /^STD[\s-]?0*(\d{1,4})$/i
const LABEL_DRAFT_RE = /^(?:I-D[.-]|draft-)/i
const COPYRIGHT_NOTICE_RE = /^\d+\.\s*Copyright Notice$/i
const STATUS_OF_THIS_MEMO_RE = /^\d+\.\s*Status of This Memo$/i
const ABSTRACT_RE = /^\d+\.\s*Abstract$/i
// Headings that follow the abstract, even when they are indented like its text or it is not indented
const ABSTRACT_END_HEADING_RE = /^(?:\d+\.\s*)?(?:Status of (?:This|the) (?:Memo|Document)|Copyright(?: and License)? Notice|Table of Contents)$/i
const BRACKETED_RFC_REFERENCE_RE = /\[RFC(\d+)\]/
const FIRST_LINE_RE = /^(BM|PK)/
// Internet-Draft indicator in the header, in any of its usual spellings: "Internet-Draft", "Internet Draft", "INTERNET-DRAFT"...
// No word boundary after it: a long organization name can run into it ("Internet-DraftChina Academy of...")
const ID_INDICATOR_RE = /^\s*internet[\s-]draft/i
const SPACING_PATTERN = /[A-Za-z][a-z]\s{2,}[a-z]/
const TABLE_OF_CONTENTS = /^Table of Contents\s*$/i
// Full or abbreviated month names ("September", "Sep", "Sept", "Nov.")
const MONTH_NAMES = 'January|February|March|April|May|June|July|August|September|October|November|December|(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\.?'
// Separates the year from the month or day: "October 2026", "October, 2026", "November , 2026", "March 02,2026"
const YEAR_SEPARATOR = '(?:\\s*,\\s*|\\s+)'
// Expiry dates as written in drafts: "1 February 2027", "October 19, 2026", "January 08, 2027", "October 2026", "September, 2026", "11 Nov 2026"
const EXPIRES_DATE_PATTERN = `(?:(?<day>\\d{1,2})\\s+)?(?<month>${MONTH_NAMES})(?:\\s+(?<dayAfter>\\d{1,2}))?${YEAR_SEPARATOR}(?<year>\\d{4})`
// Header date, in the same forms: "19 April 2026", "April 19, 2026", "April 2026"
const DATE_RE = new RegExp(`^(?:${EXPIRES_DATE_PATTERN})$`, 'i')
const EXPIRES_DATE_RE = new RegExp(`(?:${EXPIRES_DATE_PATTERN})|(?<iso>\\d{4}-\\d{2}-\\d{2})`, 'i')
// Expiry header line: "Expires: October 19, 2026", or without the colon when a date follows ("Expires October 19, 2026")
const EXPIRES_HEADER_RE = new RegExp(`^(?:Expires|Expiration date)(?:\\s*:|\\s+(?=${EXPIRES_DATE_PATTERN}))(?<date>.*)$`, 'i')
const EXPIRES_FOOTER_RE = new RegExp(`Expires:?\\s+(?:${EXPIRES_DATE_PATTERN})\\b`, 'i')
// "[Page N]" ends a page footer; the running header that follows ends with the document date
const PAGE_FOOTER_RE = /\[[Pp]age\s*\d+\]\s*$/
const RUNNING_HEADER_RE = new RegExp(`\\b(?:\\d{1,2}\\s+)?(?:${MONTH_NAMES})(?:\\s+\\d{1,2})?${YEAR_SEPARATOR}\\d{4}\\s*$`)
// Running page header in three columns ("Internet-Draft   Short Title   March 2026"), when one precedes the first-page header
const FIRST_LINE_RUNNING_HEADER_RE = /^internet[\s-]draft\s{2,}\S.*\S\s{2,}\S/i
// Lines of the two-column first-page header that can follow a blank line in it: a right column only,
// a left column starting at the margin with a right column well apart, or a left column holding a header field
const HEADER_RIGHT_COLUMN_ONLY_RE = /^\s{36,}\S/
const HEADER_TWO_COLUMNS_RE = /^ {0,2}\S.*?\S {3,}(?=\S)/
const HEADER_RIGHT_COLUMN_START = 30
const HEADER_FIELD_RE = /^ {0,2}(?:internet[\s-]draft\b|network\s+working\s+group\b|request\s+for\s+comments\b|(?:intended\s+status|expires|expiration\s+date|category|obsoletes|updates|replaces|issn)\s*:)/i
// A link names a draft when the name is a whole path segment or query value: after "/" or "=", and ending the
// segment ("/", ".txt", ".html", ".xml", ".pdf", ".md", "#", "?", ">") or with a revision ("draft-foo-07&...").
// Not a name inside a longer segment ("/auto-draft-185/", "/statement-on-internet-draft-authorship-20210510/")
// or one that goes on with other characters ("/draft-odell-8+8-00")
const LINK_DRAFT_PATTERN = '[/=](draft-[A-Za-z0-9-]*[A-Za-z0-9])(?=[/#?>]|\\.(?:txt|html|xml|pdf|md)(?![A-Za-z0-9])|(?<=-[0-9]{2})(?![A-Za-z0-9-]))'
const LINK_DRAFT_RE = new RegExp(LINK_DRAFT_PATTERN, 'gi')
// On another host, a link names a draft only as the file it ends with: an editor's copy
// ("https://foo.github.io/draft-foo/draft-foo.html"), not a repository, a branch or a tag
// ("https://github.com/foo/draft-foo/tree/main")
const LINK_DRAFT_FILE_RE = /\/(draft-[A-Za-z0-9-]*[A-Za-z0-9])\.(?:html|txt|xml|pdf|md)(?:[#?][^/>]*)?>$/id
// A link in angle brackets naming a draft, tried (sticky) from the first "<http://" or "<https://" of a run of
// characters other than spaces and ">" that ends with a ">": the only start where the pattern can match in that
// run (a later start sees fewer draft names). Searched for anywhere, it would scan on to the end of the run from
// every "<http" and every draft name in it, in time growing with the cube of the run's length
const DRAFT_URL_PATTERN = `<https?://[^>\\s]*?${LINK_DRAFT_PATTERN}[^>\\s]*>`
const LINK_RUN_RE = /(?<![^>\s])[^>\s]+>/g
const LINK_START_RE = /<https?:\/\//i
// A URL a line leaves open, to continue on the next one: in angle brackets not closed ("<https://www.rfc-"),
// or bare and broken after a hyphen, a slash or a folding backslash ("https://json-", "http://")
const OPEN_BRACKETED_URL_RE = /<\s?[a-z][a-z0-9+.-]*:[^<>\s]*$/i
// The bare URL lies within the line's last word, and a scheme is found from its "://" looking back, so
// each character of a long line is read a bounded number of times (a pattern free to start at every
// letter rescans the rest of the line from each one)
const LAST_URL_WORD_RE = /(?<![^\s<>"'])[^\s<>"']*$/
const OPEN_URL_END_RE = /[-/\\]$/
const OPEN_BARE_URL_RE = /:\/\/(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s<>"']*[-/\\]$/i
// xml2rfc breaks a word longer than the room left on a 72-column line mid-word ("iesg@ie" then "tf.org"):
// a line of that length whose last word holds an "@" and ends in a letter or digit may end in a broken address
const SPLIT_LINE_LENGTH = 72
const SPLIT_EMAIL_START_RE = /(?:^|\s)[<("'[]?(?:mailto:)?(?<start>[^\s@<>()"'[\]]+@[a-z0-9.-]*[a-z0-9])$/i
// The address resumes in the same domain label and carries on to at least one more label ("tf.org", not "from")
const SPLIT_EMAIL_REST_RE = /^(?<rest>[a-z0-9][a-z0-9-]*\.[a-z0-9.-]*[a-z])(?:[.,;:!?)>\]"']*)(?=\s|$)/i
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i

// Author regexps
const AUTHORS_OR_EDITORS_ADDRESSES_RE = /^(Authors?|Editors?)[\u2018\u2019\u201B'`"] Addresses$/i
const AUTHOR_INFORMATION_RE = /^[0-9a-z.]*\s*author information$/i
const AUTHOR_CONTACT_INFORMATION_RE = /^[0-9a-z.]*\s*(author|editor)(?:[\u2018\u2019\u201B'`"]s?|s)?\s+contact information$/i
const CONTACT_INFORMATION_RE = /^[0-9a-z.]*\s*contact information$/i
const AUTHOR_EDITORS_RE = /^[0-9a-z.]*\s*(author|editor)s?:?$/i
const AUTHOR_ADDRESS_OPTIONAL_PLURAL_RE = /^(Author|Authors|Editor|Editors)['’`ʼ]s?\s+Address(?:es)?$/i

const AUTHOR_SECTION_RE = new RegExp(
  `(${AUTHORS_OR_EDITORS_ADDRESSES_RE.source}|` +
  `${AUTHOR_INFORMATION_RE.source}|` +
  `${AUTHOR_CONTACT_INFORMATION_RE.source}|` +
  `${CONTACT_INFORMATION_RE.source}|` +
  `${AUTHOR_EDITORS_RE.source}|` +
  `${AUTHOR_ADDRESS_OPTIONAL_PLURAL_RE.source})`,
  'i'
)

// Inline code format: a C-style comment with text in it ("/* text */"), anywhere on the line
// (as after a struct field or a statement), or a line holding only "/*" or "/**" (the opener of
// a block comment). Not a "/*" or "*/" elsewhere (glob paths such as "/usr/*", Markdown
// emphasis), "/*" before a comma, semicolon or quote (media ranges such as "text/*, */*", prose
// quoting "/*" and "*/"), or a line starting with "#" (Markdown headings, ASCII-art shading,
// wrapped "PKCS #15" prose) or "//" (editor's notes, packet diagram edges)
const INLINE_CODE_FORMAT = /\/\*\*?\s*[^\s*/,;'"`].*?\*\/|^\s*\/\*\*?\s*$/

// RFC 8792 Section 7.1.1 / 8.1.1 folding header: the line contains
// "NOTE: '\' line wrapping per RFC 8792" (or "'\\'" for the two-backslash strategy),
// whatever surrounds it (e.g. "# NOTE: ..." in shell-style examples). Same header text as
// RFC8792_FOLDING_HEADER in lib/modules/sections.mjs, which also requires "=" padding around it.
const RFC8792_FOLDING_HEADER = /NOTE: '\\\\?' line wrapping per RFC 8792/

// The running header of a page that pageBreakLineType doesn't recognise, without its date
// ("Internet-Draft          GW Deployment Scenario")
const UNDATED_RUNNING_HEADER_RE = /^(?:Internet[- ]Draft|RFC \d+)(?:\s{2,}\S|$)/i

// Number of a section heading: followed by a full stop ("8."), or without it ("8") or numbered "N.0" ("8.0"), as
// getLooseHeadingLevel reads them
const SECTION_NUMBER = String.raw`\d+(?:\.0|\.)?`

// A numbered heading of the authors' addresses ("9.  Authors' Addresses", "8.0 Authors' Addresses",
// "4 Editor's Address"), written with any possessive mark an unnumbered one may have
const NUMBERED_AUTHOR_ADDRESSES_RE = new RegExp(
  String.raw`^${SECTION_NUMBER}\s+(?:Author|Editor)s?[‘’‛'\`"ʼ]s?\s+Address(?:es)?$`,
  'i'
)
// The heading of the authors section, numbered or not
const AUTHOR_HEADING_RE = new RegExp(`${AUTHOR_SECTION_RE.source}|${NUMBERED_AUTHOR_ADDRESSES_RE.source}`, 'i')

// A topic of a list of topics in a heading's title, one word or two, and what joins it to the next: a comma, "/"
// or "&", or "and" or "or" ("Security and Privacy", "IANA / Registry", "Human Rights, Security")
const TITLE_LIST_TOPIC = String.raw`[A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?`
const TITLE_LIST_JOIN = String.raw`(?:\s*[,/&]\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+)`
// Topics listed before the name of a required section ("Privacy and ", "Operational and "), and after its first
// word ("Security and Privacy Considerations"): at most five, so a long line is read in bounded time
const TITLE_LIST_HEAD = String.raw`(?:${TITLE_LIST_TOPIC}${TITLE_LIST_JOIN}){0,5}`
const TITLE_LIST_TAIL = String.raw`(?:${TITLE_LIST_JOIN}${TITLE_LIST_TOPIC}){0,5}`
// A number the author wrote in the title of a heading, before its name ("19.  " of "38.  19.  IANA Considerations",
// "1. " of the XML name "1. Introduction")
const TITLE_MANUAL_NUMBER = String.raw`(?:\d+\.?\s+)?`

// Titles of the headings of the required sections, in any case: the section's name, alone or followed by other
// words, perhaps in a list of topics, and with words after it ("Introduction and Scope", "Introduction, Terminology
// and ...", "Introduction to ...", "Security and Privacy Considerations", "Privacy and Security Considerations",
// "IANA / Registry Considerations", "Security Consideration"); not a title that qualifies the name with a word
// before it ("ML-KEM Security Considerations", "Dynamic Path Introduction") or mentions it further on ("Language
// and Formatting in the IANA Considerations Section"). The introduction may be headed "Overview" or "Background".
const REQUIRED_SECTION_TITLES = {
  introduction: String.raw`(?:(?:Overview|Background)$|${TITLE_LIST_HEAD}Introduction(?![\w-]))`,
  securityConsiderations: String.raw`${TITLE_LIST_HEAD}Security${TITLE_LIST_TAIL}\s+Considerations?(?![\w-])`,
  ianaConsiderations: String.raw`${TITLE_LIST_HEAD}IANA${TITLE_LIST_TAIL}\s+Considerations?(?![\w-])`
}

// The titles of REQUIRED_SECTION_TITLES alone, after a number the author may have written in them
const REQUIRED_SECTION_TITLE_RES = {
  introduction: new RegExp(String.raw`^${TITLE_MANUAL_NUMBER}${REQUIRED_SECTION_TITLES.introduction}`, 'i'),
  securityConsiderations: new RegExp(String.raw`^${TITLE_MANUAL_NUMBER}${REQUIRED_SECTION_TITLES.securityConsiderations}`, 'i'),
  ianaConsiderations: new RegExp(String.raw`^${TITLE_MANUAL_NUMBER}${REQUIRED_SECTION_TITLES.ianaConsiderations}`, 'i')
}

/**
 * Whether the title of a heading names a required section (REQUIRED_SECTION_TITLES), after a number the author
 * may have written in it: the same rule for the headings of text and the names of XML sections
 *
 * @example
 * isRequiredSectionTitle('securityConsiderations', 'Security and Privacy Considerations') // true
 * isRequiredSectionTitle('ianaConsiderations', 'IANA considerations') // true
 * isRequiredSectionTitle('securityConsiderations', 'ML-KEM Security Considerations') // false
 *
 * @param {string} kind Kind of section: introduction, securityConsiderations or ianaConsiderations
 * @param {string} title Title of the heading, without its section number
 * @returns {boolean} Whether it is the heading of that section
 */
export function isRequiredSectionTitle (kind, title) {
  return REQUIRED_SECTION_TITLE_RES[kind].test(title)
}

// Section matchers (a required section by REQUIRED_SECTION_TITLES, after the section number)
const sectionMatchers = [
  { name: 'introduction', regex: new RegExp(String.raw`^${SECTION_NUMBER}\s+${TITLE_MANUAL_NUMBER}${REQUIRED_SECTION_TITLES.introduction}`, 'i') },
  { name: 'securityConsiderations', regex: new RegExp(String.raw`^${SECTION_NUMBER}\s+${TITLE_MANUAL_NUMBER}${REQUIRED_SECTION_TITLES.securityConsiderations}`, 'i') },
  // -> A number without its full stop, or "N.0", only where getLooseHeadingLevel reads a section heading
  { name: 'authorAddress', regex: AUTHOR_HEADING_RE },
  { name: 'references', regex: REFERENCES_SECTION_HEADING_RE },
  { name: 'ianaConsiderations', regex: new RegExp(String.raw`^${SECTION_NUMBER}\s+${TITLE_MANUAL_NUMBER}${REQUIRED_SECTION_TITLES.ianaConsiderations}`, 'i') }
]

// A references kind is a subsection of the references section ("9.1.  Normative References", the
// trailing dot sometimes left out) or a top-level section of its own ("9.  Normative References"),
// numbered or not (lib/helpers/references.mjs); another subsection named for references is unclassified, its
// number's full stop sometimes left out ("9.1 Other References")
const subsectionMatchers = [
  { name: 'normative_references', regex: NORMATIVE_REFERENCES_HEADING_RE },
  { name: 'informative_references', regex: INFORMATIVE_REFERENCES_HEADING_RE },
  { name: 'unclassified_references', regex: /^\d+\.\d+\.?\s+([a-zA-Z]+\s+)*Reference(s)?$/i }
]

// An appendix heading in a heading's form: its letter or number followed by a dot, two spaces, or a "-" or ":"
// between spaces, then a title that doesn't end in sentence punctuation ("Appendix A.  Test Vectors",
// "Appendix B - Changes"), unlike prose starting with the word ("Appendix A describes the encoding.")
const APPENDIX_HEADING_FORM_RE = /^appendix[ \t]+[a-z0-9]+(?:\.[0-9]+)*(?:\.[ \t]+|[ \t]{2,}|[ \t]+[-:][ \t]+)\S.*[^.,;:\s]$/i
// At the margin, where a document's text is not, a line in a heading's form whatever its end (a title wrapped
// after a comma, "Appendix A.  Changes / Author Notes."), or any line starting with the word that doesn't end
// in sentence punctuation ("Appendix A: Encoding Examples", "Appendix")
const APPENDIX_MARGIN_HEADING_RE = /^appendix\b(?:[ \t]+[a-z0-9]+(?:\.[0-9]+)*(?:[.:]|[ \t]{2,}|[ \t]+[-:][ \t]+|$)|.*[^.,;:\s]$|$)/i

/**
 * Whether a line starts a paragraph: the line before it (as is) is blank or holds a page break, or there is none
 *
 * @param {string|null|undefined} previousLine The line before it, as is
 * @returns {boolean} Whether the line after previousLine starts a paragraph
 */
function startsParagraph (previousLine) {
  return previousLine === null || previousLine === undefined || !previousLine.trim() || previousLine.includes('\f')
}

// A heading's number standing on a line of its own, the title on the next line ("7." / "Normative References")
const HEADING_NUMBER_LINE_RE = /^\d+(?:\.\d+)*\.?$/
// A heading's number followed by a full stop ("8.  Security Considerations", "7.1.  Other References")
const NUMBER_WITH_FULL_STOP_RE = /^\d+(?:\.\d+)*\.\s/
// A heading numbered without the full stop after its number ("8 Security Considerations", "7.1 Other
// References") or numbered "N.0" ("5.0 References"): a section number of one or two digits (not a year, a port,
// a status code or a value in a table), at most one subsection number, one to three spaces or tabs (not the
// columns of a table), then a title starting with a letter and not ending in sentence punctuation ("24 octet
// NT-Response:" is prose)
const LOOSE_NUMBERED_HEADING_RE = /^[1-9]\d?(?:\.(?<subsection>\d{1,2}))?[ \t]{1,3}[A-Za-z](?:.*[^.,;:\s])?$/
// Longest line read as a heading numbered so (as MAX_HEADING_LENGTH in lib/model/sections.mjs)
const MAX_LOOSE_HEADING_LENGTH = 72

/**
 * Whether a line starts with a number not followed by a full stop ("8 Security Considerations", "5.0 References",
 * "7.1 Other References"), a heading only where getLooseHeadingLevel finds one
 *
 * @param {string} trimmedLine The line, trimmed
 * @returns {boolean} Whether it starts with such a number
 */
export function isLooselyNumbered (trimmedLine) {
  return /^\d/.test(trimmedLine) && !NUMBER_WITH_FULL_STOP_RE.test(trimmedLine)
}

/**
 * Read the level of a heading numbered without the full stop after its number ("8 Security Considerations",
 * "7.1 Other References") or numbered "N.0" ("5.0 References", in old RFCs). A line starting with a number and a
 * word is common in prose, lists and tables, so the heading must also sit at the margin, start a paragraph, be
 * short, not be a table of contents entry and not be a date ("6 September 2026"). A heading numbered with a full
 * stop ("8.  Security Considerations") is not read here.
 *
 * @example
 * getLooseHeadingLevel('5.0 References', 0, '') // 'section'
 * getLooseHeadingLevel('7.1 Other References', 0, '') // 'subsection'
 * getLooseHeadingLevel('4      R -> I     ExecutionResult', 0, '') // null
 *
 * @param {string} trimmedLine The line, trimmed
 * @param {number} indent Its indentation
 * @param {string|null|undefined} previousLine The line before it, as is
 * @returns {string|null} 'section' ("8 Security Considerations", "5.0 References"), 'subsection' ("7.1 Other
 *   References"), or null when the line is no such heading
 */
export function getLooseHeadingLevel (trimmedLine, indent, previousLine) {
  if (indent !== 0 || trimmedLine.length > MAX_LOOSE_HEADING_LENGTH || !startsParagraph(previousLine)) {
    return null
  }
  const match = LOOSE_NUMBERED_HEADING_RE.exec(trimmedLine)
  if (!match || TOC_PATTERN.test(trimmedLine) || DATE_RE.test(trimmedLine)) {
    return null
  }
  const { subsection } = match.groups
  // -> "N.0" numbers a section
  if (subsection === undefined || subsection === '0') {
    return 'section'
  }
  return 'subsection'
}

/**
 * Whether a heading can start on a line, as the downref check decides it (startsHeading in
 * lib/modules/downref.mjs): the line starts a paragraph, or the line before it holds only a heading's number
 * and starts one ("7." / "Normative References")
 *
 * @param {string|null|undefined} previousLine The line before it, as is
 * @param {string|null|undefined} lineBeforePrevious The line before that, as is
 * @returns {boolean} Whether a heading can start on the line
 */
function startsHeading (previousLine, lineBeforePrevious) {
  if (startsParagraph(previousLine)) {
    return true
  }
  const isHeadingNumber = HEADING_NUMBER_LINE_RE.test(previousLine.trim())
  return isHeadingNumber && startsParagraph(lineBeforePrevious)
}

/**
 * Whether a line is the heading of an appendix: at the margin or in a heading's form, not ending in sentence
 * punctuation, and after a blank line or a page break (a heading starts a paragraph). A sentence of the body
 * or a wrapped line of a reference entry starting with "Appendix" is no heading.
 *
 * @param {string} trimmedLine The line, trimmed
 * @param {number} indent Its indentation
 * @param {string|null} previousLine The line before it, as is (null for the first line)
 * @returns {boolean} Whether it is an appendix heading
 */
export function isAppendixHeading (trimmedLine, indent, previousLine) {
  const headingRe = indent === 0 ? APPENDIX_MARGIN_HEADING_RE : APPENDIX_HEADING_FORM_RE
  return headingRe.test(trimmedLine) && startsParagraph(previousLine)
}

const sectionIndentationRules = [
  { name: 'Abstract', regex: /^ +(?:[0123.]+)?[ \t]*abstract$/i },
  { name: 'Introduction', regex: /^ +(?:[0123.]+)?[ \t]*(?:introduction|overview|scope|(?:historical )?background)$/i },
  { name: 'Security Considerations', regex: /^ +(?:[0-9.]+)?[ \t]*security considerations?$/i },
  { name: 'IANA Considerations', regex: /^ +(?:[0-9a-z.]+)?[ \t]*iana considerations?$/i },
  { name: "Author's Addresses", regex: /^ +(?:[0-9A-Z.]*)?[ \t]*(?:author|editor)(?:'s|s')? addresses?$/i },
  { name: 'Status of This Memo', regex: /^ +(?:[0-9.]+)?[ \t]*status of (?:this )?memo/i },
  { name: 'References', regex: /^ +(?:[0-9.]+)?[ \t]*(?:(?:normative|informative)[ \t]+)?references[ \t]*\.?$/i },
  { name: 'Appendix', appendix: true }
]

// Boilerplate regex patterns
const BOILERPLATE_PATTERNS = {
  rfc2119: /The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", ?("NOT RECOMMENDED", )?"MAY", and "OPTIONAL" in this document are to be interpreted as described in( BCP 14,)? RFC ?2119[.,;]/i,
  rfc2119_alt: /The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", ?("NOT RECOMMENDED", )?"MAY", and "OPTIONAL" in this document are to be interpreted as described in "Key words for use in RFCs to Indicate Requirement Levels" \[RFC2119\]/i,
  rfc2119_alt1: /The key words\s+"MUST",\s+"MUST NOT",\s+"REQUIRED",\s+"SHALL",\s+"SHALL NOT",\s+"SHOULD",\s+"SHOULD NOT",\s+"RECOMMENDED",\s+"NOT RECOMMENDED",\s+"MAY",\s+and\s+"OPTIONAL"\s+in this document are to be interpreted as described in\s+\[BCP14\]\s+\(RFC2119\)\s+\(RFC8174\)\s+when, and only when, they appear in all capitals, as shown here\./i,
  rfc2119_alt2: /The key words\s+"MUST",\s+"MUST NOT",\s+"REQUIRED",\s+"SHALL",\s+"SHALL\s+NOT",\s+"SHOULD",\s+"SHOULD NOT",\s+"RECOMMENDED",\s+"NOT RECOMMENDED",\s+"MAY",\s+and\s+"OPTIONAL"\s+in this document are to be interpreted as described in\s+BCP\s*14\s*\[RFC2119\]\[RFC8174\]\s+when, and only when, they appear in all\s+capitals, as shown here[.;]?/i,
  rfc8174: /The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in BCP 14 \[RFC2119\] \[RFC8174\]/i,
  bcp14: /The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in\s*\[BCP14\]\s*\(RFC2119\)\s*\(RFC8174\)\s*when, and only when, they appear in all capitals, as shown here\./i
}

// Similar boilerplate regex pattern
const BOILERPLATE_PARTS = {
  rfc2119: [
    /The key words /,
    /"MUST", "MUST NOT", "REQUIRED", "SHALL"/,
    /"SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED"/,
    /"NOT RECOMMENDED", "MAY", and "OPTIONAL"/,
    /in this document are to be interpreted as described in/,
    /RFC ?2119[.,;]?/i
  ],
  rfc2119_alt: [
    /The key words /,
    /"MUST", "MUST NOT", "REQUIRED", "SHALL"/,
    /"SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED"/,
    /"NOT RECOMMENDED", "MAY", and "OPTIONAL"/,
    /in this document are to be interpreted as described in/,
    /"Key words for use in RFCs to Indicate Requirement Levels" \[RFC2119\]/i
  ],
  rfc2119_alt1: [
    /The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT",/,
    /"SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and/,
    /"OPTIONAL" in this document are to be interpreted as described in/,
    /[BCP14] (RFC2119) (RFC8174) when, and only when, they appear in all/,
    /capitals, as shown here./i
  ],
  rfc2119_alt2: [
    /The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT",/,
    /"SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and/,
    /"OPTIONAL" in this document are to be interpreted as described in BCP/,
    /14 [RFC2119][RFC8174] when, and only when, they appear in all/,
    /capitals, as shown here./i
  ],
  rfc8174: [
    /The key words /,
    /"MUST", "MUST NOT", "REQUIRED", "SHALL"/,
    /"SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED"/,
    /"NOT RECOMMENDED", "MAY", and "OPTIONAL"/,
    /in this document are to be interpreted as described in BCP 14/,
    /\[RFC2119\] \[RFC8174\]/i
  ],
  bcp14: [
    /The key words /,
    /"MUST", "MUST NOT", "REQUIRED", "SHALL"/,
    /"SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED"/,
    /"NOT RECOMMENDED", "MAY", and "OPTIONAL"/,
    /in this document are to be interpreted as described in\s*\[BCP14\]/,
    /\(RFC2119\)\s*\(RFC8174\)/i,
    /when, and only when, they appear in all capitals, as shown here\./
  ]
}

// License declaration
const licenseDeclarations = {
  revised_bsd_license: /Code Components extracted from this document must include Revised BSD License text as described in Section 4\.e of the Trust Legal Provisions and are provided without warranty as described in the Revised BSD License\./i,
  previous_tlp4_6_b_i: /Copyright\s+\(c\)\s+\d{4}\s+IETF Trust|Copyright\s+\(C\)\s+\d{4}\s+The Internet Society/i,
  // (also as in the Provisions of 12 Sep 2009, Section 6.a: "submitted to IETF in full conformance")
  trust_28_dec_2009_section_6_a: /This\s+Internet-Draft\s+is\s+submitted\s+(?:to\s+IETF\s+)?in\s+full\s+conformance\s+with\s+the\s+provisions\s+of\s+BCP\s+78\s+and\s+BCP\s+79/i,
  tlp5_6_b_i_copyright: /Copyright\s+\(c\)\s+(\d{4})\s+IETF Trust\s+and\s+the\s+persons\s+identified\s+as\s+the\s+document\s+authors\.?\s+All\s+rights\s+reserved\.?/gi,
  license6_b_i: /This document is subject to BCP 78 and the IETF Trust[’']s Legal Provisions\s+Relating to IETF Documents\s+\(https?:\/\/trustee\.ietf\.org\/license-info\) in effect on the\s+date of publication of this document\. Please review these documents carefully, as\s+they describe your rights and restrictions with respect to this document\. Code\s+Components extracted from this document must include Revised BSD License\s+text as described in Section 4\.e of the Trust Legal Provisions and are provided\s+without warranty as described in the Revised BSD License\./gi,
  license6_b_ii: /This document is subject to BCP 78 and the IETF Trust[’']s Legal Provisions\s+Relating to IETF Documents\s+\(https?:\/\/trustee\.ietf\.org\/license-info\) in effect on the\s+date of publication of this document\. Please review these documents carefully, as\s+they describe your rights and restrictions with respect to this document\./gi,
  license6_c_i: /This document may not be modified, and derivative works of it may not be\s+created, except to format it for publication as an RFC or to translate it into\s+languages other than English\./i,
  license6_c_ii: /This document may not be modified, and derivative works of it may not be\s+created, and it may not be published except as an Internet-Draft\./i,
  acceptable_paragraph_noting_that_draft: /Internet-Drafts are working documents of the Internet Engineering Task Force \(IETF\)\./i,
  draft_paragraph_out6_month_validity: /Internet-Drafts are draft documents valid for a maximum of six months and may be updated, replaced, or obsoleted by other documents at any time\. It is inappropriate to use Internet-Drafts as reference material or to cite them other than as "work in progress(?:\."|"\.)\s*/i,
  // (with http or https, with or without the final slash or period; "Internet-" ending a line is joined to "Drafts")
  draft_paragraph_pointing_to_the_list_of_current_ids: /The list of current Internet-Drafts is at https?:\/\/datatracker\.ietf\.org\/drafts\/current\/?|The list of current Internet-Drafts can be accessed at https?:\/\/www\.ietf\.org\/ietf\/1id-abstracts\.txt\.?/gi
}

// Keywords regex pattern
const KEYWORDS_PATTERN = /((NOT)\s)?(MUST|REQUIRED|SHALL|SHOULD|RECOMMENDED|OPTIONAL|MAY)(\s(NOT))?/g

// Invalid combinations regex pattern
const INVALID_COMBINATIONS_PATTERN = /\s(MUST not|SHALL not|SHOULD not|not RECOMMENDED|MAY NOT|NOT REQUIRED|NOT OPTIONAL)\s/g

// Obsolete and updates regex patterns: the field name, its value being a list of RFC numbers (RFC_LIST_RE)
const OBSOLETES_RE = /\b(?:obsoletes|replaces)[ \t]*:/gi
const UPDATES_RE = /\bupdates[ \t]*:/gi
// List of RFC numbers starting a value ("1234, RFC 5678 and 9012")
const RFC_LIST_RE = /^(?:(?:rfc\s*)?[0-9]+(?:,|\s|and)*)+/i
// Gap between the left column of a header line and its right column
const COLUMN_GAP_RE = /\s{2,}/

// Consts values
const MAX_PAGE_LENGTH = 58

// Document name, found as Datatracker finds it (ietf/utils/draft.py, PlaintextDraft._parse_draftname):
// the first name with a two-digit revision on the first page. Datatracker right-strips each line, so a
// name ends a line there; whitespace is also accepted here so that a name followed by more text on the
// same line ("draft-foo-bar-00     A. Author") is found too.
const DRAFT_NAME_RE = /(draft-[a-z0-9-]*)-(\d\d)(?=\w|\.txt|\s|$)/
// A run of the characters of a name from a "draft-": DRAFT_NAME_RE matches in the run from its first "draft-"
// or not at all, as a later "draft-" in it can only end where that one does (see findDraftName)
const DRAFT_NAME_RUN_RE = /draft-[a-z0-9-]*/g
// Header lines naming other documents ("Obsoletes: draft-foo-bar-00"), not searched for the document name
const OTHER_DOCUMENTS_HEADER_RE = /^\s*(?:Obsoletes|Updates|Replaces)\s*:/i
// Failing that, a name without a revision in the first lines, as the Datatracker uploader accepts
const DRAFT_NAME_NO_REVISION_RE = /draft-\S+/
const FIRST_PAGE_FALLBACK_LINES = 56
const DRAFT_NAME_NO_REVISION_LINES = 80

// Lists of extracted elements whose values are located in the document
const LOCATION_KINDS = [
  'fqdnDomains',
  'ipv4',
  'ipv6',
  'keywords2119',
  'boilerplate2119Keywords',
  'obsoletesRfc',
  'updatesRfc',
  'nonReferenceSectionRfc',
  'referenceSectionRfc',
  'bracketedRfcNonReferences',
  'bracketedRfcReferences',
  'nonReferenceSectionDraftReferences',
  'referenceSectionDraftReferences',
  'placeholderReferences',
  'draftStatusReferences',
  'referenceEntries'
]

/**
 * Where a value extracted from a text document is found in it, every time it is found there
 *
 * Locations are those of the original document (doc.body, split into lines at each newline): both the line
 * and the position in the line (column of its first character) count from 1. A value found
 * in normalized text (headers, boilerplate, URLs wrapped across lines) is located where it starts.
 *
 * @example
 * getLocations(doc, 'fqdnDomains', 'foo.com') // [{ line: 120, pos: 14 }, { line: 342, pos: 3 }]
 * getLocations(doc, 'nonReferenceSectionRfc', '2119') // where "RFC 2119" or "[RFC2119]" starts
 *
 * @param {Object} doc Parsed text document
 * @param {string} kind Name of the list of extracted elements the value comes from ("fqdnDomains", "ipv4"...)
 * @param {string} value Value from that list (for a list of objects, its value or keyword)
 * @returns {Array<{line: number, pos: number}>} Locations, in document order; empty when there are none
 */
export function getLocations (doc, kind, value) {
  const byValue = doc?.data?.extractedElements?.locations?.[kind]
  return byValue && Object.hasOwn(byValue, value) ? byValue[value] : []
}

/**
 * Locations of the lines the text parser keeps as the content of a section (e.g. doc.data.content.references),
 * found by matching them in order to the lines of the document after the table of contents
 *
 * @param {Object} doc Parsed text document
 * @param {string[]} entries Lines kept as the content of a section, trimmed
 * @param {number} fromLine Line (1-based) the first entry is on or after
 * @returns {Array<{line: number, pos: number}|undefined>} Location of each entry, undefined when not found
 */
export function contentLocations (doc, entries, fromLine) {
  const lines = doc.body?.split(/\r?\n/) ?? []
  let idx = Math.max(fromLine - 1, 0)
  return entries.map((entry) => {
    while (idx < lines.length && lines[idx].trim() !== entry) {
      idx++
    }
    if (idx >= lines.length) {
      return undefined
    }
    const text = lines[idx++]
    return { line: idx, pos: text.length - text.trimStart().length + 1 }
  })
}

/**
 * Line after which the sections of the body of a text document start: the end of the table of contents,
 * else of the header
 *
 * @param {Object} doc Parsed text document
 * @returns {number} Line (1-based)
 */
export function bodyStartLine (doc) {
  const markers = doc.data.markers ?? {}
  return Math.max(markers.toc?.end ?? 0, markers.header?.end ?? 0) + 1
}

/**
 * Record where a value is found
 *
 * @param {Object} locations Locations by kind, then by value
 * @param {string} kind Kind of value
 * @param {string} value Value found
 * @param {number} line Line (1-based)
 * @param {number} pos Position in the line (1-based column)
 */
function addLocation (locations, kind, value, line, pos) {
  locations[kind] ??= {}
  const byValue = locations[kind]
  if (!Object.hasOwn(byValue, value)) byValue[value] = []
  byValue[value].push({ line, pos })
}

/**
 * @typedef {Object} TXTDocObject
 * @property {Object} data Parsed TXT tree
 * @property {string} docKind Whether the document is an Internet Draft (draft) or an RFC (rfc)
 * @property {string} filename Filename of the document
 * @property {string} type Document file type (txt)
 * @property {number} version Document version number (2 or 3)
 * @property {string} versionCertainty Whether the version was explicity specified (strict) or guessed (guess)
 */

/**
 * Parse Text document
 *
 * @param {string} rawText Input text
 * @param {string} filename Filename of the document
 * @returns {TXTDocObject} Parsed document object
 */
export async function parse (rawText, filename) {
  const normalized = normalizeText(rawText)
  const normalizedText = normalized.text
  // Where each line of the document starts, to locate what is found in it or in the normalized text
  const lineStarts = lineStartOffsets(rawText)
  const pages = rawText?.split(/\f/)

  const data = {
    pageCount: 1,
    header: {
      authors: [],
      date: null,
      source: null,
      expires: null,
      expiresHasDay: null,
      // Where the date, the Category: line and the Intended status: line are: { line, pos } (1-based), the last
      // line that gave each one, or null
      locations: {
        date: null,
        category: null,
        intendedStatus: null
      }
    },
    content: {
      abstract: [],
      introduction: [],
      securityConsiderations: [],
      authorAddress: [],
      references: [],
      ianaConsiderations: []
    },
    contains: {
      copyrightSection6_b_i: false,
      copyrightLicenseValid: false,
      license6_c_i: false,
      license6_c_ii: false,
      revisedBsdLicense: false,
      codeBlocks: false,
      draftParagraphOutSixMonthValidity: false,
      acceptableParagraphNotingThatDraft: false,
      idIndication: false,
      revisedBsdLicense6_i: false,
      submissionCompliance: false,
      pagesFound: 0,
      previous6_b_i_copyright: false
    },
    title: null,
    slug: null,
    // Where the document name is: { line, pos } (1-based), or null
    slugLocation: null,
    possibleIssues: {
      linesWithSpaces: [],
      unexpectedIndentation: [],
      inlineCode: [],
      misspeled2119Keywords: [],
      pageLineWithFormFeed: [],
      paragraphPointingToTheListOfCurrentId: [],
      copyrightLines6_i: [],
      isCopyrightNoticeNumbered: false,
      isStatusOfThisMemoNumbered: false,
      isAbstractNumbered: false,
      isPKorBM: false,
      updatesRfcWithLetter: [],
      obsoletesWithLetter: [],
      missingPageNumbering: [],
      submissionCompliancePage: null,
      isTableOfContentsExists: false,
      tooLongPages: []
    },
    extractedElements: {
      fqdnDomains: [],
      splitEmailAddresses: [],
      ipv4: [],
      ipv6: [],
      keywords2119: [],
      boilerplate2119Keywords: [],
      obsoletesRfc: [],
      updatesRfc: [],
      nonReferenceSectionRfc: [],
      referenceSectionRfc: [],
      nonReferenceSectionDraftReferences: [],
      nonReferenceSectionDraftLabels: [],
      nonReferenceSectionDraftNames: [],
      referenceSectionDraftReferences: [],
      placeholderReferences: [],
      draftStatusReferences: [],
      // Entries of the references section linking to one revision of a draft and naming another in their text
      draftRevisionMismatches: [],
      referenceEntries: [],
      copyrightDates: [],
      license6_b_ii: [],
      license6_b_i: [],
      bracketedRfcNonReferences: [],
      bracketedRfcReferences: [],
      lastPageExpiration: null,
      lastPageExpirationHasDay: null,
      // Where each value of the lists above is found in the document, every time: see getLocations()
      locations: Object.fromEntries(LOCATION_KINDS.map((kind) => [kind, {}]))
    },
    boilerplate: {
      rfc2119: BOILERPLATE_PATTERNS.rfc2119.test(normalizedText) || BOILERPLATE_PATTERNS.rfc2119_alt.test(normalizedText) || BOILERPLATE_PATTERNS.rfc2119_alt1.test(normalizedText) || BOILERPLATE_PATTERNS.rfc2119_alt2.test(normalizedText),
      rfc8174: BOILERPLATE_PATTERNS.rfc8174.test(normalizedText),
      bcp14: BOILERPLATE_PATTERNS.bcp14.test(normalizedText),
      similar2119boilerplate: false
    },
    references: {
      rfc2119: false,
      rfc8174: false,
      bcp14: false
    }
  }
  let docKind = null
  let lineIdx = 0
  let currentSection = null
  let currentSubSection = null
  let inCodeBlock = false
  let rfcMatch = null
  let draftMatch = null
  // Labels found outside the references section where brackets are often not a citation: attached to the
  // preceding text ("([STWO])", "SHA3-256[FIPS202]"), in source code, in a YANG tree diagram or an ASN.1 tag...
  const labelsIfDeclared = new Set()
  // Values already in the lists of extracted elements that hold each value once: a document can cite tens of
  // thousands of values, and searching a list for each would take time growing with the square of their number
  const seen = {
    nonReferenceSectionRfc: new Set(),
    referenceSectionRfc: new Set(),
    nonReferenceSectionDraftReferences: new Set(),
    nonReferenceSectionDraftLabels: new Set(),
    nonReferenceSectionDraftNames: new Set(),
    fqdnDomains: new Set()
  }
  let prevLine = null
  let lastLine = null
  let currentPageLineCount = 0
  // Title of the first table of contents entry, which the body repeats as its first heading
  let firstTocEntry = null
  // Whether the next non-blank line of the table of contents is the running header of a new page
  let tocRunningHeaderNext = false
  // Indentation of the first line of abstract text
  let abstractIndent = null
  // Whether the next non-blank line of the abstract is the running header of a new page
  let abstractRunningHeaderNext = false
  // URL the previous line of text leaves open: 'bracketed', 'bare' or null
  let openUrl = null
  // Start of an email address the previous line may have broken mid-word: { start, line, pos } or null
  let openEmail = null
  // Offset in the document of each line of the references section, once trimmed
  const referenceLineOrigins = []
  // Lines of the references section: where they are, their indentation, their text and their subsection
  const referenceLines = []
  // Indentation of the heading of the references section
  let referencesHeadingIndent = 0
  // Where labels kept aside until the declared references are known are found
  const labelsIfDeclaredLocations = {}
  const { locations } = data.extractedElements
  const locateOffset = (offset) => offsetLocation(lineStarts, offset)
  const addDocumentLocation = (kind, value, offset) => {
    const { line, pos } = locateOffset(offset)
    addLocation(locations, kind, value, line, pos)
  }
  try {
    const markers = {
      header: { start: 0, end: 0, lastAuthor: 0, closed: false },
      title: 0,
      abstract: { start: 0, end: 0, closed: false },
      toc: { start: 0, end: 0, closed: false },
      introduction: { start: 0, end: 0, closed: false },
      securityConsiderations: { start: 0, end: 0, closed: false },
      authorAddress: { start: 0, end: 0, closed: false },
      references: { start: 0, end: 0, closed: false },
      ianaConsiderations: { start: 0, end: 0, closed: false }
    }

    // Extracting mentioned rfc2119 keywords
    for (const pattern of Object.values(BOILERPLATE_PATTERNS)) {
      const match = normalizedText.match(pattern)
      if (match) {
        const keywordMatches = match[0].matchAll(KEYWORDS_PATTERN)
        for (const keywordMatch of keywordMatches) {
          const keyword = keywordMatch[0]
          // More than one pattern can match the same boilerplate
          const { line, pos } = locateOffset(documentOffset(normalized, match.index + keywordMatch.index))
          if (!getLocations({ data }, 'boilerplate2119Keywords', keyword).some((loc) => loc.line === line && loc.pos === pos)) {
            addLocation(locations, 'boilerplate2119Keywords', keyword, line, pos)
          }
          if (!data.extractedElements.boilerplate2119Keywords.includes(keyword)) {
            data.extractedElements.boilerplate2119Keywords.push(keyword)
          }
        }
      }
    }

    // Searching acceptable paragraph pointing to the list of current ids
    const matchParagraphPointingToTheListOfCurrentId = [...normalizedText.matchAll(licenseDeclarations.draft_paragraph_pointing_to_the_list_of_current_ids)]

    if (matchParagraphPointingToTheListOfCurrentId.length) {
      data.possibleIssues.paragraphPointingToTheListOfCurrentId = matchParagraphPointingToTheListOfCurrentId.map((item) => item[0])
    }

    data.boilerplate.similar2119boilerplate =
      hasBoilerplateMatch(normalizedText, BOILERPLATE_PARTS.rfc2119, BOILERPLATE_PARTS.rfc2119_alt, BOILERPLATE_PARTS.rfc2119_alt1, BOILERPLATE_PARTS.rfc2119_alt2, BOILERPLATE_PARTS.rfc8174, BOILERPLATE_PARTS.bcp14) &&
      !(data.boilerplate.rfc2119 || data.boilerplate.rfc8174 || data.boilerplate.bcp14)

    // Extracting obsolete and updated rfc from header
    // (in the document as it is, its lines and columns telling where the value goes on)
    const obsoletesRfc = extractRfcNumbers(rawText, OBSOLETES_RE)
    data.extractedElements.obsoletesRfc.push(...obsoletesRfc.plainNumbers)
    obsoletesRfc.plainNumbers.forEach((num, i) => addDocumentLocation('obsoletesRfc', num, obsoletesRfc.indexes[i]))
    data.possibleIssues.obsoletesWithLetter.push(...obsoletesRfc.rfcWithPrefix)

    const updatesRfcs = extractRfcNumbers(rawText, UPDATES_RE)
    data.extractedElements.updatesRfc.push(...updatesRfcs.plainNumbers)
    updatesRfcs.plainNumbers.forEach((num, i) => addDocumentLocation('updatesRfc', num, updatesRfcs.indexes[i]))
    data.possibleIssues.updatesRfcWithLetter.push(...updatesRfcs.rfcWithPrefix)

    // Searching for license declaration
    data.contains.revisedBsdLicense = licenseDeclarations.revised_bsd_license.test(normalizedText)

    // Page separator counting
    const rawLines = rawText.split(/\r?\n/)
    data.contains.pagesFound = rawLines.filter(line => pageBreakLineType(line) === 'footer').length

    // Searching for submission compliance line and pages
    for (let i = 0; i < pages.length; i++) {
      const normalizedPage = pages[i].replace(/\s+/g, ' ').trim()
      if (licenseDeclarations.trust_28_dec_2009_section_6_a.test(normalizedPage)) {
        data.contains.submissionCompliance = true
        data.possibleIssues.submissionCompliancePage = i + 1
        break
      }
    }

    // Document name
    const draftName = extractDraftName(rawText)
    data.slug = draftName?.name ?? null
    data.slugLocation = draftName?.location ?? null

    // Searching acceptable paragraph noting that IDs are working documents
    data.contains.acceptableParagraphNotingThatDraft = licenseDeclarations.acceptable_paragraph_noting_that_draft.test(normalizedText)

    // Extracting expiration date from the last page footer carrying one
    // (from the raw text: normalizeText() strips page footers)
    const lastPageExpiration = rawLines
      .filter(line => pageBreakLineType(line) === 'footer')
      .map(line => parseExpiresDate(line.match(EXPIRES_FOOTER_RE)?.[0]))
      .findLast(Boolean)

    if (lastPageExpiration) {
      data.extractedElements.lastPageExpiration = lastPageExpiration.date
      data.extractedElements.lastPageExpirationHasDay = lastPageExpiration.hasDay
    }

    // Searching for copyright line in normalized text
    const match = [...normalizedText.matchAll(licenseDeclarations.tlp5_6_b_i_copyright)]

    if (match.length > 0) {
      const copyrightText = match.map(m => m[0])

      data.possibleIssues.copyrightLines6_i = copyrightText

      if (copyrightText.length) data.contains.copyrightSection6_b_i = true

      const copyrightYears = match.map(m => Number(m[1]) || Number(m[2]))

      if (copyrightYears.length) data.extractedElements.copyrightDates = copyrightYears
    }

    // Search for 6.b license declaration
    const match6bi = [...normalizedText.matchAll(licenseDeclarations.license6_b_i)]

    // Search for 6.b.ii license declaration
    const match6bii = [...normalizedText.matchAll(licenseDeclarations.license6_b_ii)]
    if (match6bii.length > 0) {
      data.extractedElements.license6_b_ii = match6bii.map(m => m[0])
    }

    if (match6bi.length > 0) {
      data.contains.revisedBsdLicense6_i = true
      data.extractedElements.license6_b_i = match6bi.map(m => m[0])
    }

    // Serach for 6.c licenses declaration
    data.contains.license6_c_i = licenseDeclarations.license6_c_i.test(normalizedText)
    data.contains.license6_c_ii = licenseDeclarations.license6_c_ii.test(normalizedText)

    // Searching for copyright line
    data.contains.previous6_b_i_copyright = licenseDeclarations.previous_tlp4_6_b_i.test(normalizedText)

    // Searching acceptable paragraph calling out 6 month validity
    data.contains.draftParagraphOutSixMonthValidity = licenseDeclarations.draft_paragraph_out6_month_validity.test(normalizedText)

    /**
     * Extract the metadata found in the left column of a header line
     *
     * @param {string} left Left column of the header line
     * @param {string} line The header line, where the left column starts at the first character that isn't a space
     */
    function extractHeaderLeftValues (left, line) {
      // A header indented by a space or two ("  Intended status: Experimental      Ethertrust")
      // keeps the indent in its left column: drop it before matching the field names. Only the
      // indent: trailing spaces keep "NIC 7661   " (rfc236) from reading as a date
      left = left.trimStart()
      const leftLocation = { line: lineIdx, pos: line.length - line.trimStart().length + 1 }

      // --> Date
      const match = left.match(DATE_RE)

      if (match) {
        data.header.date = headerDate(match)
        data.header.locations.date = leftLocation
      }

      // --> Document Kind
      if (ID_INDICATOR_RE.test(left)) {
        docKind = 'draft'
        data.contains.idIndication = true
      } else if (left.startsWith('Request for Comments')) {
        data.header.rfcNumber = left.split(':')?.[1]?.trim()
        docKind = 'rfc'
      } else if (filename.startsWith('rfc')) {
        const match = filename.match(/rfc(\d+)\.txt$/i)
        if (match) {
          data.header.rfcNumber = match[1]
          docKind = 'rfc'
        }
      }

      // --> Intended status
      if (left.startsWith('Intended')) {
        const rawIntendedStatus = left.split(':')?.[1]?.trim()
        const cleanIntendedStatus = extractStatusName(rawIntendedStatus)
        data.header.intendedStatus = cleanIntendedStatus || rawIntendedStatus
        data.header.locations.intendedStatus = leftLocation
      }

      // --> Obsoletes
      if (left.startsWith('Obsoletes')) {
        const obsoletesValues = left.split(':')?.[1]?.trim()
        data.header.obsoletes = obsoletesValues.indexOf(',') >= 0 ? obsoletesValues.split(',').map(o => o.trim()) : [obsoletesValues]
      }

      // --> Category
      if (left.startsWith('Category')) {
        const rawCategory = left.split(':')?.[1]?.trim()
        const cleanCategory = extractStatusName(rawCategory)
        data.header.category = cleanCategory || rawCategory
        data.header.locations.category = leftLocation
      }

      // --> ISSN
      if (left.startsWith('ISSN')) {
        data.header.issn = left.split(':')?.[1]?.trim()
      }

      // --> Expires
      const expiresLine = EXPIRES_HEADER_RE.exec(left.trim())
      if (expiresLine) {
        const expires = parseExpiresDate(expiresLine.groups.date.trim().split(/\s{2,}/)[0])

        if (expires) {
          data.header.expires = expires.date
          data.header.expiresHasDay = expires.hasDay
        }
      }
    }

    // Text outside the references section, line by line, to find the draft labels it cites
    const textLines = []
    for (const line of rawText.split(/\r?\n/)) {
      const trimmedLine = line.trim()
      lineIdx++
      // Positions in the trimmed line are this much further in the line
      const indent = line.length - line.trimStart().length

      // Pages not numbered
      if (prevLine && !prevLine.includes('[Page') && line.includes('\f')) {
        data.possibleIssues.missingPageNumbering.push({ page: data.pageCount, lines: lineIdx })
      }

      lastLine = prevLine
      prevLine = line

      // Page Break
      // --------------------------------------------------------------
      if (line.indexOf('\f') >= 0) {
        data.pageCount++

        if (line.includes('[Page') && line.includes('\f')) {
          data.possibleIssues.pageLineWithFormFeed.push({ page: data.pageCount - 1, lines: lineIdx })
        }

        if (currentPageLineCount > MAX_PAGE_LENGTH) {
          data.possibleIssues.tooLongPages.push({ page: data.pageCount - 1, lines: currentPageLineCount })
        }
        currentPageLineCount = 0
        // In the table of contents, a new page starts with its running header unless this line holds it
        if (currentSection === 'toc') {
          tocRunningHeaderNext = !trimmedLine
        } else if (abstractRunningHeaderNext) {
          abstractRunningHeaderNext = !trimmedLine
        }
        continue
      } else {
        currentPageLineCount++
      }

      // Empty line
      // --------------------------------------------------------------
      if (!trimmedLine) {
        continue
      }

      // Check line spaces
      // (located where the first run of extra spaces starts)
      const spacing = SPACING_PATTERN.exec(line)
      if (spacing && !ID_INDICATOR_RE.test(trimmedLine)) {
        data.possibleIssues.linesWithSpaces.push({ line: lineIdx, pos: spacing.index + 3 })
      }

      // Code block detection
      if (/<CODE BEGINS>/i.test(trimmedLine)) {
        data.contains.codeBlocks = true
        inCodeBlock = true
      }

      if (/<CODE ENDS>/i.test(trimmedLine)) {
        inCodeBlock = false
      }

      // Check for inline code format outside code blocks
      // (an RFC 8792 folding header is not a code comment, even when it starts with "#")
      if (!inCodeBlock && !RFC8792_FOLDING_HEADER.test(line)) {
        const match = INLINE_CODE_FORMAT.exec(line)
        if (match) {
          // (located at the comment marker, after any indentation before a "#")
          data.possibleIssues.inlineCode.push({
            line: lineIdx,
            pos: match.index + match[0].search(/\S/) + 1
          })
        }
      }

      // Search for bad section title identations. Starts search after detecting abstract section to avoid false positives
      // (the line ending the table of contents is checked when it ends the table)
      if (currentSection !== 'toc') {
        data.possibleIssues.unexpectedIndentation.push(...unexpectedIndentation(line, lineIdx, lastLine))
      }

      // Extract rfc references from whole text except the reference section
      // (whether the line holds a bracketed reference is read once, not again for each reference on it)
      const lineHasBracketedRfc = BRACKETED_RFC_REFERENCE_RE.test(trimmedLine)
      while ((rfcMatch = RFC_REFERENCE_RE.exec(trimmedLine)) !== null) {
        const rfcNumber = rfcMatch[1] || rfcMatch[2]
        const rfcPos = indent + rfcMatch.index + 1
        if (currentSection !== 'references' || currentSubSection === 'appendix') {
          if (rfcNumber) {
            addLocation(locations, 'nonReferenceSectionRfc', rfcNumber, lineIdx, rfcPos)
          }
          if (rfcNumber && !seen.nonReferenceSectionRfc.has(rfcNumber)) {
            seen.nonReferenceSectionRfc.add(rfcNumber)
            data.extractedElements.nonReferenceSectionRfc.push(rfcNumber)
          }
        } else if (lineHasBracketedRfc) {
          if (rfcNumber) {
            addLocation(locations, 'referenceSectionRfc', rfcNumber, lineIdx, rfcPos)
          }
          if (rfcNumber && !seen.referenceSectionRfc.has(rfcNumber)) {
            seen.referenceSectionRfc.add(rfcNumber)
            data.extractedElements.referenceSectionRfc.push({
              value: rfcNumber,
              subsection: currentSubSection
            })
          }
        }

        // Detect bracketed RFC references
        // (in source code, one the references section does not declare is not reported: the RFC still counts as used)
        if (rfcMatch[0]) {
          if (BRACKETED_RFC_REFERENCE_RE.test(rfcMatch[0])) {
            if (currentSection === 'references') {
              data.extractedElements.bracketedRfcReferences.push(rfcMatch[0])
              addLocation(locations, 'bracketedRfcReferences', rfcMatch[0], lineIdx, rfcPos)
            } else if (!inCodeBlock) {
              data.extractedElements.bracketedRfcNonReferences.push(rfcMatch[0])
              addLocation(locations, 'bracketedRfcNonReferences', rfcMatch[0], lineIdx, rfcPos)
            }
          }
        }
      }

      if (currentSection !== 'references' || currentSubSection === 'appendix') {
        textLines.push(trimmedLine)
      }

      // Detect draft references
      while ((draftMatch = DRAFT_REFERENCE_RE_IN_TEXT.exec(trimmedLine)) !== null) {
        const draftName = draftMatch[0]
        const labelPos = indent + draftMatch.index + 1
        if (currentSection !== 'references' || currentSubSection === 'appendix') {
          // Brackets attached to the preceding text are as often a character class ("([0-9a-f])", "^[a-z]"),
          // an index ("a[0]") or ABNF as a citation ("([RRBNC])", "rights.[UN-HRC]", "SHA3-256[FIPS202]"):
          // kept aside until the declared references are known
          // Likewise for brackets standing on their own in source code, an ellipsis ("[...]"), a character class
          // ("[a-z]"), the keys of a YANG tree diagram list ("+--rw interface* [name]") or an ASN.1 tag ("[0] IMPLICIT")
          // And for a label that does not look like a citation where it is (see isCitationLikeLabel())
          if (!STANDALONE_LABEL_PREFIX_RE.test(trimmedLine.slice(0, draftMatch.index)) ||
            inCodeBlock || isNonCitationBracket(draftName, trimmedLine, draftMatch.index) ||
            !isCitationLikeLabel(draftName, line, lastLine)) {
            labelsIfDeclared.add(draftName)
            addLocation(labelsIfDeclaredLocations, 'labels', draftName, lineIdx, labelPos)
          } else {
            addLocation(locations, 'nonReferenceSectionDraftReferences', draftName, lineIdx, labelPos)
            if (!seen.nonReferenceSectionDraftReferences.has(draftName)) {
              seen.nonReferenceSectionDraftReferences.add(draftName)
              data.extractedElements.nonReferenceSectionDraftReferences.push(draftName)
            }
          }
        }
        // In the references section, only the label starting an entry declares a reference (see below)
      }

      if (STATUS_OF_THIS_MEMO_RE.test(trimmedLine)) {
        data.possibleIssues.isStatusOfThisMemoNumbered = true
      }

      if (FIRST_LINE_RE.test(trimmedLine) && lineIdx === 1) {
        data.possibleIssues.isPKorBM = true
      }

      if (TABLE_OF_CONTENTS.test(trimmedLine)) {
        data.possibleIssues.isTableOfContentsExists = true
      }

      // Check for references
      if (/\[RFC2119\]/i.test(trimmedLine)) {
        data.references.rfc2119 = true
      }
      if (/\[RFC8174\]/i.test(trimmedLine)) {
        data.references.rfc8174 = true
      }
      if (/\[BCP14\]/i.test(trimmedLine)) {
        data.references.bcp14 = true
      }

      // Check for keywords
      const keywordMatches = [...trimmedLine.matchAll(KEYWORDS_PATTERN)]
      keywordMatches.forEach(match => {
        data.extractedElements.keywords2119.push({ keyword: match[0], line: lineIdx })
        addLocation(locations, 'keywords2119', match[0], lineIdx, indent + match.index + 1)
      })

      // Check for invalid keyword combinations
      const invalidMatches = [...line.matchAll(INVALID_COMBINATIONS_PATTERN)]
      invalidMatches.forEach(match => {
        // (the match starts with the whitespace before the keyword)
        data.possibleIssues.misspeled2119Keywords.push({ invalidKeyword: match[0], line: lineIdx, pos: match.index + 2 })
      })

      // FQDN Domain extraction
      // A URL wrapped from the previous line takes the first word of this one:
      // "<https://www.rfc-" then "editor.org/info/rfc2119>." mentions no domain "editor.org"
      // An email address broken mid-word at the end of the line just before ("iesg@ie" then "tf.org")
      // is reported as such, and its second part is no domain mention
      let emailRest = openEmail?.line === lineIdx - 1 && trimmedLine.match(SPLIT_EMAIL_REST_RE)?.groups.rest
      if (emailRest && EMAIL_RE.test(openEmail.start + emailRest)) {
        data.extractedElements.splitEmailAddresses.push({
          address: openEmail.start + emailRest,
          parts: [openEmail.start, emailRest],
          line: openEmail.line,
          pos: openEmail.pos
        })
      } else {
        emailRest = null
      }
      const startEmail = line.length === SPLIT_LINE_LENGTH && line.match(SPLIT_EMAIL_START_RE)
      openEmail = startEmail
        ? { start: startEmail.groups.start, line: lineIdx, pos: line.length - startEmail.groups.start.length + 1 }
        : null
      const urlEnd = openUrl ? trimmedLine.search(/[\s>]/) : emailRest ? trimmedLine.search(/\s|$/) : 0
      const domainText = urlEnd < 0 ? '' : trimmedLine.slice(urlEnd)
      if (urlEnd < 0) {
        // The URL fills the line, and still runs on unless it ends there
        if (openUrl === 'bare' && !/[-/\\]$/.test(trimmedLine)) {
          openUrl = null
        }
      } else {
        openUrl = OPEN_BRACKETED_URL_RE.test(domainText) ? 'bracketed' : endsInOpenBareUrl(domainText) ? 'bare' : null
      }
      for (const match of domainText.matchAll(FQDN_RE)) {
        const domain = match.groups.domain.toLowerCase()
        addLocation(locations, 'fqdnDomains', domain, lineIdx, indent + urlEnd + match.index + 1)
        if (!seen.fqdnDomains.has(domain)) {
          seen.fqdnDomains.add(domain)
          data.extractedElements.fqdnDomains.push(domain)
        }
      }

      // IPv4 and IPv6 extraction
      const ipv4Matches = [...trimmedLine.matchAll(IPV4_LOOSE_RE)]
      if (ipv4Matches.length > 0) {
        ipv4Matches.forEach(match => {
          data.extractedElements.ipv4.push(match[0])
          addLocation(locations, 'ipv4', match[0], lineIdx, indent + match.index + 1)
        })
      }

      const ipv6Matches = [...trimmedLine.matchAll(IPV6_LOOSE_RE)]
      if (ipv6Matches.length > 0) {
        ipv6Matches.forEach(match => {
          data.extractedElements.ipv6.push(match[0])
          addLocation(locations, 'ipv6', match[0], lineIdx, indent + match.index + 1)
        })
      }

      // Header
      // --------------------------------------------------------------
      if (!markers.header.start) {
        // -> Running page header above the first-page header
        if (FIRST_LINE_RUNNING_HEADER_RE.test(trimmedLine) && RUNNING_HEADER_RE.test(trimmedLine)) {
          continue
        }
        // -> First Line
        markers.header.start = lineIdx
        markers.header.end = lineIdx
        const values = LINE_VALUES_EXTRACT_RE.exec(trimmedLine)
        // --> Source
        data.header.source = values?.groups.left
        extractHeaderLeftValues(values?.groups.left ?? trimmedLine, line)
        // --> Author
        data.header.authors.push({
          name: values?.groups.right
        })
        markers.header.lastAuthor = lineIdx
        continue
      } else if (!markers.header.closed) {
        // -> Blank line(s) followed by a line that isn't a header line: title
        if (lineIdx > markers.header.end + 1 && !isHeaderLine(line)) {
          markers.header.closed = true
          markers.title = lineIdx
          data.title = trimmedLine
        } else {
          markers.header.end = lineIdx

          // A header field indented by up to two spaces ("  Expires: November 2026") is a left column
          // Without trailing whitespace, which would leave the right column empty or end it in spaces
          const extractedValues = LINE_VALUES_EXTRACT_RE.exec(line.trimEnd())
          const leftColumnOnly = extractedValues && !extractedValues.groups.left.trim() && HEADER_FIELD_RE.test(line)
          const values = extractedValues && !leftColumnOnly ? extractedValues.groups : { left: trimmedLine, right: null }

          if (values.left) {
            extractHeaderLeftValues(values.left, line)
          }
          if (values.right) {
            // --> Date
            const dateValue = DATE_RE.exec(values.right)
            if (dateValue) {
              data.header.date = headerDate(dateValue)
              data.header.locations.date = { line: lineIdx, pos: line.lastIndexOf(values.right) + 1 }
            }

            if (!data.header.date) {
              // --> Author
              const authorNameValue = AUTHOR_NAME_RE.exec(values.right)
              if (authorNameValue) {
                // --> Blank line = Previous author(s) have no affiliation
                if (lineIdx > markers.header.lastAuthor + 1) {
                  data.header.authors.findLast(el => {
                    if (el.org || el.org === '') {
                      return true
                    } else {
                      el.org = ''
                      return false
                    }
                  })
                }

                // --> Author Name
                data.header.authors.push({
                  name: authorNameValue[0]
                })
              } else if (values.right) {
                // --> Author Org
                data.header.authors.findLast(el => {
                  if (el.org || el.org === '') {
                    return true
                  } else {
                    el.org = values.right
                    return false
                  }
                })
              }
              markers.header.lastAuthor = lineIdx
            }
          }
        }
      }
      if (COPYRIGHT_NOTICE_RE.test(trimmedLine)) {
        data.possibleIssues.isCopyrightNoticeNumbered = true
      }

      // Abstract
      // --------------------------------------------------------------
      // The abstract runs across blank lines and page breaks to the next heading: a line indented less
      // than its text that starts a paragraph, or one of the headings that follow it. Only the first
      // abstract heading counts: a body section can repeat it.
      if (!markers.abstract.start && (trimmedLine === 'Abstract' || ABSTRACT_RE.test(trimmedLine))) {
        markers.abstract.start = lineIdx
        currentSection = 'abstract'
        data.content.abstract = []
        if (ABSTRACT_RE.test(trimmedLine)) {
          data.possibleIssues.isAbstractNumbered = true
        }
      } else if (markers.abstract.start && !markers.abstract.closed) {
        // The page footer and the running header after it are not abstract text
        const isPageBreakLine = pageBreakLineType(line) === 'footer' || abstractRunningHeaderNext
        abstractRunningHeaderNext = pageBreakLineType(line) === 'footer'
        if (isPageBreakLine) {
          continue
        }
        const indent = line.length - line.trimStart().length
        const startsParagraph = !rawLines[lineIdx - 2]?.trim()
        abstractIndent ??= indent
        if (
          ABSTRACT_END_HEADING_RE.test(trimmedLine) ||
          (startsParagraph && indent < abstractIndent) ||
          (indent === 0 && SECTION_PATTERN.test(trimmedLine) && !TOC_PATTERN.test(trimmedLine)) ||
          getLooseHeadingLevel(trimmedLine, indent, lastLine) === 'section'
        ) {
          markers.abstract.end = lineIdx - 1
          markers.abstract.closed = true
        }
      }

      // Header lines belong to no section
      if (!markers.header.closed) {
        continue
      }

      // Table of Contents
      // --------------------------------------------------------------
      // Entries are indented, wrap onto further lines and, in an unpaginated document, carry no page
      // numbers. The table ends at the first heading of the body: a line at the margin that is not an
      // entry, or a repeat of the first entry when the body headings are indented too.
      if (!markers.toc.start && TABLE_OF_CONTENTS.test(line)) {
        markers.toc.start = lineIdx
        currentSection = 'toc'
        continue
      } else if (currentSection === 'toc' && !markers.toc.closed) {
        const entryTitle = tocEntryTitle(trimmedLine)
        // The running header after a page footer may lack a date
        const isPageBreakLine = Boolean(pageBreakLineType(line)) || tocRunningHeaderNext
        const isEntry = /^\s/.test(line) || TOC_PATTERN.test(line.trimEnd())
        if (entryTitle === firstTocEntry || (!isEntry && !isPageBreakLine)) {
          markers.toc.closed = true
          markers.toc.end = lineIdx - 1
          currentSection = null
          data.possibleIssues.unexpectedIndentation.push(...unexpectedIndentation(line, lineIdx, lastLine))
        } else {
          tocRunningHeaderNext = pageBreakLineType(line) === 'footer'
          if (!isPageBreakLine) {
            firstTocEntry ??= entryTitle
          }
          continue
        }
      }

      // Other Sections
      // --------------------------------------------------------------

      // A line of the entries of the references section that starts with a number is a wrapped line of an
      // entry ("2025. ISBN 978-1-936213-15-1), September 2025,"), not the heading of the next section, when
      // it is indented further than the heading of the references section and continues the line above
      // (a heading starts a paragraph); in an appendix, such a line still ends the section as before
      const isWrappedLine = () => currentSection === 'references' &&
        indent > referencesHeadingIndent && Boolean(rawLines[lineIdx - 2]?.trim())
      const isWrappedEntryLine = () => currentSubSection !== 'appendix' && isWrappedLine()
      // The abstract ends only where its own rule above finds a heading: a line of it that starts with a number
      // and a period is a wrapped line of its text ("   8613.  Furthermore, this document updates RFC 8768"),
      // an item of a numbered list in it, or its own numbered heading ("1.  Abstract")
      const isAbstractTextLine = () => currentSection === 'abstract' && !markers.abstract.closed
      // A heading numbered without the full stop after its number, or "N.0" (getLooseHeadingLevel)
      const looseHeadingLevel = getLooseHeadingLevel(trimmedLine, indent, lastLine)
      // A numbered section heading ("8.  Acknowledgements", "8 Acknowledgements", "8.0 Acknowledgements")
      const isNumberedSectionHeading = () => {
        if (SECTION_PATTERN.test(trimmedLine)) {
          return !TOC_PATTERN.test(trimmedLine) && !isWrappedEntryLine()
        }
        return looseHeadingLevel === 'section'
      }

      // An unnumbered references heading sits at the margin, or is in capitals (old RFCs): an indented
      // "references" is a wrapped line of a sentence, a definition-list term or the end of a wrapped heading
      const isSectionHeading = ({ name, regex }) => {
        if (!regex.test(trimmedLine)) {
          return false
        }
        // -> The title of a required section may go on after its name, but not into the dot leaders and page
        //    number of an entry of a table of contents the parser didn't recognise ("9. Security
        //    Considerations......... 21" of RFC 1155)
        if (Object.hasOwn(REQUIRED_SECTION_TITLES, name) && TOC_PATTERN.test(trimmedLine)) {
          return false
        }
        // -> A number without its full stop, or "N.0", only where such a heading can be
        if (isLooselyNumbered(trimmedLine)) {
          return looseHeadingLevel === 'section'
        }
        const isNumbered = /^\d/.test(trimmedLine)
        if (name !== 'references' || indent === 0 || isNumbered) {
          return true
        }
        return trimmedLine === trimmedLine.toUpperCase()
      }

      // An unnumbered heading of a section after the references section ("Acknowledgements", "Contributors",
      // "Appendix A.  Examples", "A.  Examples", "Index"): at the indentation of the References heading or
      // less, starting a paragraph, and not a references heading ("Normative References"). An appendix
      // heading is recognised by isAppendixHeading; any other starts with a letter, holds no comma, doesn't
      // end in sentence punctuation and the line after it isn't indented further, unlike prose or a
      // reference entry at the margin
      const isHeadingAfterReferences = () => {
        if (currentSection !== 'references' || indent > referencesHeadingIndent) {
          return false
        }
        if (!startsParagraph(lastLine) || pageBreakLineType(line) || UNDATED_RUNNING_HEADER_RE.test(trimmedLine)) {
          return false
        }
        const isReferencesHeading = REFERENCE_HEADING_RE.test(trimmedLine) ||
          subsectionMatchers.some(({ regex }) => regex.test(trimmedLine))
        if (isReferencesHeading) {
          return false
        }
        if (isAppendixHeading(trimmedLine, indent, lastLine)) {
          return true
        }
        const next = rawLines[lineIdx] ?? ''
        const nextIndentedFurther = next.trim() !== '' && next.length - next.trimStart().length > indent
        const headingLike = /^[A-Za-z]/.test(trimmedLine) && !/,\s|[.,;]$/.test(trimmedLine) && !TOC_PATTERN.test(trimmedLine)
        return headingLike && !nextIndentedFurther
      }

      // Section detection and content assignment
      if ((sectionMatchers.some(isSectionHeading) || AUTHOR_SECTION_RE.test(trimmedLine)) && !ABSTRACT_RE.test(trimmedLine)) {
        const matchedSection = sectionMatchers.find(isSectionHeading)

        if (currentSection && !markers[currentSection].closed) {
          markers[currentSection].end = lineIdx - 1
          markers[currentSection].closed = true
        }

        if (matchedSection) {
          currentSection = matchedSection.name
          if (currentSection === 'references') {
            referencesHeadingIndent = indent
            // Entries before any subsection heading, or in a References section without one, are unclassified
            currentSubSection = 'unclassified_references'
          }
          markers[currentSection].start = lineIdx
          markers[currentSection].closed = false
        } else {
          currentSection = null
        }
      } else if ((isNumberedSectionHeading() && !isAbstractTextLine()) || isHeadingAfterReferences()) {
        if (currentSection && !markers[currentSection].closed) {
          markers[currentSection].end = lineIdx - 1
          markers[currentSection].closed = true
        }

        currentSection = null
      }

      // Sub section detection: in an appendix, a wrapped line of prose starting with a section number
      // ("11.2.  Partial-failure semantics ...") is no heading; an appendix heading is recognised by isAppendixHeading
      const appendixHeading = isAppendixHeading(trimmedLine, indent, lastLine)
      let matchedSubsection = subsectionMatchers.find(({ regex }) => regex.test(trimmedLine))
      // -> An unnumbered references heading ("Normative References") only where a heading can start, as the
      //    downref check reads it, not a wrapped line of an entry or of prose that reads the same
      const unnumbered = !/^\d/.test(trimmedLine)
      if (matchedSubsection && unnumbered && !startsHeading(lastLine, rawLines[lineIdx - 3])) {
        matchedSubsection = undefined
      }
      // -> A number without its full stop ("7.1 Other References") only where such a heading can be
      if (matchedSubsection && isLooselyNumbered(trimmedLine) && !looseHeadingLevel) {
        matchedSubsection = undefined
      }
      if (appendixHeading) {
        matchedSubsection = { name: 'appendix' }
      }
      const isWrappedAppendixLine = currentSubSection === 'appendix' && isWrappedLine()
      if (isWrappedAppendixLine) {
        // -> Still in the appendix
      } else if ((SUBSECTION_PATTERN.test(trimmedLine) && !TOC_PATTERN.test(trimmedLine)) || looseHeadingLevel === 'subsection') {
        if (matchedSubsection) {
          currentSubSection = matchedSubsection.name
        } else if (currentSection === 'references') {
          currentSubSection = 'unclassified_references'
        } else {
          currentSubSection = null
        }
      } else if (!TOC_PATTERN.test(trimmedLine) && matchedSubsection) {
        currentSubSection = matchedSubsection.name
      }

      // Add content to the current section
      if (currentSection && markers[currentSection].start && !markers[currentSection].closed) {
        data.content[currentSection].push(trimmedLine)
        if (currentSection === 'references') {
          referenceLineOrigins.push(lineStarts[lineIdx - 1] + indent)
          const subsectionHeading = matchedSubsection?.name ?? null
          referenceLines.push({ line: lineIdx, indent, text: trimmedLine, subsection: currentSubSection, subsectionHeading })
        }
      }
    }

    // Close the last section
    if (currentSection && !markers[currentSection].closed) {
      markers[currentSection].end = lineIdx
      markers[currentSection].closed = true
    }

    data.markers = markers

    // Draft labels cited in the text, compared without spaces: a label may be wrapped at a hyphen or after
    // "I-D." ("[I-\n D.ietf-foo-bar]")
    const draftLabelText = textLines.join('\n').replace(/-\n/g, '-').replace(/\.\n/g, '.')
    for (const match of draftLabelText.matchAll(DRAFT_LABEL_RE_IN_TEXT)) {
      const label = match[0].replace(/\s+/g, '')
      if (!seen.nonReferenceSectionDraftLabels.has(label)) {
        seen.nonReferenceSectionDraftLabels.add(label)
        data.extractedElements.nonReferenceSectionDraftLabels.push(label)
      }
    }
    // Drafts the text names, without their version, other than this document
    // (also as an unbracketed label: "as defined in I-D.ietf-foo-bar")
    const namedDrafts = [...draftLabelText.matchAll(ENTRY_DRAFT_RE)].map(([name]) => name)
    namedDrafts.push(...[...draftLabelText.matchAll(/\bI-D\.(?:draft-)?([a-z0-9]+(?:-[a-z0-9]+)+)/gi)].map(match => `draft-${match[1]}`))
    for (const name of namedDrafts) {
      const draft = name.toLowerCase().replace(/-\d\d$/, '')
      if (draft !== data.slug?.toLowerCase().replace(/-\d\d$/, '') && !seen.nonReferenceSectionDraftNames.has(draft)) {
        seen.nonReferenceSectionDraftNames.add(draft)
        data.extractedElements.nonReferenceSectionDraftNames.push(draft)
      }
    }

    // Entries of the references section, and what each cites
    // (an entry is located at its label; a label listed again, in another subsection, is located each time)
    const entryDrafts = []
    const entrySpans = []
    const declaredLabels = new Set()
    for (const { entry, line, pos, lastLine, text } of extractReferenceEntries(referenceLines, data.slug)) {
      entrySpans.push({ label: entry.value, line, pos, lastLine, text })
      for (const draft of entry.drafts) {
        entryDrafts.push({ draft, subsection: entry.subsection, line, pos })
      }
      addLocation(locations, 'referenceEntries', entry.value, line, pos)
      data.extractedElements.referenceEntries.push(entry)
      // Only the label starting an entry declares a reference: a bracketed text inside an entry, even at the
      // start of a wrapped line, is part of it ("[Online]. Available:", a legal citation's year, "[2021] EWCA
      // Crim 577"). Labels of entries in an appendix, and labels of RFCs and drafts, are not declared here.
      if (entry.subsection !== 'appendix' && DECLARED_LABEL_RE.test(entry.value)) {
        addLocation(locations, 'referenceSectionDraftReferences', entry.value, line, pos)
        if (!declaredLabels.has(entry.value)) {
          declaredLabels.add(entry.value)
          data.extractedElements.referenceSectionDraftReferences.push({ value: entry.value, subsection: entry.subsection })
        }
      }
    }

    // A label where brackets are often not a citation is one when the references section declares it
    for (const label of labelsIfDeclared) {
      if (declaredLabels.has(label) && !seen.nonReferenceSectionDraftReferences.has(label)) {
        seen.nonReferenceSectionDraftReferences.add(label)
        data.extractedElements.nonReferenceSectionDraftReferences.push(label)
      }
      if (declaredLabels.has(label)) {
        locations.nonReferenceSectionDraftReferences[label] = [...getLocations({ data }, 'nonReferenceSectionDraftReferences', label), ...labelsIfDeclaredLocations.labels[label]]
          .sort((a, b) => a.line - b.line || a.pos - b.pos)
      }
    }

    // Labels not declared that are not reported as missing references: a number when the document cites
    // its references by name (an array index, a list item...), an RFC Editor placeholder for the RFC
    // number of this or a companion document ("[RFCXXXX]"), which gets its own comment
    const citesByName = (declaredLabels.size > 0 || data.extractedElements.referenceSectionRfc.length > 0) &&
      ![...declaredLabels].some((label) => NUMERIC_LABEL_RE.test(label))
    data.extractedElements.nonReferenceSectionDraftReferences = data.extractedElements.nonReferenceSectionDraftReferences.filter((label) => {
      if (declaredLabels.has(label)) return true
      if (PLACEHOLDER_REFERENCE_RE.test(label)) {
        data.extractedElements.placeholderReferences.push(label)
        locations.placeholderReferences[label] = locations.nonReferenceSectionDraftReferences[label]
        delete locations.nonReferenceSectionDraftReferences[label]
        return false
      }
      if (citesByName && NUMERIC_LABEL_RE.test(label)) {
        delete locations.nonReferenceSectionDraftReferences[label]
        return false
      }
      return true
    })

    // Extracting draft references from reference section
    const refLines = data.content.references
    const subsectionHeadings = referenceLines.map((l) => l.subsectionHeading)
    const linkedDrafts = []
    extractDraftsBySubsection(refLines, referenceLineOrigins, subsectionHeadings, (draft, offset, subsection, ietf) => {
      linkedDrafts.push({ value: draft, subsection, ietf, ...locateOffset(offset) })
    })
    // Entry each line of the references section is part of (the first listed, if several)
    const spanByLine = new Map()
    for (const span of entrySpans) {
      for (let line = span.line; line <= span.lastLine; line++) {
        if (!spanByLine.has(line)) {
          spanByLine.set(line, span)
        }
      }
    }
    // Revisions each entry names the drafts linked from it with, by entry, then by draft name in lowercase: the
    // text of an entry is read once for all the drafts linked from it
    const revisionsNamedInEntries = (links, outsideLinks) => {
      const draftsBySpan = new Map()
      for (const { span, draft } of links) {
        if (!draftsBySpan.has(span)) {
          draftsBySpan.set(span, new Set())
        }
        draftsBySpan.get(span).add(draft)
      }
      const revisionsBySpan = new Map()
      for (const [span, drafts] of draftsBySpan) {
        const revisions = draftRevisionsInEntry(span.text, drafts, { outsideLinks })
        revisionsBySpan.set(span, revisions)
      }
      return revisionsBySpan
    }
    // -> An entry linking to a revision of a draft on an IETF host while its text, outside links, names another
    // revision of it ("draft-foo-23" and a link to draft-foo-17): one per entry, located at its label
    const linksWithRevision = []
    for (const linked of linkedDrafts) {
      const [, draft, revision] = /^(.*)-([0-9]{2})$/.exec(linked.value) ?? []
      if (!revision || !linked.ietf) {
        continue
      }
      const span = spanByLine.get(linked.line)
      if (!span) {
        continue
      }
      linksWithRevision.push({ linked, span, draft, revision })
    }
    const revisionsOutsideLinks = revisionsNamedInEntries(linksWithRevision, true)
    // -> The mismatch reported for each entry, and the drafts it lists, by the entry's label position
    const mismatchByEntry = new Map()
    for (const { linked, span, draft, revision } of linksWithRevision) {
      const namedInText = revisionsOutsideLinks.get(span).get(draft.toLowerCase())
      const named = [...new Set(namedInText.map((el) => el.revision))]
      if (!named.some((el) => el !== revision)) {
        continue
      }
      const entryKey = `${span.line}:${span.pos}`
      let entryMismatch = mismatchByEntry.get(entryKey)
      if (!entryMismatch) {
        const mismatch = { entry: span.label, line: span.line, pos: span.pos, drafts: [] }
        data.extractedElements.draftRevisionMismatches.push(mismatch)
        entryMismatch = { mismatch, linked: new Set() }
        mismatchByEntry.set(entryKey, entryMismatch)
      }
      if (!entryMismatch.linked.has(linked.value)) {
        entryMismatch.linked.add(linked.value)
        const namedDrafts = named.map((el) => `${draft}-${el}`)
        entryMismatch.mismatch.drafts.push({ linked: linked.value, named: namedDrafts })
      }
    }
    // -> A link without a revision ("https://datatracker.ietf.org/doc/draft-foo/") in an entry whose text names
    // the draft with one ("draft-foo-10") cites that revision, located where the text names it. A link with a
    // revision is taken as it is, whatever revision the text gives.
    const linksWithoutRevision = []
    for (const link of linkedDrafts) {
      if (/-[0-9]{2}$/.test(link.value)) {
        continue
      }
      const span = spanByLine.get(link.line)
      if (!span) {
        continue
      }
      linksWithoutRevision.push({ link, span, draft: link.value })
    }
    const revisionsInEntries = revisionsNamedInEntries(linksWithoutRevision, false)
    for (const { link, span, draft } of linksWithoutRevision) {
      const named = revisionsInEntries.get(span).get(draft.toLowerCase())
      if (named.length > 0 && named.every((el) => el.revision === named[0].revision)) {
        const { revision, line, pos } = named[0]
        link.value = `${link.value}-${revision}`
        link.line = line
        link.pos = pos
      }
    }
    const draftsBySub = []
    // Drafts already recorded, by subsection ("normative_references draft-foo-01"), and the places already
    // located for each ("draft-foo-01 120:4")
    const recordedDrafts = new Set()
    const locatedDrafts = new Set()
    for (const { value, subsection, line, pos } of linkedDrafts) {
      const locationKey = `${value} ${line}:${pos}`
      if (!locatedDrafts.has(locationKey)) {
        locatedDrafts.add(locationKey)
        addLocation(locations, 'draftStatusReferences', value, line, pos)
      }
      const draftKey = `${subsection} ${value}`
      if (!recordedDrafts.has(draftKey)) {
        recordedDrafts.add(draftKey)
        draftsBySub.push({ value, subsection })
      }
    }
    data.extractedElements.draftStatusReferences.push(...draftsBySub)
    // Drafts an entry names without a link to them, located at the entry's label
    const draftBase = (name) => name.toLowerCase().replace(/-(?:[0-9]{2}|latest)$/, '')
    // -> Names of the drafts linked to, by subsection, sorted: the names starting with a name follow it directly
    const linkedBases = new Map()
    for (const { value, subsection } of draftsBySub) {
      if (!linkedBases.has(subsection)) {
        linkedBases.set(subsection, [])
      }
      linkedBases.get(subsection).push(draftBase(value))
    }
    for (const bases of linkedBases.values()) {
      bases.sort()
    }
    const linksToName = (subsection, base) => {
      const bases = linkedBases.get(subsection) ?? []
      const index = sortedIndex(bases, base)
      return index < bases.length && bases[index].startsWith(base)
    }
    for (const { draft, subsection, line, pos } of entryDrafts) {
      if (subsection === 'appendix') {
        continue
      }
      const base = draftBase(draft)
      if (linksToName(subsection, base)) {
        continue
      }
      addLocation(locations, 'draftStatusReferences', draft, line, pos)
      const draftKey = `${subsection} ${draft}`
      if (!recordedDrafts.has(draftKey)) {
        recordedDrafts.add(draftKey)
        data.extractedElements.draftStatusReferences.push({ value: draft, subsection })
      }
    }
  } catch (err) {
    throw new ValidationError('TXT_PARSING_FAILED', `Error while parsing Line ${lineIdx}: ${err.message}`)
  }

  return {
    // Default to a draft when the header indicates neither a draft nor an RFC
    docKind: docKind ?? 'draft',
    body: rawText,
    data,
    filename,
    type: 'txt'
  }
}

/**
 * Function to check if at least one match is found among the specified groups of patterns in the text
 *
 * @param {string} text Normalized text
 * @param {...Array<RegExp>} regexGroups Arrays of patterns to check
 * @returns {boolean} Whether at least one match is found
 */
function hasBoilerplateMatch (text, ...regexGroups) {
  for (const group of regexGroups) {
    let matchCount = 0
    for (const part of group) {
      if (part.test(text)) {
        matchCount++
      } else {
        break
      }
    }
    if (matchCount > 0) {
      return true
    }
  }
  return false
}

/**
 * Extract the RFC numbers listed in the value of a field ("Updates: 1234, 5678"): the rest of the line
 * up to its right column, then each line indented under the value as long as the list goes on (wrapped
 * lists), never the next header field, the right column (authors, date) or anything after a blank line
 *
 * @param {string} text Text to extract RFC numbers from, in lines as in the document
 * @param {RegExp} regex Global pattern matching the field name and its colon
 * @returns {{rfcWithPrefix: Array<string>, plainNumbers: Array<string>, indexes: Array<number>}} Extracted RFC numbers,
 *   those written with an "RFC" prefix, and the index in the text of each of the plain numbers
 */
function extractRfcNumbers (text, regex) {
  const matches = {
    rfcWithPrefix: [],
    plainNumbers: [],
    indexes: []
  }

  const addList = (offset, rfcList) => {
    for (const numberMatch of rfcList.matchAll(/\b(RFC\s*[0-9]+|[0-9]+)\b/gi)) {
      const num = numberMatch[0].trim()
      if (/^RFC\s*[0-9]+$/i.test(num)) {
        matches.rfcWithPrefix.push(num)
        matches.plainNumbers.push(num.replace(/^RFC\s*/i, ''))
      } else {
        matches.plainNumbers.push(num)
      }
      matches.indexes.push(offset + numberMatch.index)
    }
  }

  // Line of the text starting at an offset: where it ends, and its left column from a given offset
  const lineAt = (lineStart, from = lineStart) => {
    const newline = text.indexOf('\n', lineStart)
    const end = newline === -1 ? text.length : newline
    const rest = text.slice(from, end)
    const valueStart = from + (rest.length - rest.trimStart().length)
    const value = text.slice(valueStart, end)
    const gap = value.search(COLUMN_GAP_RE)
    return { end, valueStart, left: (gap === -1 ? value : value.slice(0, gap)).trimEnd() }
  }

  let match
  while ((match = regex.exec(text)) !== null) {
    const lineStart = text.lastIndexOf('\n', match.index) + 1
    const fieldColumn = match.index - lineStart
    let line = lineAt(lineStart, match.index + match[0].length)
    const valueColumn = line.valueStart - lineStart
    // The value goes on in the left column of the lines indented under it, as long as each line ends in the list
    while (true) {
      const rfcList = line.left.match(RFC_LIST_RE)?.[0] ?? ''
      if (rfcList) addList(line.valueStart, rfcList)
      if (rfcList.trimEnd().length !== line.left.length || line.end >= text.length) break
      const next = lineAt(line.end + 1)
      const indent = next.valueStart - (line.end + 1)
      if (!next.left || HEADER_FIELD_RE.test(text.slice(line.end + 1, next.end)) ||
        indent <= fieldColumn || indent > valueColumn + 2) break
      line = next
    }
  }

  return matches
}

/**
 * Extracts the clean status name from a given status text using predefined regular expressions.
 *
 * This function iterates through an array of predefined RFC statuses, each containing
 * a name, regex pattern, and category. It tests the given status text against each regex
 * and returns the corresponding clean status name if a match is found.
 *
 * @param {string} statusText - The raw status text to be processed (e.g., "Standards Track Juniper Networks").
 * @returns {string|null} - The clean name of the status (e.g., "Proposed Standard") if matched,
 *                          or `null` if no matching status is found.
 *
 * Example:
 * const rawStatus = "Standards Track Juniper Networks";
 * const cleanStatus = extractStatusName(rawStatus);
 * console.log(cleanStatus); // Output: "Proposed Standard"
 */
function extractStatusName (statusText) {
  for (const status of rfcStatusHierarchy) {
    if (status.regex.test(statusText)) {
      return status.name
    }
  }
  return null
}

/**
 * Whether a bracketed text is a character range or class rather than a citation label:
 * ranges in order between characters of a kind, with nothing else than single characters between them
 * ("[a-z]", "[0-9A-Fa-f]", "[a-z0-9-]", but not "[I-D]" or "[SP800-38D]"), or a letter in both cases ("[Ee]")
 *
 * @param {string} label Bracketed text ("[a-z]")
 * @returns {boolean} Whether it is a character range or class
 */
function isCharacterClass (label) {
  const pair = label.match(CASE_PAIR_CLASS_RE)
  if (pair) {
    return pair[1] !== pair[2] && pair[1].toLowerCase() === pair[2].toLowerCase()
  }
  const content = label.slice(1, -1)
  const ranges = content.match(CHARACTER_RANGE_RE) ?? []
  if (!ranges.length || ranges.some((range) => range[0] > range[2])) return false
  return !/[A-Za-z0-9]{2}/.test(content.replace(CHARACTER_RANGE_RE, ' '))
}

/**
 * Whether a bracketed text standing on its own is, from its line, not meant as a citation:
 * an ellipsis, a command-line option or range, a character range or class, the keys of a YANG tree diagram list or an ASN.1 tag
 *
 * @param {string} label Bracketed text ("[name]")
 * @param {string} line Trimmed line holding it
 * @param {number} index Position of the bracketed text in the line
 * @returns {boolean} Whether it is not meant as a citation
 */
function isNonCitationBracket (label, line, index) {
  if (ELLIPSIS_LABEL_RE.test(label) || OPTION_OR_RANGE_LABEL_RE.test(label) || isCharacterClass(label) ||
    YANG_TREE_LIST_LINE_RE.test(line) || YANG_TREE_KEYS_LINE_RE.test(line)) {
    return true
  }
  if (!NUMERIC_LABEL_RE.test(label)) return false
  const before = line.slice(0, index)
  const after = line.slice(index + label.length)
  return ASN1_TAGGING_AFTER_RE.test(after) || (ASN1_COMPONENT_BEFORE_RE.test(before) && ASN1_TYPE_AFTER_RE.test(after))
}

/**
 * Whether a bracketed text standing on its own looks like a citation where it is: a number (see the
 * numeric labels left out once the declared references are known), a placeholder for the RFC number of
 * this or a companion document, the label of a BCP or STD, or a label named the way references are
 * ("[TLS]", "[Kent2020]") in prose, outside a figure, a table, an example or code. A single letter or a
 * short node name ("[N]", "[P1]"), a word in lower case ("[false]") and a placeholder for text still to be
 * written ("[TODO]", "[TBD1]") are not citations. A line holding nothing but labels is prose only when it
 * goes on with the paragraph of the line before it ("information does not affect the service rendered.\n
 * [TS32240]"), not when it stands on its own or in a figure ("[LEXER]")
 *
 * @param {string} label Bracketed text ("[name]")
 * @param {string} line Line holding it, as is
 * @param {string|null} previousLine The line before it, as is
 * @returns {boolean} Whether it looks like a citation
 */
function isCitationLikeLabel (label, line, previousLine) {
  if (NUMERIC_LABEL_RE.test(label) || PLACEHOLDER_REFERENCE_RE.test(label) || BCP_STD_LABEL_RE.test(label)) {
    return true
  }
  if (!NAME_LIKE_LABEL_RE.test(label) || TODO_LABEL_RE.test(label)) {
    return false
  }
  const trimmedLine = line.trim()
  if (FIGURE_LINE_RE.test(trimmedLine)) {
    return false
  }
  if (!LABELS_ONLY_LINE_RE.test(trimmedLine)) {
    return true
  }
  if (startsParagraph(previousLine) || FIGURE_LINE_RE.test(previousLine.trim())) {
    return false
  }
  const indent = line.length - line.trimStart().length
  const previousIndent = previousLine.length - previousLine.trimStart().length
  return indent === previousIndent
}

/**
 * Recognise the lines a paginated plaintext document repeats at each page break:
 * the page footer ending in "[Page N]" and the running header that ends with the
 * document date ("July 2026", "21 July 2026", "July 21, 2026", "July 21,2026", "July, 2026").
 * A running header is only meaningful as the first non-blank line after a footer.
 *
 * @param {string} line A single line of text
 * @returns {('footer'|'header'|null)} The kind of page break line, or null
 */
export function pageBreakLineType (line) {
  if (PAGE_FOOTER_RE.test(line)) return 'footer'
  if (RUNNING_HEADER_RE.test(line)) return 'header'
  return null
}

/**
 * Section titles indented on a line, located at the first non-blank character
 *
 * @param {string} line A single line of text
 * @param {number} lineIdx Line number
 * @returns {Array<{name: string, line: number, pos: number}>} One issue per indented section title found
 */
function unexpectedIndentation (line, lineIdx, lastLine) {
  const indent = line.length - line.trimStart().length
  return sectionIndentationRules
    .filter(({ regex, appendix }) => {
      if (appendix) {
        return indent > 0 && isAppendixHeading(line.trim(), indent, lastLine)
      }
      return regex.test(line)
    })
    .map(({ name }) => ({ name, line: lineIdx, pos: indent + 1 }))
}

/**
 * Find the names of drafts in an entry's text, as /\bdraft-[a-z0-9]+(?:-[a-z0-9]+)+(?![a-z0-9_+-])/gi finds them
 *
 * That pattern reads a run of hyphenated words on to its end again from every "draft-" in it when the run
 * goes on with one of those characters ("draft-draft-...-draft-+"), in time growing with the square of its
 * length. A name ends where the longest match of ENTRY_DRAFT_RE ends, so checking the character after
 * that match finds the same names, reading the run once
 *
 * @param {string} text Text of a reference entry
 * @returns {string[]} Draft names, in order, repeats included
 */
function findEntryDraftNames (text) {
  const names = []
  for (const match of text.matchAll(ENTRY_DRAFT_RE)) {
    const next = text.charAt(match.index + match[0].length)
    if (!NAME_GOES_ON_RE.test(next)) {
      names.push(match[0])
    }
  }
  return names
}

/**
 * Find the links in angle brackets that name a draft, as matchAll() with the pattern DRAFT_URL_PATTERN (flags
 * "gid") finds them, reading each character a bounded number of times (see LINK_RUN_RE)
 *
 * @param {string} text Text to search
 * @returns {RegExpExecArray[]} Matches of DRAFT_URL_PATTERN, with their indices
 */
function findDraftLinks (text) {
  const draftLinkRe = new RegExp(DRAFT_URL_PATTERN, 'yid')
  const links = []
  for (const run of text.matchAll(LINK_RUN_RE)) {
    const start = run[0].search(LINK_START_RE)
    if (start < 0) {
      continue
    }
    draftLinkRe.lastIndex = run.index + start
    const link = draftLinkRe.exec(text)
    if (link !== null) {
      links.push(link)
    }
  }
  return links
}

/**
 * Whether a line ends in a bare URL broken after a hyphen, a slash or a folding backslash
 * ("https://json-"), to continue on the next line
 *
 * @param {string} text The text of the line
 * @returns {boolean} Whether its last word is such a URL
 */
function endsInOpenBareUrl (text) {
  const lastWord = text.match(LAST_URL_WORD_RE)[0]
  // Checked first: when the word ends this way, the first "://" with a scheme decides the match
  if (!OPEN_URL_END_RE.test(lastWord)) {
    return false
  }
  return OPEN_BARE_URL_RE.test(lastWord)
}

/**
 * Title of a table of contents entry, without its dot leaders and page number
 *
 * @param {string} line A trimmed line of the table of contents
 * @returns {string} The entry title, with its whitespace collapsed
 */
function tocEntryTitle (line) {
  return line.replace(TOC_PAGE_NUMBER_RE, '').replace(/\s+/g, ' ')
}

/**
 * Whether a line after a blank line in the first-page header still belongs to the header
 *
 * @param {string} line A single line of text
 * @returns {boolean} True for a header line, false for the title or the first body line
 */
function isHeaderLine (line) {
  const expandedLine = line.replace(/\t/g, '        ').trimEnd()
  if (HEADER_RIGHT_COLUMN_ONLY_RE.test(expandedLine) || HEADER_FIELD_RE.test(expandedLine)) {
    return true
  }
  const twoColumns = HEADER_TWO_COLUMNS_RE.exec(expandedLine)
  return Boolean(twoColumns) && twoColumns[0].length >= HEADER_RIGHT_COLUMN_START
}

/**
 * Day, month and year of a header date matched by DATE_RE
 *
 * @param {RegExpExecArray} match DATE_RE match
 * @returns {{day: number, month: string, year: number}} Date parts (day is NaN when the date has none)
 */
function headerDate ({ groups }) {
  // -> The day comes before the month ("19 April 2026") or after it ("April 19, 2026")
  const dayText = groups.day ?? groups.dayAfter
  return {
    day: parseInt(dayText, 10),
    month: groups.month,
    year: parseInt(groups.year, 10)
  }
}

/**
 * Parse an expiry date as written in a draft's header or page footer
 *
 * @param {string} text Text containing the date
 * @returns {{date: DateTime, hasDay: boolean}|null} The date (the 1st of the month when no day is given), or null
 */
function parseExpiresDate (text) {
  const match = text && EXPIRES_DATE_RE.exec(text)
  if (!match) return null

  const { iso, month, year } = match.groups
  const day = match.groups.day ?? match.groups.dayAfter
  const date = iso
    ? DateTime.fromISO(iso, { zone: 'utc' })
    : DateTime.fromFormat(`${day ?? 1} ${month.slice(0, 3)} ${year}`, 'd LLL yyyy', { zone: 'utc' })

  return date.isValid ? { date, hasDay: Boolean(iso || day) } : null
}

/**
 * Extract the document name (with its revision) from the first page
 *
 * The first page is the text up to the first form feed, or the first 56 lines when there is none.
 * When no name with a revision is found there, a name without one in the first 80 lines is returned
 * (without any .txt extension), so that its missing revision is reported against the filename.
 * Unlike Datatracker, Obsoletes/Updates/Replaces header lines are skipped: they name other documents.
 *
 * @param {string} rawText Input text
 * @returns {{name: string, location: {line: number, pos: number}}|null} Document name, and where it starts
 *   (1-based, the lines being those of the parser, split at "\r?\n"), or null if none was found
 */
function extractDraftName (rawText) {
  const toText = lines => lines.map(line => OTHER_DOCUMENTS_HEADER_RE.test(line) ? '' : line.trimEnd()).join('\n')
  // Lines are split as Datatracker's PlaintextDraft splits them, which turns a lone CR into a line break too,
  // so that the name found is the one Datatracker finds. The locations returned are on the parser's lines
  // (split at "\r?\n" only), from where each line found here starts in the text (documentLocation)
  const { lines, starts } = splitDatatrackerLines(rawText)
  let firstPageLines = lines.slice(0, FIRST_PAGE_FALLBACK_LINES)
  if (rawText.includes('\f')) {
    firstPageLines = splitDatatrackerLines(rawText.split('\f')[0]).lines
  }
  const documentLocation = (text, index) => {
    const { line, pos } = offsetLocation(lineStartOffsets(text), index)
    return offsetLocation(lineStartOffsets(rawText), starts[line - 1] + pos - 1)
  }
  const firstPage = toText(firstPageLines)
  const match = findDraftName(firstPage)
  if (match) {
    return { name: `${match[1]}-${match[2]}`, location: documentLocation(firstPage, match.index) }
  }
  const fallbackText = toText(lines.slice(0, DRAFT_NAME_NO_REVISION_LINES))
  const nameWithoutRevision = DRAFT_NAME_NO_REVISION_RE.exec(fallbackText)
  if (!nameWithoutRevision) {
    return null
  }
  return { name: nameWithoutRevision[0].replace(/\.txt$/, ''), location: documentLocation(fallbackText, nameWithoutRevision.index) }
}

/**
 * Split a text into lines as Datatracker's PlaintextDraft does: at "\r\n", and at a lone "\r" or "\n"
 *
 * @param {string} text Text, the document or the start of it
 * @returns {{lines: Array<string>, starts: Array<number>}} Lines, and the offset in the text at which each starts
 */
function splitDatatrackerLines (text) {
  const lines = []
  const starts = [0]
  const lineBreak = /\r\n|\r|\n/g
  let lineStart = 0
  let match
  while ((match = lineBreak.exec(text)) !== null) {
    lines.push(text.slice(lineStart, match.index))
    lineStart = match.index + match[0].length
    starts.push(lineStart)
  }
  lines.push(text.slice(lineStart))
  return { lines, starts }
}

/**
 * Find the first match of DRAFT_NAME_RE, as its exec() would
 *
 * Tried only from the first "draft-" of each run of name characters (see DRAFT_NAME_RUN_RE): tried from every
 * "draft-", the pattern would read on to the end of the run from each one, in time growing with the square
 * of the run's length
 *
 * @param {string} text Text of the first page
 * @returns {RegExpExecArray|null} The match, or null
 */
function findDraftName (text) {
  const nameRe = new RegExp(DRAFT_NAME_RE.source, 'y')
  for (const run of text.matchAll(DRAFT_NAME_RUN_RE)) {
    nameRe.lastIndex = run.index
    const match = nameRe.exec(text)
    if (match !== null) {
      return match
    }
  }
  return null
}

/**
 * Normalize text from the form of multi-line text with \n to the form of a single-line long string,
 * keeping track of where each character of the result comes from (see documentOffset())
 *
 * @param {string} rawText Text to normalize
 * @param {Array<Segments>} [steps] Where the characters of the text come from in the document, when it is not the document itself
 * @returns {TrackedText} Normalized text
 */
function normalizeText (rawText, steps = []) {
  let tracked = { text: rawText, steps }
  // ("\r\n" rather than "\r?\n": a newline left as it is moves no character)
  tracked = replaceTracked(tracked, /\r\n/g, '\n')
  tracked = replaceTracked(tracked, /-\s*\n\s*/g, '-')
  tracked = replaceTracked(tracked, /\/\s*\n\s*/g, '/')
  tracked = replaceTracked(tracked, /\f/g, '')
  const lines = tracked.text.split('\n')

  // Drop each page footer together with the running header of the next page
  const kept = []
  for (let i = 0; i < lines.length; i++) {
    if (pageBreakLineType(lines[i]) === 'footer') {
      let next = i + 1
      while (next < lines.length && !lines[next].trim()) next++
      if (pageBreakLineType(lines[next] ?? '') === 'header') {
        i = next
        continue
      }
    }
    kept.push(i)
  }

  // Each line kept comes with the newline ending it, which joins it to the next line kept
  const joined = { out: [], in: [] }
  let lineStart = 0
  let length = 0
  for (let i = 0, k = 0; i < lines.length && k < kept.length; i++) {
    if (kept[k] === i) {
      if (i === 0 || kept[k - 1] !== i - 1) {
        joined.out.push(length)
        joined.in.push(lineStart)
      }
      length += lines[i].length + 1
      k++
    }
    lineStart += lines[i].length + 1
  }
  tracked = { text: kept.map((i) => lines[i]).join('\n'), steps: [...tracked.steps, joined] }

  // Collapse whitespace: a single space is left as it is
  tracked = replaceTracked(tracked, / \s+|[^\S ]\s*/g, ' ')

  // Trim: whitespace is down to a single space at either end
  const from = tracked.text.startsWith(' ') ? 1 : 0
  const to = Math.max(from, tracked.text.endsWith(' ') ? tracked.text.length - 1 : tracked.text.length)
  return { text: tracked.text.slice(from, to), steps: [...tracked.steps, { out: [0], in: [from] }] }
}

/**
 * @typedef {Object} Segments Where the characters of a text come from in the text it was made from:
 *   from out[k] on, they come from in[k] on, one for one
 * @property {Array<number>} out Starts of the segments in the text
 * @property {Array<number>} in Starts of the segments in the text it was made from
 */

/**
 * @typedef {Object} TrackedText A text made from the document
 * @property {string} text Text
 * @property {Array<Segments>} steps Where the characters of the text come from, each step from the one before, the first from the document
 */

/**
 * Replace every match of a pattern with a character (or nothing), keeping track of where the
 * characters of the result come from: the replacing character comes from the start of the match
 *
 * @param {TrackedText} tracked Text
 * @param {RegExp} re Global pattern to replace, without capturing groups
 * @param {string} replacement A single character, or an empty string
 * @returns {TrackedText} Text with the matches replaced
 */
function replaceTracked ({ text, steps }, re, replacement) {
  const segments = { out: [0], in: [0] }
  let shift = 0
  const replaced = text.replace(re, (match, offset) => {
    const out = offset - shift
    segments.out.push(out, out + replacement.length)
    segments.in.push(offset, offset + match.length)
    shift += match.length - replacement.length
    return replacement
  })
  return { text: replaced, steps: [...steps, segments] }
}

/**
 * Offset in the document of a character of a text made from it
 *
 * @param {TrackedText} tracked Text
 * @param {number} offset Offset of the character in the text
 * @returns {number} Offset of the character in the document
 */
function documentOffset ({ steps }, offset) {
  for (let i = steps.length - 1; i >= 0; i--) {
    const segments = steps[i]
    let low = 0
    let high = segments.out.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (segments.out[mid] <= offset) low = mid
      else high = mid - 1
    }
    offset = segments.in[low] + offset - segments.out[low]
  }
  return offset
}

/**
 * Offset in the text at which each of its lines starts, lines being split as the parser splits them
 *
 * @param {string} text Document text
 * @returns {Array<number>} Offset of the start of each line
 */
function lineStartOffsets (text) {
  const starts = [0]
  const newline = /\r?\n/g
  let match
  while ((match = newline.exec(text)) !== null) {
    starts.push(match.index + match[0].length)
  }
  return starts
}

/**
 * Line and position in the line (column) of an offset in the document, both 1-based
 *
 * @param {Array<number>} lineStarts Offset of the start of each line
 * @param {number} offset Offset in the document
 * @returns {{line: number, pos: number}} Location
 */
function offsetLocation (lineStarts, offset) {
  let low = 0
  let high = lineStarts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (lineStarts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return { line: low + 1, pos: offset - lineStarts[low] + 1 }
}

/**
 * @typedef {Object} ReferenceEntry An entry of the references section of a text document
 * @property {string} value Its label ("[TLS]")
 * @property {string|null} subsection Subsection it is listed in ("normative_references"), as for referenceSectionRfc
 * @property {Array<string>} rfcs RFCs it cites, by number without leading zeros ("8446")
 * @property {Array<string>} bcps BCPs it cites, by number ("14")
 * @property {Array<string>} stds STDs it cites, by number ("68")
 * @property {Array<string>} drafts Internet-Drafts it cites, by name as given ("draft-ietf-tls-esni-25")
 * @property {boolean} external Whether it cites none of these: neither an RFC (numbered or not yet),
 *   a BCP, an STD nor an Internet-Draft (named or not), but a document from elsewhere
 */

/**
 * Split the references section of a text document into its entries, and find what each cites
 *
 * An entry starts with its label at the margin of the entries ("[RFC2119]", "[TLS]", "[3]", after any list
 * bullet, and followed by a space or the end of the line), and runs on over the lines indented further, to the
 * next label at that margin or the next heading. A line to the left of the labels ends the entries until the next
 * heading.
 * Page footers and the running headers after them are skipped. Text before the first label of a subsection
 * (a paragraph introducing it) is no entry. An entry is read as one text: lines are joined, a line broken
 * after a hyphen or a slash (in a URL or a draft name) is joined without a space.
 *
 * @example
 * // "   [TLS]      Rescorla, E., "The Transport Layer Security (TLS) Protocol
 * //               Version 1.3", RFC 8446, DOI 10.17487/RFC8446, August 2018,
 * //               <https://www.rfc-editor.org/info/rfc8446>."
 * // -> { value: '[TLS]', subsection: 'normative_references', rfcs: ['8446'], bcps: [], stds: [], drafts: [], external: false }
 *
 * @param {Array<{line: number, indent: number, text: string, subsection: string|null, subsectionHeading: string|null}>} lines Non-blank lines of
 *   the references section: their line (1-based), indentation, trimmed text and subsection
 * @param {string|null} [slug] Name of the document, which a running header after a page footer can consist of
 * @returns {Array<{entry: ReferenceEntry, line: number, pos: number, lastLine: number, text: Array<{text: string, line: number, pos: number}>}>}
 *   Entries, in document order, with where their label is (line and column, 1-based), their last line, and their
 *   text after the label, line by line, with where each line of it starts
 */
function extractReferenceEntries (lines, slug) {
  const ownName = slug?.replace(/\.txt$/i, '').toLowerCase()
  const entries = []
  let current = null
  // Whether the entries have ended before the next heading
  let ended = false
  let afterFooter = false
  for (const { line, indent, text, subsection, subsectionHeading } of lines) {
    const isHeading = (indent === 0 && REFERENCE_HEADING_RE.test(text)) || subsectionHeading !== null
    // -> Page footer, and the running header of the next page (at the margin, which may lack the date:
    // "Internet-Draft          GW Deployment Scenario")
    const pageBreak = pageBreakLineType(text)
    // A running header can also be the document's name alone ("    draft-ietf-foo-06")
    const isOwnName = Boolean(ownName) && text.replace(/\.txt$/i, '').toLowerCase() === ownName
    if (pageBreak === 'footer' || (afterFooter && (pageBreak === 'header' || isOwnName || (indent === 0 && !isHeading)))) {
      afterFooter = pageBreak === 'footer'
      continue
    }
    afterFooter = false

    if (isHeading) {
      current = null
      ended = false
      continue
    }

    const label = REFERENCE_ENTRY_LABEL_RE.exec(text)
    if (label && !ended && !ELLIPSIS_LABEL_RE.test(label[1]) && (!current || indent <= current.indent + 1)) {
      const labelIndex = label[0].length - label[1].length
      current = {
        value: label[1],
        subsection,
        indent,
        line,
        pos: indent + labelIndex + 1,
        text: [text.slice(label[0].length)],
        rows: [{ line, pos: indent + label[0].length + 1 }]
      }
      entries.push(current)
    } else if (current && indent < current.indent) {
      // -> Text to the left of the labels: a heading the parser doesn't know (an unnumbered appendix)
      current = null
      ended = true
    } else if (current) {
      current.text.push(text)
      current.rows.push({ line, pos: indent + 1 })
    }
  }

  return entries.map(({ value, subsection, line, pos, text, rows }) => ({
    entry: { value, subsection, ...classifyReferenceEntry(value, text) },
    line,
    pos,
    lastLine: rows[rows.length - 1].line,
    // -> Where the entry's text is, line by line, for revisions it gives the drafts it links to
    text: text.map((rowText, i) => ({ text: rowText, ...rows[i] }))
  }))
}

/**
 * Revisions an entry of the references section names drafts with ("draft-foo-10" for draft-foo), outside
 * links to hosts other than the IETF's or the RFC Editor's
 *
 * @param {Array<{text: string, line: number, pos: number}>} rows Text of the entry after its label, line by line,
 *   with where each line starts (line and column, 1-based)
 * @param {Iterable<string>} drafts Draft names, without revision, of letters, digits and hyphens
 * @param {Object} [opts] Options
 * @param {boolean} [opts.outsideLinks=false] Leave out the names in links to IETF hosts too
 * @returns {Map<string, Array<{revision: string, line: number, pos: number}>>} For each draft name in lowercase,
 *   its revisions, each where the name with it starts
 */
function draftRevisionsInEntry (rows, drafts, { outsideLinks = false } = {}) {
  // -> Lines joined as for classifyReferenceEntry: a name or link broken after a hyphen or a slash continues
  let text = ''
  const starts = []
  rows.forEach((row, i) => {
    if (i > 0 && !/[-/]$/.test(rows[i - 1].text)) {
      text += ' '
    }
    starts.push({ offset: text.length, line: row.line, pos: row.pos })
    text += row.text
  })
  const masked = text.replace(ENTRY_URL_RE, (url) => {
    const host = url.replace(/^<?https?:\/\//i, '').split(/[/\s>:?#]/)[0]
    return IETF_HOST_RE.test(host) && !outsideLinks ? url : ' '.repeat(url.length)
  })
  // -> The names, letter by letter: the node a name ends at holds it under ''
  const names = new Map()
  const revisionsByName = new Map()
  for (const draft of drafts) {
    const name = draft.toLowerCase()
    let node = names
    for (const letter of name) {
      if (!node.has(letter)) {
        node.set(letter, new Map())
      }
      node = node.get(letter)
    }
    node.set('', name)
    revisionsByName.set(name, [])
  }
  // -> A name with a revision starts a word of letters, digits and hyphens, and the revision ends the word or
  // is followed by "--" ("draft-foo-10--x"): each word is read once, from its start, for all the names (searched
  // for one name at a time, an entry linking to many drafts was read again for each)
  const revisionRe = /-([0-9]{2})(?![a-z0-9]|-[a-z0-9])/y
  let startIndex = 0
  for (const word of masked.matchAll(/[a-z0-9-]+/gi)) {
    const letters = word[0].toLowerCase()
    let node = names
    for (let i = 0; i < letters.length; i++) {
      node = node.get(letters[i])
      if (!node) {
        break
      }
      const name = node.get('')
      if (!name) {
        continue
      }
      revisionRe.lastIndex = i + 1
      const revision = revisionRe.exec(letters)
      if (!revision) {
        continue
      }
      while (startIndex + 1 < starts.length && starts[startIndex + 1].offset <= word.index) {
        startIndex++
      }
      const start = starts[startIndex]
      const pos = start.pos + word.index - start.offset
      revisionsByName.get(name).push({ revision: revision[1], line: start.line, pos })
    }
  }
  return revisionsByName
}

/**
 * Where a string goes in a sorted list: the index of the first item not before it
 *
 * @param {Array<string>} sorted Strings, sorted
 * @param {string} value String to place
 * @returns {number} Index of the first item not before the string (the list's length if none)
 */
function sortedIndex (sorted, value) {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (sorted[middle] < value) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

/**
 * Draft names, less those that start another one in the list other than with a revision ("draft-foo" with
 * "draft-foo-bar", not with "draft-foo-10" alone), whatever the case
 *
 * @param {Array<string>} drafts Draft names
 * @returns {Array<string>} The names that don't start another one, in order
 */
function withoutNameStarts (drafts) {
  const lowercase = drafts.map((draft) => draft.toLowerCase())
  const sorted = [...new Set(lowercase)].sort()
  return drafts.filter((draft, i) => {
    // -> The names starting with this one and a hyphen follow it in the sorted list; at most 100 of them add
    // only a revision, so few are read before one adds more (compared with every other name, an entry naming
    // many drafts took time growing with the square of their number)
    const start = `${lowercase[i]}-`
    for (let j = sortedIndex(sorted, start); j < sorted.length && sorted[j].startsWith(start); j++) {
      const rest = sorted[j].slice(draft.length)
      if (!/^-\d\d$/.test(rest)) {
        return false
      }
    }
    return true
  })
}

/**
 * Find what an entry of the references section cites, from its label and its text
 *
 * @param {string} label Label of the entry ("[TLS]")
 * @param {Array<string>} textLines Text of the entry after its label, line by line, trimmed
 * @returns {{rfcs: Array<string>, bcps: Array<string>, stds: Array<string>, drafts: Array<string>, external: boolean}} What it cites
 */
function classifyReferenceEntry (label, textLines) {
  const text = textLines.join('\n')
    .replace(/([-/])\n/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(ENTRY_TITLE_RE, ' ')
  const name = label.slice(1, -1).trim()
  const named = [...new Set(text.match(ENTRY_DRAFT_RE) ?? [])]
  // -> Drafts cited: not one named only in a link to a host other than the IETF's or the RFC Editor's (a
  // repository path), nor inside a link to one of those other than as a whole path segment, nor the start of a
  // longer name in the entry (from a link broken by a space)
  const textOutsideOtherLinks = text.replace(ENTRY_URL_RE, (url) => {
    if (!IETF_HOST_RE.test(linkHost(url))) {
      return ' '
    }
    const link = url.startsWith('<') ? url : url.replace(/[.,;:)\]]+$/, '') + '>'
    const linkedNames = Array.from(link.matchAll(LINK_DRAFT_RE), (m) => m[1])
    return ` ${linkedNames.join(' ')} `
  })
  const drafts = withoutNameStarts([...new Set(findEntryDraftNames(textOutsideOtherLinks))])
  // -> A draft name may hold what looks like an RFC number ("draft-ietf-foo-rfc-07")
  const textOutsideDrafts = text.replace(ENTRY_DRAFT_RE, ' ')
  const numbers = (re, labelRe) => {
    const found = [...textOutsideDrafts.matchAll(re)].map((m) => m.slice(1).find(Boolean))
    const fromLabel = labelRe?.exec(name)?.[1]
    return [...new Set([...(fromLabel ? [fromLabel] : []), ...found])]
  }

  const rfcs = numbers(ENTRY_RFC_RE, LABEL_RFC_RE)
  const bcps = numbers(ENTRY_BCP_RE, LABEL_BCP_RE)
  const stds = numbers(ENTRY_STD_RE, LABEL_STD_RE)
  const unnamedIetfDocument = ENTRY_RFC_TO_BE_RE.test(textOutsideDrafts) || ENTRY_INTERNET_DRAFT_RE.test(text) || LABEL_DRAFT_RE.test(name)
  return {
    rfcs,
    bcps,
    stds,
    drafts,
    external: !rfcs.length && !bcps.length && !stds.length && !named.length && !unnamedIetfDocument
  }
}

function groupBySubsection (refLines, refOrigins, subsectionHeadings) {
  // Lines before the first subsection heading, or in a References section without one, are unclassified;
  // a subsection heading met again adds to the lines already grouped under it
  const groups = {}
  let current = 'unclassified_references'

  refLines.forEach((line, i) => {
    const heading = subsectionHeadings[i]
    if (heading) {
      current = heading
      groups[current] ??= { lines: [], origins: [] }
      return
    }
    groups[current] ??= { lines: [], origins: [] }
    groups[current].lines.push(line)
    groups[current].origins.push(refOrigins[i])
  })

  return groups
}

/**
 * Host of a link
 *
 * @param {string} url Link, in angle brackets or not
 * @returns {string} Its host
 */
function linkHost (url) {
  return url.replace(/^<?https?:\/\//i, '').split(/[/\s>:?#]/)[0]
}

/**
 * Revision a link to an IETF host gives as the path segment after a draft's name, as Datatracker links can
 * ("https://datatracker.ietf.org/doc/draft-foo/01/")
 *
 * @param {string} url Link, in angle brackets
 * @param {number} nameEnd Offset in the link at which the draft's name ends
 * @returns {string} The revision, with a leading hyphen ("-01"), or an empty string
 */
function linkedRevision (url, nameEnd) {
  const nameHasRevision = /-[0-9]{2}$/.test(url.slice(0, nameEnd))
  if (nameHasRevision || !IETF_HOST_RE.test(linkHost(url))) {
    return ''
  }
  const revision = /^\/([0-9]{2})(?=[/>?#])/.exec(url.slice(nameEnd))
  return revision ? `-${revision[1]}` : ''
}

/**
 * Drafts linked to from each references subsection, on an IETF host or as an editor's copy elsewhere
 *
 * @param {Array<string>} refLines Lines of the references section, trimmed
 * @param {Array<number>} refOrigins Offset in the document at which each line starts, once trimmed
 * @param {Array<string|null>} subsectionHeadings The subsection each line starts as a heading ("normative_references",
 *   "appendix"), or null
 * @param {function(string, number, string, boolean): void} onDraft Called with each draft linked to, its offset
 *   in the document, its subsection and whether the link is to an IETF host
 * @returns {Array<{value: string, subsection: string}>} Drafts, once per subsection
 */
function extractDraftsBySubsection (refLines, refOrigins, subsectionHeadings, onDraft) {
  const bySub = groupBySubsection(refLines, refOrigins, subsectionHeadings)
  const result = []

  for (const [subsection, { lines, origins }] of Object.entries(bySub)) {
    // Each line is followed by a newline coming from just after its end
    const lineSegments = { out: [], in: [] }
    let length = 0
    lines.forEach((line, i) => {
      lineSegments.out.push(length)
      lineSegments.in.push(origins[i])
      length += line.length + 1
    })
    const normalized = normalizeText(lines.join('\n'), [lineSegments])
    // -> Links to the IETF's or the RFC Editor's hosts, and the editor's copy of a draft elsewhere
    const drafts = []
    for (const m of findDraftLinks(normalized.text)) {
      if (IETF_HOST_RE.test(linkHost(m[0]))) {
        const nameEnd = m.indices[1][1] - m.index
        const draft = m[1] + linkedRevision(m[0], nameEnd)
        drafts.push(draft)
        onDraft(draft, documentOffset(normalized, m.indices[1][0]), subsection, true)
        continue
      }
      const file = LINK_DRAFT_FILE_RE.exec(m[0])
      if (file) {
        const fileStart = m.index + file.indices[1][0]
        drafts.push(file[1])
        onDraft(file[1], documentOffset(normalized, fileStart), subsection, false)
      }
    }
    for (const draft of new Set(drafts)) {
      result.push({ value: draft, subsection })
    }
  }

  return result
}
