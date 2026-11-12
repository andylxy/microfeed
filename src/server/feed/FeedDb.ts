import {bodyToPlainText} from "@/shared/BodyFormat";
import {D1_MAX_BOUND_PARAMS} from "@/shared/Constants";
import {randomShortUUID} from "@/shared/StringUtils";
import {ITEM_CONTENT_TEXT_REVISION} from "@/shared/ItemSearch";
import {
  STATUSES, PREDEFINED_SUBSCRIBE_METHODS,
  SETTINGS_CATEGORIES, DEFAULT_ITEMS_PER_PAGE, MAX_ITEMS_PER_PAGE,
} from '@/shared/Constants';
import {msToRFC3339, rfc3399ToMs} from "@/shared/TimeUtils";
import {
  encodeItemCursor,
  ITEM_ORDERS,
  ITEM_SORTS,
  type ItemOrder,
  type ItemSort,
  resolveItemPagination,
  resolveItemPaginationSettings,
  type ResolvedItemPagination,
} from "@/shared/ItemPagination";
import FeedPublicJsonBuilder from "./FeedPublicJsonBuilder";
import {extractGenreFromChannelData} from "./extCategory";
import {
  publicCacheTagsForFeedUpdate,
  publicCacheTagsForImageTarget,
  type PublicCachePurger,
  purgePublicCache,
} from "@/server/cache/public-cache";
import type {FeedContent, ImageMetadataTarget} from "@/types";
import {storedThemeFromRow} from "@/shared/themes/ThemeRows";
import {DEFAULT_CHANNEL_COPYRIGHT} from "@/shared/TemplateVariables";
import {readSettingsCategory, writeSettingsCategory} from "./settings-store";

/**
 * support url query parameters:
 * Canonical pagination uses sort=created_at|updated_at|published_at,
 * order=asc|desc, and Base64URL [timestamp, item ID] cursors. Explicit legacy
 * sort=newest_first|oldest_first requests keep numeric published timestamps.
 *
 * if next_cursor and prev_cursor co-exist, we choose next_cursor and ignore prev_cursor
 *
 * Example: /json/?sort=published_at&order=desc
 */
export function getFetchItemsParams(
  request: Request,
  queryKwargs: Record<string, any> = {},
  limit: number | null = null,
  defaultSort?: ItemSort,
  defaultOrder?: ItemOrder,
) {
  return {
    defaultOrder,
    defaultSort,
    queryKwargs,
    limit,
    searchParams: new URL(request.url).searchParams,
  };
}

function getSettingJson(settingObj: any) {
  return {
    ...JSON.parse(settingObj.data),
  };
}

function getChannelJson(channelObj: any) {
  return {
    id: channelObj.id,
    status: channelObj.status,
    is_primary: channelObj.is_primary,
    ...JSON.parse(channelObj.data),
  };
}

function getItemJson(itemObj: any) {
  return {
    createdAtMs: rfc3399ToMs(itemObj.created_at),
    id: itemObj.id,
    status: itemObj.status,
    pubDateMs: rfc3399ToMs(itemObj.pub_date),
    updatedAtMs: rfc3399ToMs(itemObj.updated_at),
    ...JSON.parse(itemObj.data),
    contentText: String(itemObj.content_text ?? ""),
  };
}

/**
 * 这个查询构造器允许写进 SQL 的标识符：表名、WHERE 列名和 ORDER BY 列名。
 * 所有**值**（含游标与 LIMIT）一律用占位符绑定。非标识符出现在这些位置，说明调用方
 * 把数据传成了名字，此时直接拒绝，避免拼出不安全的语句。
 */
const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** D1 每条语句最多 100 个绑定参数；`IN (...)` 是调用方数组唯一可能越界的地方。 */
const MAX_BOUND_PARAMS = D1_MAX_BOUND_PARAMS;

/** feed 列表真正用到的 `items` 列——`getItemJson` 只读这 7 个。其余 6 列
 *  （`content_text_updated_at` / `content_text_revision` / `review_status` /
 *  `book_id` / `tcm_kind` / `tcm_parent_id`）不必拉。`content_text` 必须留，
 *  它是公开 JSON 接口约定的一部分。 */
const ITEM_FEED_COLUMNS = [
  "id",
  "status",
  "data",
  "pub_date",
  "created_at",
  "updated_at",
  "content_text",
] as const;

