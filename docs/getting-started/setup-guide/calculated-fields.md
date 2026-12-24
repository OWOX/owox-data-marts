# Calculated Fields: Metrics and Dimensions

A **calculated field** is a formula you add to a Data Mart's output schema — plain SQL in that Data Mart's own warehouse dialect, over that Data Mart's fields — which the warehouse itself evaluates as part of every query the field is selected in. Because it is computed inside the query rather than stored as a column, a ratio such as click-through rate is recomputed correctly at whatever grain the request asks for: a report broken down by day returns the true ratio of that day's sums, never an average of per-row ratios.

Calculated fields are how you create **calculated metrics** and **calculated dimensions** in OWOX Data Marts. If another tool calls them custom metrics, custom dimensions, custom calculations or formula fields, this is the feature you are looking for.

> 💡 A formula is either **all aggregate** or **all row-level** — never a mix. `SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0)` is a metric; `CONCAT(session_id, user_id)` is a dimension; `SUM(clicks) + impressions` is refused, because a row-level column has no defined value beside an aggregation. You do not choose which kind you are writing — OWOX reads it from the formula. The formula is checked when you **save the schema**, not when a report runs — and the resulting query is test-run against your warehouse once per save — so a broken formula is caught before anyone builds a report on it.

## Calculated Metrics and Calculated Dimensions

There is one feature — the calculated field — and one button, **Add Calculated Field**. Whether the field you add is a calculated metric or a calculated dimension follows from its formula, and nothing else:

|                                     | Calculated metric                           | Calculated dimension                                                                                                  |
| ----------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The formula                         | contains at least one aggregation           | contains no aggregation at all                                                                                        |
| Example                             | `SUM(revenue) * 1.0 / NULLIF(SUM(cost), 0)` | `CONCAT(session_id, user_id)`                                                                                         |
| Named in the formula editor         | aggregated formula                          | row-level formula                                                                                                     |
| `calculated.level` in the API       | `metric`                                    | `column`                                                                                                              |
| In a report                         | already aggregated; never grouped by        | grouped by, exactly like an ordinary column — unless the report aggregates it, and then it is a metric of that report |
| In a report's Totals                | recomputed over the whole filtered dataset  | not included                                                                                                          |
| Can read a joined Data Mart's field | yes, inside an aggregation                  | no                                                                                                                    |

A formula that mixes the two, such as `SUM(clicks) + impressions`, is refused on save.

