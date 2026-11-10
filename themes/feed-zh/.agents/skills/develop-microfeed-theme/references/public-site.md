# Public Pages and navigation

Read this reference before changing a theme's public shell, Page template, or
navigation.

Public Pages require format v2. When an exported theme is format v1, preserve
its package ID, increment its immutable version, set `formatVersion` to `2`,
add the `webPage` manifest path and template, then follow this contract. Keep
the six existing slots while adding `webPage` (and the optional `webCategory`
and `webHome` when the theme supports those views); validate and preview every
view before installation.

## Theme and platform responsibilities

A format v2 theme owns:

- Feed, Item, and Page structure and presentation.
- The optional genre/category page and home/bookshelf page templates.
- Shared markup immediately after `<body>` and before `</body>`.
- The RSS browser stylesheet.
- Responsive Page navigation.

microfeed owns:

- Page visibility, public routing, the editable 404 fallback, and navigation
  filtering and ordering.
- Category and home page routing, and which book and category data reaches
  those templates.

Do not call a search endpoint, implement a typeahead controller, or add a
public search form in theme JavaScript. Public site search was retired and has
no renderer, endpoint, or hook to attach to. Change the main microfeed
application—not a theme—when the requested work changes Page visibility,
navigation data, or routing.

## Theme slots

| Manifest key | Responsibility |
| --- | --- |
| `webFeed` | Feed index and pagination content |
| `webItem` | One Item page |
| `webPage` | One standalone Page, including the special 404 Page |
| `webCategory` | Optional genre page listing the books filed under one category |
| `webHome` | Optional home/bookshelf page listing every published book |
| `webHeader` | Shared `<head>` metadata, CSS, and optional scripts |
| `webBodyStart` | Shared public shell immediately after `<body>` |
| `webBodyEnd` | Shared footer or scripts immediately before platform additions |
| `rssStylesheet` | Complete XSL stylesheet for browser-rendered RSS |

Put site-wide navigation in Body start when it should appear once on Feed,
Item, Page, Category, and Home. Put a shared footer and compiled progressive
enhancements in Body end. Keep each page template focused on its `<main>`
content. Body start and Body end receive the same common Mustache context as
the page templates.

## Pages and navigation

The Page template receives `page`. Render trusted Page HTML with triple
Mustache and provide a text fallback when useful:

```html
<main>
  {{#page}}
  <article>
    <h1>{{title}}</h1>
    <div>{{{content_html}}}</div>
  </article>
  {{/page}}
</main>
```

The schema documents all Page fields, including dates, metadata, status,
navigation settings, and `is_not_found_page`. The special 404 Page can be
previewed at `/404/` and is also rendered for real missing URLs.

Every public HTML slot receives the ordered `navigation_pages` array. It
contains only Published Pages with **Show in navigation** enabled, in the order
chosen in Admin. Draft and Unlisted Pages and the special 404 Page are
excluded. Navigation is website-only; it does not add Pages to RSS or JSON
Feed.

Render links from the supplied URL and label:

```html
<nav aria-label="Site navigation">
  {{#navigation_pages}}
  <a href="{{url}}" data-microfeed-nav-item>{{navigation_label}}</a>
  {{/navigation_pages}}
</nav>
```

The theme owns mobile behavior and overflow. Test with at least three entries
so an overflow menu is exercised. Do not sort the array again or infer Page
visibility in theme code.

## Public search is retired

Site-wide public search is gone (ADR-0051, migration 0151). There is no
`/search/` route and no `/search.json`: requests to those paths fall through to
the themed 404 Page. The public search API, the popup dialog, the typeahead
controller, and the `site_search_*` storage layer were removed in one release.

The theme contract no longer declares a `webSearch` slot, a `searchItemDestination`
manifest field, or a `search` render-context object. `theme-kit` preview and
Admin preview offer no Search view.

A theme should therefore not ship a search form, a `data-microfeed-search-open`
control, or any `mf-public-search*` styling. The `data-microfeed-search-*`
hooks and the `--mf-search-*` design tokens no longer exist; styles and scripts
that reference them are dead. Remove them when updating a theme.

Admin list search did not go away with public search. It runs on a direct
`items` query and is unaffected by the theme contract.

## Preview checklist

Use the bundled fixtures first, then run `yarn preview` and verify:

- Feed, Item, Page, and RSS views.
- Desktop and mobile widths.
- Exactly one shared navigation and footer.
- Zero, one, two, and three-or-more navigation entries.
- The special 404 Page layout and short-page footer placement.

`theme-kit` preview renders Feed, Item, Page, and RSS only. The optional
Category and Home templates are served by the live site and Admin, not by the
standalone preview server.

If build sources exist, edit them and regenerate declared outputs. An exported
repository may contain only the rendered installable files; in that case,
preserve the exact baseline, edit those declared files directly, and increment
the immutable theme version before installation.