function assertSqlIdentifier(value: unknown, context: string): string {
  if (typeof value !== "string" || !SQL_IDENTIFIER.test(value)) {
    throw new Error(
      `FeedDb: refusing to interpolate unsafe SQL identifier (${context}): ` +
        `${JSON.stringify(value)}`,
    );
  }
  return value;
}

/** `column` 或 `column ASC|DESC`，两部分都由构造器掌握。 */
function assertOrderByColumn(value: unknown): string {
  const parts = String(value).trim().split(/\s+/);
  const column = assertSqlIdentifier(parts[0], "orderBy column");
  if (parts.length === 1) return column;
  const direction = parts[1]?.toUpperCase();
  if (parts.length === 2 && (direction === "ASC" || direction === "DESC")) {
    return `${column} ${direction}`;
  }
  throw new Error(
    `FeedDb: refusing unsafe ORDER BY: ${JSON.stringify(value)}`,
  );
}

function assertLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(
      `FeedDb: refusing non-integer LIMIT: ${JSON.stringify(value)}`,
    );
  }
  return value;
}

export default class FeedDb {
  [member: string]: any;

  constructor(
    runtimeEnv: Pick<
      Env,
      | "DEPLOYMENT_ENVIRONMENT"
      | "FEED_DB"
      | "MICROFEED_CLOUDFLARE_ACCOUNT_ID"
    >,
    request: Request,
    publicCachePurger?: PublicCachePurger,
  ) {
    this.FEED_DB = runtimeEnv.FEED_DB;
    this.publicCacheInvalidationEnabled =
      runtimeEnv.DEPLOYMENT_ENVIRONMENT !== "preview" &&
      Boolean(runtimeEnv.MICROFEED_CLOUDFLARE_ACCOUNT_ID?.trim()) &&
      publicCachePurger !== undefined;
    this.publicCachePurger = publicCachePurger;

    const urlObj = new URL(request.url);
    this.baseUrl = urlObj.origin;

    this.request = request;
  }

  /**
   * INSERT INTO users (name, age) VALUES (?1, ?2)
   * UPDATE users SET name = ?1 WHERE id = ?2
   */
  getInsertSql(
    table: any,
    keyValuePairs: any,
    ignoreConflicts: any = false,
  ) {
    let sql = `INSERT${ignoreConflicts ? " OR IGNORE" : ""} INTO ` +
      assertSqlIdentifier(table, "table");
    const colList = Object.keys(keyValuePairs).map((key) =>
      assertSqlIdentifier(key, "insert column"))
    const bindList = Object.values(keyValuePairs);
    const placeholderList = bindList.map(() => '?');
    sql = `${sql} (${colList.join(', ')}) VALUES (${placeholderList.join(', ')})`;
    return this.FEED_DB.prepare(sql).bind(...bindList)
  }

  getUpdateSql(table: any, queryKwargs: any, keyValuePairs: any) {
    let sql = `UPDATE ${assertSqlIdentifier(table, "table")} SET`;
    const setList = ['updated_at = ?'];
    const bindList = [(new Date()).toISOString()];
    Object.keys(keyValuePairs).forEach((key: any) => {
      setList.push(`${assertSqlIdentifier(key, "update column")} = ?`);
      bindList.push(keyValuePairs[key]);
    });
    sql = `${sql} ${setList.join(', ')}`;
    if (queryKwargs && Object.keys(queryKwargs).length > 0) {
      const queryKeys: any[] = [];
      Object.keys(queryKwargs).forEach((queryKey: any) => {
        queryKeys.push(`${assertSqlIdentifier(queryKey, "update filter")}=?`);
        bindList.push(queryKwargs[queryKey]);
      })
      sql = `${sql} WHERE ${queryKeys.join(' AND ')}`;
    }
    return this.FEED_DB.prepare(sql).bind(...bindList)
  }

  getUpsertSql(
    table: any,
    primaryKey: any,
    queryKwargs: any,
    keyValuePairs: any,
    timestamp = (new Date()).toISOString(),
  ) {
    let updateSql = 'UPDATE SET';
    const setList = ['updated_at = ?'];
    const updateBindList = [timestamp];
    Object.keys(keyValuePairs).forEach((key: any) => {
      setList.push(`${assertSqlIdentifier(key, "upsert column")} = ?`);
      updateBindList.push(keyValuePairs[key]);
    });
    updateSql = `${updateSql} ${setList.join(', ')}`;

    let insertSql = `INSERT INTO ${assertSqlIdentifier(table, "table")}`;
    const insertKeyValuePairs = {
      created_at: timestamp,
      updated_at: timestamp,
      ...queryKwargs,
      ...keyValuePairs,
    };
    const colList = Object.keys(insertKeyValuePairs).map((key) =>
      assertSqlIdentifier(key, "upsert column"))
    const insertBindList = Object.values(insertKeyValuePairs);
    const placeholderList = insertBindList.map(() => '?');
    insertSql = `${insertSql} (${colList.join(', ')}) VALUES (${placeholderList.join(', ')})`;

    const sql = `${insertSql} ON CONFLICT(${assertSqlIdentifier(primaryKey, "conflict key")}) DO ${updateSql}`;
    return this.FEED_DB.prepare(sql).bind(...insertBindList, ...updateBindList);
  }

