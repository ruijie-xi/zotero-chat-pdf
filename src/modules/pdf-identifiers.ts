import { assertPublicHttpUrl, safeFetchText } from "./safe-web-client";
import { isToolEnabled } from "./tool-settings";
import { throwIfAborted } from "../utils/abort";

export type IdentifierType = "DOI" | "arXiv" | "ISBN" | "PMID" | "adsBibcode";
export interface PaperIdentifier { type: IdentifierType; value: string; }

export function identifierKey(id: PaperIdentifier): string {
  return id.type + ":" + id.value.toLowerCase();
}

function unique(ids: PaperIdentifier[]): PaperIdentifier[] {
  return [...new Map(ids.map(id => [identifierKey(id), id])).values()];
}

// Zotero tries identifiers in priority order and accepts plain numbers as
// PMIDs. Never run that fallback on arbitrary page text or a publisher URL.
function parse(type: IdentifierType, value: string): PaperIdentifier | undefined {
  let v = value.trim();
  if (type === "DOI") {
    v = Zotero.Utilities.cleanDOI(v) || "";
    if (!/^10\.\d{4,9}\/[^\s"'<>?#]+$/i.test(v)) return;
  } else if (type === "ISBN") {
    v = Zotero.Utilities.cleanISBN(v) || "";
    if (!v) return;
    if (v.length === 10) v = Zotero.Utilities.toISBN13(v);
  } else if (type === "arXiv") {
    v = v.replace(/v\d+$/i, "");
    if (!/^(?:[a-z.-]+\/\d{7}|\d{4}\.\d{4,5})$/i.test(v)) return;
  } else if (type === "PMID") {
    if (!/^[1-9]\d{0,8}$/.test(v)) return;
  } else if (!/^\d{4}\D[\w.&:+-]{13}[A-Z.:]$/.test(v)) return;
  return { type, value: v };
}

function matches(text: string, type: IdentifierType, re: RegExp): PaperIdentifier[] {
  return [...text.matchAll(re)].flatMap(m => parse(type, m[1]) ?? []);
}

export function frontPageIdentifiers(text: string): PaperIdentifier[] {
  const header = text.split(/(?:^|\n)\s*(?:References|Bibliography)\s*(?:\n|$)/i)[0];
  return unique([
    ...matches(header, "DOI", /\b(10\.\d{4,9}\/[^\s&"'<>?#]+)/gi),
    ...matches(header, "arXiv", /(?:\barxiv\s*:\s*|arxiv\.org\/(?:abs|pdf)\/)([a-z.-]+\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?\b/gi),
    ...matches(header, "PMID", /\bPMID\s*:?\s*(\d{1,9})\b/gi),
    ...matches(header, "ISBN", /\bISBN(?:-1[03])?\s*:?\s*((?:\d[- ]?){9,12}[\dx])\b/gi),
    ...matches(header, "adsBibcode", /\b(\d{4}\D[\w.&:+-]{13}[A-Z.:])\b/g),
  ]);
}

function linkIdentifier(url: URL) {
  const host = url.hostname.toLowerCase();
  const path = decodeURIComponent(url.pathname);
  if (/^(?:www\.)?arxiv\.org$/.test(host)) {
    const m = /^\/(?:abs|pdf)\/(.+?)(?:\.pdf)?\/?$/i.exec(path);
    return m && parse("arXiv", m[1]);
  }
  if (/^(?:pubmed|www)\.ncbi\.nlm\.nih\.gov$/.test(host)) {
    const m = /^\/(?:pubmed\/)?(\d+)\/?$/.exec(path);
    return m && parse("PMID", m[1]);
  }
  if (host === "ui.adsabs.harvard.edu") {
    const m = /^\/abs\/([^/]+)/.exec(path);
    return m && parse("adsBibcode", m[1]);
  }
  // Ignore tracking parameters. An unrelated article slug is not an ID.
  const doi = /(?:^|\/)(10\.\d{4,9}\/.+)$/i.exec(path);
  if (doi) return parse("DOI", doi[1]);
  const query = url.searchParams.get("doi");
  if (query) return parse("DOI", query);
}

export function publisherIdentifiers(html: string): PaperIdentifier[] {
  const fields: Record<string, IdentifierType> = {
    citation_doi: "DOI", "dc.identifier": "DOI", "dc.identifier.doi": "DOI",
    "prism.doi": "DOI", citation_pmid: "PMID", citation_arxiv_id: "arXiv", citation_isbn: "ISBN",
  };
  const ids: PaperIdentifier[] = [];
  // Only primary document metadata. Don't parse cited works, run scripts
  // or construct a privileged DOM that could load subresources.
  const head = html.split(/<\/head\s*>|<body\b/i, 1)[0].replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  for (const tag of head.matchAll(/<meta\s+([^<>]+)>/gi)) {
    const attrs = new Map([...tag[1].matchAll(/\b(name|property|content)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
      .map(m => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]]));
    const field = (attrs.get("name") || attrs.get("property") || "").toLowerCase();
    if (!Object.hasOwn(fields, field)) continue;
    const value = attrs.get("content") || "";
    const id = parse(fields[field], value.replace(/^arxiv:/i, ""));
    if (id) ids.push(id);
  }
  return unique(ids);
}

export async function parseParentInput(input: string, signal?: AbortSignal): Promise<PaperIdentifier[]> {
  const value = input.trim();
  if (!value || value.length > 2048) throw new Error("Provide one identifier or public article link.");
  if (/^https?:\/\//i.test(value)) {
    const url = assertPublicHttpUrl(value);
    const direct = linkIdentifier(url);
    if (direct) return [direct];
    if (!isToolEnabled("web_fetch")) throw new Error("Enable web_fetch for publisher pages or provide an identifier.");
    const result = await safeFetchText(url.href, { signal, allowedMimeTypes: /^(text\/html|application\/xhtml\+xml)$/i });
    throwIfAborted(signal);
    if (result.status < 200 || result.status >= 300) throw new Error("Publisher HTTP status " + result.status);
    const redirected = linkIdentifier(new URL(result.finalUrl));
    return redirected ? [redirected] : publisherIdentifiers(result.text);
  }
  const raw = value.replace(/^(?:doi|arxiv|isbn(?:-1[03])?|pmid|ads(?:bibcode)?)\s*:\s*/i, "");
  if (/^[a-z]+:\/\//i.test(raw)) throw new Error("Only public HTTP(S) article links are supported.");
  const ids = Zotero.Utilities.extractIdentifiers(raw);
  const parsed = ids.flatMap(id => {
    const type = Object.keys(id)[0] as IdentifierType;
    return parse(type, Object.values(id)[0]) ?? [];
  });
  // Reject mixed input even if native extraction returned only its first type.
  return unique([...parsed, ...frontPageIdentifiers(value)]);
}

export function recordIdentifiers(record: Record<string, any>): PaperIdentifier[] {
  // Extra may contain cited or related works. Only use explicit ID fields.
  const extra = String(record.extra || "").split(/\r?\n/).filter(line =>
    /^\s*(?:doi|pmid|arxiv|isbn|ads(?:\s*bibcode)?|bibcode)\s*:/i.test(line)).join("\n");
  const text = [extra, record.DOI, record.PMID ? "PMID: " + record.PMID : "",
    record.archiveID ? String(record.repository || record.archive || "") + ":" + record.archiveID : "",
    record.archiveLocation ? String(record.archive || "") + ":" + record.archiveLocation : "",
  ].filter(Boolean).join("\n");
  const found = frontPageIdentifiers(text);
  if (record.ISBN) {
    for (const token of [record.ISBN, ...String(record.ISBN).split(/\s+/)]) {
      const isbn = parse("ISBN", token);
      if (isbn) found.push(isbn);
    }
  }
  if (/^https?:/i.test(record.url || "")) {
    try {
      const link = linkIdentifier(new URL(record.url));
      if (link) found.push(link);
    } catch { /* Old library metadata may contain malformed URLs. */ }
  }
  return unique(found);
}
