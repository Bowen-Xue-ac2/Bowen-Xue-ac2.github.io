/**
 * Notion -> Jekyll sync (one-way).
 *
 * Reads Published pages from a Notion database and writes them as Jekyll
 * posts into _posts/YYYY-MM-DD-<slug>.md, with images downloaded into
 * assets/notion/<slug>/ and linked root-relative (/assets/...).
 *
 * Env:
 *   NOTION_TOKEN        Notion integration token (repo secret, never in code)
 *   NOTION_DATABASE_ID  Notion database id (defaults to the Posts database)
 *   REPO_ROOT           Repo root to write into (defaults to cwd)
 *
 * Only writes files whose content changed. Never deletes files.
 *
 * Run:  node sync/sync.mjs        (from the repo root)
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@notionhq/client';
import { NotionToMarkdown } from 'notion-to-md';

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const DATABASE_ID =
  process.env.NOTION_DATABASE_ID || '432fdd58-2994-8126-a1ec-fc078f3ffa4a';
const REPO_ROOT = process.env.REPO_ROOT || process.cwd();

if (!NOTION_TOKEN) {
  console.error('NOTION_TOKEN is not set. Aborting.');
  process.exit(1);
}

const notion = new Client({ auth: NOTION_TOKEN });
const n2m = new NotionToMarkdown({ notionClient: notion });

// ---------------------------------------------------------------- helpers

function slugify(text) {
  return (text || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

// YAML double-quoted scalar: escape backslashes and double quotes.
function yamlStr(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function plainText(richTextArray) {
  return (richTextArray || []).map((t) => t.plain_text || '').join('');
}

function dateOnly(iso) {
  // '2026-12-10' or '2026-12-10T15:04:00.000+08:00' -> '2026-12-10'
  return String(iso).slice(0, 10);
}

function extFromContentType(contentType, url) {
  const fromUrl = (url.split('?')[0].match(/\.([a-z0-9]+)$/i) || [])[1];
  if (fromUrl) return fromUrl.toLowerCase();
  const map = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
  };
  return map[(contentType || '').toLowerCase()] || 'png';
}

// ---------------------------------------------------------------- images
// notion-to-md gives image blocks back as ![alt](url). We intercept them,
// download the file into assets/notion/<slug>/, and rewrite the link
// root-relative so it works from any permalink.

let currentSlug = '';

n2m.setCustomTransformer('image', async (block) => {
  const img = block.image;
  const caption = plainText(img.caption);
  const url = img.type === 'external' ? img.external.url : img.file.url;
  const fileNameBase = slugify(caption) || 'image';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const ext = extFromContentType(res.headers.get('content-type'), url);
    const dir = path.join(REPO_ROOT, 'assets', 'notion', currentSlug);
    await fs.mkdir(dir, { recursive: true });
    // Avoid clobbering same-name images within one post.
    let fileName = `${fileNameBase}.${ext}`;
    let n = 1;
    while (true) {
      try {
        await fs.access(path.join(dir, fileName));
        n += 1;
        fileName = `${fileNameBase}-${n}.${ext}`;
      } catch {
        break;
      }
    }
    const filePath = path.join(dir, fileName);
    const existing = await fs.readFile(filePath).catch(() => null);
    if (!existing || !existing.equals(buf)) {
      await fs.writeFile(filePath, buf);
      console.log(`  image: ${currentSlug}/${fileName}`);
    }
    const alt = caption || currentSlug;
    return `![${alt}](/assets/notion/${currentSlug}/${fileName})`;
  } catch (err) {
    console.warn(`  image download failed (${url}): ${err.message}; keeping remote URL`);
    return `![${caption}](${url})`;
  }
});

// ---------------------------------------------------------------- main

async function queryPublished() {
  const pages = [];
  let cursor;
  do {
    const res = await notion.databases.query({
      database_id: DATABASE_ID,
      filter: { property: 'Status', select: { equals: 'Published' } },
      sorts: [{ property: 'Date', direction: 'descending' }],
      start_cursor: cursor,
      page_size: 100,
    });
    pages.push(...res.results);
    cursor = res.has_more ? res.next_cursor : undefined;
  } while (cursor);
  return pages;
}

async function writePostIfChanged(filePath, content) {
  const existing = await fs.readFile(filePath, 'utf8').catch(() => null);
  if (existing === content) return false;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
  return true;
}

async function main() {
  const pages = await queryPublished();
  console.log(`Found ${pages.length} Published page(s).`);

  let written = 0;
  for (const page of pages) {
    const props = page.properties || {};
    const title = plainText(props.Title?.title) || 'Untitled';
    const dateProp = props.Date?.date?.start;
    const date = dateProp ? dateOnly(dateProp) : dateOnly(page.created_time);
    const categories = (props.Categories?.multi_select || []).map((c) => c.name);
    const slugProp = plainText(props.Slug?.rich_text);
    const slug = slugify(slugProp) || slugify(title) || page.id.replace(/-/g, '').slice(0, 8);

    currentSlug = slug;

    const mdBlocks = await n2m.pageToMarkdown(page.id);
    // pageToMarkdown keeps code fences (```lang) intact, including mermaid.
    const body = n2m.toMarkdownString(mdBlocks).parent.trim();

    const frontMatter = [
      '---',
      'layout: post',
      `title: ${yamlStr(title)}`,
      `date: ${date}`,
      categories.length
        ? `categories: [${categories.map((c) => yamlStr(c)).join(', ')}]`
        : 'categories: []',
      '---',
      '',
    ].join('\n');
    const content = `${frontMatter}${body}\n`;

    const fileName = `${date}-${slug}.md`;
    const filePath = path.join(REPO_ROOT, '_posts', fileName);
    const changed = await writePostIfChanged(filePath, content);
    console.log(`${changed ? 'wrote  ' : 'unchanged'} ${fileName}  (${title})`);
    if (changed) written += 1;
  }

  console.log(`Done. ${written} file(s) written/updated.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