  /**
   * 出厂默认频道数据（主频道缺失时的内存占位）。
   *
   * 与 initDb() 共用同一份定义，避免两处漂移。
   * 只在内存中返回、不写库，因此不会触碰 `channels.is_primary` 的
   * UNIQUE 约束，也不会产生任何 INSERT 副作用。
   */
  _defaultChannel() {
    return {
      image: '/assets/default/channel-image.png',
      link: this.baseUrl,
      language: 'en-us',
      categories: [],
      'itunes:explicit': false,
      'itunes:type': 'episodic',
      'itunes:complete': false,
      'itunes:block': false,
      'copyright': DEFAULT_CHANNEL_COPYRIGHT,
    };
  }

  async initDb() {
    const settings = {
      [SETTINGS_CATEGORIES.SUBSCRIBE_METHODS]: {
        methods: [
          {...PREDEFINED_SUBSCRIBE_METHODS.rss, id: randomShortUUID(), editable: false, enabled: true},
          {...PREDEFINED_SUBSCRIBE_METHODS.json, id: randomShortUUID(), editable: false, enabled: true},
        ],
      },
      [SETTINGS_CATEGORIES.WEB_GLOBAL_SETTINGS]: {
        publicBucketUrl: '/media/',
        favicon: {
          'url': '/assets/default/favicon.png',
          'contentType': 'image/png',
        },
        'itemsOrder': ITEM_ORDERS.DESC,
        'itemsSort': ITEM_SORTS.PUBLISHED_AT,
        'itemsPerPage': DEFAULT_ITEMS_PER_PAGE,
      },
      [SETTINGS_CATEGORIES.ACCESS]: {
        currentPolicy: 'public',
      },
      [SETTINGS_CATEGORIES.ANALYTICS]: {},
      [SETTINGS_CATEGORIES.CUSTOM_CODE]: {},
    };
    const channel = this._defaultChannel();

    const batchStatements = [
      this.getInsertSql('channels', {
        'id': randomShortUUID(),
        'status': STATUSES.PUBLISHED,
        'is_primary': 1,
        'data': JSON.stringify(channel),
      }, true),
    ];

    Object.keys(settings).forEach((s: any) => {
      batchStatements.push(this.getInsertSql('settings', {
        'category': s,
        'data': JSON.stringify(settings[s]),
      }, true));
    })

    await this.FEED_DB.batch(batchStatements);

    return {
      channel,
      items: [],
      settings,
    };
  }

