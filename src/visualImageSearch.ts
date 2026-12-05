import type {
  HttpRequestFn,
  ImageCandidate,
  VisualConceptSuggestion,
  VisualSearchConfig,
} from "./visualTypes";

const WIKIMEDIA_HEADERS = {
  "Api-User-Agent": "VisualNoteIllustrator/1.1 (Obsidian Plugin)",
};

const BLOCKED_PATTERNS = [
  /commons-logo/i,
  /wiki-?logo/i,
  /ambox/i,
  /question_book/i,
  /padlock/i,
  /disambig/i,
  /portal-puzzle/i,
  /crystal_clear/i,
  /edit-clear/i,
  /flag[_ -]of/i,
  /[_-]flag\.(svg|png|jpg)/i,
  /coat[_ -]of[_ -]arms/i,
  /seal[_ -]of/i,
  /emblem[_ -]of/i,
  /logo/i,
  /signature/i,
  /autograph/i,
  /blank[_ -]?map/i,
  /locator[_ -]?map/i,
  /location[_ -]?map/i,
  /orthographic[_ -]projection/i,
  /wappen/i,
  /emblem[_ -]of[_ -]india/i,
  /state[_ -]emblem/i,
  /lion[_ -]capital/i,
  /ashoka[_ -]chakra/i,
  /national[_ -]emblem/i,
  /satyameva[_ -]jayate/i,
  /insignia/i,
  /crest/i,
  /roundel/i,
  /map[_ -]symbol/i,
  /symbol[_ -]/i,
  /icon[_ -]/i,
  /[_-]icon\./i,
  /voting[_ -]box/i,
  /system-search/i,
  /nuvola[_ -]/i,
  /gnome[_ -]/i,
  /tango[_ -]/i,
  /gtk[_ -]/i,
  /folder[_ -]/i,
  /wiki[_ -]?letter/i,
  /red[_ -]pog/i,
  /blue[_ -]pog/i,
  /^File:IN-[A-Z]{2}\./i,
  /\/IN-[A-Z]{2}\.svg/i,
  /shutterstock\.com/i,
  /gettyimages\./i,
  /alamy\.com/i,
  /istockphoto\.com/i,
  /dreamstime\.com/i,
  /123rf\.com/i,
  /depositphotos\.com/i,
  /vecteezy\.com/i,
  /stock\.adobe\.com/i,
];

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function isAcceptableCandidate(url: string, title: string, mime?: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  for (const pat of BLOCKED_PATTERNS) {
    if (pat.test(url) || pat.test(title)) return false;
  }
  const lower = url.split("?")[0].toLowerCase();
  if (
    lower.endsWith(".tif") ||
    lower.endsWith(".tiff") ||
    lower.endsWith(".pdf") ||
    lower.endsWith(".webm") ||
    lower.endsWith(".ogg") ||
    lower.endsWith(".ogv")
  ) {
    return false;
  }
  if (mime && !mime.startsWith("image/")) {
    return false;
  }
  return true;
}

/**
 * Converts a Wikimedia thumbnail URL like .../900px-Foo.jpg to .../360px-Foo.jpg
 * for lightweight multimodal inspection.
 */
export function resizeWikimediaThumb(url: string, targetWidth = 360): string {
  return url.replace(/\/(\d+)px-([^/]+)$/, `/${targetWidth}px-$2`);
}

