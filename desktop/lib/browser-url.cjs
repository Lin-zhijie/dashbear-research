// Persist only ordinary reference/search links. Navigation itself may need short-lived credentials.
const referenceKeys = new Set([
  "q", "query", "search", "keyword", "keywords", "term", "id", "doi", "page", "p", "lang", "hl",
  "sort", "order", "offset", "limit", "year", "author", "title", "category", "article", "pmid",
]);
const privateRoute = /(?:^|\/)(?:oauth2?|auth|authorize|signin|login|logout|callback|sso|verify|reset|reset-password|password|invite|token|session|magic-link)(?:[./_-]|$)/i;
const privateValue = /(?:[:/?#=&%]|\b(?:bearer|password|token|secret|signature|sessionid)\b|[a-z\d_-]{32,})/i;

function sanitizeURL(input) {
  if (typeof input !== "string" || input.length > 8192) return "";
  try {
    const link = new URL(input);
    if (!["http:", "https:"].includes(link.protocol) || link.username || link.password) return "";
    const path = decodeURIComponent(link.pathname);
    if (privateRoute.test(path) || /[?#;]|(?:token|secret|signature|sessionid)=/i.test(path)) return link.origin + "/";

    const params = new URLSearchParams();
    for (const [key, value] of link.searchParams) {
      if (!referenceKeys.has(key.toLowerCase()) || value.length > 256) continue;
      if (key.toLowerCase() === "doi" && /^10\.\d{4,9}\/[-._;()/:a-z\d]+$/i.test(value)) {
        params.append(key, value);
      } else if (!privateValue.test(value)) {
        params.append(key, value);
      }
    }
    link.search = params.toString();
    const anchor = decodeURIComponent(link.hash.slice(1));
    if (!/^[\p{L}\p{N}_. -]{1,128}$/u.test(anchor) || privateValue.test(anchor)) link.hash = "";
    return link.href;
  } catch {
    return "";
  }
}

// A title or a selection may itself contain the full URL.
function cleanText(text) {
  return text.replace(/https?:\/\/[^\s<>"']+/gi, sanitizeURL)
    .replace(/(?:\b[\w.-]{0,64}(?:token|secret|signature|password|api_key|sessionid)|[?&#](?:code|state|sig))\s*=\s*[^\s&#]+/gi, "[已隐去]")
    .trim();
}

module.exports = { sanitizeURL, cleanText };