  /**
   *  An array like this:
   *    [
   *      {
   *        'table': 'channels',  // (required)
   *        'queryKwargs': {
   *          'status': STATUSES.PUBLISHED,
   *          'channel_type': PRIMARY,
   *        },  // (optional)
   *        'limit': 1   // (optional)
   *      }
   *      {
   *        'table': 'settings',
   *        'queryKwargs': {
   *          ...
   *        }
   *      }
   *   ]
   */
  async _getContent(
    things: any,
    pagination?: ResolvedItemPagination,
  ) {
    const batchStatements: any[] = [];
    things.forEach((thing: any) => {
      // `thing.columns` 让调用方只取用得上的列；不设则保持 `SELECT *`。
      const from = assertSqlIdentifier(thing.table, "table");
      let sql = thing.sql ?? (Array.isArray(thing.columns) && thing.columns.length > 0
        ? `SELECT ${thing.columns
            .map((column: unknown) => assertSqlIdentifier(column, "column"))
            .join(", ")} FROM ${from}`
        : `SELECT * FROM ${from}`);
      const whereList: any[] = [];
      const bindList: any[] = [];
      if (thing.queryKwargs) {
        Object.keys(thing.queryKwargs).forEach((kwargKey: any) => {
          const kwargKeyComponents = kwargKey.split('__');
          const key = assertSqlIdentifier(kwargKeyComponents[0], "query column");
          let op = '==';
          if (kwargKeyComponents.length > 0 &&
            ['!=', '>', '<', '>=', '<=', '==', 'in'].includes(kwargKeyComponents[1])) {
            op = kwargKeyComponents[1];
          }
          if (op === 'in') {
            // C8: values are bound as placeholders, never interpolated — this
            // is a query-builder, so the value list is caller-supplied data.
            // An empty list short-circuits to a constant false condition
            // (SQLite has no valid `IN ()` syntax).
            const inValues = Array.isArray(thing.queryKwargs[kwargKey])
              ? thing.queryKwargs[kwargKey]
              : [];
            if (inValues.length === 0) {
              whereList.push('1 == 0');
            } else if (inValues.length > MAX_BOUND_PARAMS) {
              // 每个值一个占位符：超过 100 会越过 D1 的绑定参数上限，整条语句都会失败。
              throw new Error(
                `FeedDb: ${inValues.length} values for \`${key} IN (...)\` ` +
                  `exceeds the ${MAX_BOUND_PARAMS}-parameter limit`,
              );
            } else {
              bindList.push(...inValues);
              whereList.push(`${key} ${op} (${inValues.map(() => '?').join(',')})`);
            }
          } else {
            bindList.push(thing.queryKwargs[kwargKey]);
            whereList.push(`${key} ${op} ?`);
          }
        })
      }
      if (whereList.length > 0) {
        sql = `${sql} WHERE ${whereList.join(' AND ')}`;
      }
      if (thing.cursor) {
        const cursorColumn = assertSqlIdentifier(thing.cursor.column, "cursor column");
        const cursorClause = `(${cursorColumn} ${thing.cursor.timestampOp} ? OR (` +
          `${cursorColumn} == ? AND id ${thing.cursor.idOp} ?))`;
        sql = `${sql}${whereList.length > 0 ? " AND" : " WHERE"} ${cursorClause}`;
        bindList.push(
          thing.cursor.timestamp,
          thing.cursor.timestamp,
          thing.cursor.id,
        );
      }
      if (thing.orderBy && thing.orderBy.length > 0) {
        sql = `${sql} ORDER BY ${thing.orderBy.map(assertOrderByColumn).join(',')}`
      }
      if (thing.limit) {
        sql = `${sql} LIMIT ${assertLimit(thing.limit)}`;
      }
      batchStatements.push(
        this.FEED_DB.prepare(sql).bind(...bindList)
      );
    });
    const responses: any[] = await this.FEED_DB.batch(batchStatements);
    const contentJson = {};
    for (let i = 0; i < things.length; i++) {
      const response = responses[i];
      const thing = things[i];
      if (thing.table === 'settings') {
        (contentJson as any).settings = {};
        response.results.forEach((result: any) => {
          (contentJson as any)['settings'][result.category] = getSettingJson(result);
        });
      } else if (thing.table === 'channels') {
        (contentJson as any).channel = {};
        response.results.forEach((result: any) => {
          if (result.is_primary) {
            (contentJson as any)['channel'] = getChannelJson(result);
          }
        });
      } else if (thing.table === 'items') {
        const hasLookahead = thing.pageLimit !== undefined &&
          response.results.length > thing.pageLimit;
        const pageResults = hasLookahead
          ? response.results.slice(0, thing.pageLimit)
          : response.results;
        (contentJson as any)['items'] = pageResults.map((result: any) => getItemJson(result));
        if (pagination?.prevCursor !== undefined) {
          (contentJson as any)['items'].reverse();
        }

        const hasItems = (contentJson as any)['items'].length > 0;
        const requestedNextPage = pagination?.nextCursor !== undefined;
        const requestedPreviousPage = pagination?.prevCursor !== undefined;
        const hasNextPage = hasItems && (
          requestedPreviousPage ||
          (!requestedPreviousPage && hasLookahead)
        );
        const hasPreviousPage = hasItems && (
          requestedNextPage ||
          (requestedPreviousPage && hasLookahead)
        );
        const firstItem = (contentJson as any)['items'][0];
        const lastItem = (contentJson as any)['items'].at(-1);
        const cursorForItem = (item: any) => pagination?.mode === "legacy"
          ? item?.pubDateMs
          : encodeItemCursor(
            item?.[pagination?.timestampKey ?? "pubDateMs"],
            item?.id,
          );
        if (hasNextPage) {
          (contentJson as any)['items_next_cursor'] = cursorForItem(lastItem);
        }
        if (hasPreviousPage) {
          (contentJson as any)['items_prev_cursor'] = cursorForItem(firstItem);
        }
        if (pagination?.mode === "legacy") {
          (contentJson as any)['items_sort_order'] = pagination.legacySort;
        } else if (pagination) {
          (contentJson as any)['items_sort'] = pagination.sort;
          (contentJson as any)['items_order'] = pagination.order;
        }
      } else if (thing.table === 'activeTheme' && response.results[0]) {
        const row = response.results[0] as Record<string, unknown>;
        (contentJson as any).themeMigrationCompleted = Boolean(
          row.legacy_migrated_at && row.appearance_preserved_at,
        );
        if (row.requested_active_theme_id && !row.id) {
          console.error(JSON.stringify({
            message: "Active theme is missing or deleted; falling back",
            themeId: row.requested_active_theme_id ?? null,
          }));
        } else if (row.id) {
          try {
            (contentJson as any).activeTheme = storedThemeFromRow(row);
          } catch (error) {
            console.error(JSON.stringify({
              error: error instanceof Error ? error.message : String(error),
              message: "Active theme row is invalid; falling back",
              themeId: row.requested_active_theme_id ?? row.id,
            }));
          }
        }
      }
    }
    return contentJson;
  }

