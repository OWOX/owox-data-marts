# Design a Data Model

This guide is written for two readers: analysts who build a data model out of Data Marts, and AI agents that check one. It ends with a [checklist](#checklist) your agent can run on your model, reading it through the [OWOX MCP server](../setup-guide/mcp.md) or from an exported file. The check is not conformance to a modeling framework. It is common sense about your business: it points out the weak spots in the model's ontology that are worth fixing.

OWOX Data Marts writes the SQL for joins so that a joined row is not counted twice. What the SQL cannot know is whether the rows it connects belong together. That is decided by the model, and a query can be valid while its number means nothing (Vlad Flaks, [Why You Need a Model to Make Sense of Your Data](https://www.vladflaks.com/thoughts/why-you-need-a-model-to-make-sense-of-your-data-1/)). This page is the method for getting the model right. The settings themselves are described in [Joinable Data Marts](../setup-guide/joinable-data-marts.md) and [Calculated Fields](../setup-guide/calculated-fields.md).

What you are building is a model you can take in at a glance: every Data Mart a card, every relationship an arrow from a row to the thing it belongs to — an order line to its order and product, an order to its session and customer, a session to its traffic source. The examples on this page come from this e-commerce model. You review your own the same way on the Models canvas, see [Step 7](#step-7-check-the-model-before-you-hand-it-over).

![E-commerce data model: Purchases point to Products and Orders, Orders to Sessions and Customers, Sessions to Visitors, Unified Ad Spend, Traffic Sources and Countries; Product Category, Pages, Visitors, Traffic Sources and Countries are end points](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/12469f2c-9a55-41af-d2e7-7f369f9e2a00/public)

## How a Model Is Read

Four facts decide what a model can answer:

1. **A report starts from one Data Mart, its base, and keeps all of its rows.** Joined Data Marts only add columns. A joined row that matches no row of the base is left out, and an empty (`NULL`) key matches nothing. See [How It Works](../setup-guide/joinable-data-marts.md#how-it-works).
2. **A joined Data Mart is collapsed to one row per join key before the join**, by each field's [Dedup](../setup-guide/joinable-data-marts.md#dedup), so a report never has more rows than its base.
3. **A joined measure is counted once per joined row.** A report's `Sum`, `Average`, `Min`, `Max` and `Count Unique` over a joined field — and `SUM`, `AVG`, `MIN`, `MAX` and `COUNT(DISTINCT …)` inside a calculated field — count a joined row once, however many base rows it reaches. A plain `COUNT` is [the exception](../setup-guide/joinable-data-marts.md#a-joined-count-counts-this-data-marts-rows-not-the-joined-ones).
4. **A relationship runs one way.** It is defined on the Data Mart you report from, and the relationships of every Data Mart it reaches are followed too, so a path you never drew can appear in the column picker. See [Transitive Joins](../setup-guide/joinable-data-marts.md#transitive-joins).

So the arithmetic of a join is rarely what goes wrong. The questions a model has to get right are different: **does each path connect rows that belong together, and does the base keep every row the metric needs?** The steps below make both answers yes.

## Step 1: Name the Business Objects

Start from the decision, not from the tables: the result the business wants, the resource that limits it, and the things that connect the two (Vlad Flaks, [Data Modeling. Where to Start](https://www.vladflaks.com/thoughts/data-modeling-where-to-start-4/)). For an online store that is ad spend → session → order → customer.

Each of those things becomes a Data Mart of one of two kinds:

| Kind          | One row is                         | It carries                       | Examples                                                       |
| ------------- | ---------------------------------- | -------------------------------- | -------------------------------------------------------------- |
| **Event**     | something that happened, on a date | measures: spend, revenue, counts | Ad Spend (per day and campaign), Sessions, Orders, Order Lines |
| **Reference** | something that exists              | attributes to group by           | Customers, Products, Campaigns, Traffic Sources, Countries     |

- **One Data Mart is one object at one grain.** Start its description with the grain — "One row per order line" — and name it for what one row is.
- **Split tables that hold several objects.** A raw analytics export with sessions, events and transactions in one table has no single grain, so no sum over it can be read without an explanation.
- **Merge objects that differ only by type** — first and repeat orders are one Data Mart with an `order_class` field — and **keep apart events that happen at different times**: an invoice and the payment for it are two Data Marts. A type that has fields of its own is a subtype; see [Build a subtype on its root](#build-a-subtype-on-its-root) below.
- **A list of allowed values is a field, not a Data Mart.** Keep a status or a type inline as a `_code` field and list its values in the field description: `status_code` — `active`, `closed`. Make it a reference Data Mart, joined on the code, only when each value has properties of its own: a tax line, a parent group, a rate. A label, a description and a sort order are not enough.
- **Keep an attribute that changes over time on the event, as it was then.** Whether an order came from a new or a loyal customer belongs to the order; the customer's current segment belongs to the customer (Vlad Flaks, [When will I get my money back?](https://www.vladflaks.com/thoughts/when-will-i-get-my-money-back-5/)).
- **A metric is not an object.** ROAS does not exist without spend and revenue, so it is a calculated field on a Data Mart that holds them, never a Data Mart named after it. A Data Mart that holds spend and revenue at a grain they share is not a metric: it is an event of its own, one day of one campaign, and a ratio of the two often lives there. See [Step 5](#step-5-put-each-metric-where-its-rows-are).

### Reference a Data Mart Instead of Copying It

When one Data Mart needs the rows or the logic of another, [reference that Data Mart](../setup-guide/sql-data-mart.md#reference-another-data-mart) in its SQL instead of copying the query or reading the warehouse table behind it. The logic then lives in one place: a fix in the referenced Data Mart reaches every Data Mart built on it, and a column that keeps its name brings its alias and description along. Two copies of the same SQL drift apart, and the model ends up with two definitions of one object.

### Build a Subtype on Its Root

Some objects come in kinds that carry fields of their own: a business customer has a VAT ID, a consumer does not. Each kind is a subtype, and a subtype is its own Data Mart, built on the root with a reference:

- **The root holds all the rows.** One root Data Mart and one table keep every customer, whatever the kind. Each row names its kind in `<root>_class`, such as `customer_class`. Columns only one subtype uses sit in the root and stay empty for the other rows. A subtype never gets a table of its own.
- **The subtype references the root and filters to its rows.** Declare the reference once, in a CTE named after the root in snake_case, and select from that CTE:

  ```sql
  WITH customer AS (
    SELECT * FROM [Customers](dm:<root Data Mart ID>)
  )
  SELECT customer.customer_id, customer.email, customer.country,
         customer.vat_id, customer.company_name
  FROM customer
  WHERE customer.customer_class = 'Business'
  ```

- **Select the common fields plus the subtype's own.** Leave out `<root>_class` and the fields of other subtypes. Keep the common fields' names, so their aliases and descriptions come from the root and are written once. Don't `UNION` subtypes back into the root: the root already has every row.
- **A subtype needs at least one field of its own.** A kind without one is a value of `<root>_class` in the root, not a Data Mart, as first and repeat orders are above.
- **The primary key is the root's.** Primary keys are not taken over through a reference, so mark it again in the subtype's Output Schema.
- **A relationship belongs to the Data Mart that owns its field.** A relationship on a subtype's own field is created on the subtype; one on a common field stays on the root. A field that points to a subtype — `billing_business_customer_id` — joins to the subtype Data Mart, not to the root.
- **Publish the root first**, since only a published Data Mart can be referenced. After you add or remove a root column, refresh the Output Schema of each subtype that selects it.

## Step 2: Make the Grain the Primary Key

The primary key is the grain written as fields: the fields that make one row unique. `order_line_id` for order lines; `date`, `source`, `medium` and `campaign` together for daily ad spend; `ad_id`, `date_start` and `date_stop` for an ad platform's daily report. Composite keys are normal. Keys are marked in the [Output Schema](../setup-guide/sql-data-mart.md#step-3-define-output-schema):

![Output Schema of an ad performance Data Mart with ad_id, date_start and date_stop marked as the primary key, every field with an alias and a description](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/a33e5b33-d736-47a8-6d1c-1eef00840800/public)

- **Declare a primary key on every Data Mart.** Without one there is no [Unique Count](../setup-guide/report-aggregations.md#unique-count), and a calculated field that counts across a join can only warn that it cannot tell whether the count is right.
- **Prove it.** OWOX trusts the key you declare. Turn on the **Primary key uniqueness** check in [Data Quality Checks](../setup-guide/data-quality-checks.md), or compare `COUNT(*)` with `COUNT(DISTINCT …)` over the key once. Keep key fields filled: Unique Count skips a row whose key is empty.
- **Store identifiers as text.** A report's **Count Unique** is offered for text fields, not for numbers, so a report cannot count the distinct values of a numeric `order_id`.

A key that does not hold shows up at the first check, with the duplicated values as examples:

![Data Quality report with Primary key uniqueness failed: 76 violations, each example a key value found on two rows](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/e095056f-a730-49c0-5fef-eca0ee69b900/public)

## Step 3: Connect Objects the Way the Business Does

A relationship states a fact about the business: _each order was placed in one session_, _each session came from one traffic source_. Write that sentence in the relationship's [Description](../setup-guide/joinable-data-marts.md#step-3-describe-the-relationship-optional) — AI assistants read it together with the join fields. If you cannot write the sentence, do not create the relationship.

**Event to reference: join on the reference's full primary key.** That is how an event gets attributes to group by. A key that covers only part of it matches several reference rows, and their values are collapsed into one — a list, or whichever value the Dedup keeps. Ad spend joined to traffic sources on `source` and `medium`, when a traffic source is also defined by `campaign`, cannot tell which campaign a spend row paid for.

**A reference is an end point.** Join to it to add columns; never pass through it from one event to another. Two events that share a reference share an attribute, not a history:

```text
Sessions ─(country)─▶ Countries ─(country)─▶ Leads
```

This path answers "leads from the countries these sessions came from", not "leads these sessions brought". A reference is not tied to a day either, so a path through it matches every day with every other day: last week's ad spend, joined through traffic sources to sessions, picks up that source's sessions — and their revenue — from its whole history. In the model this means one rule: no relationship leads from a reference Data Mart to an event Data Mart.

**Event to event: join on what makes two rows the same moment or the same thing.** `session_id` joins an order to the session it came from; `date`, `source`, `medium` and `campaign` join a day of ad spend to the sessions that campaign brought that day. Every hop on the path has to carry that link — one hop without the date breaks it.

![Join Settings of the relationship from Unified Ad Spend to Sessions, joined on date, source, medium and campaign](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/ddfdefdc-e04d-4d8e-c917-19d4dd546100/public)

**Keep an object off a metric's path unless the metric depends on it.** Spend exists without sessions: impressions, offline ads, lost tracking. Orders exist without sessions: phone orders, missing tags. A path from spend through sessions to orders drops every order no tracked session led to. If each order already carries the traffic source it is attributed to, join spend to orders directly.

**Use the same values for the same thing.** A join matches values, not meanings. `Google` against `google`, a channel group derived one way for spend and another way for revenue, or an empty campaign on one side silently drop rows. Derive a shared attribute once — in the reference Data Mart, or with the same SQL everywhere — and replace an empty key with the same placeholder, such as `(not set)`, on both sides. The **Relationship integrity** check in [Data Quality Checks](../setup-guide/data-quality-checks.md) lists join values the target does not have.

**One path per meaning.** Two paths to the same Data Mart are two groups of identical fields in the column picker, and a reader has to guess which is right. Keep both only when they mean different things — the customer who placed the order and the customer the session belonged to — and give each its own Output Alias and Description. A property of an object is a field, not a relationship.

The path attributed ROAS reads, drawn from the spend Data Mart it starts from: events in a row, each joined to the next by what links them, references below them as end points. Relationships run one way, so a base needs its own relationships in the direction it reads.

```text
Ad Spend ─(date, source, medium, campaign)─▶ Sessions ─(session_id)─▶ Orders ─(order_id)─▶ Order Lines
    │                                            │                        │                     │
(campaign_id)                           (traffic_source_id)         (customer_id)          (product_id)
    ▼                                            ▼                        ▼                     ▼
Campaigns                                  Traffic Sources            Customers             Products
```

The same chain in a demo project, where the spend Data Mart is Unified Ad Spend and order lines are Purchases — in the Relationship Diagram, and built from scratch in a minute:

![Relationship Diagram of Unified Ad Spend: Unified Ad Spend, Sessions, Orders, Purchases](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/8c766039-b552-4202-b8e6-3d97507a8600/public)

<https://customer-4geatlj66rtkaxtz.cloudflarestream.com/076475f502cb9cc9f1f4f1abd1f40a5b/iframe>

And the shape to avoid. Spend reaches revenue through a reference, so a week of spend meets the source's sessions from all time, and orders without a session never reach the metric:

```text
Ad Spend ─(source, medium, campaign)─▶ Traffic Sources ─(traffic_source_id)─▶ Sessions ─(session_id)─▶ Orders
```

## Step 4: Choose the Base

The base keeps all of its rows, and everything joined to it is seen from it. So the first question about a metric is **which total has to be complete**. Make that Data Mart the base, and put the metric on it.

The same name can ask for different totals. Two definitions of ROAS are common, and each needs its own model:

- **Attributed ROAS** divides the revenue the spend bought by the spend. Revenue is reached through what links the two: the session, or the traffic source attributed to the order. The question is about spend, so spend is the base.
- **Period ROAS** divides the revenue of a period by the spend of the same period, matched by campaign or channel, not by cause. It is what a finance dashboard usually shows, and it counts revenue the ads did not bring. Both totals must be complete.

Ask which number the business reconciles against before you model either one.

| Question                                                      | Base                                                                                       | Complete      | Left out by design                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------- | ----------------------------------------------- |
| Attributed ROAS and CPA of paid campaigns                     | Ad Spend                                                                                   | all spend     | revenue no campaign paid for                    |
| Revenue by channel, organic included                          | Orders                                                                                     | every order   | spend                                           |
| Session conversion rate                                       | Sessions                                                                                   | every session | orders without a session                        |
| Period ROAS, or spend and revenue side by side, both complete | a Data Mart at the grain they share ([Step 5](#step-5-put-each-metric-where-its-rows-are)) | both          | nothing; revenue is counted whatever brought it |

What a wrong base costs, measured on a demo project: with Sessions as the base, one ad platform's spend came to $5,846.12 instead of $5,865.17, because eleven days had spend and no session. With Ad Spend as the base, it matched to the cent — every spend row stays in the report, including the ones no session reached:

![Google Sheets report on Unified Ad Spend: one row per day and campaign with spend, platform conversions, sessions, orders and revenue; spend without sessions stays in with zero sessions](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/4aa0ee7b-994c-4800-5786-df7a799add00/public)

## Step 5: Put Each Metric Where Its Rows Are

- **Define a metric once, as a calculated field on its base Data Mart.** It is recomputed at whatever grain a report or an AI assistant asks for, and an assistant is told to [select it rather than rebuild it](../setup-guide/calculated-fields.md#using-the-field-from-an-ai-assistant).
- **Write a ratio as a ratio of sums:** `SUM(clicks) * 1.0 / NULLIF(SUM(impressions), 0)`. A ratio stored per row and averaged later is wrong: on one demo campaign, the average of daily CTRs was seven times the true CTR.
- **One metric, one home.** Two `ROAS` fields in two Data Marts are two answers, and an assistant picks one of them. Delete or hide the copy. Hide the raw inputs a metric replaces, too: formulas on the same Data Mart still read a hidden field.
- **Keep the currency next to every amount.** Each amount field has a `currency_code` field on the same row. A sum over ad accounts that bill in USD and EUR is a number in no currency, and so is a ROAS built on it. Convert amounts to one reporting currency in the model before a total or a ratio crosses currencies, and say which rate you used in the description.

**A ratio of two events, one side complete: attributed ROAS.** Attributed ROAS is about spend: all of it counts, and revenue counts where a campaign paid for it. Put the formula on the spend Data Mart and read revenue through the real path — here `sessions` and `orders` are the SQL aliases of the two relationships:

```text
SUM(sessions.orders.revenue) / NULLIF(SUM(spend), 0)
```

Keep it one formula: a calculated field can reuse another calculated field that reads a joined Data Mart, but one formula is easier to check. OWOX warns that a formula reading a joined Data Mart leaves that Data Mart's unmatched rows out — for attributed ROAS, that is the definition, not a defect.

**A ratio of two events, both sides complete: period ROAS.** Period ROAS, spend and revenue by channel with organic channels in, and total revenue over total spend need every row of both. A join cannot give that:

- **Joined on the date**, the base loses the other side's unmatched rows: revenue of a campaign on a day it had no spend never reaches the ratio.
- **Joined without the date**, the ratio is right only while a report groups by exactly the join keys. Any other column repeats the joined revenue on every row, as _Group at or above the grain of the join_ below shows.

Build one Data Mart at the grain the two share — aggregate each event to that grain separately, stack them with `UNION ALL`, and sum:

```sql
SELECT date, source, medium, campaign,
       SUM(spend) AS spend, SUM(revenue) AS revenue, SUM(orders) AS orders
FROM (
  SELECT date, source, medium, campaign,
         SUM(cost) AS spend, 0 AS revenue, 0 AS orders
  FROM ad_spend
  GROUP BY date, source, medium, campaign
  UNION ALL
  SELECT session_date, source, medium, campaign,
         0, SUM(revenue), COUNT(DISTINCT order_id)
  FROM attributed_orders
  GROUP BY session_date, source, medium, campaign
) AS facts
GROUP BY date, source, medium, campaign
```

Read `ad_spend` and `attributed_orders` through [references](#reference-a-data-mart-instead-of-copying-it) to their Data Marts, not from their tables, so the shared-grain Data Mart counts the same rows they do.

Declare `date`, `source`, `medium` and `campaign` as its primary key, join it to your reference Data Marts like any other event, and define ROAS, CPA and CPC on it. Name it for what a row is — Marketing Performance, one row per day and campaign — not after one metric: it holds several. Pick one date for revenue — the day of the visit the spend bought, or the day of the order — and use it everywhere.

That choice is the reason this Data Mart exists. Which date joins spend to revenue is a business decision, and no join can infer it from the two events. So write it first in the description: "One row per day and campaign. Spend on the day it was spent; revenue on the day the order was placed." The Data Mart is part of the model, not a table beside it: relate it to Campaigns, Traffic Sources and the other references its keys point to, the same way as any other event.

**Offer only the dimensions both sides share.** A ratio of two events can be cut by an attribute of anything both events relate to: the day, the campaign, the traffic source. A dimension that exists on one side only has no value on the other. Spend has no new or returning customer. Country is three different things for a campaign, a session and a delivery. Either write the rule that allocates spend to such a dimension into the shared-grain Data Mart, or do not offer it next to the ratio. A many-to-many join does not supply it: the joined Data Mart is collapsed to one row per join key, so its attributes become a list or whichever value the Dedup keeps.

**Write the rules into the model, not into the prompt.** If ROAS covers paid channels only, say so in the Data Mart's description — an assistant reads it and applies it. Terms and rules shared by every Data Mart belong in the [project description](../setup-guide/mcp.md#add-project-context-for-your-assistant). A rule that lives in one person's prompt is missing from everyone else's answer. A description states scope; it cannot make a number right. If a metric's description has to tell an assistant how to filter — "filter the spend date and set the order date to the same period" — the model is missing a Data Mart, usually the one at the shared grain.

**Group at or above the grain of the join.** A joined value belongs to its join key. Add a column the join does not use, and each row of that key shows the key's whole joined value. Group spend by keyword while revenue joins by campaign, and each keyword shows the campaign's whole revenue. Totals stay right, but every row is overstated, and so is anything that sums the rows again: a pivot table in Google Sheets, a chart, an assistant adding up its answer. A date is such a column too: viewed by week, a formula joined without the date gives each week the revenue of the whole period. See [Limitations and Considerations](../setup-guide/calculated-fields.md#limitations-and-considerations).

**Group by the ID of a thing whose name changes.** A campaign name on a spend row is the name on the day of the spend, so a rename splits one campaign into two rows. Measured on a customer's project: a campaign renamed mid-week became two rows, each carrying the campaign's whole revenue, and its ROAS in a pivot table went from 0.69 to 1.37. Group by `campaign_id`, and take the name from a Campaigns reference Data Mart, which holds the current one.

## Step 6: Describe the Model for People and AI

An assistant knows only what the model tells it. Asked what a project can answer, it reads the Data Mart list and the descriptions you wrote:

![AI assistant listing what the project can answer by area, with the Data Marts and typical questions for each](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/8c5f1031-201c-4f7d-767d-932cbc426d00/public)

| Where                    | What to write                                                                                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data Mart description    | The grain first — "One row per day and campaign" — then the scope (what is excluded: test orders, organic traffic), which date a row belongs to, and caveats. Catalog summaries show only the beginning. |
| Field description        | Unit or currency, what an empty value means, and which rows the value covers.                                                                                                                            |
| Relationship description | One per join path: the business sentence, plus the caveat that stops a wrong question — "Sessions this spend bought, matched on day and campaign — not the cost of any single session."                  |
| Output Alias             | What the joined group is, seen from here: _Order Session_, not _Sessions_.                                                                                                                               |
| Project description      | Terminology and rules shared by all Data Marts.                                                                                                                                                          |

**Name columns so their role shows in the name.** An assistant reads `customer_id` as a key and `is_test` as a flag before it reads a description. Use one convention for the columns you name yourself; columns that come from a connector or a source keep their names:

| Column                 | Name                                                     | Example                                      |
| ---------------------- | -------------------------------------------------------- | -------------------------------------------- |
| Primary key            | `<object>_id`; a subtype uses its root's key             | `order_id`, `customer_id`                    |
| Key of another object  | `<role>_<object>_id`; drop the role when it is obvious   | `product_id`, `billing_business_customer_id` |
| List of allowed values | `<field>_code`; the values are listed in the description | `status_code` (`active`, `closed`)           |
| Kind of row (subtype)  | `<root>_class`                                           | `customer_class` (`Consumer`, `Business`)    |
| Amount                 | with `currency_code` on the same row                     | `revenue`, `currency_code`                   |
| Date                   | ends in `_date`                                          | `order_date`, `closing_date`                 |
| Flag                   | starts with `is_` or `has_`                              | `is_test`, `has_discount`                    |

**Name every join path for what it is, seen from the Data Mart the report starts from.** Business users and assistants choose joined fields by the name of the group they sit in, and read the path's description in the column picker's tooltip and through MCP. Two groups called _Sessions_ force a guess; _Order Session_ — the session the order was placed in — and _Session Visitor_ — the visitor behind that session — do not. Write a description for each path too, even where one is inherited: the inherited text says what the relationship is in general, the override says what it means on this path.

![Joinable Data Marts list where each join path has its own name, such as Order Session, Session Visitor and Session Traffic Source, and the Session Visitor path overrides the inherited description with its own: The visitor behind the ordering session.](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/d64ee30a-1232-4dd0-8a79-b0c745111c00/public)

Data Mart descriptions are written on the [Overview tab](../setup-guide/sql-data-mart.md#step-4-add-a-description-optional-but-recommended), field descriptions in the [Output Schema](../setup-guide/sql-data-mart.md#step-3-define-output-schema), and relationship descriptions and Output Aliases on the relationship itself — see [Joinable Data Marts](../setup-guide/joinable-data-marts.md#step-3-describe-the-relationship-optional).

## Step 7: Check the Model Before You Hand It Over

- **Look at the whole model.** On the [Models canvas](../setup-guide/models-canvas.md) — **Data Marts → Models** — an arrow from a reference to an event, or a Data Mart nothing connects to, stands out at once. The canvas settings switch to an ERD with each Data Mart's fields, label every arrow with its join fields, and filter to the Data Marts nothing joins.
- **Reconcile totals.** Each event's total, read from the base you will use, matches the total of its own Data Mart — or differs by exactly the rows you decided to leave out.
- **Run the checks.** **Primary key uniqueness** proves the grain, **Null rate** finds empty keys, **Relationship integrity** lists join values the target lacks, and **Reverse relationship** lists target values nothing points to. A Data Mart's default checks include all of them except Reverse relationship; turn that one on for each relationship between two events. **Actions → Check Quality** on the Models canvas runs the checks for every Data Mart at once. See [Data Quality Checks](../setup-guide/data-quality-checks.md).
- **Read the warnings on calculated fields.** A warning that OWOX cannot tell whether a count is right means a Data Mart on the path declares no primary key.
- **Read the SQL** a report runs — see [View Generated SQL](../setup-guide/joinable-data-marts.md#view-generated-sql).
- **Ask the question the business will ask.** In your AI assistant, check that the answer names the Data Mart it used and selects your calculated field instead of dividing two columns itself.

A subscription model on the canvas — the arrows run from what happened (usage, tickets, invoices) to the things it happened to (accounts, users, subscriptions, plans):

![Models canvas of a SaaS demo model: Usage, Support Tickets, Subscription Events, Invoices, Trials and Marketing Spend point to Account, User and Subscription; Subscription points to Plan](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/6c6a43dc-89a0-4c32-0490-dcd8b67c9500/public)

In the SQL a report runs, a joined measure is summed over the distinct rows of the joined Data Mart — one per order here — however many base rows reach it:

![Report SQL: a joined revenue sum is computed over SELECT DISTINCT rows keyed by order ID, so the join's fan-out cannot distort it](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/df625606-dc7b-4e88-6579-74690eb93f00/public)

A good answer says where its numbers come from, which rows they cover, and which figures the assistant computed itself:

![AI assistant answer with a chart and a source line: the Purchases Data Mart, Completed orders only; sums from OWOX, growth percentages computed by the assistant](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/75b8da4d-dc6a-4461-bebe-bb208f6f2f00/public)

## Common Mistakes

| Symptom                                                     | Cause                                                                     | Fix                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A week of spend shows revenue from months ago               | Spend reaches revenue through a reference Data Mart, which has no date    | Join the two events on the date and the campaign                                  |
| Spend in a report is lower than in the ad platform          | The base is Sessions or Orders, so spend without a session is unreachable | Make spend the base of spend metrics                                              |
| Revenue splits into `(null)` or duplicate channels          | A shared attribute derived differently in two Data Marts, or empty keys   | Derive it once; use one placeholder for empty keys                                |
| A joined attribute shows a list or an unexpected value      | The join covers only part of the target's primary key                     | Join on the full key                                                              |
| A count across a join is too high or too low                | A plain `COUNT` over a joined field                                       | `COUNT(DISTINCT …)` over the joined Data Mart's own key, or its Unique Count      |
| Two answers to "what is our ROAS"                           | The metric is defined in two Data Marts                                   | Keep one; hide or delete the other                                                |
| A Data Mart named after a metric                            | A metric modeled as an object                                             | Put the metric on the spend Data Mart, or on a Data Mart at the shared grain      |
| Per-keyword revenue adds up to more than the total          | Grouping finer than the join key                                          | Group at or above the join's grain                                                |
| ROAS changes when a column is added or weeks are chosen     | Spend and revenue joined without the date, grouped finer than the join    | Put period ROAS on a Data Mart at the grain both share                            |
| A campaign's ROAS doubles after it is renamed               | Grouping by a name recorded on each spend row                             | Group by the campaign ID; take the name from a Campaigns reference                |
| ROAS is right only if the assistant follows its description | The description carries filters the model should hold                     | Build the shared-grain Data Mart; keep descriptions for scope                     |
| An assistant counts organic revenue in ROAS                 | The scope rule lives in someone's prompt                                  | State the scope in the Data Mart description                                      |
| Campaigns from different platforms merge                    | Grouping by campaign name alone, while names repeat across platforms      | Group by source and campaign, or by campaign ID                                   |
| A user or an assistant picks the wrong joined group         | Two join paths show the same name, such as _Sessions_                     | Name each path by its role — _Order Session_, _Session Visitor_ — and describe it |
| Web screens show "more than 5000 join paths"                | Reverse relationships next to the relationships of many Data Marts        | Keep each relationship in one direction                                           |
| A total of spend or revenue is far off                      | Amounts in different currencies summed together                           | Keep `currency_code` next to each amount; convert to one currency first           |
| A subtype's numbers drift from its root                     | The subtype copies the root's SQL or has a table of its own               | Reference the root Data Mart and filter by `<root>_class`                         |

## Checklist

### How to Run a Review

1. **Run the Data Quality checks and reconcile the totals first**, as in [Step 7](#step-7-check-the-model-before-you-hand-it-over). They find the mechanical gaps: duplicated keys, empty keys, join values without a match. These are facts about the data, and no review of the model can see them. A join on campaign names spelled differently on its two sides looks right in the model and still loses most of one platform's revenue. Between two events some unmatched values are expected, such as orders no campaign paid for, so read a failed relationship check by its examples.
2. **Give your agent the model.** The best way is the [OWOX MCP server](../setup-guide/mcp.md): the agent reads the live model, with every published Data Mart, every join path under the name users see, and the project description. An agent reads it with `get_project_context`, `list_data_marts` and, for each Data Mart, `get_data_mart_details_by_id` with `detail_level=with_joined_fields`. You can also give it a file: an OKF bundle or a JSON file ([export formats](../setup-guide/models-canvas-export.md#formats)) from the Models canvas, [OWOX Model Canvas](https://model.owox.com/) or wherever you built the model. The OKF bundle adds each Data Mart's SQL, where a description and its logic can disagree, and it covers drafts, which MCP does not inspect. Give both for the fullest review. Neither carries the Data Quality results, so paste them in.
3. **Ask for a review, not a verdict.** Data Quality finds the mechanical gaps. This page and your agent find the logical and business ones:

```text
Review our data model against the checklist on
https://docs.owox.com/docs/getting-started/best-practices/data-model-design/.
Read the model from whatever is available: the OWOX MCP server, the attached export, or both.
Data Quality results, if any, are pasted below.
For each item that fails, name the Data Marts or relationships involved, the wrong number
it can produce, and the smallest change that fixes it. Judge by common sense about this
business, not by conformance to a modeling framework.
```

### The Checks

1. Each Data Mart is one object at one grain, and its description says what one row is.
2. Each Data Mart declares a primary key made of the fields that define its grain, and those fields are never empty.
3. Each Data Mart is either an event (it happens on a date and carries measures) or a reference (it describes a thing); one that is both is split.
4. No Data Mart is named after a metric, and each metric is defined in one Data Mart only.
5. No relationship leads from a reference Data Mart to an event Data Mart.
6. Each relationship to a reference Data Mart uses that Data Mart's full primary key.
7. Each path between two events relates rows that belong together: every hop carries a shared ID or the full shared key, date included.
8. No metric's path runs through a Data Mart that its rows can exist without.
9. Each ratio of two events sits on the Data Mart whose total must be complete, or on a Data Mart at the grain both events share.
10. A key or attribute shared by several Data Marts has the same values, type and empty-value placeholder in each.
11. Each join path has a name and a description that say what it is, seen from the Data Mart the report starts from — inherited descriptions included — and no two joined groups share a name.
12. Each scope rule an answer depends on — paid channels only, test orders excluded — is written in a description.
13. Each ratio of two events says which definition it follows — attributed or period — and on which date each side is counted.
14. Each dimension offered next to a ratio of two events belongs to something both events relate to, or a written rule allocates the other side to it.
15. No description has to tell an assistant how to filter for a number to be right.
16. A name that changes over time — campaign, ad, product — is grouped by its ID, with the current name taken from a reference Data Mart.
17. Each amount has a currency field on the same row, and no total or ratio adds amounts in different currencies.
18. A list of allowed values is a `_code` field with its values in the description, unless the values have properties of their own.
19. A Data Mart that needs another's rows or logic references it instead of copying its SQL or reading its table.
20. Each subtype references its root, filters by `<root>_class`, has at least one field of its own and marks the root's primary key; no subtype has a table of its own.
21. Columns you name follow one convention: `_id` keys, `_code` value lists, `_date` dates, `is_` or `has_` flags.

## Related Links

- [Joinable Data Marts →](../setup-guide/joinable-data-marts.md)
- [Calculated Fields →](../setup-guide/calculated-fields.md)
- [Report Aggregations and Totals →](../setup-guide/report-aggregations.md)
- [Data Quality Checks →](../setup-guide/data-quality-checks.md)
- [Export the Models Canvas →](../setup-guide/models-canvas-export.md)
- [MCP Server →](../setup-guide/mcp.md)
- Vlad Flaks: [Why You Need a Model to Make Sense of Your Data](https://www.vladflaks.com/thoughts/why-you-need-a-model-to-make-sense-of-your-data-1/), [Data Modeling. Where to Start](https://www.vladflaks.com/thoughts/data-modeling-where-to-start-4/), [When will I get my money back?](https://www.vladflaks.com/thoughts/when-will-i-get-my-money-back-5/)
