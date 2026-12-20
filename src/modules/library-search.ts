import type { ZoteroItemSummary } from "./zotero-items";

export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function searchTerms(query: string): string[] {
  return normalizeSearchText(query).split(" ").filter((term) => term.length >= 2);
}

export function fuzzyTextScore(text: string, query: string): number {
  const normalizedText = normalizeSearchText(text);
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return 0;
  if (normalizedText.includes(normalizedQuery)) return 100 + normalizedQuery.length;

  let score = 0;
  for (const term of searchTerms(query)) {
    if (normalizedText.includes(term)) {
      score += 10 + term.length;
      continue;
    }
  }
  return score;
}

export function matchesLibraryQuery(item: ZoteroItemSummary, query: string): boolean {
  const haystack = [
    item.doi || "", item.title,
    item.creators.join(" "),
    item.year || "",
    item.itemType || "",
    item.abstractNote || "",
    item.tags.join(" "),
    item.collections.join(" "),
  ].join(" ");
  return fuzzyTextScore(haystack, query) > 0;
}

export function libraryQueryScore(item: ZoteroItemSummary, query: string): number {
  const terms = searchTerms(query);
  const q = normalizeSearchText(query);
  const fields = searchFields(item);
  const haystack = normalizeSearchText(Object.values(fields).join(" "));
  const priority = fields.identifier && normalizeSearchText(fields.identifier) === q ? 5
    : normalizeSearchText(item.title).includes(q) ? 4
      : item.creators.some(creator => normalizeSearchText(creator).split(" ").includes(q)) ? 3
        : terms.length && terms.every(term => haystack.includes(term)) ? 2 : 1;
  return priority * 10000 + Math.min(9999, fuzzyTextScore(haystack, query));
}

export function searchFields(item: ZoteroItemSummary): Record<string, string> {
  return { identifier: item.doi || "", title: item.title, author: item.creators.join("; "), year: item.year || "", item_type: item.itemType || "",
    abstract: item.abstractNote || "", tag: item.tags.join("; "), collection: item.collections.join("; ") };
}

export function matchesSearch(item: ZoteroItemSummary, query: string, field = "all", mode = "broad"): boolean {
  if (field === "all" && mode === "broad") return matchesLibraryQuery(item, query);
  const fields = searchFields(item);
  const values = field === "author" ? item.creators : [field === "all" ? Object.values(fields).join(" ") : fields[field] || ""];
  const needle = normalizeSearchText(query);
  if (!needle) return false;
  return values.some(value => mode === "broad" ? fuzzyTextScore(value, query) > 0
    : mode === "exact" ? normalizeSearchText(value) === needle
      : mode === "phrase" ? normalizeSearchText(value).includes(needle)
        : searchTerms(query).length > 0 && searchTerms(query).every(term => normalizeSearchText(value).split(" ").includes(term)));
}

/** Deterministic original-text excerpt; never a generated summary. */
export function searchExcerpt(text: string, query: string, chars = 240): string {
  const lower = text.toLocaleLowerCase();
  const phrase = query ? lower.indexOf(query.toLocaleLowerCase()) : -1;
  const positions = searchTerms(query).map(term => lower.indexOf(term)).filter(at => at >= 0);
  let start = Math.max(0, (phrase >= 0 ? phrase : positions.length ? Math.min(...positions) : 0) - Math.floor(chars / 3));
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start--;
  let end = Math.min(text.length, start + chars);
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end++;
  return text.slice(start, end);
}
