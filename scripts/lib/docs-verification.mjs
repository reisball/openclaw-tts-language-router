import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { URL } from "node:url";
import { Marked, Tokenizer } from "marked";
import GithubSlugger from "github-slugger";
import { decodeHTML } from "entities";
import { validateJsonSchemaValue } from "openclaw/plugin-sdk/json-schema-runtime";

// Keep Marked's own reference grammar, including nested formatting and escapes.
// Its default fallback turns missing references into plain text; retain an
// explicit diagnostic token instead, without treating bare [brackets] as links.
const markdown = new Marked({ tokenizer: {
  reflink(source, links) {
    const token = Tokenizer.prototype.reflink.call(this, source, links);
    if (token?.type === "text") {
      const explicit = this.rules.inline.reflink.exec(source)
        || this.rules.inline.nolink.exec(source);
      if (explicit && (explicit[2] !== undefined || explicit[0].endsWith("[]"))) {
        return {
          type: "unresolvedReference",
          raw: explicit[0],
          text: explicit[0],
          reference: explicit[2] || explicit[1]
        };
      }
    }
    return token;
  }
} });

const PLUGIN_ID = "openclaw-tts-language-router";
const REPOSITORY_BLOB = "https://github.com/reisball/openclaw-tts-language-router/blob/main/";

function within(root, path) {
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("local path escapes repository root");
  }
  return path;
}

function headingText(tokens) {
  return tokens.map((token) => {
    if (token.type === "html") return "";
    if (token.tokens) return headingText(token.tokens);
    return token.text ?? "";
  }).join("");
}

/** Root Markdown files and Markdown below docs/ form the public corpus. */
export function documentationFiles(root) {
  function markdownIn(directory, recursive) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory() && recursive) return markdownIn(path, true);
      return entry.isFile() && extname(path).toLowerCase() === ".md" ? [path] : [];
    });
  }
  return [...markdownIn(root, false), ...markdownIn(resolve(root, "docs"), true)].sort();
}

/**
 * Offline only: local targets must exist; Markdown fragments use GitHub slugs.
 * Other URLs are syntax-checked, never fetched. Bare [brackets] are prose unless
 * Markdown resolves them to a defined shortcut reference; explicit [a][b]/[a][]
 * references are checked for missing definitions.
 */
export function verifyDocumentation({ root, files = documentationFiles(root) }) {
  root = realpathSync(root);
  const schema = JSON.parse(readFileSync(resolve(root, "openclaw.plugin.json"), "utf8")).configSchema;
  const documents = new Map();
  const errors = [];
  let links = 0;
  let jsonExamples = 0;
  let configurations = 0;

  function localFile(path) {
    within(root, path);
    const actual = within(root, realpathSync(path));
    if (!statSync(actual).isFile()) throw new Error("local target is not a file");
    return actual;
  }

  function document(path) {
    path = localFile(path);
    if (documents.has(path)) return documents.get(path);
    const source = readFileSync(path, "utf8");
    const tokens = markdown.lexer(source);
    const headings = new Set();
    const slugger = new GithubSlugger();
    markdown.walkTokens(tokens, (token) => {
      if (token.type === "heading") {
        headings.add(slugger.slug(decodeHTML(headingText(token.tokens))));
      }
    });
    const parsed = { path, source, tokens, headings };
    documents.set(path, parsed);
    return parsed;
  }

  function checkLink(href, from) {
    // Preserve raw dot segments until containment has been checked.
    let target = decodeHTML(href);
    let base = dirname(from);
    if (target.startsWith(REPOSITORY_BLOB)) {
      target = target.slice(REPOSITORY_BLOB.length);
      base = root;
    } else if (/^[a-z][a-z\d+.-]*:/iu.test(target) || target.startsWith("//")) {
      const url = new URL(target, target.startsWith("//") ? "https://example.invalid" : undefined);
      if (!url.protocol || ((url.protocol === "https:" || url.protocol === "http:") && !url.hostname)) {
        throw new Error("invalid external URL");
      }
      return;
    }
    const hash = target.indexOf("#");
    const fragment = hash < 0 ? "" : decodeURIComponent(target.slice(hash + 1));
    const pathname = decodeURIComponent((hash < 0 ? target : target.slice(0, hash)).split("?")[0]);
    if (pathname.includes("\\") || pathname.includes("\0")) throw new Error("invalid local path");
    const path = pathname ? resolve(pathname.startsWith("/") ? root : base, pathname.replace(/^\//u, "")) : from;
    const actual = localFile(path);
    if (fragment && extname(actual).toLowerCase() === ".md" && !document(actual).headings.has(fragment)) {
      throw new Error(`missing Markdown fragment #${fragment}`);
    }
  }

  for (const file of files) {
    let doc;
    try {
      doc = document(resolve(root, file));
    } catch (error) {
      errors.push(`${relative(root, file)}: ${error.message}`);
      continue;
    }
    const report = (token, message) => {
      const position = doc.source.indexOf(token.raw);
      const line = doc.source.slice(0, Math.max(0, position)).split("\n").length;
      errors.push(`${relative(root, doc.path)}:${line}: ${message}`);
    };
    markdown.walkTokens(doc.tokens, (token) => {
      if (token.type === "link" || token.type === "image" || token.type === "def") {
        links++;
        try { checkLink(token.href, doc.path); }
        catch (error) { report(token, `${token.href}: ${error.message}`); }
      }
      if (token.type === "unresolvedReference") {
        report(token, `dangling reference [${token.reference}]`);
      }
      if (token.type === "code" && token.lang?.split(/\s/u)[0].toLowerCase() === "json") {
        jsonExamples++;
        let example;
        try { example = JSON.parse(token.text); }
        catch { report(token, "malformed JSON fenced example"); return; }
        // Host configuration examples explicitly locate a complete plugin
        // config. Profile fragments and other partial snippets stay syntax-only.
        const entry = example?.plugins?.entries?.[PLUGIN_ID];
        if (entry && Object.hasOwn(entry, "config")) {
          configurations++;
          const result = validateJsonSchemaValue({ schema, value: entry.config, cache: false });
          if (!result.ok) report(token, `plugin configuration violates configSchema: ${JSON.stringify(result.errors)}`);
        }
      }
    });
  }
  return { files: files.length, links, jsonExamples, configurations, errors };
}