  async getContent(
    fetchItems: any = null,
    includeActiveTheme = false,
  ): Promise<any> {
    const things: any[] = [
      {
        table: 'channels',
        queryKwargs: {
          status: STATUSES.PUBLISHED,
          is_primary: 1,
        },
      },
      {
        table: 'settings',
      },
    ];
    if (includeActiveTheme) {
      things.push({
        sql: `SELECT themes.*,
            theme_state.active_theme_id AS requested_active_theme_id,
            theme_state.legacy_migrated_at,
            theme_state.appearance_preserved_at
          FROM theme_state
          LEFT JOIN themes ON themes.id = theme_state.active_theme_id
            AND themes.deleted_at IS NULL
          WHERE theme_state.id = 'current'
          LIMIT 1`,
        table: 'activeTheme',
      });
    }

    let contentJson = await this._getContent(things);
    const storedSettings = (contentJson as any).settings;
    const storedChannel = (contentJson as any).channel;
    const hasChannel = !!storedChannel && Object.keys(storedChannel).length > 0;
    // `settings` 非空不再等于「出厂初始化已跑过」：0172/0174/0178 起，迁移会直接
    // 往里播 book_groups、book_info_statuses、ming_ci_groups 等业务分类，全新实例
    // 走完迁移就已经有行。判据收窄到出厂默认分类 `webGlobalSettings`——它只由
    // initDb() 写入，缺它就说明 publicBucketUrl / favicon / itemsPerPage 从未落库。
    const initialized = !!storedSettings &&
      Object.prototype.hasOwnProperty.call(
        storedSettings,
        SETTINGS_CATEGORIES.WEB_GLOBAL_SETTINGS,
      );

    if (!initialized) {
      // 首次安装：settings 与 channel 同时为空，走完整出厂初始化。
      // initDb() 用 INSERT OR IGNORE，即便此时库中已有部分数据也不会覆盖。
      const defaults = await this.initDb();
      // initDb() 只返回出厂默认值。迁移已播的业务分类与库里真实的主频道要保留，
      // 否则调用方拿到的是「只剩默认项」的 settings、以及出厂占位频道。
      contentJson = {
        ...defaults,
        // `_getContent` 已经读出的 activeTheme / themeMigrationCompleted 也要留住：
        // 调用方（`server/feed/feed.ts`）靠后者判断是否还欠一次主题迁移，丢掉会重跑。
        ...contentJson,
        settings: {...defaults.settings, ...storedSettings},
        channel: hasChannel ? storedChannel : defaults.channel,
      };
    } else if (!hasChannel) {
      // 主频道被隐藏（unpublished）或未发布——这是有意行为，不应连带丢弃
      // 已持久化的站点设置，否则后台保存的 siteTitle 等会凭空消失，
      // 公开页回落到 channel.title || 'untitled'。
      // 这里只补一个内存默认频道占位，保留库里真实的 settings。
      (contentJson as any).channel = this._defaultChannel();
    }

    let itemJson = {};
    if (fetchItems) {
      const webGlobalSettings = (contentJson as any).settings.webGlobalSettings || {};

      const savedPagination = resolveItemPaginationSettings(webGlobalSettings);
      const pagination = resolveItemPagination(
        fetchItems.searchParams ?? new URLSearchParams(),
        {
          order: fetchItems.defaultOrder ?? savedPagination.itemsOrder,
          sort: fetchItems.defaultSort ?? savedPagination.itemsSort,
        },
      );
      const queryKwargs = {...(fetchItems.queryKwargs || {})};
      const requestedCursor = pagination.nextCursor ?? pagination.prevCursor;
      const previousPage = pagination.prevCursor !== undefined;
      const displayDescending = pagination.order === ITEM_ORDERS.DESC;
      const queryDescending = previousPage
        ? !displayDescending
        : displayDescending;
      const queryDirection = queryDescending ? "desc" : "asc";
      const cursorDirection = previousPage
        ? displayDescending ? ">" : "<"
        : displayDescending ? "<" : ">";
      const orderBy = pagination.mode === "legacy"
        ? [
            `${pagination.column} ${queryDirection}`,
            `id ${previousPage ? "desc" : "asc"}`,
          ]
        : [
            `${pagination.column} ${queryDirection}`,
            `id ${queryDirection}`,
          ];
      let cursor;
      if (requestedCursor !== undefined) {
        try {
          if (pagination.mode === "legacy" && typeof requestedCursor === "number") {
            queryKwargs[`${pagination.column}__${cursorDirection}`] =
              msToRFC3339(requestedCursor);
          } else if (typeof requestedCursor === "object") {
            cursor = {
              column: pagination.column,
              id: requestedCursor.id,
              idOp: cursorDirection,
              timestamp: msToRFC3339(requestedCursor.timestamp),
              timestampOp: cursorDirection,
            };
          }
        } catch (error) {
          console.log(error);
        }
      }
      const fetchItemsParams = {
        cursor,
        limit: fetchItems.limit || webGlobalSettings.itemsPerPage || DEFAULT_ITEMS_PER_PAGE,
        orderBy,
        queryKwargs,
      };

      if (fetchItemsParams.limit < 0) {
        fetchItemsParams.limit = undefined;
      } else if (fetchItemsParams.limit > MAX_ITEMS_PER_PAGE) {
        fetchItemsParams.limit = MAX_ITEMS_PER_PAGE;
      }
      const pageLimit = fetchItemsParams.limit;
      const queryLimit = pageLimit === undefined ? undefined : pageLimit + 1;
      itemJson = await this._getContent(
        [{
          table: 'items',
          columns: ITEM_FEED_COLUMNS,
          ...fetchItemsParams,
          limit: queryLimit,
          pageLimit,
        }],
        pagination,
      );
    }

    return {...contentJson, ...itemJson};
  }