"Dimension" is what a row-level formula is by default, not a limit on it. A row-level formula that returns a number, such as `revenue - cost`, has no aggregation of its own, so a report groups by it — until you apply an aggregation such as **Sum** to it in that report, and then it is a metric there. See [Aggregating a dimension](#aggregating-a-dimension). In some reports OWOX applies that aggregation for you — see [When a Calculated Formula Is Lifted](./report-aggregations.md#when-a-calculated-formula-is-lifted).

The rest of this page says **metric** for a calculated metric and **dimension** for a calculated dimension.

## When to Use a Calculated Field

Add a calculated field when a number or a grouping key has to be computed from other fields, and every report should compute it the same way:

- **A ratio or a rate** — click-through rate, cost per click, conversion rate, ROAS, average order value. A ratio stored as a column is summed or averaged by a report, and neither is the ratio of the group. A calculated metric is recomputed from its sums for every group the report asks for.
- **A derived grouping key** — a combined key such as `CONCAT(session_id, user_id)`, a channel group built with `CASE`, or the year taken from a date.
- **One definition for every consumer** — the formula lives in the Data Mart, so a Google Sheets report, a Looker Studio report, an AI assistant and an API client all read the same definition instead of rebuilding it.
- **No change to the data behind the Data Mart** — you add the field in the output schema, and the Data Mart's SQL or table stays as it is.

Something else fits better in these cases:

| You need                                                                                   | Use instead                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A plain sum, average, minimum, maximum or count of one column                              | A report aggregation on that column, with no formula — see [Report Aggregations and Totals](./report-aggregations.md).                        |
| Grouping by day, week, month, quarter or year                                              | A date bucket on the date column — see [Date Bucketing](./report-aggregations.md#date-bucketing).                                             |
| A window function, a subquery, or a row-level expression over a joined Data Mart's columns | The Data Mart's own SQL. A formula refuses these — see [What Actually Blocks a Save](#what-actually-blocks-a-save).                           |
| The value in Data Preview, or in a SQL Data Mart that references this one                  | A column in the Data Mart's own SQL or table. Calculated fields are not available there — see [Limitations](#limitations-and-considerations). |

## What You Can Do

- Define a field as a formula over the Data Mart's own fields, written in the storage's own SQL dialect.
- Write it as a **metric** (`SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0)`) or as a **dimension** (`CONCAT(session_id, user_id)`) — the formula decides which, and there is nothing to pick.
- Reference **another calculated field of the same Data Mart** — `roas = revenue / NULLIF(cost, 0)`, where `revenue` and `cost` are calculated fields of their own. The reference is resolved when the query is built, so editing `cost` changes every formula that reads it.
- Reference a **joined Data Mart's field** in the same formula (`orders.amount`), computed at the report's grain so a one-to-many join does not inflate the number — except a plain `COUNT`, which counts this Data Mart's matched rows (see [Calculated Fields Across a Join](./joinable-data-marts.md#calculated-fields-across-a-join)). Only an aggregated formula may do this. A joined Data Mart's own calculated field can be read too. A row-level one reads like a joined column, inside an aggregation. An aggregated one can also stand outside an aggregation. See [Calculated Fields of a Joined Data Mart](#calculated-fields-of-a-joined-data-mart).
- Use your dialect's aggregate functions together with scalar functions, `CASE` expressions and arithmetic.
- Get **autocomplete** for the Data Mart's fields (its own, its calculated ones, and joined), the dialect's aggregate functions, a curated list of its scalar functions, and a ready-made guarded-division snippet.
- See problems **while you type**, underlined on the token at fault and spelled out beneath the editor.
- **Select** a calculated field as a report column and **sort** by it — on any report, whether or not it joins another Data Mart. A metric also appears in a report's **Totals**, recomputed over the whole filtered dataset; a dimension groups the report instead.
- **Filter** by it, selected or not — a dimension row by row, a metric by each group's recomputed value. Filtering by a metric makes the report a grouped one, so the report has to say which columns it returns: on a report that picks no columns at all and groups by nothing, the filter is refused with a message telling you to choose them. The comparison is made on the type you declared, so declare the type your formula actually returns: on two storages a wrong declaration filters wrongly rather than raising an error.
- Apply a report **aggregation** to a dimension — `Count Unique` over `CONCAT(session_id, user_id)`, say. The field then stops being a grouping key and becomes a metric of that report, exactly as an aggregation on an ordinary column does.
- **Bucket a calculated date** — a row-level field declared `DATE` or `TIMESTAMP` can be grouped by day, week, month, quarter or year, and the report's metrics are computed at that bucket's grain.

Every supported storage has its own formula dialect: **BigQuery, Athena, Snowflake, Redshift, Databricks, and DuckDB**. An [OWOX Storage](../../storages/supported-storages/owox-storage.md) uses GoogleSQL.

## How It Works

You type plain warehouse SQL, and you name a field by writing its name — there is no special reference syntax to learn, and another calculated field of the same Data Mart is named exactly like a column. Every name that matches a field you may reference is recognised and drawn as a pill; everything else — functions, operators, literals — is passed through to the warehouse exactly as written. OWOX does not rewrite your expression: it splices it into the query's `SELECT` list and lets the warehouse do the rest.

### Metric or dimension — read from the formula

Whether the field is a **metric** or a **dimension** follows from what you wrote, and nothing else. The table in [Calculated Metrics and Calculated Dimensions](#calculated-metrics-and-calculated-dimensions) lists the difference; this section explains the behaviour behind it.

A reference to another calculated field counts for this reading, and counts as whatever **it** is: `revenue / NULLIF(cost, 0)` holds no aggregation of its own and is still a metric, because `revenue` and `cost` are. See [Referencing Another Calculated Field](#referencing-another-calculated-field).

A **metric** is already an aggregate, and that decides most of its behaviour: it never becomes a `GROUP BY` key, no report aggregation can be applied on top of it, and it appears in Totals as itself.

A **dimension** behaves as an ordinary column — in every sense, including that a report may aggregate it. Left alone it is a grouping key, and the key is the **whole expression**, so a report grouped by it returns one row per distinct value of the field, not one row per combination of the columns the formula happens to mention. If the report does not group, it is simply a projected expression.

Apply a report **aggregation** to it and the same thing happens as to any ordinary column: the field leaves the grouping keys and becomes a metric of that query, computed over each group the report's remaining dimensions define. That is the report's decision and not a property of the field — the schema still holds a dimension, another report may still group by it, and nothing about the formula changed.

Either way a dimension is **not** a Total: a total of a dimension would mean nothing, and an aggregation the report applied belongs to that report rather than to the field, so it is left out of the Totals block rather than given a number nobody asked for.

Both levels share what follows from having no warehouse column behind them: neither is ever part of a primary key — that cell stays empty on the row — and neither is ever "disconnected". The row is marked green while its formula resolves and red once a field it references is gone — its own reference or one further down a chain of calculated fields, since a formula is only as usable as everything it reads.

One cell differs between them. An **aggregate-level** field carries no allowed-aggregations set: it is already an aggregate, there is nothing left to apply on top of it, and the cell stays empty. A **row-level** one governs its own set exactly like a warehouse column — filled from its **declared type** by default (a `STRING` gets `Count`, `Count Unique`, `Combined` and `Sample`; a numeric gets `Sum`, `Average`, `Min` and `Max`), narrowed by unticking entries, and cleared entirely if you want the field never aggregated.

When the report also pulls fields from a **joined** Data Mart, each aggregate call in the formula is computed against the Data Mart it reads — the field's own, or the joined one — and the field itself is computed **at the last join, after de-duplication**, at the report's grain. That is a metric's behaviour. A dimension works on such a report too, and in the same way it does on a plain one: it becomes one of the report's grouping keys, and every joined metric beside it is computed at that grain rather than at a coarser one. On a joined report that aggregates nothing, it is simply projected per row. Aggregate it, and it leaves that grain along with the grouping keys — the joined metrics beside it are then computed at the grain the report's remaining dimensions define, and the aggregation runs over the whole group.

## Prerequisites

- A Data Mart whose output schema is actualized, so its field names and types are known.
- Permission to edit that Data Mart.
- Its storage configured. Without a configured storage the schema still saves, but the warehouse test run is skipped and you are told so.
- To reference a joined Data Mart's field: a [relationship](./joinable-data-marts.md) already defined to that Data Mart, and access to it.

## Add a Calculated Field

1. Open the Data Mart's **Data Setup** tab and find **Output Schema**.
2. Press **Add Calculated Field**. A row is appended straight away, marked with the calculated-field icon in the status column.
3. Fill in three things on that row:

   | Column      | What to put there                                                                                                                                                                                         |
   | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | **Name**    | The output column name reports and API consumers will select.                                                                                                                                             |
   | **Type**    | The field's output type, from the types your storage accepts. You choose it. On BigQuery, a save can replace it with the formula's type. For details, see [Limitations](#limitations-and-considerations). |
   | **Formula** | Click the cell to open the formula editor, write the formula, and press **Apply**.                                                                                                                        |

4. Press **Save**. The save is what validates every formula.
5. Open a report on this Data Mart and select the new field as a column — see [Using the Field in a Report](#using-the-field-in-a-report).

![Output Schema of a Data Mart with ten warehouse fields and a calculated field named ctr at the bottom: type FLOAT, formula SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0), marked with the calculated-field icon. The Add Calculated Field button is under the table, next to Add Field.](https://cdn.owox.com/e3d8b9d0-6a35-460e-9e49-948bdbe78800/format=auto)

## Formula Examples

Replace the field names with your own. Each ratio guards its denominator with `NULLIF` and multiplies by `1.0`, so that it neither fails on a zero nor truncates on Redshift and Athena — [Writing the Formula](#writing-the-formula) explains both. Declare a floating-point type for a ratio.

### Calculated metrics

| Metric                              | Formula                                                      |
| ----------------------------------- | ------------------------------------------------------------ |
| Click-through rate (CTR)            | `SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0)`            |
| Cost per click (CPC)                | `SUM(cost) * 1.0 / NULLIF(SUM(clicks), 0)`                   |
| Cost per thousand impressions (CPM) | `SUM(cost) * 1000.0 / NULLIF(SUM(impressions), 0)`           |
| Conversion rate                     | `SUM(conversions) * 1.0 / NULLIF(SUM(sessions), 0)`          |
| Return on ad spend (ROAS)           | `SUM(revenue) * 1.0 / NULLIF(SUM(cost), 0)`                  |
| Average order value (AOV)           | `SUM(revenue) * 1.0 / NULLIF(COUNT(DISTINCT order_id), 0)`   |
| Gross profit                        | `SUM(revenue) - SUM(cost)`                                   |
| Profit margin                       | `(SUM(revenue) - SUM(cost)) * 1.0 / NULLIF(SUM(revenue), 0)` |

A metric can also be built from other calculated metrics — `roas = revenue / NULLIF(cost, 0)` over a `revenue` and a `cost` field. See [Referencing Another Calculated Field](#referencing-another-calculated-field). For a share of rows that meet a condition, such as an activation rate, see [A rate over a condition](#a-rate-over-a-condition).

### Calculated dimensions

| Dimension                          | Formula                                                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| Combined key                       | `CONCAT(session_id, user_id)`                                                                  |
| Channel group                      | `CASE WHEN medium = 'cpc' THEN 'Paid' WHEN medium = 'organic' THEN 'Organic' ELSE 'Other' END` |
| Order year                         | `EXTRACT(YEAR FROM order_date)`                                                                |
| Profit per row, to sum in a report | `revenue - cost`                                                                               |

To group by month, week or day, bucket the date column in the report instead of writing a formula — see [Date Bucketing](./report-aggregations.md#date-bucketing).

## Writing the Formula

The editor is plain SQL with autocomplete. Type any word character to open the suggestion list, which offers four groups in this order:

1. **Fields** — every field of this Data Mart, including ones hidden for reporting (hiding takes a column off the reporting menu; it does not remove it from the source) and this Data Mart's own calculated fields, plus every field of each joined Data Mart, offered as `<join alias>.<field>`. Each row shows the field's type and, where they apply, which Data Mart it comes from and whether it is an `aggregated formula` or a `row-level formula` — which is what decides how you may write it. A **joined** Data Mart's calculated field is offered like a joined column. If the field is not available, the editor does not offer it. The report column picker shows it disabled, with the reason — see [When a field is not available](#when-a-field-is-not-available).
2. **Guarded division** — a snippet that expands to `SUM(numerator) / NULLIF(SUM(denominator), 0)`, so a zero denominator yields `NULL` instead of failing the query. It guards the **denominator** only. Over two integer columns that division still truncates on Redshift and Athena — see [Dividing one integer by another](#dividing-one-integer-by-another).
3. **Aggregate functions** — the aggregate names OWOX recognises for your storage's dialect (see the table below).
4. **Scalar functions** — a curated selection of that dialect's scalar functions, together with the SQL words a `CASE` expression is built from (`CASE`, `WHEN`, `THEN`, `ELSE`, `END`, `AND`, `OR`, `NOT`, `IN`, `IS NULL`, `IS NOT NULL`).

![The formula editor open on the ctr field with SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0); clicks and impressions are drawn as pills. The suggestion list shows the Data Mart's fields with their types, ctr marked as an aggregated formula, and the guarded division snippet.](https://cdn.owox.com/7a0131b6-1f54-4db8-acb6-2c2d907d1e00/format=auto)

A recognised field is drawn as a pill and behaves as one unit: the caret never lands inside it, and `Backspace` beside it removes the whole reference in one step, which a single undo brings back. Hover a pill that names a **joined** field — in the editor or on the row — and it tells you which Data Mart that field comes from, which the join alias on its own does not.

`Ctrl`/`Cmd`+`Enter` applies the formula without reaching for the mouse, and `Escape` cancels. `Tab` indents inside the editor rather than leaving it.

### Dividing one integer by another

Dividing one `INTEGER` column by another is **integer division on Redshift and on Athena**: both truncate the result toward zero. `SUM(clicks) / NULLIF(SUM(impressions), 0)` over 1 click and 2 impressions returns:

| BigQuery | Snowflake | Databricks | Redshift | Athena  |
| -------- | --------- | ---------- | -------- | ------- |
| `0.5`    | `0.5`     | `0.5`      | **`0`**  | **`0`** |

Nothing tells you. There is no error and no warning: the save's warehouse test run passes, the report runs, and the click-through rate publishes a confident `0`. It is a plausible wrong number rather than a failure, so it can sit in a dashboard indefinitely. Declaring the field `FLOAT` does not rescue it either — the warehouse truncated the value before any declaration was read.

Multiply one side by `1.0`, or cast it, and the division is no longer integer division on any of the five storages:

```text
SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0)
```

The guarded-division snippet inserts the plain form, so add the `* 1.0` yourself whenever both sides are integers.

### A rate over a condition

An activation rate, a share of paid accounts, a fill rate — all the same shape: count the rows that meet one condition, divide by the rows that meet another. Count with a conditional aggregate rather than filtering the Data Mart, so both counts come from the same rows at whatever grain the report asks for.

```text
COUNTIF(firstUsageDateTime IS NOT NULL) * 1.0
  / NULLIF(COUNTIF(firstLogInDateTime IS NOT NULL), 0)
```

`COUNTIF` is BigQuery's spelling; Athena, Snowflake and Databricks call it `COUNT_IF`. Redshift has no conditional count, so count with a `CASE` there — which every dialect accepts:

```text
SUM(CASE WHEN firstUsageDateTime IS NOT NULL THEN 1 ELSE 0 END) * 1.0
  / NULLIF(SUM(CASE WHEN firstLogInDateTime IS NOT NULL THEN 1 ELSE 0 END), 0)
```

Three things this shape depends on:

- **`NULLIF(..., 0)`** — a period where nobody logged in gives an empty cell instead of failing the whole report with a division by zero.
- **`* 1.0`** — both counts are integers, and on Redshift and Athena an integer divided by an integer truncates to `0`. See [Dividing one integer by another](#dividing-one-integer-by-another).
- **`NULLIF`, not `IFNULL`.** The two names invite each other, and they do opposite things: `NULLIF(x, 0)` turns a zero into a null, which is the guard, while `IFNULL(x, 0)` turns a null into a zero — the very value that fails the division. `IFNULL` also takes exactly two arguments on BigQuery, so `IFNULL(x, 0, 1)` is not a shorter `IF`; the editor's live check never runs the query, so a wrong-arity call is caught by the save's warehouse test run rather than while you type. On BigQuery, `SAFE_DIVIDE(a, b)` is the guarded division in one call and needs no `NULLIF` at all.

### Aggregate Functions per Dialect

These are the names OWOX recognises **as aggregates** when it reads your formula. Every storage offers the shared set:

`SUM`, `COUNT`, `AVG`, `MIN`, `MAX`, `STDDEV`, `STDDEV_POP`, `STDDEV_SAMP`, `VARIANCE`, `VAR_POP`, `VAR_SAMP`, `ANY_VALUE`

and, on top of it, its own dialect's:

| Storage    | Also recognised                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BigQuery   | `APPROX_COUNT_DISTINCT`, `APPROX_QUANTILES`, `APPROX_TOP_COUNT`, `ARRAY_AGG`, `STRING_AGG`, `COUNTIF`, `LOGICAL_AND`, `LOGICAL_OR`, `CORR`, `COVAR_POP`                               |
| Athena     | `APPROX_DISTINCT`, `APPROX_PERCENTILE`, `ARBITRARY`, `ARRAY_AGG`, `BOOL_AND`, `BOOL_OR`, `COUNT_IF`, `GEOMETRIC_MEAN`, `MAX_BY`, `MIN_BY`, `CORR`                                     |
| Snowflake  | `APPROX_COUNT_DISTINCT`, `APPROX_PERCENTILE`, `ARRAY_AGG`, `LISTAGG`, `MEDIAN`, `PERCENTILE_CONT`, `PERCENTILE_DISC`, `MODE`, `CORR`, `COVAR_POP`, `HLL`, `BOOLAND_AGG`, `BOOLOR_AGG` |
| Redshift   | `LISTAGG`, `MEDIAN`, `PERCENTILE_CONT`, `PERCENTILE_DISC`, `BOOL_AND`, `BOOL_OR`                                                                                                      |
| Databricks | `APPROX_COUNT_DISTINCT`, `APPROX_PERCENTILE`, `PERCENTILE`, `PERCENTILE_APPROX`, `COLLECT_LIST`, `COLLECT_SET`, `FIRST`, `LAST`, `CORR`, `COUNT_IF`, `BOOL_AND`, `BOOL_OR`            |

On DuckDB: `APPROX_COUNT_DISTINCT`, `APPROX_QUANTILE`, `APPROX_TOP_K`, `ARBITRARY`, `ARGMAX`, `ARGMIN`, `ARG_MAX`, `ARG_MAX_NULL`, `ARG_MAX_NULLS_LAST`, `ARG_MIN`, `ARG_MIN_NULL`, `ARG_MIN_NULLS_LAST`, `ARRAY_AGG`, `BITSTRING_AGG`, `BIT_AND`, `BIT_OR`, `BIT_XOR`, `BOOL_AND`, `BOOL_OR`, `CORR`, `COUNTIF`, `COUNT_IF`, `COVAR_POP`, `COVAR_SAMP`, `ENTROPY`, `FAVG`, `FIRST`, `FSUM`, `GEOMEAN`, `GEOMETRIC_MEAN`, `GROUP_CONCAT`, `HISTOGRAM`, `HISTOGRAM_EXACT`, `KAHAN_SUM`, `KURTOSIS`, `KURTOSIS_POP`, `LAST`, `LIST`, `LISTAGG`, `MAD`, `MAX_BY`, `MEAN`, `MEDIAN`, `MIN_BY`, `MODE`, `PRODUCT`, `QUANTILE`, `QUANTILE_CONT`, `QUANTILE_DISC`, `REGR_AVGX`, `REGR_AVGY`, `REGR_COUNT`, `REGR_INTERCEPT`, `REGR_R2`, `REGR_SLOPE`, `REGR_SXX`, `REGR_SXY`, `REGR_SYY`, `RESERVOIR_QUANTILE`, `SEM`, `SKEWNESS`, `STRING_AGG`, `SUMKAHAN`

> ⚠️ This list is about **recognition**, not about what your warehouse can do. A call OWOX does not recognise as an aggregate is treated as a scalar function, so the fields inside it read as bare row-level columns and the save refuses the formula with a level-mixing message. If you need an aggregate that is not listed here, wrap the row-level part in one that is, or model the field in the Data Mart's SQL instead.

## Referencing Another Calculated Field

A formula may name another calculated field of the **same** Data Mart, written exactly as a column is:

```text
revenue = SUM(amount)
cost    = SUM(bonus)
roas    = revenue / NULLIF(cost, 0)
```

The reference is resolved when a **query is built**, never when the schema is saved. `roas` stores the text you typed; `revenue` and `cost` are spliced into it — each wrapped in parentheses, so their own operators keep the meaning they had on their own row — at the moment a report, a Google Sheet, an MCP agent or an HTTP Data caller asks for `roas`. Nothing is frozen at save time, and that is the point: edit `cost` and every formula that reads it changes with it, with no formula to re-save and no copy left behind. The save's warehouse test run sends the **substituted** query, so a chain is checked as the SQL it will actually become.

### A reference to an aggregated field aggregates

`roas` contains no aggregation of its own and is nonetheless a **metric**, because `revenue` and `cost` are: referencing an aggregated calculated field makes the formula that reads it aggregated too. That carries along a chain of any length — a formula reading a formula that reads an aggregate is a metric as well.

Everything a metric's level implies then applies to it. It is never a grouping key, it appears in Totals as itself recomputed over the whole filtered dataset, no report aggregation may be applied on top of it, and a row-level column written beside it — `revenue / cost + clicks` — is refused as a level mix, exactly as `SUM(clicks) + impressions` is.

A **row-level** calculated field is the simpler case: it reads as an ordinary column wherever one may be written. `UPPER(session_key)`, over a `session_key` holding `CONCAT(session_id, user_id)`, is a dimension, and a report grouped by it groups by the whole expression the chain expands to — not by the columns those formulas happen to mention.

The editor tells you which you are looking at before you write it: a calculated field is offered in autocomplete as an `aggregated formula` or a `row-level formula`, and hovering its pill says the same thing in the words the save would use.

A metric built from two other metrics, and a row-level formula built from another row-level one, were both executed against **BigQuery, Athena, Snowflake, Redshift and Databricks** — the metric on a blended report as well as on one with no joined columns.

### What is refused

| What is refused                                           | Example                                                                                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Wrapping an aggregated calculated field in an aggregation | `SUM(revenue)`, where `revenue` is `SUM(amount)` — the message names the field that already aggregates                  |
| A loop between formulas                                   | `a` reads `b` and `b` reads `a` — the message draws the loop, `a` → `b` → `a`, so you can see which reference to remove |
| A formula that references itself                          | `roas = roas / 2`, reported as itself rather than as a loop of one                                                      |

Two formulas reading the same third one is not a loop and is perfectly fine.

A loop across Data Marts cannot form, because a Data Mart cannot join itself back.

### A referenced field is not a report column

Referencing `revenue` does not put `revenue` in the report. It enters the query to be substituted into `roas` and for nothing else: it is not projected, it is absent from the output, and a wildcard request does not receive it merely because `roas` reads it. Select it by name if you want its column too, exactly as you would any other field.

Breakage travels the chain in the other direction. Drop a column the chain reads and every formula above it is marked broken in the output schema, and a report that selects one is refused naming what is missing rather than returning `NULL`. What is named there may be a field that is still on the row: a calculated field whose own formula is broken is reported as missing **or broken**, because that is what it is — present, and not computable.

## Referencing a Joined Data Mart's Field

Write a joined field as `<join alias>.<field>` — for example `SUM(cost) * 2 * SUM(orders.amount)`, where `orders` is the alias of a joined Data Mart. Autocomplete offers those fields once the joins have loaded, each row naming the Data Mart it belongs to.

A joined field is readable **only inside an aggregation**, which makes any formula that names one a metric. `CONCAT(session_id, orders.status)` is refused.

Two rules govern how such a formula is computed:

- **One aggregate call reads one Data Mart.** `SUM(cost) * 2 * SUM(orders.amount)` is fine — each call is computed where it belongs. `SUM(cost * orders.amount)` is refused: there is no single grain at which that is defined. Split it into one aggregate per Data Mart.
- **A field the join already summarises is read through that summary.** If the joined field carries a pre-join aggregation, naming it in a formula and selecting it as a report metric give the same number. Combining such a field with another column of the same source inside one `SUM` or `COUNT(DISTINCT …)` is refused, because each was collapsed separately and no row set computes the expression you wrote.

Two asymmetries against your own Data Mart's fields are deliberate: a joined field **hidden for reporting** in its own Data Mart cannot be referenced (your own hidden fields can), and a joined Data Mart **you do not have access to** cannot be referenced at all. Access is checked on every Data Mart the formula reaches, also through a referenced calculated field.

A joined Data Mart's **calculated field** can be referenced too. Write it as `<join alias>.<field>`. A row-level calculated field of the joined Data Mart reads like a joined column, so it must stand inside an aggregation. An aggregated calculated field of the joined Data Mart reads like your own calculated metric. It can stand outside an aggregation. It cannot be wrapped in another aggregation. A formula chain across Data Marts works at any depth, until it loops.

A report that joins another Data Mart can use that Data Mart's calculated fields as columns. A row-level one also works in filters, slices, sorts, aggregations and date buckets. An aggregated one works as a column, in a sort and in a metric filter. See [Calculated Fields of a Joined Data Mart](#calculated-fields-of-a-joined-data-mart).

## Calculated Fields of a Joined Data Mart

A report on a main Data Mart can use the calculated fields of a Data Mart that it joins. The picker offers them next to the other fields of the joined Data Mart. The two levels work as follows.

- **A row-level calculated field of the joined Data Mart** works like a real joined column. OWOX computes it for each joined row, before the join. The field's deduplication function then collapses it. Filters, slices, sort, date buckets, `havingGroupBy` and access rules work as they do for a real joined column. A time zone on a date bucket of such a field is refused, as for the calculated fields of the main Data Mart.
- **An aggregated formula of the joined Data Mart** is a metric of the report. OWOX computes the formula over the distinct joined rows linked to the main rows of each report group. The metric works as a column, in a sort, in a metric filter and in Totals. Totals use the same formula over all linked joined rows. A total is not the sum of the groups. A report aggregation, a date bucket, a slice and a `havingGroupBy` key are refused on it, as on a calculated metric of the main Data Mart.

The formulas of the main Data Mart can read these fields. See [Referencing a Joined Data Mart's Field](#referencing-a-joined-data-marts-field).

### How the numbers are counted

- A count inside the formula of the joined Data Mart counts joined rows, not main rows. `COUNT(id)` in that formula counts the distinct joined rows linked to each group. Name a field in every aggregation. `COUNT(*)` is not supported.
- A joined row with no linked main row does not count.
- A formula over joined data sees only real joined rows. This holds for the formulas of the main Data Mart too. In a group with no joined row, a count gives `0`: `COUNT`, `COUNT(DISTINCT …)`, `COUNTIF`, `COUNT_IF` and the approximate distinct counts. Each other aggregation gives `NULL`. A saved report whose formula is not `NULL` for a missing joined row, such as `AVG(CASE ... ELSE 0 END)`, `COALESCE` or `IS NULL`, gives the value of that rule. Guard a division with `NULLIF`, because a count in the denominator is `0` in such a group, for example `SUM(revenue) * 1.0 / NULLIF(COUNT(id), 0)`.
- When the formula of the joined Data Mart reads a Data Mart that it joins, it keeps its own meaning. `COUNT(c.id)` counts the distinct joined rows linked to the group that have a match in that Data Mart. It does not count the rows of that Data Mart. The Join Settings of that deeper join do not apply inside the formula.
- A slice on the joined Data Mart narrows its metric in the report.
- A formula can read a column that the joined Data Mart hides from reporting, as in its own reports. A hidden calculated field of the joined Data Mart is not offered.

### When a field is not available

The report picker shows a joined calculated field as disabled, with the reason. The formula editor leaves the field out. The server refuses the field with the same reason. For example, a field is not available in these cases.

- The formula reads a Data Mart that is not in the join graph of the report.
- The formula needs a Unique Count, or one aggregation mixes two Data Marts.
- You have no access to a Data Mart that the formula reads.
- The formula reads a joined field outside an aggregation, or gives an aggregation more than one argument.
- The formula uses `DISTINCT` with a function other than `COUNT`.
- The formula aggregates a field that became a metric, so one aggregation is inside another.
- An aggregated formula names a column of its Data Mart without a field reference. A date part in a function argument counts as such a name when the Data Mart has a column with that name, for example `DATE_TRUNC(x, MONTH)` and a column `month`. Compute the date in a row-level calculated field of the joined Data Mart, and read that field in the formula.
- The formula loops, is too long after expansion, or cannot be read.

A broken formula makes the field unavailable. A field that the joined Data Mart hides from reporting is not offered at all.

### When the joined Data Mart changes

A report does not store the level of the field. If the owner of the joined Data Mart changes the level of a field, a report that only selects the field follows the new level with no error. A control that the new level does not allow is refused, as for the calculated fields of the main Data Mart. Examples are a date bucket, an aggregation rule, a slice and a `havingGroupBy` key. A formula of the main Data Mart that does not fit the new level shows as a broken reference. This is a read outside an aggregation of a field that became row-level, or an aggregation over a field that became a metric. The run refuses it with an error that names the field. If the owner deletes or hides a field, or breaks its formula, a report behaves as when a real joined column goes away. The picker shows a broken reference, and the run fails with an error that names the field.

## Checks While You Type

A moment after you stop typing, the editor asks the backend what is wrong with the formula. It is the **same rule set the save applies**, run without touching the warehouse, so the two cannot disagree. The answer appears in two places at once: underlined on the column or function at fault, and written out beneath the editor — both, because several problems name no particular token.

Two things this channel deliberately does _not_ do:

- It never blocks **Apply**. Its answer is asynchronous, so gating on it would let a stale verdict stand between you and a formula you have already fixed. The save remains the authority.
- It never invents a problem. If the check cannot be reached — offline, a server error, a view-only session — it stays silent rather than blaming the formula.

It also reports what saving **this** formula would break in **another** calculated field: every formula the Data Mart holds is re-judged, not only the one you have open, because one formula's level decides how the formulas that read it may be written. Turn a plain column into an **aggregated** calculated field, for instance, and a formula that wrapped that column in a `SUM` of its own becomes illegal — and you are told before you save rather than by the save failing.

## What Actually Blocks a Save

Two gates, in order.

**The editor's own Apply gate** runs locally and immediately. It refuses:

- an empty formula;
- a name it could not resolve to any field on offer — reported as itself ("`clickz` is not a field of this Data Mart"), rather than as a confusing complaint about the aggregation around it;
- a reference whose name contains a double quote.

When the joined Data Marts have not loaded, a dotted name is refused with _"could not be checked against the joined Data Marts"_ and what to do about it — never with an assertion that the field does not exist.

**The schema save** validates every calculated field in one pass and reports every problem across every field at once, each naming the field it belongs to. It refuses:

| What is refused                                                                                                      | Example                                         |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| A row-level column beside an aggregation in the same formula                                                         | `SUM(clicks) + impressions`                     |
| A joined Data Mart's field read outside an aggregation                                                               | `CONCAT(session_id, orders.status)`             |
| An aggregation nested inside another                                                                                 | `SUM(COUNT(clicks))`                            |
| An aggregate call with no field in it                                                                                | `COUNT(1)`                                      |
| One aggregate call reading two Data Marts                                                                            | `SUM(cost * orders.amount)`                     |
| An unclosed parenthesis                                                                                              | `SUM(clicks`                                    |
| A subquery (`SELECT`), a window function (`OVER`), or a `;`                                                          | `SUM(clicks) OVER ()`                           |
| A `#` or `//` comment — they mean different things on different warehouses, so use `--`                              | `SUM(clicks) # daily`                           |
| A backslash inside a quoted value — some warehouses read it as an escape and others do not, so write a quote as `''` | `CONCAT(a, 'it\'s')`                            |
| A quoted value or comment left unclosed — including a dialect spelling such as `$$…$$` or `'''…'''`                  | `LENGTH($$it's$$)`                              |
| A reference to a field that no longer exists                                                                         | a renamed or deleted column                     |
| An aggregated calculated field wrapped in another aggregation                                                        | `SUM(revenue)` where `revenue` is `SUM(amount)` |
| A loop between calculated fields, or a formula that references itself                                                | `a` reads `b` and `b` reads `a`                 |
| A joined alias that is not joined, or a field that source does not offer                                             | `orders.amount` after the join was removed      |
| A joined field hidden for reporting, or a joined Data Mart you cannot access                                         | —                                               |
| A reference to a Unique Count measure, own or joined                                                                 | `unique_count`                                  |
| A field reference that ends up inside a text value                                                                   | a field pill enclosed in `'…'` quotes           |
| Anything the **warehouse itself** rejects on the test run                                                            | an unknown function, a bad cast                 |

Two outcomes are **warnings** and do not block the save:

- **Unguarded division.** A `/` whose denominator is neither a number nor already wrapped in a zero-guard is flagged, naming the denominator it means, so you can wrap it — `NULLIF(SUM(impressions), 0)`. The formula still saves; nothing is rewritten for you. The warning is about a **zero** denominator and nothing else. Dividing by `NULL` is harmless — it simply returns `NULL` — which is why `COALESCE(SUM(impressions), 0)` does **not** count as a guard: it replaces a null with the very zero that fails the query. An integer-by-integer division is never flagged either, on any storage — see [Dividing one integer by another](#dividing-one-integer-by-another).
- **The warehouse was unreachable.** The schema saves without the test run, says so by name, and the check runs again on the next save.

## Using the Field in a Report

A calculated field enters a query only when a report **names** it — as a selected column, in a filter, or in a sort. Sorting by one requires selecting it as well; filtering by one does not, and is its own case [below](#filtering-by-a-calculated-field). If a field the formula references is gone, a report that selects, filters or sorts by it is refused naming exactly what is missing, instead of quietly returning `NULL` — whether that field is one the formula names itself or one further down a chain of calculated fields.

A **metric** additionally appears in the report's **Totals**, recomputed over the whole filtered dataset — as itself, not summed or averaged — and works on a report that also pulls joined columns, at the report's own grain.

![Report Columns in the Create new report panel with stat_time_day, impressions, clicks and ctr selected. impressions and clicks show the Σ aggregation control; the calculated metric ctr shows only a filter control.](https://cdn.owox.com/2fd4df37-b3fc-4ae6-0a93-eab58e03d000/format=auto)

A **dimension** groups the report by its expression instead, exactly as an ordinary column would — unless that report aggregates it, which is its own case [below](#aggregating-a-dimension) — and is absent from Totals. A report that **joins** another Data Mart is no different: the dimension is one of that report's grouping keys, the joined metrics beside it are computed at that grain, and if the report aggregates nothing at all the formula is projected once per row. When a metric filter drops some groups, Totals covers exactly the rows the report is left showing.

> ⚠️ Grouping a joined report at a fine grain — which a dimension formula makes easy to write — can leave a **joined** column summing to more than that Data Mart's own total, while Totals still shows the true one. Both numbers are right, for a reason that has nothing to do with formulas: see [Limitations](#limitations-and-considerations).

### Filtering by a calculated field

A report can **filter** by a calculated field, and the filter compares the **formula itself** rather than the column name it is published under:

- a **dimension** is filtered row by row, exactly as an ordinary column is;
- a **metric** filters the report's **groups** by its recomputed value — `ctr > 0.5` on a breakdown by country keeps the countries whose own ratio clears it, not the rows a per-row reading of the formula would have kept.

The field does **not** have to be selected to be filtered on. Both kinds were executed against **BigQuery, Athena, Snowflake, Redshift and Databricks**, with the filtered field selected and unselected alike — a dimension filter on a plain report and on one that pulls joined columns, a metric filter on a plain report — and in each case **Totals** covered exactly the rows the report was left showing.

> ⚠️ Filtering by a **metric** turns the report into a grouped one. There is no `HAVING` without a `GROUP BY`, so a report that projects `country` and filters on `ctr` returns one row per country, where the same report without that filter returns one row per source row. That is what filtering on a metric means, and it is the same shape selecting a calculated field already produces — but nothing on screen announces the change.

The **declared type** decides how the comparison is made. A filter imposes it on both sides — on the formula and on the value you typed — exactly where the aggregation path already does: on a floating-point or exact-decimal declaration, and never on an `INTEGER` one, for the same reason it is left alone there. So a field declared `FLOAT` is compared as a number even on a storage that would otherwise have compared it as text. That closed a measured wrong answer on **Redshift**: a `FLOAT`-declared formula returning `'9'`, `'10'` and `'100'`, filtered `> 5`, used to return `9` alone — the two largest values missing, no error and nothing on screen to suggest it — and now returns all three, on all five storages.

That has a cost, and it is a deliberate one. A comparison over a value the declared type cannot read now **fails the query** on all five storages instead of quietly filtering on some other reading of it — one unparseable row under a `FLOAT` declaration is enough to stop the whole report. A loud failure was chosen over a plausible wrong subset. The operators that do not read the value as its declared type — `is null`, `is not null`, and the text matchers such as `contains` and `starts with` — are left alone and are unaffected.

A metric whose formula aggregates a joined Data Mart filters like any other metric. OWOX compares each group's recomputed value. A metric filter on a report-level aggregation rule of a joined column is refused for `SUM`, `AVG`, `MIN`, `MAX`, `COUNT_DISTINCT`, `STRING_AGG`, `BOOL_OR`, `BOOL_AND` and the percentiles, because the post-join filter cannot be routed through that computation. `COUNT` and `ANY_VALUE` pass.

> ⚠️ **A type you declared but did not return filters wrongly on two storages, and silently.** On **Snowflake** a mis-declared date string is read month-first, so `05/08/2026` — which your formula means as the 5th of August — filters as **8 May**; a `MIN` or `MAX` over such a field carries the same misreading. On **Redshift** the comparison is made on **text**, so a date spelled any way but ISO returns an **empty** report. Neither raises anything. The other three storages refuse a date spelled that way outright. A formula that returns the type it declares filters correctly on all five — that was executed, not assumed. See [Limitations](#limitations-and-considerations).

### Aggregating a dimension

Open the field's **Σ** control in the report's column picker and tick a function — `Count Unique` on a `session_key` field holding `CONCAT(session_id, user_id)`, for example. From that point the field is a **metric of that report**:

- it is **no longer a grouping key**, so the report returns one row per combination of its _remaining_ dimensions, and the count is taken over each of those groups as a whole;
- the result arrives under the usual aggregated column name, `session_key | COUNTUNIQUE` — the field no longer appears under its own bare name. Tick more than one function and each gets its own column, exactly as for an ordinary column;
- the functions on offer come from the field's **declared type** and from the allowed-aggregations set on its schema row, on the same rules as any warehouse column;
- it works the same way on a plain report, on one that **joins** another Data Mart, and on a blended one, on every supported storage.

> ⚠️ A dimension the report aggregates shows **no Totals value** — the Totals block carries nothing for that column, and the cell beside it stays empty. This is deliberate, not a defect. OWOX never invents a Totals aggregation for a formula: a metric appears in Totals as _itself_, its own formula recomputed over the whole filtered dataset and never summed or averaged, while a dimension has no such value of its own to recompute. The aggregation you applied belongs to that report, not to the field, so it does not create one either.

Two things a **metric** is refused, permanently rather than for now, each with a message naming which rather than being silently ignored. A **report aggregation** on top of it: it already _is_ an aggregate, so there is nothing left to apply, and only a dimension can be aggregated. And a **date bucket**: an aggregate-level field is never a grouping key, so there is no dimension to bucket. A **row-level** field can be bucketed — see [Bucketing a calculated date](#bucketing-a-calculated-date).

To a destination that separates the two — Looker Studio, for instance — a metric arrives as a metric and a dimension arrives as a dimension. A dimension the report has aggregated arrives as a metric, under exactly the rules an ordinary column carrying that same function gets: `Count Unique`, for one, arrives as a metric Looker is told not to roll up further.

### Bucketing a calculated date

A **row-level** field declared `DATE` or `TIMESTAMP` can be bucketed: open the same **Σ** control in the report's column picker and pick **Day, Week, Month, Quarter** or **Year**. The report then groups by the truncated value of the whole formula, and every metric beside it — including one pulled from a **joined** Data Mart — is computed at that bucket's grain rather than at a coarser one.

Which fields are offered a bucket follows from the **declared type**, on the same rule a warehouse column obeys: a field declared `STRING` is refused one in the same words a `STRING` column is refused, and an **aggregate-level** field is refused one permanently, because it is not a dimension at all.

A calculated bucket carries **no time zone**, on any of the five warehouses. The **Σ** control offers the time-zone list for an ordinary `TIMESTAMP` column and not for a formula, and a report that asks for one anyway is refused when it is saved, naming the field. Bucket without a zone, or put the zone on an ordinary date column — see [Limitations](#limitations-and-considerations) for what was measured.

Nothing is converted on the way to your warehouse. A formula declaring `DATE` that in fact returns something else is truncated exactly as it was written, and that is a measured choice rather than an omission — see [Limitations](#limitations-and-considerations). On BigQuery, a save of a new or changed field replaces such a declaration with the type the formula returns, when the warehouse check passes.

## Using the Field from an AI Assistant

An assistant connected through the [MCP server](./mcp.md) sees a calculated field sitting beside the very columns it is computed from, and it has to be told which of them to ask for. Left to itself it pulls `revenue` and `cost`, adds them up and divides them in its own reply — arithmetic the assistant performed, over only the rows the row limit let through, and nothing on the number itself shows either.

So a **metric** is published with a `usage` note saying the value is already computed at whatever grain the question asks for, and the assistant is told to select it by name rather than rebuild it. Its `allowedAggregations` is empty because the formula already aggregates, and on such a field that empty list means _already computed_, never _unavailable_.

A **dimension** carries no such note, because aggregating one is exactly what a query is allowed to do.

Nothing about the Data Mart changes here. A `roas` written as [above](#referencing-another-calculated-field) has always been recomputed correctly for each group the question asks for; what changed is that the assistant now asks for it.

## Using the Field from an API Client or Plugin

A chart adds up values that a query already computed: a pie slice, an "Other" group, a stacked bar total. That is correct for `SUM(amount)` per month. It is wrong for `SUM(revenue) / NULLIF(SUM(cost), 0)`: two ratios do not add up to the ratio of the totals.

So a **metric** carries `calculated.rollupAggregations`: the functions that combine the values it computed for separate groups of rows into its value for all of them. OWOX reads it from the formula every time it returns the field. You do not set it, and a schema save ignores it.

| Formula                                                                  | `rollupAggregations`  |
| ------------------------------------------------------------------------ | --------------------- |
| `SUM(amount)`, `COUNT(order_id)`, `COUNT(a) + COUNT(b)`, `0.01 * SUM(a)` | `["SUM"]`             |
| `MIN(created_at)` / `MAX(amount)`                                        | `["MIN"]` / `["MAX"]` |
| `SUM(revenue) / NULLIF(SUM(cost), 0)`, `AVG(x)`, `COUNT(DISTINCT x)`     | `[]`                  |

`[]` means that no function combines the values. Query the coarser grain instead. A formula OWOX cannot classify also gets `[]`. A reference to another calculated metric counts as that metric's formula, so `orders - returns` over two `COUNT` metrics gets `["SUM"]`.

You find it on the field in `GET /api/data-marts/{id}`, on a metric column of a report's output schema, and in the MCP tools `get_data_mart_details_by_id` and `get_report_output_schema`. `GET /api/data-marts/{id}` also returns `calculated.level` on every calculated field: `metric` for a calculated metric, `column` for a calculated dimension. A **dimension** has no `rollupAggregations`: its `allowedAggregations` tells what a query may apply to it.

Three things to know:

- **Division on AWS Athena and AWS Redshift.** These warehouses truncate the division of one integer by another, so `COUNT(x) / 1000` per group does not add up. There a formula that divides an aggregate by a number gets `[]`. Multiply instead: `COUNT(x) * 0.001`.
- **Empty groups.** `SUM(x)` returns `NULL` for a group with no values, and a number plus `NULL` is `NULL`. So a sum of several `SUM` terms, such as `SUM(revenue) - SUM(refunds)`, gets `[]`: a group with no refunds would lose its revenue. Wrap each `SUM` in `COALESCE(..., 0)` to get `["SUM"]`. `COUNT` never returns `NULL` and needs no wrap.
- **Known functions only.** OWOX knows `SUM`, `COUNT`, `MIN`, `MAX` and `COALESCE(x, 0)`. A dialect function such as `COUNTIF` gives `[]`.

## Limitations and Considerations

- **The scalar-function suggestions are curated, deliberately incomplete, and validate nothing.** BigQuery alone documents hundreds of scalar functions; the menu holds at most 100 entries per storage. A function's absence from the list is not a verdict — you may type any scalar function your warehouse has, and it will work. Its presence only means that warehouse's own reference documents it. The warehouse is the authority, and the save's test run is what actually accepts or rejects a call.
- **Dividing one integer by another truncates on Redshift and Athena, and OWOX does not warn you.** `SUM(clicks) / NULLIF(SUM(impressions), 0)` over two `INTEGER` columns returns `0.5` on BigQuery, Snowflake and Databricks, and `0` on **Redshift** and **Athena** — those two do integer division and truncate toward zero. No error is raised anywhere: the save's warehouse test run passes, the report runs, and a wrong-but-plausible number is published under the right column name. OWOX neither warns nor casts for you, so the guard is yours to write: multiply one side by `1.0` — `SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0)` — or cast it, and the division behaves the same way on all five. See [Dividing one integer by another](#dividing-one-integer-by-another).
- **A dimension formula reads its own Data Mart only.** A joined Data Mart's field stays readable inside an aggregation and nowhere else, and this one is permanent rather than a missing feature: the join summarises each of that Data Mart's columns separately before joining it in, so a row-level read of two of them would return a combination that exists in none of its rows.
- **On a joined report, a fine grain lifts a joined column above its own total — and Totals will not match it.** A joined Data Mart's row is counted once in **every** group the report puts its matching rows into. Group by `country` and one customer's single order lands in one group; group by `(country, session_key)` and, if that customer's sessions fall into two of those groups, the same order is counted in both — so the revenue column now adds up to more than that Data Mart holds. Totals is computed over the same rows with no grouping at all, so each order is counted once there however many groups it appears in on screen, and it keeps showing the true figure. Both numbers are correct; they answer different questions, and the visible column's sum is not meant to equal the Totals cell. None of this is specific to calculated fields — any ordinary dimension that splits a joined mart's rows across groups has always behaved this way — but a dimension formula makes such a grain easy to reach. If you need the two to agree, group only by columns that never split one joined Data Mart's rows across two groups. A coarser grain is not enough on its own: grouping by a column that simply cuts across the join key — say `channel`, when the join is on `customer_id` — splits that customer's rows just as a finer one would.
- **A date bucket converts nothing, deliberately.** A row-level field declared `DATE` or `TIMESTAMP` is truncated by the warehouse exactly as your formula wrote it, so what becomes of a field that declares `DATE` while returning something else is the warehouse's verdict rather than OWOX's. That question — what each warehouse does when asked to truncate a value it cannot read as a date — has now been measured, and the answer is that it **refuses the query**: none answered with an empty column. The one conversion OWOX considered adding, an explicit `CAST` before truncating, was measured turning that refusal into a **confidently wrong month** on Redshift: `05/08/2026` came back bucketed as May where the formula meant the 5th of August, with no error at all. So OWOX adds none, and a bucket is only as trustworthy as the type you declared.
- **A calculated date bucket cannot carry a time zone — one rule on all five warehouses.** This holds for the row-level calculated fields of a joined Data Mart too. An ordinary date column's bucket still can; a formula's cannot, and the report is refused when it is saved rather than run with the zone quietly dropped. The reason was measured on **Snowflake**, the one warehouse that reads a formula returning text as a date at all once a zone is asked for: given `05/08/2026`, which the formula means as the 5th of August, it published the bucket as **May** — one row, no error, nothing on screen to suggest it. Which month you get there depends on that warehouse's own date-reading setting rather than on your data, so two Snowflake accounts could show different months for the same report. The other four refuse that shape outright with or without a zone, which is why this reads as one sentence instead of four: a report means the same thing wherever it runs. Casting is not an escape — the bullet above measured a `CAST` producing the same wrong month on Redshift. Bucket without a zone, or bucket an ordinary date column when the zone matters.
- **A filter trusts your declared type, and on two storages a wrong one filters wrongly instead of failing.** A `DATE`-declared formula that in fact returns text is compared as a date on **Snowflake**, which reads such a string month-first: `05/08/2026` filters as **8 May** where your formula means the 5th of August, and a `MIN` or `MAX` over that field carries the same misreading. On **Redshift** the comparison is made on text, so a date spelled any way but ISO is ordered alphabetically and the report comes back **empty**; ISO spellings hide it, because alphabetical and chronological order coincide there. Neither storage raises anything — a wrong-month or empty report is all you see. BigQuery, Athena and Databricks refuse a date spelled that way outright, so there the report fails rather than misleads; on **BigQuery** and **Athena** that refusal covers ISO spelling too, so a `DATE`-declared formula returning text fails the query there however the text is spelled. This is accepted deliberately rather than fixed by refusing date filters: the failure needs the declaration to be a fiction, and a formula that returns the type it declares was executed filtering correctly on all five storages. Declare what your formula returns, and if a date report looks empty or a month out, check that declaration first.
- **A dimension is never in Totals — including when the report aggregates it.** A metric appears there as its own formula recomputed over the whole filtered dataset; a dimension has no such value of its own, so aggregating it in a report yields a column whose Totals cell is empty. By design: the aggregation belongs to that report, not to the field, and OWOX never invents a Totals aggregation for a formula.
- **Renaming a joined Data Mart's alias, or removing the join, does not silently repoint the formula.** The reference keeps naming the old alias, the field's row in the output schema turns red with a tooltip naming what is missing, and both the next schema save and any report using the field are refused with a message naming the alias. Point the formula at an alias that exists to fix it.
- **A reference is only a reference while its text matches a field on offer.** Delete the pill and retype the name, and it re-links only if it still resolves; anything else stays plain text and is refused by name on Apply.
- **Save the schema from the Data Mart editor.** A save that carries no user identity cannot read the join tree, so a formula naming a joined Data Mart is refused rather than saved unchecked.
- **The declared type is your declaration, and only BigQuery checks it against the formula.** On every other storage, and for a BigQuery field that is unchanged, OWOX does not infer the type from the formula and does not verify it against it: declaring a type your storage does not accept is refused, but declaring `FLOAT` for `CONCAT(first_name, last_name)` is not. That declaration is also what decides which aggregations a report may apply, so such a field will be offered `Sum` and a report that asks for it will validate — and then the warehouse answers: some dialects reject `SUM(CONCAT(…))` outright, others coerce the value on their own terms. That coercion is where the declaration stops being harmless, and it was measured: on **Redshift** a summed text value is read as a whole number and truncated **row by row** before being added up, which published `17` where `20.25` is correct, with no error and nothing on screen to suggest it. So OWOX no longer leaves the type to the dialect to guess at. Before an aggregation that reads the value as a number — `Sum`, `Average` and the percentiles — a field declared as a floating-point or exact-decimal type is cast to that type, so the report sums the value the declaration says it is; on **BigQuery** and **Athena**, which reject that sum outright, it returns the correct total instead. An **integer** declaration is deliberately left uncast: rounding every row to a whole number before summing would be the same kind of loss, and the dialects do not even agree on which way to round. The same imposition runs on a **filter's** comparison, which is what stopped Redshift comparing a `FLOAT`-declared formula as text and returning a subset of the rows; the price is that a value the declared type cannot read now fails the query rather than being compared on some other reading of it — see [Filtering by a calculated field](#filtering-by-a-calculated-field). The rest of the design choice stands: a formula is warehouse SQL, and only the warehouse can judge what it returns. Declare the type the formula actually produces, and everything downstream — the aggregation menu, the report, the destination — follows from it correctly. On BigQuery, OWOX checks a new field on save when the warehouse test run passes. It also checks a field whose formula or type you changed, and a field whose formula reads a new field or a field whose formula you changed. A renamed field counts as a new field. A field saved while the check was skipped keeps its declared type until you change its formula or its type. OWOX reads the type the formula returns. If it differs from your declaration, OWOX writes it and shows a warning. A numeric declaration stays when the formula returns another number. A `FLOAT`, `NUMERIC` or `BIGNUMERIC` declaration also stays when the formula returns text. Types such as `BYTES`, `JSON` or `GEOGRAPHY` are not applied. To keep a type that differs from the formula result, cast the value in the formula. For example, write `CAST(EXTRACT(YEAR FROM order_date) AS STRING)` to keep a `STRING` type. When you edit a field that Reports use, its new type can make it a metric and change the aggregations a Report may use. A Report filter that the new type does not allow is refused with `INVALID_OPERATOR_FOR_TYPE`.
- **Data Preview does not show calculated fields.** To check a formula's values, run a report that selects the field. See [Data Preview](./data-preview.md).
- **A SQL Data Mart that references this one does not get its calculated fields.** Its columns come from this Data Mart's query or table — see [Reference another Data Mart](./sql-data-mart.md#reference-another-data-mart). Add the calculation to the referencing Data Mart instead.
- Adding a calculated field to a schema never changes what an existing wildcard request receives — it only enters a query when a report names it, whether as a selected column, in a filter or in a sort.

## Related Links

- [Joinable Data Marts](./joinable-data-marts.md) — define the relationships a formula's `orders.amount` reads through.
- [Report Aggregations and Totals](./report-aggregations.md) — how grouping, aggregate functions and Totals work around a calculated field.
- [Report Output Controls](./output-controls.md) — the filters, sorts and limits a report applies on top.
- [Table-based Data Mart](./table-data-mart.md) — where the output schema a formula reads is defined.
- [Design a Data Model](../best-practices/data-model-design.md#step-5-put-each-metric-where-its-rows-are) — decide which Data Mart each metric belongs to.
