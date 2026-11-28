---
'owox': minor
---

**Reports, HTTP Data and MCP keep working on Data Marts with more than 5,000 join paths**

When the relationships of a storage repeat paths, one Data Mart can reach more than 5,000 join paths. Such a Data Mart returned `TOO_MANY_JOIN_PATHS` for every request, so its reports, Looker Studio data, data preview, HTTP Data reads and MCP tool calls stopped until someone removed relationships. Now OWOX Data Marts reads only the join paths that a request uses, and these requests work again.

- HTTP Data `columns=**` works while it reads at most 10,000 joined columns from at most 10,000 join paths. Above that, it returns `TOO_MANY_WILDCARD_COLUMNS`. Name the columns instead.
- MCP: above 5,000 join paths, `get_data_mart_details_by_id` returns one level of joins. Pass `path` to open the next level. `list_data_mart_relationships` also takes `path`, and the new `search_joined_fields` finds joined fields by name.
- Plugins can read the joins one level at a time with `lazyJoinPaths=true` on `GET /api/data-marts/{id}/blendable-schema`. A plugin that does not send it keeps the current behavior.
- The column picker and the Graph view still show `TOO_MANY_JOIN_PATHS`. To use them, remove the relationships that repeat a path.

See [Too many join paths](../../docs/getting-started/setup-guide/joinable-data-marts.md#too-many-join-paths).

<!-- markdownlint-disable-file MD041 MD036 -->