  async getItemById(
    id: string,
    statuses: number[] = [
      STATUSES.PUBLISHED,
      STATUSES.UNLISTED,
      STATUSES.UNPUBLISHED,
    ],
  ): Promise<Record<string, any> | null> {
    const placeholders = statuses.map(() => "?").join(", ");
    const row = await this.FEED_DB.prepare(
      `SELECT * FROM items WHERE id = ? AND status IN (${placeholders}) LIMIT 1`,
    ).bind(id, ...statuses).first();
    return row ? getItemJson(row) : null;
  }

  /**
   * One settings category, read straight from the `settings` table. `getContent`
   * assembles the whole feed for a read this small; callers that only need a
   * single flag (like the content-review switch) take this cheaper path.
   *
   * SQL lives in `settings-store.ts` so callers without a `FeedDb` instance
   * (the cache-control module, which must not pull in media/theme code) can
   * read one row without duplicating the statement.
   */
  async getSettingsCategory<T>(category: string): Promise<T | null> {
    return readSettingsCategory<T>(this.FEED_DB, category);
  }

  /**
   * Upsert one settings category row, the write counterpart of
   * {@link getSettingsCategory}. `data` is the JSON text to store. The
   * `updated_at` column is refreshed on conflict, but it is observational
   * only: SQLite DEFAULT fires on INSERT alone, so callers that need an
   * auditable timestamp carry it inside `data` itself.
   */
  async setSettingsCategory(category: string, data: string): Promise<void> {
    await writeSettingsCategory(this.FEED_DB, category, data);
  }

