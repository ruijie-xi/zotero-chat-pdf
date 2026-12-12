import { beforeEach, describe, expect, it, vi } from "vitest";
import { frontPageIdentifiers, parseParentInput, publisherIdentifiers, recordIdentifiers } from "../src/modules/pdf-identifiers";
import { safeFetchText } from "../src/modules/safe-web-client";

vi.mock("../src/modules/safe-web-client", async original => ({
  ...await original<typeof import("../src/modules/safe-web-client")>(), safeFetchText: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Zotero.Prefs.get).mockReturnValue(undefined);
  Object.assign(Zotero.Utilities, {
    cleanDOI: (v: string) => /10\.\d{4,}\/\S+/.exec(v)?.[0].replace(/[.,]+$/, "") || null,
    cleanISBN: (v: string) => v.replace(/[- ]/g, "") === "0306406152" ? "0306406152" : false,
    toISBN13: () => "9780306406157",
    extractIdentifiers: vi.fn((s: string) => s === "12345" ? [{ PMID: s }] : []),
  });
});

describe("PDF parent identifiers", () => {
  it.each([
    ["https://doi.org/10.1234%2Fpaper?ref=abc#part", "DOI", "10.1234/paper"],
    ["https://publisher.example/doi/full/10.1234/abc", "DOI", "10.1234/abc"],
    ["https://arxiv.org/pdf/2301.12345v4.pdf", "arXiv", "2301.12345"],
    ["https://arxiv.org/abs/math.NA/0601234v2", "arXiv", "math.NA/0601234"],
    ["https://pubmed.ncbi.nlm.nih.gov/12345678/", "PMID", "12345678"],
    ["https://ui.adsabs.harvard.edu/abs/1998ApJ...500..525S/abstract", "adsBibcode", "1998ApJ...500..525S"],
    ["PMID: 12345", "PMID", "12345"],
    ["ISBN: 0-306-40615-2", "ISBN", "9780306406157"],
  ])("normalizes %s without fetching the linked resource", async (input, type, value) => {
    expect(await parseParentInput(input)).toEqual([{ type, value }]);
    expect(safeFetchText).not.toHaveBeenCalled();
  });

  it("never takes years, page numbers or trailing references as paper identifiers", () => {
    expect(recordIdentifiers({ PMID: "12345678", repository: "arXiv", archiveID: "2301.11111v3",
      extra: "Related article: 10.1111/unrelated" })).toEqual(expect.arrayContaining([
      { type: "PMID", value: "12345678" }, { type: "arXiv", value: "2301.11111" },
    ]));
    expect(recordIdentifiers({ extra: "Related article: 10.1111/unrelated" })).toEqual([]);
    expect(frontPageIdentifiers("Vol. 2020 120 005\nReferences\n10.1234/cited")).toEqual([]);
    expect(frontPageIdentifiers("10.1234/abc. DOI:10.1234/ABC arXiv:2302.00003v3")).toEqual([
      { type: "DOI", value: "10.1234/ABC" }, { type: "arXiv", value: "2302.00003" },
    ]);
    expect(recordIdentifiers({ extra: "PMID: 1234567", url: "https://arxiv.org/abs/2302.00003" })).toEqual(
      expect.arrayContaining([{ type: "PMID", value: "1234567" }, { type: "arXiv", value: "2302.00003" }]));
  });

  it("only extracts article metadata and uses the common bounded, cancellable web client", async () => {
    const html = '<head><script><meta name="citation_doi" content="10.5678/false"></script>' +
      '<meta content="10.1234/right" NAME="citation_doi"><meta name="citation_reference" content="10.1234/cited">' +
      '</head><body><meta name="citation_doi" content="10.1234/body">';
    expect(publisherIdentifiers(html)).toEqual([{ type: "DOI", value: "10.1234/right" }]);
    const signal = new AbortController().signal;
    const url = "https://journal.example/article/123456";
    vi.mocked(safeFetchText).mockResolvedValue({ finalUrl: url, status: 200, contentType: "text/html", bytesRead: html.length, text: html });
    expect(await parseParentInput(url, signal)).toEqual(publisherIdentifiers(html));
    expect(safeFetchText).toHaveBeenCalledWith(url, expect.objectContaining({ signal, allowedMimeTypes: expect.any(RegExp) }));
    vi.mocked(Zotero.Prefs.get).mockReturnValue('["web_fetch"]' as never);
    await expect(parseParentInput(url)).rejects.toThrow("web_fetch");
    await expect(parseParentInput("http://127.0.0.1/")).rejects.toThrow("private");
    await expect(parseParentInput("file:///tmp/test")).rejects.toThrow("HTTP");
    expect(safeFetchText).toHaveBeenCalledOnce();
  });
});
