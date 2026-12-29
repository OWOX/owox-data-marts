# Consumption Units

## OWOX Data Marts Terms of Use

[OWOX Data Marts](../../../README.md) is a self-service data analytics platform that allows organizations to create a data mart library and empower business users with spreadsheet reports and dashboards — in minutes.

> Consumption Units apply whenever you use the [Cloud edition](../../editions/owox-cloud-editions.md) or cloud-only capabilities
>
> Two types of consumption units cover all available features:
>
> - Report Run
> - Process Run

## Report Run

### **How Are Report Runs Calculated?**

A **Report Run** means pushing or pulling data (stored in **Storage**) to a **Destination**. Reading data through the HTTP Data API or the [MCP Server](../setup-guide/mcp.md) also counts. Read more about [core concepts](../core-concepts.md).

- Each **successful** execution of a Data Mart counts as **1 Report Run**, regardless of the volume of processed data.
- The Data Mart is executed on behalf of the customer's [Storage](../core-concepts.md#storage) within the dedicated OWOX BI Project, and processing costs are charged to the customer's Storage billing account.
- Report Runs are counted equally, whether the Data Mart was executed manually or via a [trigger](../core-concepts.md#trigger).
- The type of SQL statement (`SELECT`, `UPDATE`, `DELETE`) or whether it outputs a table or view does not affect the calculation of consumption units.
- When calculating consumption units for the Extension part, all Google Sheets documents and their respective sheets where the Data Mart (Query) is executed are considered.

#### Report Run sub-consumption units

For better transparency and flexibility, Report Runs are broken down into following sub-consumption units:

| **Consumption Unit** | **Sub-consumption Unit** | **Description**                                                                                                                                                                                                                                                                                                    |
| -------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Report Run           | Platform Report Run      | Represents Report Runs executed from the [OWOX BigQuery™️ Data Marts](https://workspace.google.com/marketplace/app/owox_bigquery_data_marts/263000453832?utm_source=docs.owox.com&utm_medium=owox-data-marts&utm_campaign=consumption_units_article) Extension. Data was pushed from a Data Mart to Google Sheets. |
| Report Run           | Data Studio Report Run   | Represents Report Runs executed in the OWOX Data Marts Cloud edition on [app.owox.com](https://app.owox.com). Data was pulled from a Data Mart to the [Data Studio Destination](../../destinations/supported-destinations/data-studio.md).                                                                         |
| Report Run           | Google Sheets Report Run | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). Data was pushed from a Data Mart to the [Google Sheets Destination](../../destinations/supported-destinations/google-sheets.md).                                                                                     |
| Report Run           | HTTP Data Report Run     | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). Data was pulled from a Data Mart through the HTTP Data API endpoint.                                                                                                                                                 |
| Report Run           | Excel Report Run         | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). Data was pulled from a Data Mart into a Microsoft Excel workbook by the OWOX add-in. See [Microsoft Excel](../../destinations/supported-destinations/microsoft-excel.md).                                           |
| Report Run           | MCP Query Run            | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). An AI assistant read data from a Data Mart through the [MCP Server](../setup-guide/mcp.md)'s `query_data_mart` tool.                                                                                                 |
| Report Run           | Email Report Run         | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). A message was pushed to the [Email Destination](../../destinations/supported-destinations/email.md).                                                                                                                 |
| Report Run           | Google Chat Report Run   | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). A message was pushed to the [Google Chat Destination](../../destinations/supported-destinations/google-chat.md).                                                                                                     |
| Report Run           | MS Teams Report Run      | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). A message was pushed to the [MS Teams Destination](../../destinations/supported-destinations/microsoft-teams.md).                                                                                                    |
| Report Run           | Slack Report Run         | Represents Report Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). A message was pushed to the [Slack Destination](../../destinations/supported-destinations/slack.md).                                                                                                                 |

### Consumption from licensed self-managed deployments

A self-managed deployment configured with a [managed license key](../deployment-guide/license-key-setup.md) sends successful Report Run consumption to the OWOX Data Marts Cloud project that issued the key. The calculation stays the same, while the **Credit consumption** page shows usage from each licensed deployment separately from native Cloud usage. Process Runs remain on the self-managed deployment and are not sent to Cloud for consumption billing.

## Process Run

### **How Are Process Runs Calculated?**