  /**
   * 确认主频道行并返回它的 id：库里有 is_primary=1 的行就直接取；
   * 没有就按出厂默认数据建一行（is_primary=1、status=已发布）再取。
   * is_primary 带 UNIQUE 约束，INSERT OR IGNORE 包容并发首存，建后重新查
   * 一次拿到实际写入的那一行；两条语句放进同一个 batch，只付一次往返。
   */
  async ensurePrimaryChannelId(): Promise<string> {
    const [, selected] = await this.FEED_DB.batch([
      this.getInsertSql('channels', {
        'id': randomShortUUID(),
        'status': STATUSES.PUBLISHED,
        'is_primary': 1,
        'data': JSON.stringify(this._defaultChannel()),
      }, true),
      this.FEED_DB.prepare(
        "SELECT id FROM channels WHERE is_primary = 1 LIMIT 1",
      ),
    ]);
    const row = (selected.results[0] ?? null) as {id?: string} | null;
    if (row?.id == null) {
      throw new Error('Primary channel row is still missing after INSERT OR IGNORE');
    }
    return row.id;
  }

  _putChannelToContentStatement(channel: any) {
    const {id, status, is_primary, ...data} = channel;
    const keyValuePairs: any = {
      data: JSON.stringify(data),
    };
    // 载荷里没有的列不进 SET 子句：D1 绑定 undefined 会直接抛出类型错误，
    // 而「这一列不出现在 SET 里」表达的正是「不改这一列」。
    if (status !== undefined) {
      keyValuePairs.status = status;
    }
    if (is_primary !== undefined) {
      keyValuePairs['is_primary'] = is_primary;
    }
    // Denormalized mirror: keep channels.genre in sync with the primary
    // category id stored in data._microfeed.genre (the SSOT). Only novel
    // channels carry _microfeed, so non-novel channels leave genre untouched.
    if (data && data._microfeed !== undefined) {
      keyValuePairs.genre = extractGenreFromChannelData(data);
    }
    return this.getUpdateSql(
      'channels',
      {
        id,
      },
      keyValuePairs,
    );
  }

  _updateOrAddSettingStatement(settings: any, category: any) {
    return this.getUpsertSql(
        'settings',
        'category',
        {category},
        {
          data: JSON.stringify(settings[category]),
        });
  }

  async _updateOrAddSetting(settings: any, category: any) {
    return this._updateOrAddSettingStatement(settings, category).run();
  }

  _putSettingsToContentStatements(settings: any) {
    return Object.keys(settings).map((category) =>
      this._updateOrAddSettingStatement(settings, category)
    );
  }

  _putItemToContentStatement(item: any) {
    const {
      contentText: _contentText,
      createdAtMs: _createdAtMs,
      id,
      pubDateMs,
      status,
      updatedAtMs: _updatedAtMs,
      ...data
    } = item;
    const timestamp = (new Date()).toISOString();
    // Search index: Markdown has to be rendered first, or the index fills up
    // with `#` and `**` instead of the words people search for.
    const contentText = bodyToPlainText(
      data.description,
      data.content_format,
    );
    item.contentText = contentText;
    // Mirror the novel-cms review state into a real column so the review queue
    // can select on it without parsing every item's JSON. The JSON stays the
    // source of truth; this is a derived index. Items outside novel-cms leave
    // it null.
    const microfeed = (data as {_microfeed?: Record<string, unknown>})._microfeed;
    const reviewStatus = typeof microfeed?.reviewStatus === "string"
      ? microfeed.reviewStatus
      : null;
    // Same treatment for "which book does this chapter belong to". A condition
    // on a JSON path cannot use an index, so a book's chapters were necessarily
    // a full scan. `data._microfeed.bookId` stays the source of truth (ADR-0006).
    const bookId = typeof microfeed?.bookId === "string"
      ? microfeed.bookId
      : null;
    const keyValuePairs = {
      'content_text': contentText,
      'content_text_revision': ITEM_CONTENT_TEXT_REVISION,
      'content_text_updated_at': timestamp,
      'review_status': reviewStatus,
      'book_id': bookId,
      status,
      'pub_date': msToRFC3339(pubDateMs),
      data: JSON.stringify(data),
    };
    return this.getUpsertSql(
      'items', 'id', {id}, {...keyValuePairs}, timestamp);
  }

  async _purgePublicCacheTags(tags: string[]) {
    if (!this.publicCacheInvalidationEnabled) return;
    // 无 purger（本地 dev / 无 ACCOUNT_ID / 非生产实例）时静默跳过会让
    // 24h 边缘缓存失去失效通道——首次跳过打一次警告（ADR-0049 D12），
    // 避免「以为清了其实没清」的排障陷阱。
    if (!this.publicCachePurger) {
      if (!FeedDb.warnedPurgerMissing) {
        FeedDb.warnedPurgerMissing = true;
        console.warn(
          "FeedDb: public cache purge skipped — no purger configured " +
            "(local dev or account-less instance). Edge-cached public pages " +
            "may stay stale up to their TTL.",
        );
      }
      return;
    }
    await purgePublicCache(tags, this.publicCachePurger);
  }