export async function lookupExactWikipediaTitle(
  title: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  if (!title.trim()) return [];
  const url =
    "https://en.wikipedia.org/w/api.php?" +
    new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      redirects: "1",
      titles: title.trim(),
      prop: "pageimages|extracts|images",
      exintro: "1",
      explaintext: "1",
      exchars: "260",
      piprop: "thumbnail|original|name",
      pithumbsize: "500",
      imlimit: "14",
    }).toString();

  const out: ImageCandidate[] = [];
  try {
    const res = await http({ url, method: "GET", headers: WIKIMEDIA_HEADERS });
    if (res.status < 200 || res.status >= 300 || !res.json) return out;

    const pagesObj = (
      res.json as {
        query?: {
          pages?: Record<
            string,
            {
              pageid?: number;
              title?: string;
              extract?: string;
              pageimage?: string;
              thumbnail?: { source: string; width: number; height: number };
              original?: { source: string; width: number; height: number };
              images?: Array<{ title: string }>;
            }
          >;
        };
      }
    ).query?.pages;

    if (!pagesObj) return out;
    const fileTitles: string[] = [];

    for (const p of Object.values(pagesObj)) {
      if (!p.pageid || p.pageid < 0) continue;
      const thumb = p.thumbnail;
      const orig = p.original;
      if (thumb || orig) {
        const isSvg = orig?.source?.toLowerCase().endsWith(".svg");
        const downloadUrl =
          isSvg || (orig && orig.width > 1800)
            ? thumb?.source ?? orig!.source
            : orig?.source ?? thumb!.source;
        const w = thumb?.width ?? orig?.width ?? 0;
        const h = thumb?.height ?? orig?.height ?? 0;
        if ((w === 0 || w >= 180) && isAcceptableCandidate(downloadUrl, p.title ?? title)) {
          const fileLabel = p.pageimage
            ? `Image: ${p.pageimage.replace(/_/g, " ").replace(/\.[a-z0-9]+$/i, "")}`
            : "";
          const desc = [fileLabel, p.extract?.trim()].filter(Boolean).join(" — ");
          out.push({
            url: downloadUrl,
            thumbnailUrl: thumb?.source ?? downloadUrl,
            title: p.title ?? title,
            source: "Wikipedia",
            sourcePageUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(
              (p.title ?? title).replace(/ /g, "_")
            )}`,
            width: w,
            height: h,
            description: desc || undefined,
          });
        }
      }

      if (Array.isArray(p.images)) {
        for (const img of p.images) {
          if (img.title && isAcceptableCandidate("https://commons.wikimedia.org/" + img.title, img.title)) {
            fileTitles.push(img.title);
          }
        }
      }
    }

    // Resolve actual article body images (maps, charts, photos inside the Wikipedia article, not just infobox emblem!)
    if (fileTitles.length > 0) {
      const infoUrl =
        "https://en.wikipedia.org/w/api.php?" +
        new URLSearchParams({
          action: "query",
          format: "json",
          origin: "*",
          titles: fileTitles.slice(0, 10).join("|"),
          prop: "imageinfo",
          iiprop: "url|size|mime|extmetadata",
          iiurlwidth: "500",
        }).toString();

      const infoRes = await http({ url: infoUrl, method: "GET", headers: WIKIMEDIA_HEADERS });
      if (infoRes.status >= 200 && infoRes.status < 300 && infoRes.json) {
        const filePages = (
          infoRes.json as {
            query?: {
              pages?: Record<
                string,
                {
                  title?: string;
                  imageinfo?: Array<{
                    url: string;
                    thumburl?: string;
                    descriptionurl?: string;
                    width: number;
                    height: number;
                    thumbwidth?: number;
                    thumbheight?: number;
                    mime?: string;
                    extmetadata?: {
                      ImageDescription?: { value?: string };
                      ObjectName?: { value?: string };
                      LicenseShortName?: { value?: string };
                    };
                  }>;
                }
              >;
            };
          }
        ).query?.pages;

        if (filePages) {
          for (const fp of Object.values(filePages)) {
            const info = fp.imageinfo?.[0];
            if (!info) continue;
            // Skip tiny source icons/badges before thumb scaling
            if (info.width > 0 && info.width < 150 && info.mime !== "image/svg+xml") continue;
            if (info.mime === "image/svg+xml" && info.width > 0 && info.width < 120) continue;
            const useThumb = info.mime === "image/svg+xml" || info.width > 1600;
            const downloadUrl = useThumb && info.thumburl ? info.thumburl : info.url;
            const w = info.thumbwidth ?? info.width;
            const h = info.thumbheight ?? info.height;
            if (w < 240 || h < 160) continue;
            const cleanTitle = (fp.title ?? title)
              .replace(/^File:/i, "")
              .replace(/\.[a-z0-9]+$/i, "")
              .replace(/_/g, " ");
            if (!isAcceptableCandidate(downloadUrl, cleanTitle, info.mime)) continue;
            const rawDesc =
              info.extmetadata?.ImageDescription?.value ||
              info.extmetadata?.ObjectName?.value ||
              "";
            const license = info.extmetadata?.LicenseShortName?.value;
            out.push({
              url: downloadUrl,
              thumbnailUrl: info.thumburl ?? downloadUrl,
              title: cleanTitle,
              source: "Wikipedia",
              sourcePageUrl:
                info.descriptionurl ||
                `https://en.wikipedia.org/wiki/${encodeURIComponent(
                  title.replace(/ /g, "_")
                )}`,
              width: w,
              height: h,
              mime: info.mime,
              description: rawDesc ? stripHtml(rawDesc).slice(0, 240) : undefined,
              license: license ? stripHtml(license) : undefined,
            });
          }
        }
      }
    }

    return out;
  } catch {
    return out;
  }
}

export async function searchWikipediaImages(
  query: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  const url =
    "https://en.wikipedia.org/w/api.php?" +
    new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      generator: "search",
      gsrsearch: query,
      gsrlimit: "5",
      prop: "pageimages|extracts",
      exintro: "1",
      explaintext: "1",
      exchars: "180",
      piprop: "thumbnail|original",
      pithumbsize: "500",
    }).toString();

  try {
    const res = await http({ url, method: "GET", headers: WIKIMEDIA_HEADERS });
    if (res.status < 200 || res.status >= 300 || !res.json) return [];

    const pagesObj = (
      res.json as {
        query?: {
          pages?: Record<
            string,
            {
              title?: string;
              index?: number;
              extract?: string;
              thumbnail?: { source: string; width: number; height: number };
              original?: { source: string; width: number; height: number };
            }
          >;
        };
      }
    ).query?.pages;

    if (!pagesObj) return [];

    const pages = Object.values(pagesObj).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99)
    );

    const results: ImageCandidate[] = [];
    for (const p of pages) {
      const thumb = p.thumbnail;
      const orig = p.original;
      if (!thumb && !orig) continue;

      const isSvg = orig?.source?.toLowerCase().endsWith(".svg");
      const downloadUrl =
        isSvg || (orig && orig.width > 1800)
          ? thumb?.source ?? orig!.source
          : orig?.source ?? thumb!.source;

      const w = thumb?.width ?? orig?.width ?? 0;
      const h = thumb?.height ?? orig?.height ?? 0;
      if (w > 0 && w < 180) continue;
      if (!isAcceptableCandidate(downloadUrl, p.title ?? query)) continue;

      results.push({
        url: downloadUrl,
        thumbnailUrl: thumb?.source ?? downloadUrl,
        title: p.title ?? query,
        source: "Wikipedia",
        sourcePageUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(
          (p.title ?? query).replace(/ /g, "_")
        )}`,
        width: w,
        height: h,
        description: p.extract?.trim(),
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function searchWikimediaCommons(
  query: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  const url =
    "https://commons.wikimedia.org/w/api.php?" +
    new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      generator: "search",
      gsrnamespace: "6",
      gsrsearch: `${query} filetype:bitmap|drawing`,
      gsrlimit: "8",
      prop: "imageinfo",
      iiprop: "url|size|mime|extmetadata",
      iiurlwidth: "500",
    }).toString();

  try {
    const res = await http({ url, method: "GET", headers: WIKIMEDIA_HEADERS });
    if (res.status < 200 || res.status >= 300 || !res.json) return [];

    const pagesObj = (
      res.json as {
        query?: {
          pages?: Record<
            string,
            {
              title?: string;
              index?: number;
              imageinfo?: Array<{
                url: string;
                thumburl?: string;
                descriptionurl?: string;
                width: number;
                height: number;
                thumbwidth?: number;
                thumbheight?: number;
                mime?: string;
                extmetadata?: {
                  ImageDescription?: { value?: string };
                  ObjectName?: { value?: string };
                  LicenseShortName?: { value?: string };
                };
              }>;
            }
          >;
        };
      }
    ).query?.pages;

    if (!pagesObj) return [];
    const pages = Object.values(pagesObj).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99)
    );

    const results: ImageCandidate[] = [];
    for (const p of pages) {
      const info = p.imageinfo?.[0];
      if (!info) continue;
      const useThumb = info.mime === "image/svg+xml" || info.width > 1600;
      const downloadUrl = useThumb && info.thumburl ? info.thumburl : info.url;
      const w = info.thumbwidth ?? info.width;
      const h = info.thumbheight ?? info.height;

      if (w < 220 || h < 150) continue;

      const cleanTitle = (p.title ?? query)
        .replace(/^File:/i, "")
        .replace(/\.[a-z0-9]+$/i, "")
        .replace(/_/g, " ");

      if (!isAcceptableCandidate(downloadUrl, cleanTitle, info.mime)) continue;

      const rawDesc =
        info.extmetadata?.ImageDescription?.value ||
        info.extmetadata?.ObjectName?.value ||
        "";
      const license = info.extmetadata?.LicenseShortName?.value;

      results.push({
        url: downloadUrl,
        thumbnailUrl: info.thumburl ?? downloadUrl,
        title: cleanTitle,
        source: "Wikimedia",
        sourcePageUrl:
          info.descriptionurl ||
          `https://commons.wikimedia.org/wiki/${encodeURIComponent(
            (p.title ?? "").replace(/ /g, "_")
          )}`,
        width: w,
        height: h,
        mime: info.mime,
        description: rawDesc ? stripHtml(rawDesc).slice(0, 220) : undefined,
        license: license ? stripHtml(license) : undefined,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function searchOpenverse(
  query: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  const url =
    "https://api.openverse.org/v1/images/?" +
    new URLSearchParams({
      q: query,
      page_size: "6",
      mature: "false",
    }).toString();

  try {
    const res = await http({
      url,
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (res.status < 200 || res.status >= 300 || !res.json) return [];

    const items = (
      res.json as {
        results?: Array<{
          url: string;
          thumbnail?: string;
          foreign_landing_url?: string;
          title?: string;
          width?: number;
          height?: number;
          license?: string;
          license_version?: string;
          attribution?: string;
        }>;
      }
    ).results;

    if (!Array.isArray(items)) return [];

    const results: ImageCandidate[] = [];
    for (const item of items) {
      const title = item.title || query;
      if (!isAcceptableCandidate(item.url, title)) continue;
      const w = item.width ?? 0;
      const h = item.height ?? 0;
      if (w > 0 && w < 220) continue;

      const license = [item.license, item.license_version].filter(Boolean).join(" ").toUpperCase();
      results.push({
        url: item.url,
        thumbnailUrl: item.thumbnail || item.url,
        title,
        source: "Openverse",
        sourcePageUrl: item.foreign_landing_url || undefined,
        width: w,
        height: h,
        license: license || undefined,
        attribution: item.attribution,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function searchBraveImages(
  query: string,
  braveApiKey: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  if (!braveApiKey.trim()) return [];
  const url =
    "https://api.search.brave.com/res/v1/images/search?" +
    new URLSearchParams({
      q: query,
      count: "6",
      safesearch: "moderate",
    }).toString();

  try {
    const res = await http({
      url,
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": braveApiKey.trim(),
      },
    });
    if (res.status < 200 || res.status >= 300 || !res.json) return [];

    const items = (
      res.json as {
        results?: Array<{
          title?: string;
          url?: string;
          properties?: { url?: string; width?: number; height?: number };
          thumbnail?: { src?: string };
        }>;
      }
    ).results;

    if (!Array.isArray(items)) return [];

    const results: ImageCandidate[] = [];
    for (const item of items) {
      const imgUrl = item.properties?.url;
      const title = item.title || query;
      if (!imgUrl || !isAcceptableCandidate(imgUrl, title)) continue;
      results.push({
        url: imgUrl,
        thumbnailUrl: item.thumbnail?.src || imgUrl,
        title,
        source: "Brave",
        sourcePageUrl: item.url || undefined,
        width: item.properties?.width ?? 0,
        height: item.properties?.height ?? 0,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function searchDuckDuckGoImages(
  query: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  try {
    const tokenUrl =
      "https://duckduckgo.com/?" +
      new URLSearchParams({
        q: query,
        iax: "images",
        ia: "images",
      }).toString();

    const step1 = await http({
      url: tokenUrl,
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0",
        Accept: "text/html",
      },
    });
    if (step1.status < 200 || step1.status >= 300 || !step1.text) return [];

    const match = step1.text.match(/vqd=([0-9-]+)/);
    if (!match?.[1]) return [];

    const apiUrl =
      "https://duckduckgo.com/i.js?" +
      new URLSearchParams({
        l: "us-en",
        o: "json",
        q: query,
        vqd: match[1],
        f: ",,,,,",
        p: "1",
      }).toString();

    const step2 = await http({
      url: apiUrl,
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0",
        Accept: "application/json",
      },
    });
    if (step2.status < 200 || step2.status >= 300 || !step2.json) return [];

    const items = (
      step2.json as {
        results?: Array<{
          title?: string;
          image?: string;
          thumbnail?: string;
          width?: number;
          height?: number;
          source?: string;
          url?: string;
        }>;
      }
    ).results;

    if (!Array.isArray(items)) return [];

    const results: ImageCandidate[] = [];
    for (const item of items) {
      if (results.length >= 6) break;
      const imgUrl = item.image;
      const title = item.title || query;
      if (!imgUrl || !isAcceptableCandidate(imgUrl, title)) continue;
      const w = item.width ?? 0;
      const h = item.height ?? 0;
      if (w > 0 && w < 240) continue;
      if (h > 0 && h < 160) continue;

      let domain = item.source || "";
      if (item.url) {
        try {
          domain = new URL(item.url).hostname.replace(/^www\./, "");
        } catch {
          // Keep source label
        }
      }

      results.push({
        url: imgUrl,
        thumbnailUrl: item.thumbnail || imgUrl,
        title,
        source: "DuckDuckGo",
        sourcePageUrl: item.url || undefined,
        width: w,
        height: h,
        description: domain ? `Source: ${domain}` : undefined,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function searchSerperImages(
  query: string,
  serperApiKey: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  if (!serperApiKey.trim()) return [];
  try {
    const res = await http({
      url: "https://google.serper.dev/images",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": serperApiKey.trim(),
      },
      body: JSON.stringify({ q: query, num: 6 }),
    });
    if (res.status < 200 || res.status >= 300 || !res.json) return [];

    const items = (
      res.json as {
        images?: Array<{
          title?: string;
          imageUrl?: string;
          imageWidth?: number;
          imageHeight?: number;
          thumbnailUrl?: string;
          source?: string;
          domain?: string;
          link?: string;
        }>;
      }
    ).images;

    if (!Array.isArray(items)) return [];

    const results: ImageCandidate[] = [];
    for (const item of items) {
      const imgUrl = item.imageUrl;
      const title = item.title || query;
      if (!imgUrl || !isAcceptableCandidate(imgUrl, title)) continue;
      const w = item.imageWidth ?? 0;
      const h = item.imageHeight ?? 0;
      if (w > 0 && w < 220) continue;

      results.push({
        url: imgUrl,
        thumbnailUrl: item.thumbnailUrl || imgUrl,
        title,
        source: "Serper",
        sourcePageUrl: item.link || undefined,
        width: w,
        height: h,
        description: item.source || item.domain,
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function searchSearxngImages(
  query: string,
  baseUrl: string,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) return [];
  const url =
    `${cleanBase}/search?` +
    new URLSearchParams({
      q: query,
      categories: "images",
      format: "json",
      safesearch: "1",
    }).toString();

  try {
    const res = await http({
      url,
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (res.status < 200 || res.status >= 300 || !res.json) return [];

    const items = (
      res.json as {
        results?: Array<{
          title?: string;
          img_src?: string;
          thumbnail_src?: string;
          url?: string;
          resolution?: string;
        }>;
      }
    ).results;

    if (!Array.isArray(items)) return [];

    const results: ImageCandidate[] = [];
    for (const item of items.slice(0, 8)) {
      const imgUrl = item.img_src;
      const title = item.title || query;
      if (!imgUrl || !isAcceptableCandidate(imgUrl, title)) continue;
      results.push({
        url: imgUrl,
        thumbnailUrl: item.thumbnail_src || imgUrl,
        title,
        source: "SearXNG",
        sourcePageUrl: item.url || undefined,
        width: 0,
        height: 0,
        description: item.url,
      });
    }
    return results;
  } catch {
    return [];
  }
}

const TRUSTED_EDU_HINTS = [
  "wikimedia",
  "wikipedia",
  "britannica",
  ".edu",
  ".gov",
  ".ac.",
  "archive.org",
  "loc.gov",
  "bl.uk",
  "si.edu",
  "prsindia",
  "drishtiias",
  "pwonlyias",
  "clearias",
  "insightsonindia",
];

const DIAGRAM_VISUAL_HINTS = [
  "diagram",
  "infographic",
  "chart",
  "mindmap",
  "mind map",
  "flowchart",
  "flow chart",
  "comparison",
  "difference",
  "summary",
  "features",
  "types",
  "upsc",
  "slide",
  "table",
  "framework",
  "vs",
];

const PLACE_BUILDING_PENALTIES = [
  "courthouse",
  "courtroom",
  "supreme court building",
  "parliament building",
  "facade",
  "exterior",
  "building",
  "campus",
  "auditorium",
  "statue outside",
];

/**
 * Fast, zero-API candidate sorter that prefers study diagrams/infographics/charts
 * (and portraits for people), while avoiding generic building/courtroom photos.
 */
export function rankCandidatesLocally(
  suggestion: VisualConceptSuggestion,
  rawCandidates: ImageCandidate[],
  excludeUrls: Set<string> = new Set()
): ImageCandidate[] {
  const unique = rawCandidates.filter(
    (c) => !excludeUrls.has(c.url.split("?")[0])
  );
  if (unique.length <= 1) return unique;

  const isDiagramConcept =
    suggestion.imageCategory.toUpperCase().includes("DIAGRAM") ||
    suggestion.imageCategory.toUpperCase().includes("POSTER");
  const isPortraitOrMap =
    suggestion.imageCategory.toUpperCase().includes("PORTRAIT") ||
    suggestion.imageCategory.toUpperCase().includes("MAP") ||
    suggestion.imageCategory.toUpperCase().includes("DOCUMENT");

  const keywords = `${suggestion.concept} ${suggestion.primarySearchQuery}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

  const scoreCandidate = (cand: ImageCandidate): number => {
    let score = 0;
    const hay = `${cand.title} ${cand.description ?? ""} ${cand.url}`.toLowerCase();

    for (const kw of keywords) {
      if (hay.includes(kw)) score += 6;
    }

    if (isDiagramConcept) {
      for (const cue of DIAGRAM_VISUAL_HINTS) {
        if (hay.includes(cue)) score += 10;
      }
      for (const bad of PLACE_BUILDING_PENALTIES) {
        if (hay.includes(bad)) score -= 14;
      }
      if (cand.source === "DuckDuckGo" || cand.source === "Serper") score += 10;
    } else if (isPortraitOrMap) {
      if (cand.source === "Wikipedia" || cand.source === "Wikimedia") score += 8;
    }

    for (const hint of TRUSTED_EDU_HINTS) {
      if (hay.includes(hint)) {
        score += 8;
        break;
      }
    }

    if (cand.width >= 400 && cand.width <= 2400) score += 4;
    if (cand.width > 0 && cand.height > 0) {
      const ratio = cand.width / cand.height;
      if (ratio >= 0.55 && ratio <= 2.3) score += 3;
    }
    return score;
  };

  return [...unique].sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

export async function findCandidatesForSuggestion(
  suggestion: VisualConceptSuggestion,
  settings: VisualSearchConfig,
  http: HttpRequestFn
): Promise<ImageCandidate[]> {
  const seenUrls = new Set<string>();
  const collected: ImageCandidate[] = [];
  const PROVIDER_TIMEOUT_MS = 5500;

  const pushUnique = (list: ImageCandidate[]) => {
    for (const item of list) {
      const key = item.url.split("?")[0];
      if (!seenUrls.has(key)) {
        seenUrls.add(key);
        collected.push(item);
      }
    }
  };

  // Launch primary query + exact Wikipedia lookup concurrently so they don't add sequential RTTs
  const isDiagramCategory = suggestion.imageCategory.toUpperCase().includes("DIAGRAM");
  const queries = suggestion.searchQueries.slice(0, 2);

  for (let qi = 0; qi < queries.length; qi++) {
    const query = queries[qi];
    const tasks: Array<Promise<ImageCandidate[]>> = [];

    if (qi === 0 && settings.enableWikipedia && suggestion.wikipediaTitle) {
      tasks.push(withTimeout(lookupExactWikipediaTitle(suggestion.wikipediaTitle, http), PROVIDER_TIMEOUT_MS, []));
    }
    if (settings.enableSerper && (settings.serperApiKey ?? "").trim()) {
      tasks.push(withTimeout(searchSerperImages(query, (settings.serperApiKey ?? ""), http), PROVIDER_TIMEOUT_MS, []));
    }
    if (settings.enableSearxng && settings.searxngUrl.trim()) {
      tasks.push(withTimeout(searchSearxngImages(query, settings.searxngUrl, http), PROVIDER_TIMEOUT_MS, []));
    }
    if (settings.enableDuckDuckGo) {
      tasks.push(withTimeout(searchDuckDuckGoImages(query, http), PROVIDER_TIMEOUT_MS, []));
    }
    if (settings.enableBrave && (settings.braveApiKey ?? "").trim()) {
      tasks.push(withTimeout(searchBraveImages(query, (settings.braveApiKey ?? ""), http), PROVIDER_TIMEOUT_MS, []));
    }
    if (settings.enableWikipedia && (!isDiagramCategory || suggestion.wikipediaTitle)) {
      tasks.push(withTimeout(searchWikipediaImages(query, http), PROVIDER_TIMEOUT_MS, []));
    }
    if (settings.enableWikimedia) {
      tasks.push(withTimeout(searchWikimediaCommons(query, http), PROVIDER_TIMEOUT_MS, []));
    }

    const batches = await Promise.all(tasks);
    for (const batch of batches) {
      pushUnique(batch);
    }

    if (collected.length >= 4) {
      break;
    }
  }

  // Only fall back to Openverse if faster sources returned fewer than 2 images
  if (settings.enableOpenverse && collected.length < 2 && queries[0]) {
    const ov = await withTimeout(searchOpenverse(queries[0], http), PROVIDER_TIMEOUT_MS, []);
    pushUnique(ov);
  }

  return collected.slice(0, 6);
}
