# Notion → GitHub Pages blog sync

Write blog posts in Notion, publish them to
[bowen-xue-ac2.github.io](https://bowen-xue-ac2.github.io/) automatically.
One-way sync: Notion → GitHub Pages. Edits made directly in `_posts/`
are overwritten by the next sync run for pages that are Published in Notion.

## How it works

- Notion database **Posts** (under the "blog" page in
  "BowenX · Private Engineering Hub"):
  <https://app.notion.com/p/432fdd5829948126a1ecfc078f3ffa4a>
  - Database ID: `432fdd58-2994-8126-a1ec-fc078f3ffa4a`
  - Data source ID: `432fdd58-2994-81e5-acee-000b3b07ea4b`
  - Properties: `Title` (title), `Date` (date), `Categories`
    (multi-select: engineering, architecture), `Status` (select: Draft,
    Published), `Slug` (rich text, optional).
- `sync/sync.mjs` (Node 20, `@notionhq/client` + `notion-to-md`) queries
  the database for `Status == Published`, converts each page to Markdown
  (fenced code blocks, including `mermaid`, are preserved), downloads
  image blocks into `assets/notion/<slug>/` and links them root-relative
  (`/assets/notion/<slug>/file.png`, which works from any permalink),
  and writes `_posts/YYYY-MM-DD-<slug>.md` with Jekyll front matter
  (`layout: post`, `title`, `date`, `categories`).
  - Date comes from the `Date` property, falling back to the page's
    created time. Slug comes from the `Slug` property, falling back to a
    slugified title, then to the first 8 characters of the page id.
  - Only files whose content changed are written. Files are never
    deleted: unpublishing a page (Draft) or renaming its slug leaves the
    old post file in place — delete it from `_posts/` by hand.
- `.github/workflows/notion-sync.yml` runs the script every 6 hours and
  on manual dispatch ("Run workflow" in the Actions tab), and commits any
  changes back to `main` as `notion-blog-sync`.

## Setup still needed (Bowen)

1. **Create a Notion integration** at
   <https://www.notion.so/my-integrations> (internal integration, any
   name, e.g. `blog-sync`). Copy its **Internal Integration Secret**
   (starts with `ntn_`).
2. **Share the "Posts" database with the integration**: open the Posts
   database in Notion → `···` → `Add connections` → pick the
   integration. (Sharing the parent "blog" page alone is not enough;
   the integration needs access to the database itself.)
3. **Add repo secrets** in
   `Bowen-Xue-ac2/Bowen-Xue-ac2.github.io` → Settings → Secrets and
   variables → Actions:
   - `NOTION_TOKEN` = the integration secret from step 1. **Never put
     this token in any file.**
   - `NOTION_DATABASE_ID` = `432fdd58-2994-8126-a1ec-fc078f3ffa4a`
     (optional — the workflow already defaults to this id; set the
     secret only if the database is ever recreated with a new id).
4. **Run it**: Actions → "Notion blog sync" → "Run workflow". Then add
   a test row to the Posts database with Status = Published and run it
   again to see the post appear in `_posts/`.

## Local test (no secrets needed for a syntax check)

```sh
cd sync && npm ci && node --check sync.mjs
```

A real run needs `NOTION_TOKEN` and `NOTION_DATABASE_ID` in the
environment and writes into the repo root (`REPO_ROOT` env or cwd).