  private static warnedPurgerMissing = false;

  async purgePublicCacheTags(tags: string[]) {
    await this._purgePublicCacheTags(tags);
  }

  async putContent(
    feed: FeedContent,
    commit?: (statements: D1PreparedStatement[]) => Promise<void>,
  ) {
    const {channel, settings, item} = feed;
    const cacheTags = publicCacheTagsForFeedUpdate(feed);
    const statements: D1PreparedStatement[] = [];
    try {
      if (channel) {
        // 主频道载荷可能不带 id：库里有 is_primary=1 的行时 getContent 返回
        // 行数据（带 id），没有时返回 _defaultChannel() 内存占位（不带
        // id）。与 upsertItem 对 item 缺 id 时自动生成 id 的约定同思路：
        // 先把行确认出来再更新，避免 UPDATE ... WHERE id = ? 绑定 undefined。
        if (!channel.id) {
          channel.id = await this.ensurePrimaryChannelId();
        }
        statements.push(this._putChannelToContentStatement(channel));
      }

      if (settings) {
        statements.push(...this._putSettingsToContentStatements(settings));
      }

      if (item) {
        statements.push(this._putItemToContentStatement(item));
      }
      if (statements.length > 0) {
        if (commit) await commit(statements);
        else await this.FEED_DB.batch(statements);
      }
    } catch (error) {
      await this._purgePublicCacheTags(cacheTags);
      throw error;
    }
    await this._purgePublicCacheTags(cacheTags);
  }

  async removeImageMetadata(
    target: ImageMetadataTarget,
  ): Promise<string | null> {
    const timestamp = new Date().toISOString();
    let select;
    let update;
    if (target.type === "channel") {
      if (target.id) {
        select = this.FEED_DB.prepare(
          "SELECT json_extract(data, '$.image') AS image_url " +
            "FROM channels WHERE id = ? LIMIT 1",
        ).bind(target.id);
        update = this.FEED_DB.prepare(
          "UPDATE channels SET updated_at = ?, " +
            "data = json_remove(data, '$.image') WHERE id = ?",
        ).bind(timestamp, target.id);
      } else {
        select = this.FEED_DB.prepare(
          "SELECT json_extract(data, '$.image') AS image_url " +
            "FROM channels WHERE is_primary = 1 LIMIT 1",
        );
        update = this.FEED_DB.prepare(
          "UPDATE channels SET updated_at = ?, " +
            "data = json_remove(data, '$.image') WHERE is_primary = 1",
        ).bind(timestamp);
      }
    } else if (target.type === "item") {
      select = this.FEED_DB.prepare(
        "SELECT json_extract(data, '$.image') AS image_url " +
          "FROM items WHERE id = ? LIMIT 1",
      ).bind(target.id);
      update = this.FEED_DB.prepare(
        "UPDATE items SET updated_at = ?, " +
          "content_text_updated_at = ?, " +
          "data = json_remove(data, '$.image') WHERE id = ?",
      ).bind(timestamp, timestamp, target.id);
    } else {
      const category = SETTINGS_CATEGORIES.WEB_GLOBAL_SETTINGS;
      select = this.FEED_DB.prepare(
        "SELECT json_extract(data, '$.favicon.url') AS image_url " +
          "FROM settings WHERE category = ? LIMIT 1",
      ).bind(category);
      update = this.FEED_DB.prepare(
        "UPDATE settings SET updated_at = ?, " +
          "data = json_remove(data, '$.favicon') WHERE category = ?",
      ).bind(timestamp, category);
    }

    const [selected] = await this.FEED_DB.batch([select, update]);
    await this._purgePublicCacheTags(
      publicCacheTagsForImageTarget(target),
    );
    const imageUrl = selected.results[0]?.image_url;
    return typeof imageUrl === "string" ? imageUrl : null;
  }

  async getPublicJsonData(
    content: any = null,
    forOneItem: any = false,
  ): Promise<any> {
    if (!content) {
      content = await this.getContent();
    }
    const builder = new FeedPublicJsonBuilder(content, this.baseUrl, this.request, forOneItem);
    return builder.getJsonData();
  }

}