A **Process Run** means importing data from a [Source](../core-concepts.md#source) into **Storage**. Read more in [core concepts](../core-concepts.md).

- Each **successful** execution (e.g., delivering data from Facebook Ads API to BigQuery Storage or processing a {{prompt}} in the AI Layer) counts as **1 Process Run**.
- It makes no difference whether the Process Run was triggered manually or automatically — both are counted equally.
- The type of SQL query (`SELECT`, `UPDATE`, `DELETE`) does not impact the calculation of Process Runs.

#### Process Run sub-consumption units

For better transparency and flexibility, Process Runs are broken down into following sub-consumption units:

| **Consumption Unit** | **Sub-consumption Unit** | **Description**                                                                                                                                                                                                                                                                       |
| -------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Process Run          | Connector Process Run    | Represents Process Runs executed in the Cloud edition on [app.owox.com](https://app.owox.com). Data was delivered from a Source (e.g., Facebook Ads) to Storage (e.g., Google BigQuery). See the [list of available connectors](../../../README.md/#data-sources).                    |
| Process Run          | Data Quality Process Run | Represents a successful [Data Quality run](../setup-guide/data-quality-checks.md) for a Data Mart in the Cloud edition on [app.owox.com](https://app.owox.com).                                                                                                                       |
| Process Run          | AI Process Run           | Represents a successful execution of a `{{prompt}}` in the AI Layer on [app.owox.com](https://app.owox.com), regardless of data relevance or prompt ambiguity. Includes up to 50k tokens (input + output). Usage beyond 50k counts as an additional AI Process Run per 50k increment. Also represents a successful call to [OWOX AI](../../project/credentials.md#owox-ai) by a plugin. |
| Process Run          | Platform Process Run     | Represents Process Runs executed in [OWOX BI Transformation](https://support.owox.com/hc/en-us/articles/33759051895060#OWOXBITransformation:TermsofUsage) on [bi.owox.com](https://bi.owox.com). Counts each successful execution of an individual Operation within a Transformation. |

## **FAQ**

- **Q:** How can I monitor the number of Runs per month?
  - **A:** In the app.owox.com, open the **Credit consumption** page to see detailed usage.

- **Q:** Does querying data through the MCP Server consume credits?
  - **A:** Yes. Each successful `query_data_mart` call counts as one **MCP Query Run**, whatever number of rows it returns. Failed, cancelled, and timed-out queries cost nothing. Metadata tools stay free — listing data marts or inspecting fields never costs credits. See [What costs credits](../setup-guide/mcp.md#what-costs-credits) in the MCP Server guide.

- **Q:** Will my reports be updated if I exceed the limit on my subscription?
  - **A:** Yes! Reports will continue to be updated on schedule, and manual runs will work as usual — even if you exceed the limit. No interruptions.

- **Q:** How are monthly limits calculated if I pay for a year upfront?
  - **A:** Each Report Run costs **0.1 credit**. Annual billing doesn't change the monthly limit: once your card is charged, you get your plan's credits **every month**. Example: with **150 credits per month** (1,800 credits per year), you can run up to **1,500 Report Runs** every month. See the plans on our [Pricing page](https://www.owox.com/pricing#credits).

- **Q:** What happens if I exceed the set limit?
  - **A:** Excess usage is billed on a Pay As You Go basis according to the rates on our [Pricing page](https://www.owox.com/pricing#credits). For example: if you receive 150 credits (1,500 Report Runs) per month but use 2,000 Report Runs (200 credits), then the extra 50 credits will be charged to your card the following month. If this happens regularly, consider adjusting your plan — our Support Team will help you choose the best option.

- **Q:** Why do my runs show **Restricted**?
  - **A:** OWOX Data Marts restricts new runs when the project cannot run operations. The run error gives the reason. When the error says that the project reached its credit limit, the project cannot use more credits. For example, its one-time credits are used up or expired. Then OWOX Data Marts restricts new runs until the project gets more credits. Other reasons are an inactive project, a missing license key on a self-managed deployment, and an OWOX Storage that is full or deleted. To get more credits, open **Project Settings → Credit consumption**. Select **Upgrade** (Free plan), **Manage** (paid plan), or **View plans** to open Plans and pricing. While the project cannot use more credits, Data Quality links to **Credit consumption**. **Upgrade your plan** in the error opens **Plans and pricing** in Run History, on the Data Marts list, and on the Data Studio report card. On a self-managed deployment, this is the page of the license key's project in OWOX Data Marts Cloud.
