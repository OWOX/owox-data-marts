# Core Concepts

Welcome to **OWOX Data Marts** – a structured, controlled, and reliable way to control, organize, and share business-ready data from data teams to business users.
The OWOX team, with over 20 years of experience developing data products, stays on 3 core beliefs:

- **Control** over reporting for data analysts
- **Freedom** for business users to timely access data
- **Trusted** data for across reports & dashboards

This guide will help you better understand our beliefs, values & save time during implementation.

![Core Concepts](../res/core-concepts.svg)

## Entities

OWOX Data Marts has a lot of terms inside, but here are the basic ones:

- [**Data Mart**](#data-mart) is a set of meaningful data controlled by data analyst and used by business users for reporting (directly or indirectly).
- [**Source**](#source) is a platform like Meta Ads or TikTok Ads, Reddit Ads, from which raw data is collected via connectors.
- [**Storage**](#storage) is a data warehouse (e.g., Google BigQuery, AWS Athena) where all data is stored & processed.
- [**Destination**](#destination) is a BI tool where business users access data (e.g., Google Sheets, Data Studio).
- [**Report**](#report) delivers a Data Mart's output to a Destination, such as a specific spreadsheet tab.
- [**Trigger**](#trigger) rules for automated data delivery on a schedule.
- [**Run**](#run-types) is a single manual or an automated data load action.
- [**Notification**](#notification) alerts your team when runs succeed or fail.

### Data Mart

![Data Marts](../res/screens/data-marts-table.png)

An OWOX [Data Mart](../data-marts/) is the foundational entity in OWOX Data Marts. It's a controlled, ready-to-share artifact designed for analytics and reporting.

It’s crafted by data analysts and can be defined using:

- [SQL](setup-guide/sql-data-mart.md)
- [Tables](setup-guide/table-data-mart.md)
- [Views](setup-guide/view-data-mart.md)
- [Patterns](setup-guide/pattern-data-mart.md)
- [Connectors to platforms’ API](setup-guide/connector-data-mart.md)

and handed off to business users so they can run, filter, and schedule reports – without breaking YOUR logic and asking for help, pinging in Slack, or creating another JIRA ticket.

Unlike raw data inside your data warehouse, each Data Mart is:

- **Documented** with a description, business outcome, and output schema with friendly metric names
- **Reusable** across BI tools: Google Sheets, Data Studio, Excel, and more
- **Trustworthy** - no more asking “Whose report is right?”
- **Modeled** (optional) by setting up relationships with other data marts
- **Owned** — each Data Mart has explicit **Data Owners** (responsible for data sources and schema) and **Business Owners** (responsible for business requirements)

> ☝️ Think of it as a **source of truth for a specific business question**, like:

- “_How did our customer acquisition cost change over time?_”
- “_What’s our ROAS by campaign and channel?_”
- “_Which features drive subscription renewals?_”

**Connector-defined** Data Marts import data from external **Sources** (e.g., Facebook Ads, Google Sheets) into a **Storage**.
All other types of Data Marts query data directly from the **Storage**.

> ☝️ **Data Marts** empower Data Analysts to control and hand off business-ready data.

#### Change the Input Source

You can change the Input Source of a Data Mart after it is set up. A table can become a SQL query, a view can point to a table, and so on. The new source is in the same Storage.

1. Open the **Data Setup** tab of the Data Mart. In **Input Source**, pick another **Definition Type** and enter the new source.
2. Click **Save**. A dialog says what the change keeps and how many relationships and reports depend on the Data Mart. It also lists the Data Marts that reference this one.
3. Click **Change input source**.

The Data Mart keeps its relationships, its reports with their columns, and the aliases and descriptions of its fields. A published Data Mart stays published.

The Output Schema is refreshed right after the change. A field that the new source does not have is marked as disconnected, and a field whose type changed is flagged. Check the reports and relationships built on those fields, and refresh the Output Schema of the Data Marts that reference this one.

The new source is checked before the change is saved. A table that cannot be reached or a query that does not run is refused, and the Data Mart keeps its working source. On a DuckDB Storage only the format of the name is checked, so make sure the new source works before you save.

What to know:

- A Data Mart based on a connector keeps its Input Source, and no other Data Mart can be switched to a connector.
- A Data Mart in a Legacy Google BigQuery storage is always defined with SQL, so it has no other type to switch to.

### Source

[**Source**](../connectors/) is a service that holds data you want to manipulate—for example, Facebook Ads, TikTok Ads, Google Analytics, Salesforce, Google Sheets, etc. You can find [the available connectors here](https://docs.owox.com/#data-sources).

> ☝️ By managing a Data Mart’s **Sources**, a Data Analyst controls the origin of the data.

### Storage

![Storages](../res/screens/storages-table.png)

[**Storage**](../storages/) is your project’s data warehouse (DWH) — a SQL-compatible system where all your data lives, such as:

- [Google BigQuery](../storages/supported-storages/google-bigquery.md)
- [AWS Athena](../storages/supported-storages/aws-athena.md)
- Databricks
- Snowflake
- [DuckDB](../storages/supported-storages/duckdb.md)
- etc

Each project must have at least one **Storage**, which stores and processes all your data.
You can configure multiple **Storages**, but each **Data Mart** must be linked to exactly one.

> ☝️ By specifying a Data Mart’s **Storage**, a Data Analyst ensures data ownership and controls where the data is stored and processed.

Each Storage has **Owners** — the team members responsible for its configuration and credentials. The creator is automatically assigned as an owner.

### Destination

![Destinations](../res/screens/destinations-table.png)

A [**Destination**](../destinations/) is an interface or application used by business users to access the data. Supported destinations include:

- [Google Sheets](../destinations/supported-destinations/google-sheets.md)
- [Microsoft Excel](../destinations/supported-destinations/microsoft-excel.md)
- [Data Studio](../destinations/supported-destinations/data-studio.md)
- [Email](../destinations/supported-destinations/email.md), [Slack](../destinations/supported-destinations/slack.md), [Microsoft Teams](../destinations/supported-destinations/microsoft-teams.md), and [Google Chat](../destinations/supported-destinations/google-chat.md)

Each **Data Mart** can be linked to multiple **Destinations**.

- Google Sheets, Email, Slack, Microsoft Teams, and Google Chat use **push mode** — OWOX delivers **Data Mart** data through a **Report** on a manual or scheduled run.
- Data Studio and Excel use **pull mode** — the tool asks OWOX for the data, and OWOX reads the **Storage**.

> ☝️ **Destinations** allow Data Analysts to control and monitor which services business users consume data in.

Each Destination has **Owners** — the team members responsible for its configuration. The creator is automatically assigned as an owner.

### Report

A [**Report**](../reports/) delivers a Data Mart's output to a Destination — for example, a specific tab in a Google Sheets document.
Different Reports of the same Data Mart may have different scheduled triggers.

Each Report has **Owners** — the team members responsible for its configuration. The creator is automatically assigned as an owner.

### Trigger

**Triggers** automate data movement on a schedule. There are 2 types of triggers in OWOX Data Marts:

- [Report Triggers](setup-guide/report-triggers.md)
- [Connector Triggers](setup-guide/connector-triggers.md)

> ☝️ **Triggers** allow Data Analysts to control data freshness and save time.

### Run Types

- **Connector Run** – import data from a **Source** into **Storage**.
- **Report Runs** – push or pull data (stored in **Storage**) to a **Destination**, or access data through the HTTP Data API.

### Notification

**Notifications** keep your team informed about run results automatically — no need to check the dashboard manually.

OWOX supports two notification channels:

- **Email** – sends a batched summary to selected project members
- **Webhook** – sends a structured JSON payload to any HTTP endpoint

There are two notification types:

- **Failed runs** – enabled by default, alerts when one or more Data Mart runs fail
- **Successful runs** – disabled by default, confirms when runs complete successfully

> ☝️ Notification settings are created automatically when a project's first run occurs.

See [Notification Settings](../notifications/notification-settings.md) and [Email Notifications](../notifications/email.md) to learn more.
